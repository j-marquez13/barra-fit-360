import * as db from '../db.js';
import { validarPasswordAdmin } from '../auth.js';
import { resolverTasas } from '../tasas.js';
import { hayTurnoAbierto } from './salesController.js';
import { r2, fechaCorta, notaDeuda, productosDeVentas, pendientesCliente, pendientesTodos, diasDesde, textoReciboAbono } from '../deudas.js';
import { enviarMensajeCliente } from './whatsappController.js';

/**
 * Controlador de Clientes y Líneas de Crédito (Cuentas por Cobrar)
 */

// 1. Crear Perfil de Cliente
export async function createClient(req, res) {
  const { nombre, identificacion, telefono, limite_credito, permite_saldo_favor } = req.body;

  if (!nombre || !identificacion) {
    return res.status(400).json({ error: 'El nombre y la identificación son obligatorios.' });
  }

  const limite = parseFloat(limite_credito) || 0;
  if (limite < 0) {
    return res.status(400).json({ error: 'El límite de crédito no puede ser negativo.' });
  }
  const saldoFavorFlag = !!permite_saldo_favor;

  try {
    const isPg = !process.env.DATABASE_URL && !process.env.PGHOST ? false : true;
    
    // Verificar duplicado
    const existing = await db.query('SELECT id FROM clientes WHERE identificacion = $1', [identificacion]);
    if (existing.length > 0) {
      return res.status(409).json({ error: 'Ya existe un cliente registrado con esa identificación.' });
    }

    const insertSql = isPg
      ? 'INSERT INTO clientes (nombre, identificacion, telefono, limite_credito, saldo_deudor, permite_saldo_favor) VALUES ($1, $2, $3, $4, 0.00, $5) RETURNING *'
      : 'INSERT INTO clientes (nombre, identificacion, telefono, limite_credito, saldo_deudor, permite_saldo_favor) VALUES ($1, $2, $3, $4, 0.00, $5)';

    const resInsert = await db.execute(insertSql, [nombre, identificacion, telefono || '', limite, saldoFavorFlag]);
    
    let client = null;
    if (isPg) {
      client = resInsert[0];
    } else {
      const clientId = resInsert[0].id;
      const select = await db.query('SELECT * FROM clientes WHERE id = $1', [clientId]);
      client = select[0];
    }

    return res.status(201).json({
      mensaje: 'Perfil de cliente creado con éxito.',
      cliente: client
    });
  } catch (error) {
    console.error('Error al crear cliente:', error);
    return res.status(500).json({ error: 'Error interno al registrar el cliente.', detalle: error.message });
  }
}

// 2. Listar Clientes
export async function getClients(req, res) {
  try {
    // perdida_cop: lo que se pasó a pérdidas y no se ha recuperado (para marcarlo en la lista)
    const clientes = await db.query(`
      SELECT c.*, COALESCE((SELECT SUM(p.monto_cop) FROM deudas_perdidas p
                            WHERE p.cliente_id = c.id AND p.recuperada_en IS NULL), 0) AS perdida_cop
      FROM clientes c ORDER BY c.nombre ASC`);
    return res.json(clientes);
  } catch (error) {
    console.error('Error al listar clientes:', error);
    return res.status(500).json({ error: 'Error interno del servidor.' });
  }
}

// 2.1 Editar Cliente
export async function updateClient(req, res) {
  const { id } = req.params;
  const { nombre, identificacion, telefono, limite_credito, permite_saldo_favor } = req.body;

  if (!nombre || !identificacion) {
    return res.status(400).json({ error: 'El nombre y la identificación son obligatorios.' });
  }

  const limite = parseFloat(limite_credito) || 0;
  if (limite < 0) {
    return res.status(400).json({ error: 'El límite de crédito no puede ser negativo.' });
  }
  const saldoFavorFlag = !!permite_saldo_favor;

  try {
    const existing = await db.query('SELECT id FROM clientes WHERE id = $1', [id]);
    if (existing.length === 0) {
      return res.status(404).json({ error: 'Cliente no encontrado.' });
    }

    const checkIdent = await db.query('SELECT id FROM clientes WHERE identificacion = $1 AND id != $2', [identificacion, id]);
    if (checkIdent.length > 0) {
      return res.status(409).json({ error: 'Ya existe otro cliente con esa identificación.' });
    }

    await db.execute(
      'UPDATE clientes SET nombre = $1, identificacion = $2, telefono = $3, limite_credito = $4, permite_saldo_favor = $5, updated_at = CURRENT_TIMESTAMP WHERE id = $6',
      [nombre, identificacion, telefono || '', limite, saldoFavorFlag, id]
    );

    const updated = await db.query('SELECT * FROM clientes WHERE id = $1', [id]);
    return res.json({ mensaje: 'Cliente actualizado con éxito.', cliente: updated[0] });
  } catch (error) {
    console.error('Error al actualizar cliente:', error);
    return res.status(500).json({ error: 'Error al actualizar el cliente.', detalle: error.message });
  }
}

// 3. Obtener Detalle de Cliente (Historial) de compras a crédito y abonos)
export async function getClientDetails(req, res) {
  const { id } = req.params;

  try {
    const clientRes = await db.query('SELECT * FROM clientes WHERE id = $1', [id]);
    if (clientRes.length === 0) {
      return res.status(404).json({ error: 'Cliente no encontrado.' });
    }
    const cliente = clientRes[0];

    // Obtener compras asociadas
    const ventas = await db.query(`
      SELECT DISTINCT v.id, v.fecha, v.total, v.notas, v.tipo_transaccion,
             (SELECT COALESCE(SUM(monto_base), 0) FROM pagos_ventas pv JOIN ventas vv ON pv.venta_id = vv.id WHERE pv.venta_id = v.id AND pv.metodo_pago = 'Crédito' AND vv.tipo_transaccion != 'Anulada') as monto_credito
      FROM ventas v
      WHERE v.cliente_id = $1
      ORDER BY v.fecha DESC
    `, [id]);
    // Qué productos tiene cada compra
    const prods = await productosDeVentas(ventas.map(v => Number(v.id)));
    ventas.forEach(v => { v.productos = prods[v.id] || ''; v.fecha_txt = fechaCorta(v.fecha); });

    // Obtener abonos realizados (y las deudas anotadas a mano, que van con monto negativo)
    const abonos = await db.query(`
      SELECT id, monto_total_cop, fecha, notas
      FROM abonos_credito
      WHERE cliente_id = $1
      ORDER BY fecha DESC
    `, [id]);
    // Con qué pagó cada abono y qué compras canceló
    const pagosAb = await db.query(`
      SELECT pa.abono_id, pa.metodo_pago, pa.moneda, pa.monto_original, pa.monto_base, pa.referencia
      FROM pagos_abonos pa JOIN abonos_credito a ON a.id = pa.abono_id
      WHERE a.cliente_id = $1 ORDER BY pa.id`, [id]);
    const aplic = await db.query(`
      SELECT ap.abono_id, ap.tipo, ap.ref_id, ap.monto_cop
      FROM abonos_aplicaciones ap JOIN abonos_credito a ON a.id = ap.abono_id
      WHERE a.cliente_id = $1 ORDER BY ap.id`, [id]);
    const ventaPorId = new Map(ventas.map(v => [Number(v.id), v]));
    const deudaPorId = new Map(abonos.filter(a => parseFloat(a.monto_total_cop) < 0).map(a => [Number(a.id), a]));
    abonos.forEach(a => {
      a.fecha_txt = fechaCorta(a.fecha);
      a.es_deuda = parseFloat(a.monto_total_cop) < 0;
      if (a.es_deuda) a.notas = notaDeuda(a.notas);
      a.pagos = pagosAb.filter(p => Number(p.abono_id) === Number(a.id)).map(p => ({
        metodo_pago: p.metodo_pago, moneda: p.moneda, monto_original: parseFloat(p.monto_original), monto_cop: parseFloat(p.monto_base), referencia: p.referencia || null
      }));
      a.cancelo = aplic.filter(ap => Number(ap.abono_id) === Number(a.id)).map(ap => {
        const ref = Number(ap.ref_id);
        let descripcion = 'Deuda anterior';
        if (ap.tipo === 'venta') {
          const v = ventaPorId.get(ref);
          descripcion = v ? `Compra del ${v.fecha_txt}${v.productos ? ` (${v.productos})` : ''}` : `Compra #${ref}`;
        } else if (ap.tipo === 'deuda') {
          const d = deudaPorId.get(ref);
          descripcion = d ? `Deuda del ${fechaCorta(d.fecha)}: ${notaDeuda(d.notas)}` : 'Deuda anotada a mano';
        }
        return { tipo: ap.tipo, ref_id: ref, monto_cop: parseFloat(ap.monto_cop), descripcion };
      });
    });

    // Deudas que se pasaron a pérdidas (y si se recuperaron), para el historial
    const perdidas = (await db.query(
      'SELECT id, monto_cop, motivo, usuario_nombre, fecha, recuperada_en, recuperada_por FROM deudas_perdidas WHERE cliente_id = $1 ORDER BY fecha',
      [id]
    )).map(p => ({ ...p, monto_cop: parseFloat(p.monto_cop), fecha_txt: fechaCorta(p.fecha), recuperada_txt: p.recuperada_en ? fechaCorta(p.recuperada_en) : '' }));

    return res.json({
      cliente,
      compras: ventas,
      abonos: abonos,
      perdidas
    });
  } catch (error) {
    console.error('Error al obtener detalle del cliente:', error);
    return res.status(500).json({ error: 'Error al consultar historial del cliente.' });
  }
}

// Moneda de cada método de pago (un abono no puede mezclarlos)
const MONEDA_DE_METODO = {
  'Efectivo COP': 'COP', 'Bancolombia': 'COP',
  'Efectivo USD': 'USD', 'Binance': 'USD', 'Zelle': 'USD',
  'Pago Móvil': 'VES', 'Pago Movil': 'VES'
};

// GET /api/clientes/:id/pendientes — lo que debe el cliente, compra por compra
export async function getPendientesCliente(req, res) {
  try {
    const out = await pendientesCliente(req.params.id);
    if (!out) return res.status(404).json({ error: 'Cliente no encontrado.' });
    const tel = await db.query('SELECT telefono FROM clientes WHERE id = $1', [req.params.id]);
    return res.json({ ...out, telefono: tel[0]?.telefono || '' });
  } catch (error) {
    console.error('Error al consultar lo que debe el cliente:', error);
    return res.status(500).json({ error: 'Error al consultar lo que debe el cliente.' });
  }
}

/**
 * 4. Registrar Abono.
 * El abono se escribe en PESOS (lo que se cancela de la deuda) y cada pago dice con qué método
 * se pagó: el sistema calcula cuánto cobrar en Bs o US$ con la tasa del día.
 *   pagos:   [{ metodo_pago, monto_cop }]   (también acepta el formato viejo { metodo_pago, moneda, monto_original })
 *   aplicar: [{ tipo: 'venta'|'deuda'|'saldo', id }]  compras que el cliente cancela (lo que sobre
 *            va a lo más viejo; si sobra después de todo, queda como saldo a favor)
 * No hay límite: si paga más de lo que debe, le queda saldo a favor.
 */
export async function processAbono(req, res) {
  const { cliente_id, pagos, tasas, notas, aplicar } = req.body;

  if (!cliente_id) {
    return res.status(400).json({ error: 'El ID del cliente es obligatorio.' });
  }
  if (!pagos || !Array.isArray(pagos) || pagos.length === 0) {
    return res.status(400).json({ error: 'Debe ingresar al menos un pago para procesar el abono.' });
  }

  try {
    // Sin turno de caja abierto no se cobran abonos: el dinero no quedaría en ningún cierre.
    if (!(await hayTurnoAbierto())) {
      return res.status(400).json({ error: 'No hay un turno de caja abierto. Inicia un turno para cobrar abonos.', sin_turno: true });
    }

    // Moneda de cada pago (la define el método) y monto en pesos o en su moneda
    const leidos = [];
    for (const p of pagos) {
      if (!p.metodo_pago) return res.status(400).json({ error: 'Cada pago debe indicar el método de pago.' });
      const monedaDelMetodo = MONEDA_DE_METODO[p.metodo_pago];
      const moneda = String(p.moneda || monedaDelMetodo || '').toUpperCase();
      if (!moneda) return res.status(400).json({ error: `Método de pago no reconocido: ${p.metodo_pago}` });
      // "Efectivo COP" en dólares no existe (descuadra el cierre y la tesorería)
      if (monedaDelMetodo && monedaDelMetodo !== moneda) {
        return res.status(400).json({ error: `El pago por ${p.metodo_pago} va en ${monedaDelMetodo}, no en ${moneda}. Elige el método correcto.` });
      }
      if (!['COP', 'USD', 'VES'].includes(moneda)) return res.status(400).json({ error: `Moneda no soportada: ${moneda}` });
      const enPesos = p.monto_cop !== undefined && p.monto_cop !== null && p.monto_cop !== '';
      const monto = parseFloat(enPesos ? p.monto_cop : p.monto_original);
      if (!Number.isFinite(monto) || monto <= 0) {
        return res.status(400).json({ error: 'Los montos del abono deben ser números mayores a 0.' });
      }
      leidos.push({ metodo_pago: p.metodo_pago, moneda, enPesos, monto, referencia: p.referencia ? String(p.referencia).trim().slice(0, 40) : null });
    }

    // Tasa del día: la del servidor (fijada por el admin), nunca la que envía la pantalla.
    const tasasServidor = await resolverTasas(leidos.map(p => ({ moneda: p.moneda, monto_original: p.monto })), tasas);
    const tasaDe = (moneda) => (moneda === 'USD' ? tasasServidor.USD : moneda === 'VES' ? tasasServidor.VES : 1);

    // En pesos: la deuda baja exactamente lo escrito y se cobra el equivalente en Bs/US$
    let totalAbonoCop = 0;
    const pagosProcesados = [];
    for (const p of leidos) {
      const tasa = tasaDe(p.moneda);
      const montoBase = p.enPesos ? r2(p.monto) : p.monto * tasa;
      const montoOriginal = p.enPesos ? (p.moneda === 'COP' ? r2(p.monto) : r2(p.monto / tasa)) : p.monto;
      if (montoOriginal <= 0) return res.status(400).json({ error: 'Un pago es demasiado pequeño para cobrarlo en esa moneda.' });
      totalAbonoCop += montoBase;
      pagosProcesados.push({ metodo_pago: p.metodo_pago, moneda: p.moneda, monto_original: montoOriginal, tasa_cambio: tasa, monto_base: montoBase, referencia: p.referencia });
    }
    totalAbonoCop = r2(totalAbonoCop);

    const isPg = db.isPostgres();

    // El saldo se lee DENTRO de la transacción (con bloqueo de fila en PG) para que dos abonos
    // simultáneos no se pisen.
    const resultado = await db.transaction(async (tx) => {
      const clientRes = await tx.query(
        `SELECT id, nombre, saldo_deudor FROM clientes WHERE id = $1${isPg ? ' FOR UPDATE' : ''}`,
        [cliente_id]
      );
      if (clientRes.length === 0) {
        throw Object.assign(new Error('Cliente no encontrado.'), { status: 404 });
      }
      const saldoActual = parseFloat(clientRes[0].saldo_deudor) || 0;

      // A qué se aplica: primero lo que marcó el cajero, después lo más viejo
      const { pendientes } = await pendientesCliente(cliente_id, tx.query);
      const marcados = new Set((Array.isArray(aplicar) ? aplicar : []).map(a => `${a.tipo}:${Number(a.id)}`));
      const orden = [...pendientes.filter(p => marcados.has(`${p.tipo}:${p.id}`)), ...pendientes.filter(p => !marcados.has(`${p.tipo}:${p.id}`))];
      let queda = totalAbonoCop;
      const aplicaciones = [];
      for (const p of orden) {
        if (queda <= 0.005) break;
        const m = r2(Math.min(p.falta, queda));
        aplicaciones.push({ tipo: p.tipo, ref_id: p.id, monto_cop: m });
        queda = r2(queda - m);
      }

      // A. Bajar la deuda (si paga de más, queda saldo a favor)
      const nuevoSaldo = r2(saldoActual - totalAbonoCop);
      await tx.execute('UPDATE clientes SET saldo_deudor = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [nuevoSaldo, cliente_id]);

      // B. Cabecera del abono
      const insertAbonoSql = isPg
        ? 'INSERT INTO abonos_credito (cliente_id, monto_total_cop, notas) VALUES ($1, $2, $3) RETURNING id'
        : 'INSERT INTO abonos_credito (cliente_id, monto_total_cop, notas) VALUES ($1, $2, $3)';
      const resAbono = await tx.execute(insertAbonoSql, [cliente_id, totalAbonoCop, notas || '']);
      const abonoId = resAbono[0].id;

      // C. Con qué pagó (cada método en su moneda)
      for (const pago of pagosProcesados) {
        await tx.execute(`
          INSERT INTO pagos_abonos (abono_id, metodo_pago, moneda, monto_original, tasa_cambio, monto_base, referencia)
          VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [abonoId, pago.metodo_pago, pago.moneda, pago.monto_original, pago.tasa_cambio, pago.monto_base, pago.referencia]);
      }

      // D. Qué compras canceló
      for (const a of aplicaciones) {
        await tx.execute('INSERT INTO abonos_aplicaciones (abono_id, tipo, ref_id, monto_cop) VALUES ($1, $2, $3, $4)', [abonoId, a.tipo, a.ref_id, a.monto_cop]);
      }

      return { abonoId, nuevoSaldo, saldoActual, aplicaciones, aFavor: r2(queda) };
    });

    // Recibo por WhatsApp al cliente (en segundo plano: no frena el cobro)
    let recibo = 'no_enviar';
    if (req.body.enviar_recibo !== false) {
      try {
        const r = await textoReciboAbono(resultado.abonoId);
        recibo = r ? await enviarMensajeCliente(r.telefono, r.texto, 'recibo_abono') : 'sin_recibo';
      } catch (e) {
        console.error('Error preparando el recibo del abono:', e.message);
        recibo = 'error';
      }
    }

    return res.status(201).json({
      recibo,
      mensaje: resultado.nuevoSaldo < 0
        ? `Abono registrado. Le quedan $${(-resultado.nuevoSaldo).toLocaleString('es-CO')} a favor.`
        : 'Abono registrado con éxito.',
      abono_id: resultado.abonoId,
      saldo_deudor_previo: resultado.saldoActual,
      monto_abonado_cop: totalAbonoCop,
      nuevo_saldo_deudor: resultado.nuevoSaldo,
      aplicado: resultado.aplicaciones,
      saldo_a_favor: resultado.nuevoSaldo < 0 ? -resultado.nuevoSaldo : 0,
      pagos: pagosProcesados
    });

  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ error: error.message, ...(error.extra || {}) });
    }
    console.error('Error al procesar abono:', error);
    return res.status(500).json({ error: 'Error interno del servidor al aplicar abono.', detalle: error.message });
  }
}

// GET /api/abonos/:id/recibo — el texto del recibo (para verlo antes de reenviarlo)
export async function getReciboAbono(req, res) {
  try {
    const r = await textoReciboAbono(req.params.id);
    if (!r) return res.status(404).json({ error: 'Abono no encontrado.' });
    return res.json(r);
  } catch (error) {
    console.error('Error armando el recibo del abono:', error);
    return res.status(500).json({ error: 'No se pudo armar el recibo.' });
  }
}

// POST /api/abonos/:id/recibo — reenviar el recibo por WhatsApp al cliente
export async function reenviarReciboAbono(req, res) {
  try {
    const r = await textoReciboAbono(req.params.id);
    if (!r) return res.status(404).json({ error: 'Abono no encontrado.' });
    const estado = await enviarMensajeCliente(r.telefono, r.texto, 'recibo_abono');
    return res.json({ estado, texto: r.texto });
  } catch (error) {
    console.error('Error reenviando el recibo del abono:', error);
    return res.status(500).json({ error: 'No se pudo reenviar el recibo.' });
  }
}

// GET /api/clientes/antiguedad — quién debe y desde cuándo (lo más viejo primero)
export async function antiguedadDeudas(req, res) {
  try {
    const todos = await pendientesTodos();
    const tramos = [
      { nombre: '0 a 15 días', hasta: 15, total: 0, compras: 0 },
      { nombre: '16 a 30 días', hasta: 30, total: 0, compras: 0 },
      { nombre: '31 a 60 días', hasta: 60, total: 0, compras: 0 },
      { nombre: 'Más de 60 días', hasta: Infinity, total: 0, compras: 0 },
      { nombre: 'Deuda anterior (sin fecha)', hasta: null, total: 0, compras: 0 }
    ];
    const clientes = [];
    for (const [id, t] of todos) {
      for (const p of t.pendientes) {
        const dias = diasDesde(p.fecha) ?? 0;
        const tramo = tramos.find(x => x.hasta !== null && dias <= x.hasta);
        tramo.total += p.falta;
        tramo.compras += 1;
      }
      if (t.anterior > 0.005) { tramos[4].total += t.anterior; tramos[4].compras += 1; }
      const vieja = t.pendientes[0];
      clientes.push({
        id,
        nombre: String(t.cliente.nombre).trim(),
        telefono: t.cliente.telefono || '',
        debe: r2(t.saldo),
        desde_txt: t.anterior > 0.005 ? 'Antes (sin fecha)' : (vieja ? fechaCorta(vieja.fecha) : ''),
        dias: t.anterior > 0.005 ? null : (vieja ? diasDesde(vieja.fecha) : null),
        compras: t.pendientes.length + (t.anterior > 0.005 ? 1 : 0)
      });
    }
    clientes.sort((a, b) => (b.dias ?? 100000) - (a.dias ?? 100000) || b.debe - a.debe);
    tramos.forEach(x => { x.total = r2(x.total); delete x.hasta; });
    return res.json({ clientes, tramos, total: r2(clientes.reduce((s, c) => s + c.debe, 0)) });
  } catch (error) {
    console.error('Error en deudas por antigüedad:', error);
    return res.status(500).json({ error: 'Error al calcular las deudas por antigüedad.' });
  }
}

// 5. Registrar Deuda Manual (sin venta)
export async function registrarDeuda(req, res) {
  const { id } = req.params;
  const { monto, notas } = req.body;

  const montoDeuda = parseFloat(monto);
  if (!Number.isFinite(montoDeuda) || montoDeuda <= 0) {
    return res.status(400).json({ error: 'El monto de la deuda debe ser mayor a 0.' });
  }

  try {
    const isPg = db.isPostgres();
    const resultado = await db.transaction(async (tx) => {
      const clientRes = await tx.query(
        `SELECT id, nombre, saldo_deudor, limite_credito FROM clientes WHERE id = $1${isPg ? ' FOR UPDATE' : ''}`,
        [id]
      );
      if (clientRes.length === 0) {
        throw Object.assign(new Error('Cliente no encontrado.'), { status: 404 });
      }
      const cliente = clientRes[0];
      const saldoActual = parseFloat(cliente.saldo_deudor) || 0;
      const limite = parseFloat(cliente.limite_credito) || 0;

      if (limite > 0 && (saldoActual + montoDeuda) > limite + 0.05) {
        throw Object.assign(new Error('La deuda excedería el límite de crédito del cliente.'), {
          status: 400,
          extra: { saldo_actual: saldoActual, limite_credito: limite, monto_solicitado: montoDeuda }
        });
      }

      const nuevoSaldo = saldoActual + montoDeuda;
      await tx.execute('UPDATE clientes SET saldo_deudor = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [nuevoSaldo, id]);
      // Insertar registro de auditoría en abonos_credito con monto negativo para trazabilidad
      await tx.execute(
        'INSERT INTO abonos_credito (cliente_id, monto_total_cop, notas) VALUES ($1, $2, $3)',
        [id, -montoDeuda, `[DEUDA MANUAL] ${notas || 'Sin notas'} - Registrada el ${new Date().toISOString()}`]
      );
      return { saldoActual, nuevoSaldo };
    });

    return res.status(201).json({
      mensaje: 'Deuda registrada con éxito.',
      saldo_anterior: resultado.saldoActual,
      monto_deuda: montoDeuda,
      nuevo_saldo: resultado.nuevoSaldo,
      notas: notas || ''
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ error: error.message, ...(error.extra || {}) });
    }
    console.error('Error al registrar deuda:', error);
    return res.status(500).json({ error: 'Error interno del servidor.', detalle: error.message });
  }
}

// 6. Eliminar Abono
export async function deleteAbono(req, res) {
  const { id } = req.params;
  const { admin_password } = req.body;

  if (!admin_password) {
    return res.status(400).json({ error: 'Se requiere la contraseña de administrador para anular un abono.' });
  }

  try {
    // 1. Validar contraseña de administrador (con límite de intentos)
    const auth = await validarPasswordAdmin(req, admin_password);
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }

    const isPg = db.isPostgres();
    let esDeuda = false; // las deudas anotadas a mano están en esta tabla con monto negativo
    await db.transaction(async (tx) => {
      const abonoRes = await tx.query(`SELECT cliente_id, monto_total_cop FROM abonos_credito WHERE id = $1${isPg ? ' FOR UPDATE' : ''}`, [id]);
      if (abonoRes.length === 0) {
        throw Object.assign(new Error('Abono no encontrado.'), { status: 404 });
      }
      const { cliente_id, monto_total_cop } = abonoRes[0];
      esDeuda = parseFloat(monto_total_cop) < 0;

      // Devolver saldo al cliente (relativo, para no pisar otros movimientos)
      await tx.execute(
        'UPDATE clientes SET saldo_deudor = saldo_deudor + $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
        [parseFloat(monto_total_cop) || 0, cliente_id]
      );

      // Revertir la tesorería: el trigger trg_tesoreria_abono_in sumó `monto_original`
      // de cada pago a su cuenta al registrar el abono.
      const pagosAbono = await tx.query('SELECT metodo_pago, monto_original FROM pagos_abonos WHERE abono_id = $1', [id]);
      for (const p of pagosAbono) {
        await tx.execute(
          'UPDATE cuentas_bancarias SET saldo = saldo - $1 WHERE nombre = $2',
          [parseFloat(p.monto_original) || 0, p.metodo_pago]
        );
      }

      // Eliminar desglose, a qué se aplicó y cabecera
      await tx.execute('DELETE FROM abonos_aplicaciones WHERE abono_id = $1', [id]);
      await tx.execute('DELETE FROM pagos_abonos WHERE abono_id = $1', [id]);
      await tx.execute('DELETE FROM abonos_credito WHERE id = $1', [id]);
    });

    return res.json({ mensaje: esDeuda ? 'Deuda borrada: se le quitó al cliente.' : 'Abono eliminado con éxito y saldo revertido.' });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Error al eliminar abono:', error);
    return res.status(500).json({ error: 'Error al eliminar abono.' });
  }
}


// ============================================
// Deudas que no se van a cobrar: "Pasar a pérdidas"
// No se borra nada: se anota cuánto debía y el saldo del cliente queda en 0, así deja de sumar en
// cuentas por cobrar, deudas viejas y recordatorios. Las compras siguen en su historial.
// No toca Flujos, cierres ni tesorería. "Recuperar" le devuelve el saldo para cobrarle normal.
// ============================================

// POST /api/clientes/:id/perdida  { motivo }
export async function pasarAPerdidas(req, res) {
  const { id } = req.params;
  const motivo = String(req.body?.motivo || '').trim().slice(0, 300);
  try {
    const isPg = db.isPostgres();
    const out = await db.transaction(async (tx) => {
      const cli = await tx.query(`SELECT id, nombre, saldo_deudor FROM clientes WHERE id = $1${isPg ? ' FOR UPDATE' : ''}`, [id]);
      if (!cli.length) throw Object.assign(new Error('Cliente no encontrado.'), { status: 404 });
      const monto = r2(parseFloat(cli[0].saldo_deudor) || 0);
      if (monto <= 0.005) throw Object.assign(new Error('Este cliente no debe nada: no hay deuda que pasar a pérdidas.'), { status: 400 });
      await tx.execute(
        'INSERT INTO deudas_perdidas (cliente_id, cliente_nombre, monto_cop, motivo, usuario_nombre) VALUES ($1, $2, $3, $4, $5)',
        [id, String(cli[0].nombre).trim(), monto, motivo || null, req.usuario?.nombre || null]
      );
      // Relativo, para no pisar otro movimiento que llegue al mismo tiempo
      await tx.execute('UPDATE clientes SET saldo_deudor = saldo_deudor - $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [monto, id]);
      return { monto, nombre: String(cli[0].nombre).trim() };
    });
    return res.status(201).json({ mensaje: `${out.nombre}: ${out.monto} pasó a pérdidas.`, monto_cop: out.monto });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error al pasar deuda a pérdidas:', error);
    return res.status(500).json({ error: 'Error al pasar la deuda a pérdidas.' });
  }
}

// GET /api/perdidas — la lista (las vigentes primero) y el total que no se va a cobrar
export async function listarPerdidas(req, res) {
  try {
    const filas = await db.query(`
      SELECT p.id, p.cliente_id, COALESCE(c.nombre, p.cliente_nombre) AS nombre, c.telefono,
             p.monto_cop, p.motivo, p.usuario_nombre, p.fecha, p.recuperada_en, p.recuperada_por
      FROM deudas_perdidas p LEFT JOIN clientes c ON c.id = p.cliente_id
      ORDER BY CASE WHEN p.recuperada_en IS NULL THEN 0 ELSE 1 END, p.fecha DESC, p.id DESC`);
    const perdidas = filas.map(f => ({
      id: Number(f.id),
      cliente_id: Number(f.cliente_id),
      nombre: String(f.nombre || 'Cliente borrado').trim(),
      telefono: f.telefono || '',
      monto_cop: r2(f.monto_cop),
      motivo: f.motivo || '',
      usuario: f.usuario_nombre || '',
      fecha_txt: fechaCorta(f.fecha),
      recuperada: !!f.recuperada_en,
      recuperada_txt: f.recuperada_en ? fechaCorta(f.recuperada_en) : '',
      recuperada_por: f.recuperada_por || ''
    }));
    const vigentes = perdidas.filter(p => !p.recuperada);
    return res.json({ perdidas, total: r2(vigentes.reduce((s, p) => s + p.monto_cop, 0)), cantidad: vigentes.length });
  } catch (error) {
    console.error('Error al listar pérdidas:', error);
    return res.status(500).json({ error: 'Error al consultar las pérdidas.' });
  }
}

// POST /api/perdidas/:id/recuperar — el cliente sí va a pagar: vuelve a deberlo
export async function recuperarPerdida(req, res) {
  const { id } = req.params;
  try {
    const isPg = db.isPostgres();
    const out = await db.transaction(async (tx) => {
      const p = await tx.query(`SELECT id, cliente_id, monto_cop, recuperada_en FROM deudas_perdidas WHERE id = $1${isPg ? ' FOR UPDATE' : ''}`, [id]);
      if (!p.length) throw Object.assign(new Error('No se encontró esa pérdida.'), { status: 404 });
      if (p[0].recuperada_en) throw Object.assign(new Error('Esa deuda ya se había recuperado.'), { status: 400 });
      const cli = await tx.query('SELECT id, nombre FROM clientes WHERE id = $1', [p[0].cliente_id]);
      if (!cli.length) throw Object.assign(new Error('El cliente ya no existe: no se puede recuperar.'), { status: 400 });
      const monto = r2(p[0].monto_cop);
      await tx.execute('UPDATE clientes SET saldo_deudor = saldo_deudor + $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [monto, p[0].cliente_id]);
      await tx.execute('UPDATE deudas_perdidas SET recuperada_en = CURRENT_TIMESTAMP, recuperada_por = $1 WHERE id = $2', [req.usuario?.nombre || null, id]);
      return { monto, nombre: String(cli[0].nombre).trim() };
    });
    return res.json({ mensaje: `${out.nombre} vuelve a deber ${out.monto}.`, monto_cop: out.monto });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error al recuperar la deuda:', error);
    return res.status(500).json({ error: 'Error al recuperar la deuda.' });
  }
}
