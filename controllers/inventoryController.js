import * as db from '../db.js';
import { obtenerTasas } from '../tasas.js';
import { obtenerOpcionesLeche, obtenerRecargoCombinado, cobraRecargoCombinado, obtenerRecargoDoble } from './lechesController.js';
import { asegurarCategoria, listarCategoriasConConteo } from './categoriasController.js';

/**
 * Controlador de Inventario — Gestión de Insumos, Productos y Mermas
 */

// ============================================
// INSUMOS (Materia Prima)
// ============================================

// GET /api/insumos — Listar todos los insumos
export async function getInsumos(req, res) {
  try {
    const insumos = await db.query(`
      SELECT id, nombre, unidad_medida, stock_actual, stock_minimo, stock_fijo, costo_unitario, es_para_batidos, es_base_liquida, es_sabor_batido, cantidad_sola, cantidad_combinada, unidades_por_paquete, nombre_paquete, updated_at,
        COALESCE(sin_inventario, 0) AS sin_inventario
      FROM insumos
      ORDER BY nombre ASC
    `);
    return res.json(insumos);
  } catch (error) {
    console.error('Error al listar insumos:', error);
    return res.status(500).json({ error: 'Error al consultar inventario.' });
  }
}

// Compra por paquete: unidades que trae (0 = se compra por unidad) y su nombre ("paquete", "caja"…).
// El inventario, las recetas y el costo siguen SIEMPRE en unidades: el paquete solo sirve para
// pedir y recibir en la orden de compra (1 paquete = N unidades).
function datosPaquete(body, actual = {}) {
  const upp = body.unidades_por_paquete === undefined ? parseFloat(actual.unidades_por_paquete) || 0 : parseFloat(body.unidades_por_paquete) || 0;
  const nombreRaw = body.nombre_paquete === undefined ? actual.nombre_paquete : body.nombre_paquete;
  const nombre = String(nombreRaw || '').trim().slice(0, 30);
  if (upp < 0) throw Object.assign(new Error('Las unidades por paquete no pueden ser negativas.'), { status: 400 });
  return { unidades_por_paquete: upp > 0 ? upp : 0, nombre_paquete: upp > 0 ? (nombre || 'paquete') : null };
}

// POST /api/insumos — Crear un nuevo insumo
export async function createInsumo(req, res) {
  const { nombre, unidad_medida, stock_actual, stock_minimo, stock_fijo, costo_unitario, es_para_batidos, es_base_liquida, es_sabor_batido, cantidad_sola, cantidad_combinada } = req.body;

  if (!nombre || !unidad_medida) {
    return res.status(400).json({ error: 'El nombre y la unidad de medida son obligatorios.' });
  }

  try {
    const existing = await db.query('SELECT id FROM insumos WHERE nombre = $1', [nombre]);
    if (existing.length > 0) {
      return res.status(409).json({ error: `Ya existe un insumo con el nombre '${nombre}'.` });
    }

    const paquete = datosPaquete(req.body);
    const isPg = !!(process.env.DATABASE_URL || process.env.PGHOST);
    const sql = isPg
      ? 'INSERT INTO insumos (nombre, unidad_medida, stock_actual, stock_minimo, stock_fijo, costo_unitario, es_para_batidos, es_base_liquida, es_sabor_batido, cantidad_sola, cantidad_combinada, unidades_por_paquete, nombre_paquete) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *'
      : 'INSERT INTO insumos (nombre, unidad_medida, stock_actual, stock_minimo, stock_fijo, costo_unitario, es_para_batidos, es_base_liquida, es_sabor_batido, cantidad_sola, cantidad_combinada, unidades_por_paquete, nombre_paquete) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)';

    const result = await db.execute(sql, [
      nombre,
      unidad_medida,
      parseFloat(stock_actual) || 0,
      parseFloat(stock_minimo) || 0,
      parseFloat(stock_fijo) || 0,
      parseFloat(costo_unitario) || 0,
      !!es_para_batidos,
      !!es_base_liquida,
      !!es_sabor_batido,
      parseFloat(cantidad_sola) || 0,
      parseFloat(cantidad_combinada) || 0,
      paquete.unidades_por_paquete,
      paquete.nombre_paquete
    ]);

    let insumo;
    if (isPg) {
      insumo = result[0];
    } else {
      const rows = await db.query('SELECT * FROM insumos WHERE id = $1', [result[0].id]);
      insumo = rows[0];
    }

    if (req.body.sin_inventario !== undefined && insumo) {
      await db.execute('UPDATE insumos SET sin_inventario = $1 WHERE id = $2', [req.body.sin_inventario ? 1 : 0, insumo.id]);
      insumo.sin_inventario = req.body.sin_inventario ? 1 : 0;
    }
    return res.status(201).json({ mensaje: 'Insumo creado con éxito.', insumo });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error al crear insumo:', error);
    return res.status(500).json({ error: 'Error interno al registrar el insumo.', detalle: error.message });
  }
}

// PUT /api/insumos/:id — Actualizar un insumo existente
export async function updateInsumo(req, res) {
  const { id } = req.params;
  const { nombre, unidad_medida, stock_actual, stock_minimo, stock_fijo, costo_unitario, es_para_batidos, es_base_liquida, es_sabor_batido, cantidad_sola, cantidad_combinada } = req.body;

  try {
    const existing = await db.query('SELECT id, unidades_por_paquete, nombre_paquete FROM insumos WHERE id = $1', [id]);
    if (existing.length === 0) {
      return res.status(404).json({ error: 'Insumo no encontrado.' });
    }
    // Si no se manda el paquete, se deja como estaba
    const paquete = datosPaquete(req.body, existing[0]);

    await db.execute(`
      UPDATE insumos 
      SET nombre = $1, unidad_medida = $2, stock_actual = $3, stock_minimo = $4, stock_fijo = $5, costo_unitario = $6, es_para_batidos = $7, es_base_liquida = $8, es_sabor_batido = $9, cantidad_sola = $10, cantidad_combinada = $11, unidades_por_paquete = $12, nombre_paquete = $13, updated_at = CURRENT_TIMESTAMP
      WHERE id = $14
    `, [
      nombre,
      unidad_medida,
      parseFloat(stock_actual) || 0,
      parseFloat(stock_minimo) || 0,
      parseFloat(stock_fijo) || 0,
      parseFloat(costo_unitario) || 0,
      !!es_para_batidos,
      !!es_base_liquida,
      !!es_sabor_batido,
      parseFloat(cantidad_sola) || 0,
      parseFloat(cantidad_combinada) || 0,
      paquete.unidades_por_paquete,
      paquete.nombre_paquete,
      id
    ]);

    // Agua, hielo…: no se cuentan en inventario (si no se manda, se deja como estaba)
    if (req.body.sin_inventario !== undefined) {
      await db.execute('UPDATE insumos SET sin_inventario = $1 WHERE id = $2', [req.body.sin_inventario ? 1 : 0, id]);
    }
    const updated = await db.query('SELECT * FROM insumos WHERE id = $1', [id]);
    return res.json({ mensaje: 'Insumo actualizado.', insumo: updated[0] });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error al actualizar insumo:', error);
    return res.status(500).json({ error: 'Error al actualizar el insumo.', detalle: error.message });
  }
}

// POST /api/insumos/:id/restock — Reabastecer stock de un insumo
export async function restockInsumo(req, res) {
  const { id } = req.params;
  const { cantidad, costo_unitario, metodo_pago, moneda, tasa_cambio } = req.body;

  if (!cantidad || parseFloat(cantidad) <= 0) {
    return res.status(400).json({ error: 'La cantidad a reabastecer debe ser mayor a 0.' });
  }

  try {
    const existing = await db.query('SELECT id, nombre, stock_actual, costo_unitario FROM insumos WHERE id = $1', [id]);
    if (existing.length === 0) {
      return res.status(404).json({ error: 'Insumo no encontrado.' });
    }

    const newStock = parseFloat(existing[0].stock_actual) + parseFloat(cantidad);
    const finalCosto = costo_unitario !== undefined ? parseFloat(costo_unitario) : parseFloat(existing[0].costo_unitario);
    
    await db.transaction(async (tx) => {
      // 1. Actualizar Insumo
      await tx.execute(
        'UPDATE insumos SET stock_actual = $1, costo_unitario = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3',
        [newStock, finalCosto, id]
      );
      
      // 2. Registrar Gasto Operativo (Flujo de Caja / Tesorería)
      if (metodo_pago && moneda && tasa_cambio) {
        const tasa = parseFloat(tasa_cambio) || 1;
        let montoCop = parseFloat(cantidad) * finalCosto;
        let montoOriginal = moneda === 'COP' ? montoCop : montoCop / tasa;

        // Buscar sesión de caja activa
        const openSession = await tx.query("SELECT id FROM sesiones_caja WHERE fecha_cierre IS NULL AND estado = 'Abierta' ORDER BY id DESC LIMIT 1");
        const sesion_caja_id = openSession.length > 0 ? openSession[0].id : null;

        await tx.execute(
          'INSERT INTO gastos (sesion_caja_id, categoria, descripcion, monto, moneda, tasa_cambio, monto_cop, metodo_pago) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [sesion_caja_id, 'REPOSICION', `Reposición de ${cantidad} ${existing[0].nombre}`, montoOriginal, moneda, tasa, montoCop, metodo_pago]
        );

        // Nota: la tesorería (cuentas_bancarias) se descuenta automáticamente
        // mediante el trigger `func_tesoreria_gasto_out` al insertar el gasto.
        // No se debe hacer un UPDATE manual aquí para evitar el doble descuento.
      }
    });

    return res.json({
      mensaje: `Stock de '${existing[0].nombre}' actualizado.`,
      stock_anterior: parseFloat(existing[0].stock_actual),
      cantidad_agregada: parseFloat(cantidad),
      stock_nuevo: newStock
    });
  } catch (error) {
    console.error('Error al reabastecer:', error);
    return res.status(500).json({ error: 'Error al actualizar stock.', detalle: error.message });
  }
}

// ============================================
// MERMAS (Pérdidas de inventario)
// ============================================

// GET /api/mermas — Listar mermas registradas
export async function getMermas(req, res) {
  try {
    const mermas = await db.query(`
      SELECT m.id, m.cantidad, m.motivo, m.fecha, m.costo, m.descontar_ganancia,
             i.nombre as insumo_nombre, i.unidad_medida, i.costo_unitario
      FROM mermas m
      JOIN insumos i ON m.insumo_id = i.id
      ORDER BY m.fecha DESC
      LIMIT 100
    `);
    const result = mermas.map(m => {
      const costoGuardado = parseFloat(m.costo);
      const costoFinal = costoGuardado > 0 ? costoGuardado : (parseFloat(m.cantidad) * parseFloat(m.costo_unitario));
      return { ...m, costo: costoFinal, descontar_ganancia: !!m.descontar_ganancia };
    });
    return res.json(result);
  } catch (error) {
    console.error('Error al listar mermas:', error);
    return res.status(500).json({ error: 'Error al consultar mermas.' });
  }
}

// POST /api/mermas — Registrar una merma (descuenta inventario)
export async function createMerma(req, res) {
  const { insumo_id, cantidad, motivo } = req.body;

  if (!insumo_id || !cantidad || !motivo) {
    return res.status(400).json({ error: 'El insumo, la cantidad y el motivo son obligatorios.' });
  }

  const cantidadNum = parseFloat(cantidad);
  if (cantidadNum <= 0) {
    return res.status(400).json({ error: 'La cantidad de merma debe ser mayor a 0.' });
  }

  try {
    const insumo = await db.query('SELECT id, nombre, stock_actual, costo_unitario FROM insumos WHERE id = $1', [insumo_id]);
    if (insumo.length === 0) {
      return res.status(404).json({ error: 'Insumo no encontrado.' });
    }

    const stockActual = parseFloat(insumo[0].stock_actual);
    const nuevoStock = Math.max(0, stockActual - cantidadNum);
    const costoMerma = cantidadNum * (parseFloat(insumo[0].costo_unitario) || 0);

    // Registrar la merma y actualizar stock en transacción
    await db.transaction(async (tx) => {
      await tx.execute(
        'INSERT INTO mermas (insumo_id, cantidad, motivo, costo) VALUES ($1, $2, $3, $4)',
        [insumo_id, cantidadNum, motivo, costoMerma]
      );
      await tx.execute(
        'UPDATE insumos SET stock_actual = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
        [nuevoStock, insumo_id]
      );
    });

    return res.status(201).json({
      mensaje: `Merma registrada para '${insumo[0].nombre}'.`,
      stock_anterior: stockActual,
      cantidad_perdida: cantidadNum,
      costo: costoMerma,
      stock_nuevo: nuevoStock
    });
  } catch (error) {
    console.error('Error al registrar merma:', error);
    return res.status(500).json({ error: 'Error al registrar la pérdida.', detalle: error.message });
  }
}

// POST /api/mermas/:id/descontar-ganancia — Activa/desactiva si la merma resta de la ganancia
export async function toggleMermaGanancia(req, res) {
  const { id } = req.params;
  try {
    const rows = await db.query('SELECT descontar_ganancia FROM mermas WHERE id = $1', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Merma no encontrada.' });
    }

    const actual = !!rows[0].descontar_ganancia;
    const nuevo = !actual;
    const isPg = !!(process.env.DATABASE_URL || process.env.PGHOST);
    const valor = isPg ? nuevo : (nuevo ? 1 : 0);

    await db.execute('UPDATE mermas SET descontar_ganancia = $1 WHERE id = $2', [valor, id]);

    return res.json({
      id,
      descontar_ganancia: nuevo,
      mensaje: nuevo
        ? 'La merma ahora se descuenta de la ganancia.'
        : 'La merma ya no se descuenta de la ganancia.'
    });
  } catch (error) {
    console.error('Error al actualizar merma:', error);
    return res.status(500).json({ error: 'Error al actualizar la merma.', detalle: error.message });
  }
}

// ============================================
// VALORIZACIÓN DE INVENTARIO
// ============================================

// GET /api/inventario/valorizacion — Calcula el capital invertido en mercancía
export async function getValorizacionInventario(req, res) {
  try {
    const insumos = await db.query(`SELECT stock_actual, stock_fijo, costo_unitario FROM insumos WHERE COALESCE(sin_inventario, 0) = 0`);
    
    let actual = 0;
    let reposicion = 0;
    let fijo = 0;
    
    insumos.forEach(ins => {
      const stockActual = parseFloat(ins.stock_actual) || 0;
      const stockFijo = parseFloat(ins.stock_fijo) || 0;
      const costo = parseFloat(ins.costo_unitario) || 0;
      
      // Capital actual invertido en la mercancía que sí tenemos
      if (stockActual > 0) {
        actual += stockActual * costo;
      }
      
      // Costo para reponer lo que falta para llegar al stock fijo
      // Si stockActual > stockFijo, el excedente RESTA del costo de reposición
      const porComprar = stockFijo - stockActual;
      reposicion += porComprar * costo;
      
      // Capital total que debería haber si el inventario estuviera a tope (Stock Fijo)
      if (stockFijo > 0) {
        fijo += stockFijo * costo;
      }
    });
    
    return res.json({
      "Actual": actual,
      "Reposición": reposicion,
      "Stock Fijo": fijo
    });
  } catch (error) {
    console.error('Error al calcular valorización:', error);
    return res.status(500).json({ error: 'Error al calcular la valorización del inventario.' });
  }
}

// GET /api/inventario/orden-compra — Genera la orden de compra automática
export async function getOrdenCompra(req, res) {
  try {
    const insumos = await db.query(`
      SELECT id, nombre, unidad_medida, stock_actual, stock_minimo, stock_fijo, costo_unitario, unidades_por_paquete, nombre_paquete
      FROM insumos
      WHERE COALESCE(sin_inventario, 0) = 0
      ORDER BY nombre ASC
    `);
    
    const itemsComprar = [];
    let totalOrdenCop = 0;
    
    insumos.forEach(ins => {
      const stockActual = parseFloat(ins.stock_actual) || 0;
      const stockFijo = parseFloat(ins.stock_fijo) || 0;
      const stockMinimo = parseFloat(ins.stock_minimo) || 0;
      const costo = parseFloat(ins.costo_unitario) || 0;
      
      const porComprar = stockFijo - stockActual;
      const reposicionCop = porComprar * costo;
      totalOrdenCop += reposicionCop;
      itemsComprar.push({
        id: ins.id,
        nombre: ins.nombre,
        unidad_medida: ins.unidad_medida,
        stock_actual: stockActual,
        stock_fijo: stockFijo,
        stock_minimo: stockMinimo,
        por_comprar: porComprar,
        costo_unitario: costo,
        reposicion_cop: reposicionCop,
        unidades_por_paquete: parseFloat(ins.unidades_por_paquete) || 0,
        nombre_paquete: ins.nombre_paquete || null
      });
    });
    
    return res.json({
      items: itemsComprar,
      total_orden_cop: totalOrdenCop
    });
  } catch (error) {
    console.error('Error al generar orden de compra:', error);
    return res.status(500).json({ error: 'Error al generar la orden de compra.' });
  }
}

// POST /api/inventario/orden-compra/confirmar — Confirma la compra de los items seleccionados
// Número visible de la orden: OC-000123
export const numeroOrden = (id) => 'OC-' + String(id).padStart(6, '0');

// '2026-12-09T05:00:00.000Z' -> '2026-12-09 05:00:00' (mismo formato que guarda la base, sirve en PG y SQLite)
function fechaFiltro(v) {
  const d = new Date(v);
  if (!v || isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

// ---------- Multimoneda en órdenes de compra ----------
// Precios: la orden puede escribirse en la moneda del proveedor (COP, USD o VES) con una tasa;
// el inventario siempre guarda el costo en pesos (precio × tasa).
// Pagos: al recibir, la orden se puede pagar con varias cuentas/monedas a la vez.
const MONEDAS_PRECIO = ['COP', 'USD', 'VES'];
export function monedaPreciosValida(v) {
  const m = String(v || 'COP').toUpperCase();
  return MONEDAS_PRECIO.includes(m) ? m : 'COP';
}

// Convierte los pagos [{ metodo_pago, monto_original }] a pesos con la tasa del día.
// La moneda sale de la cuenta (cuentas_bancarias); "Dueño" es en pesos y no sale de ninguna cuenta.
async function resolverPagosOrden(pagos, q) {
  if (!Array.isArray(pagos) || pagos.length === 0) return null;
  if (pagos.length > 8) throw Object.assign(new Error('Máximo 8 pagos por orden.'), { status: 400 });
  const cuentas = await q.query('SELECT nombre, moneda FROM cuentas_bancarias');
  const monedaDe = new Map(cuentas.map(c => [String(c.nombre), String(c.moneda || 'COP').toUpperCase()]));
  monedaDe.set('Dueño', 'COP');
  let tasas = null;
  const salida = [];
  for (const p of pagos) {
    const metodo = String(p.metodo_pago || '').trim();
    const monto = parseFloat(p.monto_original);
    if (!metodo || !monedaDe.has(metodo)) throw Object.assign(new Error(`La cuenta de pago "${metodo || '—'}" no existe.`), { status: 400 });
    if (!Number.isFinite(monto) || monto <= 0) continue;
    const moneda = monedaDe.get(metodo);
    let tasa = 1;
    if (moneda !== 'COP') {
      if (!tasas) { const t = await obtenerTasas(); tasas = t.hoy || t.ultima; }
      tasa = moneda === 'VES' ? parseFloat(tasas && tasas.VES) : parseFloat(tasas && tasas.USD); // USDT = USD
      if (!(tasa > 0)) throw Object.assign(new Error('No hay tasa del día para pagar en divisas.'), { status: 400 });
    }
    salida.push({ metodo_pago: metodo, moneda: moneda === 'USDT' ? 'USD' : moneda, monto_original: monto, tasa_cambio: tasa, monto_cop: monto * tasa });
  }
  if (salida.length === 0) throw Object.assign(new Error('Coloca cuánto pagaste.'), { status: 400 });
  return salida;
}

export async function confirmarOrdenCompra(req, res) {
  const { metodo_pago, moneda, tasa_cambio, items } = req.body;
  const proveedorId = parseInt(req.body.proveedor_id) || null;
  const notas = String(req.body.notas || '').trim().slice(0, 500) || null;

  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'La orden no tiene items seleccionados.' });
  }
  if (!metodo_pago) {
    return res.status(400).json({ error: 'Selecciona un método de pago.' });
  }

  const monedaPrecios = monedaPreciosValida(req.body.moneda_precios);
  const tasaPrecios = monedaPrecios === 'COP' ? 1 : parseFloat(req.body.tasa_precios);
  if (!(tasaPrecios > 0)) {
    return res.status(400).json({ error: `Falta la tasa para pasar los precios en ${monedaPrecios} a pesos.` });
  }

  try {
    const esMixto = metodo_pago === 'Mixto';
    const tasa = esMixto ? 1 : (parseFloat(tasa_cambio) || 1);
    const monedaPago = esMixto ? 'COP' : (moneda || 'COP');
    const isPg = !!(process.env.DATABASE_URL || process.env.PGHOST);
    let totalCop = 0;
    const procesados = [];

    let ordenId = null;
    let proveedorNombre = null;
    await db.transaction(async (tx) => {
      const openSession = await tx.query("SELECT id FROM sesiones_caja WHERE fecha_cierre IS NULL AND estado = 'Abierta' ORDER BY id DESC LIMIT 1");
      const sesion_caja_id = openSession.length > 0 ? openSession[0].id : null;

      // Proveedor (opcional): se guarda también su nombre por si luego se cambia o se borra
      if (proveedorId) {
        const prov = await tx.query('SELECT nombre FROM proveedores WHERE id = $1', [proveedorId]);
        if (prov.length === 0) throw Object.assign(new Error('El proveedor elegido no existe.'), { status: 400 });
        proveedorNombre = prov[0].nombre;
      }

      // 1. Validar y calcular los items seleccionados (sin escribir aún).
      for (const item of items) {
        const insumoId = item.insumo_id;
        const cantidad = parseFloat(item.cantidad);
        // Precio en la moneda del proveedor (si viene) → pesos con la tasa de la orden
        const tieneOriginal = item.costo_original !== undefined && item.costo_original !== null && item.costo_original !== '';
        const costoOriginal = tieneOriginal ? parseFloat(item.costo_original) : null;
        if (tieneOriginal && (!Number.isFinite(costoOriginal) || costoOriginal < 0)) {
          throw Object.assign(new Error('Los precios deben ser números mayores o iguales a 0.'), { status: 400 });
        }
        const costo = tieneOriginal ? costoOriginal * tasaPrecios : (parseFloat(item.costo_unitario) || 0);

        if (!insumoId || !cantidad || cantidad <= 0) continue;

        const existing = await tx.query('SELECT id, nombre, unidades_por_paquete, nombre_paquete FROM insumos WHERE id = $1', [insumoId]);
        if (existing.length === 0) continue;

        const nombre = existing[0].nombre;
        const montoCop = cantidad * costo;
        totalCop += montoCop;
        // Pedido por paquete: se guarda cuántas unidades traía el paquete en ese momento.
        // `cantidad` sigue siendo en UNIDADES (lo que suma al inventario).
        const upp = item.por_paquete ? parseFloat(existing[0].unidades_por_paquete) || 0 : 0;

        procesados.push({ insumo_id: insumoId, nombre, cantidad, costo_unitario: costo, monto_cop: montoCop,
          costo_original: tieneOriginal ? costoOriginal : (monedaPrecios === 'COP' ? costo : costo / tasaPrecios),
          unidades_por_paquete: upp > 0 ? upp : null, nombre_paquete: upp > 0 ? (existing[0].nombre_paquete || 'paquete') : null });
      }

      // 2. Cabecera de la orden de compra (historial).
      // La orden se crea SIN tocar el inventario: el stock se suma al "recibir".
      if (procesados.length === 0) throw Object.assign(new Error('La orden no tiene items válidos.'), { status: 400 });
      const ordenSql = 'INSERT INTO ordenes_compra (metodo_pago, moneda, tasa_cambio, total_cop, sesion_caja_id, afecta_inventario, recibida, proveedor_id, proveedor_nombre, notas, moneda_precios, tasa_precios) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)'
        + (isPg ? ' RETURNING id' : '');
      const ordenRes = await tx.execute(ordenSql, [metodo_pago, monedaPago, tasa, totalCop, sesion_caja_id, false, false, proveedorId, proveedorNombre, notas, monedaPrecios, tasaPrecios]);
      ordenId = ordenRes[0]?.id;

      // 3. Guardar los items de la orden.
      //    AQUÍ NO se registra plata ni stock: ambos se hacen al "recibir" la orden.
      for (const p of procesados) {
        await tx.execute(
          'INSERT INTO ordenes_compra_items (orden_id, insumo_id, cantidad, costo_unitario, monto_cop, unidades_por_paquete, nombre_paquete, costo_original) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [ordenId, p.insumo_id, p.cantidad, p.costo_unitario, p.monto_cop, p.unidades_por_paquete, p.nombre_paquete, p.costo_original]
        );
      }
    });

    return res.json({
      mensaje: `Orden ${numeroOrden(ordenId)} registrada. La plata se descontará cuando la recibas.`,
      id: ordenId,
      numero: numeroOrden(ordenId),
      total_cop: totalCop,
      items: procesados
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error al confirmar orden de compra:', error);
    return res.status(500).json({ error: 'Error al confirmar la orden de compra.', detalle: error.message });
  }
}

// GET /api/inventario/ordenes-compra — Historial de órdenes de compra
export async function listarOrdenesCompra(req, res) {
  try {
    // Filtros opcionales: ?desde=&hasta= (fechas ISO), ?proveedor_id=, ?estado=pendiente|recibida
    const isPg = !!(process.env.DATABASE_URL || process.env.PGHOST);
    const cond = [];
    const params = [];
    const desde = fechaFiltro(req.query.desde);
    const hasta = fechaFiltro(req.query.hasta);
    if (desde) { params.push(desde); cond.push(`oc.fecha >= $${params.length}`); }
    if (hasta) { params.push(hasta); cond.push(`oc.fecha < $${params.length}`); }
    const prov = parseInt(req.query.proveedor_id);
    if (prov) { params.push(prov); cond.push(`oc.proveedor_id = $${params.length}`); }
    if (req.query.estado === 'pendiente') cond.push(`(oc.recibida IS NULL OR oc.recibida = ${isPg ? 'FALSE' : '0'})`);
    if (req.query.estado === 'recibida') cond.push(`oc.recibida = ${isPg ? 'TRUE' : '1'}`);
    const ordenes = await db.query(`
      SELECT oc.id, oc.fecha, oc.metodo_pago, oc.moneda, oc.tasa_cambio, oc.total_cop, oc.recibida, oc.moneda_precios, oc.tasa_precios, oc.pagos,
        oc.proveedor_id, COALESCE(p.nombre, oc.proveedor_nombre) AS proveedor_nombre, oc.notas,
        (SELECT COUNT(*) FROM ordenes_compra_items oci WHERE oci.orden_id = oc.id) AS num_items
      FROM ordenes_compra oc
      LEFT JOIN proveedores p ON p.id = oc.proveedor_id
      ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''}
      ORDER BY oc.id DESC
      LIMIT 200
    `, params);
    return res.json(ordenes.map(o => ({ ...o, numero: numeroOrden(o.id), num_items: parseInt(o.num_items) || 0 })));
  } catch (error) {
    console.error('Error al listar órdenes de compra:', error);
    return res.status(500).json({ error: 'Error al listar las órdenes de compra.' });
  }
}

// GET /api/inventario/ordenes-compra/:id — Detalle de una orden de compra
export async function getOrdenCompraDetalle(req, res) {
  const { id } = req.params;
  try {
    const orden = await db.query(`
      SELECT oc.*, COALESCE(p.nombre, oc.proveedor_nombre) AS proveedor_nombre, p.telefono AS proveedor_telefono, p.nit AS proveedor_nit, p.contacto AS proveedor_contacto
      FROM ordenes_compra oc LEFT JOIN proveedores p ON p.id = oc.proveedor_id
      WHERE oc.id = $1`, [id]);
    if (orden.length === 0) return res.status(404).json({ error: 'Orden no encontrada.' });
    orden[0].numero = numeroOrden(orden[0].id);
    const items = await db.query(`
      SELECT oci.id AS item_id, oci.insumo_id, oci.cantidad, oci.cantidad_recibida, oci.costo_unitario, oci.costo_real, oci.monto_cop, oci.costo_original, oci.unidades_por_paquete, oci.nombre_paquete, i.nombre, i.unidad_medida, i.costo_unitario AS costo_inventario
      FROM ordenes_compra_items oci
      JOIN insumos i ON oci.insumo_id = i.id
      WHERE oci.orden_id = $1
      ORDER BY oci.id ASC
    `, [id]);
    return res.json({ orden: orden[0], items });
  } catch (error) {
    console.error('Error al obtener detalle de orden:', error);
    return res.status(500).json({ error: 'Error al obtener el detalle de la orden.' });
  }
}

// POST /api/inventario/ordenes-compra/:id/recibir — Registra lo que en verdad llegó
// y suma esas cantidades al inventario.
// items: [{ item_id, cantidad_recibida, monto_pagado_cop? }]
// monto_pagado_cop (opcional) = lo que EN VERDAD se pagó por ese insumo, en pesos. Si viene,
// el costo unitario nuevo es monto_pagado_cop ÷ cantidad_recibida: ese costo pasa al
// inventario y la plata que se descuenta es lo pagado. Si no viene, se usa el costo de la orden.
export async function recibirOrdenCompra(req, res) {
  const { id } = req.params;
  const { items } = req.body;

  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Debes indicar las cantidades recibidas.' });
  }

  try {
    const orden = await db.query('SELECT * FROM ordenes_compra WHERE id = $1', [id]);
    if (orden.length === 0) return res.status(404).json({ error: 'Orden no encontrada.' });

    const o = orden[0];
    const r = o.recibida;
    const yaRecibida = r === true || r === 1 || r === '1' || r === 't' || r === 'true' || r === 'TRUE';
    if (yaRecibida) {
      return res.status(400).json({ error: 'Esta orden ya fue recibida.' });
    }

    const tasa = parseFloat(o.tasa_cambio) || 1;
    const monedaPago = o.moneda || 'COP';
    const metodoPago = o.metodo_pago;
    const cambiosCosto = []; // insumos cuyo costo cambió con lo que en verdad se pagó
    // Precios en la moneda del proveedor: tasa del día de la recepción (si la mandan) o la de la orden
    const monedaPrecios = monedaPreciosValida(o.moneda_precios);
    const tasaRecibir = parseFloat(req.body.tasa_precios);
    const tasaPrecios = monedaPrecios === 'COP' ? 1 : (tasaRecibir > 0 ? tasaRecibir : (parseFloat(o.tasa_precios) || 1));
    const pagosPedidos = Array.isArray(req.body.pagos) && req.body.pagos.length > 0;
    if (metodoPago === 'Mixto' && !pagosPedidos) {
      return res.status(400).json({ error: 'Indica cómo se pagó la orden (una o varias cuentas).' });
    }

    await db.transaction(async (tx) => {
      const openSession = await tx.query("SELECT id FROM sesiones_caja WHERE fecha_cierre IS NULL AND estado = 'Abierta' ORDER BY id DESC LIMIT 1");
      const sesion_caja_id = openSession.length > 0 ? openSession[0].id : null;
      let totalRecibidoCop = 0;
      const pagos = pagosPedidos ? await resolverPagosOrden(req.body.pagos, tx) : null;
      let numRecibidos = 0;

      for (const it of items) {
        const itemId = it.item_id;
        const cantidadRecibida = parseFloat(it.cantidad_recibida);
        if (!itemId || !cantidadRecibida || cantidadRecibida <= 0) continue;

        const item = await tx.query('SELECT oci.insumo_id, oci.costo_unitario, i.nombre FROM ordenes_compra_items oci JOIN insumos i ON oci.insumo_id = i.id WHERE oci.id = $1 AND oci.orden_id = $2', [itemId, id]);
        if (item.length === 0) continue;

        const insumoId = item[0].insumo_id;
        const costoOrden = parseFloat(item[0].costo_unitario) || 0;
        const nombre = item[0].nombre;
        // Lo pagado por el insumo: en la moneda de los precios (monto_pagado) o en pesos (monto_pagado_cop)
        const vacio = (v) => v === undefined || v === null || v === '';
        const pagadoOrig = vacio(it.monto_pagado) ? null : parseFloat(it.monto_pagado);
        const pagado = pagadoOrig !== null ? pagadoOrig * tasaPrecios
          : (vacio(it.monto_pagado_cop) ? null : parseFloat(it.monto_pagado_cop));
        if (pagado !== null && (!Number.isFinite(pagado) || pagado < 0)) {
          throw Object.assign(new Error(`Lo pagado por ${nombre.trim()} debe ser un número mayor o igual a 0.`), { status: 400 });
        }
        numRecibidos++;
        const montoCop = pagado !== null ? pagado : cantidadRecibida * costoOrden;
        const costo = montoCop / cantidadRecibida; // costo unitario real
        const anterior = (await tx.query('SELECT costo_unitario FROM insumos WHERE id = $1', [insumoId]))[0];
        const costoAnterior = parseFloat(anterior?.costo_unitario) || 0;
        if (Math.abs(costo - costoAnterior) > 0.0001) {
          cambiosCosto.push({ insumo_id: insumoId, nombre: nombre.trim(), costo_anterior: costoAnterior, costo_nuevo: costo });
        }
        totalRecibidoCop += montoCop;
        const montoOriginal = monedaPago === 'COP' ? montoCop : montoCop / tasa;

        // Sumar lo que en verdad llegó al inventario.
        await tx.execute(
          'UPDATE insumos SET stock_actual = stock_actual + $1, costo_unitario = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3',
          [cantidadRecibida, costo, insumoId]
        );

        // Guardar la cantidad recibida y el costo real en el item de la orden.
        await tx.execute('UPDATE ordenes_compra_items SET cantidad_recibida = $1, costo_real = $2 WHERE id = $3', [cantidadRecibida, costo, itemId]);

        // Descontar la plata por lo que en verdad llegó (con un solo pago: un gasto por insumo, como siempre)
        if (!pagos) {
          await tx.execute(
            'INSERT INTO gastos (sesion_caja_id, orden_compra_id, categoria, descripcion, monto, moneda, tasa_cambio, monto_cop, metodo_pago) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
            [sesion_caja_id, id, 'REPOSICION', `Reposición de ${cantidadRecibida} ${nombre} (${numeroOrden(id)}${o.proveedor_nombre ? ', ' + o.proveedor_nombre : ''})`, montoOriginal, monedaPago, tasa, montoCop, metodoPago]
          );
        }
      }

      // Pagos con una o varias cuentas: deben sumar lo recibido; un gasto por cada pago
      if (pagos) {
        if (numRecibidos === 0) throw Object.assign(new Error('Coloca al menos una cantidad recibida.'), { status: 400 });
        const totalPagos = pagos.reduce((a, p) => a + p.monto_cop, 0);
        const tolerancia = Math.max(100, totalRecibidoCop * 0.005);
        if (Math.abs(totalPagos - totalRecibidoCop) > tolerancia) {
          const f = (n) => Math.round(n).toLocaleString('es-CO');
          throw Object.assign(new Error(`Los pagos suman $${f(totalPagos)} y la mercancía $${f(totalRecibidoCop)}. Deben coincidir.`), { status: 400 });
        }
        for (const p of pagos) {
          await tx.execute(
            'INSERT INTO gastos (sesion_caja_id, orden_compra_id, categoria, descripcion, monto, moneda, tasa_cambio, monto_cop, metodo_pago) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
            [sesion_caja_id, id, 'REPOSICION', `Reposición ${numeroOrden(id)}${o.proveedor_nombre ? ', ' + o.proveedor_nombre : ''} — ${numRecibidos} insumo(s)`, p.monto_original, p.moneda, p.tasa_cambio, p.monto_cop, p.metodo_pago]
          );
        }
        const metodoFinal = pagos.length > 1 ? 'Mixto' : pagos[0].metodo_pago;
        await tx.execute('UPDATE ordenes_compra SET metodo_pago = $1, moneda = $2, tasa_cambio = $3, pagos = $4 WHERE id = $5',
          [metodoFinal, pagos.length > 1 ? 'COP' : pagos[0].moneda, pagos.length > 1 ? 1 : pagos[0].tasa_cambio, JSON.stringify(pagos), id]);
      }

      // Marcar la orden como recibida y actualizar el total real.
      await tx.execute('UPDATE ordenes_compra SET recibida = $1, total_cop = $2, tasa_precios = $3 WHERE id = $4', [true, totalRecibidoCop, tasaPrecios, id]);
    });

    return res.json({ mensaje: 'Recepción guardada. Se sumó lo recibido al inventario y se descontó la plata.', cambios_costo: cambiosCosto });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error al recibir orden de compra:', error);
    return res.status(500).json({ error: 'Error al recibir la orden de compra.', detalle: error.message });
  }
}

// DELETE /api/inventario/ordenes-compra/:id — Elimina una orden de compra,
// revierte el stock que había sumado al inventario y devuelve la plata (gasto).
export async function borrarOrdenCompra(req, res) {
  const { id } = req.params;
  try {
    const orden = await db.query('SELECT * FROM ordenes_compra WHERE id = $1', [id]);
    if (orden.length === 0) return res.status(404).json({ error: 'Orden no encontrada.' });

    const o = orden[0];
    const afecta = o.afecta_inventario;
    const afectaInventario = afecta === true || afecta === 1 || afecta === '1' || afecta === 't' || afecta === 'true' || afecta === 'TRUE';

    const items = await db.query(
      'SELECT oci.insumo_id, oci.cantidad, oci.cantidad_recibida, oci.monto_cop, i.nombre FROM ordenes_compra_items oci JOIN insumos i ON oci.insumo_id = i.id WHERE oci.orden_id = $1',
      [id]
    );

    // Gastos asociados a esta orden (la plata que salió).
    let gastos = await db.query('SELECT id, metodo_pago, monto FROM gastos WHERE orden_compra_id = $1', [id]);

    // Fallback para órdenes antiguas (creadas antes de existir orden_compra_id):
    // busca los gastos de reposición de la misma sesión y método de pago cuyo
    // monto_cop coincida con el de cada item de la orden.
    if (gastos.length === 0 && o.sesion_caja_id) {
      const candidatos = await db.query(
        "SELECT id, metodo_pago, monto, monto_cop FROM gastos WHERE sesion_caja_id = $1 AND categoria = 'REPOSICION' AND metodo_pago = $2",
        [o.sesion_caja_id, o.metodo_pago]
      );
      const usados = new Set();
      gastos = [];
      for (const it of items) {
        const objetivo = Math.round((parseFloat(it.monto_cop) || 0) * 100) / 100;
        const g = candidatos.find(c => !usados.has(c.id) && (Math.round((parseFloat(c.monto_cop) || 0) * 100) / 100) === objetivo);
        if (g) {
          usados.add(g.id);
          gastos.push(g);
        }
      }
    }

    await db.transaction(async (tx) => {
      // 1. Revertir el stock que se haya sumado (por recepción o por órdenes antiguas).
      for (const it of items) {
        const recibida = it.cantidad_recibida;
        const aRevertir = (recibida !== null && recibida !== undefined && parseFloat(recibida) > 0)
          ? parseFloat(recibida)
          : (afectaInventario ? parseFloat(it.cantidad) : 0);
        if (!aRevertir || aRevertir <= 0) continue;

        const ins = await tx.query('SELECT stock_actual FROM insumos WHERE id = $1', [it.insumo_id]);
        if (ins.length === 0) continue;
        const actual = parseFloat(ins[0].stock_actual) || 0;
        const nuevo = Math.max(0, actual - aRevertir);
        await tx.execute('UPDATE insumos SET stock_actual = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [nuevo, it.insumo_id]);
      }

      // 2. Devolver la plata: restaurar el saldo de tesorería y eliminar el gasto.
      for (const g of gastos) {
        const monto = parseFloat(g.monto) || 0;
        if (g.metodo_pago && monto > 0) {
          await tx.execute('UPDATE cuentas_bancarias SET saldo = saldo + $1 WHERE nombre = $2', [monto, g.metodo_pago]);
        }
        await tx.execute('DELETE FROM gastos WHERE id = $1', [g.id]);
      }

      // 3. Eliminar la orden y sus items.
      await tx.execute('DELETE FROM ordenes_compra_items WHERE orden_id = $1', [id]);
      await tx.execute('DELETE FROM ordenes_compra WHERE id = $1', [id]);
    });

    return res.json({ mensaje: 'Orden de compra eliminada. Se revirtió el stock y se devolvió la plata.' });
  } catch (error) {
    console.error('Error al eliminar orden de compra:', error);
    return res.status(500).json({ error: 'Error al eliminar la orden de compra.', detalle: error.message });
  }
}

// ============================================
// PRODUCTOS (Catálogo)
// ============================================

// GET /api/productos — Listar catálogo de productos activos
export async function getProductos(req, res) {
  try {
    const productos = await db.query(`
      SELECT p.id, p.nombre, p.categoria, p.costo_produccion, p.precio_venta, p.activo, p.es_batido, p.es_combinado, p.receta_base_id,
        COALESCE(
          (SELECT MIN(FLOOR(i.stock_actual / req.cantidad))
           FROM (
             SELECT insumo_id, SUM(cantidad) as cantidad
             FROM (
               SELECT insumo_id, cantidad FROM recetas WHERE producto_id = p.id
               UNION
               SELECT rbi.insumo_id, rbi.cantidad FROM recetas_base_insumos rbi WHERE rbi.receta_base_id = p.receta_base_id
             ) combined
             GROUP BY insumo_id
           ) req
           JOIN insumos i ON req.insumo_id = i.id
           WHERE COALESCE(i.sin_inventario, 0) = 0), 0
        ) as stock_disponible
      FROM productos p
      WHERE p.activo = TRUE
      ORDER BY p.categoria ASC, p.nombre ASC
    `);

    // Obtener categorías únicas
    const categorias = [...new Set(productos.map(p => p.categoria))];
    // Categorías editables con su ícono y orden (también las que aún no tienen productos)
    let categorias_info = [];
    try { categorias_info = (await listarCategoriasConConteo()).map(({ id, nombre, icono, orden }) => ({ id, nombre, icono, orden })); } catch (e) { /* tabla aún no creada */ }

    // Productos que dejan escoger leche al venderlos (su receta lleva la leche base)
    try {
      const leches = await obtenerOpcionesLeche();
      if (leches.length > 1) {
        const conLeche = new Set((await db.query('SELECT DISTINCT producto_id FROM recetas WHERE insumo_id = $1', [leches[0].insumo_id])).map(r => Number(r.producto_id)));
        for (const p of productos) if (conLeche.has(Number(p.id)) && !p.es_batido) p.usa_leche = true;
      }
    } catch (e) { /* sin leches configuradas */ }

    // Batido normal: cuánto sube si lleva 2 frutas distintas
    if (productos.some(cobraRecargoCombinado)) {
      const recargo = await obtenerRecargoCombinado();
      const recargoDoble = await obtenerRecargoDoble();
      for (const p of productos) if (cobraRecargoCombinado(p)) { p.recargo_combinado = recargo; p.recargo_doble = recargoDoble; }
    }

    return res.json({ productos, categorias, categorias_info });
  } catch (error) {
    console.error('Error al listar productos:', error);
    return res.status(500).json({ error: 'Error al consultar catálogo.' });
  }
}

// POST /api/productos — Crear un nuevo producto
export async function createProducto(req, res) {
  const { nombre, categoria, costo_produccion, precio_venta, receta, es_batido, es_combinado, receta_base_id } = req.body;

  if (!nombre || !precio_venta) {
    return res.status(400).json({ error: 'El nombre y el precio de venta son obligatorios.' });
  }

  try {
    const isPg = !!(process.env.DATABASE_URL || process.env.PGHOST);
    const categoriaFinal = await asegurarCategoria(categoria || 'General');

    const result = await db.transaction(async (tx) => {
      const insertSql = isPg
        ? 'INSERT INTO productos (nombre, categoria, costo_produccion, precio_venta, es_batido, es_combinado, receta_base_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id'
        : 'INSERT INTO productos (nombre, categoria, costo_produccion, precio_venta, es_batido, es_combinado, receta_base_id) VALUES ($1, $2, $3, $4, $5, $6, $7)';

      const res = await tx.execute(insertSql, [
        nombre,
        categoriaFinal,
        parseFloat(costo_produccion) || 0,
        parseFloat(precio_venta),
        !!es_batido,
        !!es_combinado,
        receta_base_id || null
      ]);
      const prodId = res[0].id;

      // Insertar recetas si se proporcionaron (deduplicar por insumo_id)
      if (receta && Array.isArray(receta)) {
        const dedup = {};
        for (const item of receta) {
          const key = item.insumo_id;
          if (dedup[key]) {
            dedup[key].cantidad += parseFloat(item.cantidad);
          } else {
            dedup[key] = { insumo_id: item.insumo_id, cantidad: parseFloat(item.cantidad) };
          }
        }
        for (const item of Object.values(dedup)) {
          await tx.execute(
            'INSERT INTO recetas (producto_id, insumo_id, cantidad) VALUES ($1, $2, $3)',
            [prodId, item.insumo_id, item.cantidad]
          );
        }
      }

      // Recalcular costos de productos que usan esta receta base, dentro de la transacción
      if (receta_base_id) await recalcularCostosPorBase(tx, receta_base_id);

      return prodId;
    });

    const producto = await db.query('SELECT * FROM productos WHERE id = $1', [result]);
    return res.status(201).json({ mensaje: 'Producto creado.', producto: producto[0] });
  } catch (error) {
    console.error('Error al crear producto:', error);
    return res.status(500).json({ error: 'Error al crear el producto.', detalle: error.message });
  }
}

// PUT /api/productos/:id — Actualizar un producto
export async function updateProducto(req, res) {
  const { id } = req.params;
  const { nombre, categoria, costo_produccion, precio_venta, activo, receta, es_batido, es_combinado, receta_base_id } = req.body;

  try {
    const existing = await db.query('SELECT id FROM productos WHERE id = $1', [id]);
    if (existing.length === 0) {
      return res.status(404).json({ error: 'Producto no encontrado.' });
    }

    const categoriaFinal = await asegurarCategoria(categoria || 'General');
    await db.transaction(async (tx) => {
      const activoVal = activo !== undefined ? !!activo : true;
      const esBatidoVal = !!es_batido;
      await tx.execute(`
        UPDATE productos 
        SET nombre = $1, categoria = $2, costo_produccion = $3, precio_venta = $4, activo = $5, es_batido = $6, es_combinado = $7, receta_base_id = $8, updated_at = CURRENT_TIMESTAMP
        WHERE id = $9
      `, [
        nombre,
        categoriaFinal,
        parseFloat(costo_produccion) || 0,
        parseFloat(precio_venta) || 0,
        activoVal,
        esBatidoVal,
        !!es_combinado,
        receta_base_id || null,
        id
      ]);

      // Si se envía una receta, borrar la anterior y guardar la nueva (deduplicar por insumo_id)
      if (receta && Array.isArray(receta)) {
        console.log('RECETA: Borrando receta anterior del producto', id);
        await tx.execute('DELETE FROM recetas WHERE producto_id = $1', [id]);
        const dedup = {};
        for (const item of receta) {
          const key = item.insumo_id;
          if (dedup[key]) {
            dedup[key].cantidad += parseFloat(item.cantidad);
          } else {
            dedup[key] = { insumo_id: item.insumo_id, cantidad: parseFloat(item.cantidad) };
          }
        }
        const dedupItems = Object.values(dedup);
        console.log('RECETA: Insertando', dedupItems.length, 'ingredientes deduplicados:', JSON.stringify(dedupItems));
        for (const item of dedupItems) {
          const insertResult = await tx.execute(
            'INSERT INTO recetas (producto_id, insumo_id, cantidad) VALUES ($1, $2, $3)',
            [id, item.insumo_id, item.cantidad]
          );
          console.log('RECETA INSERT result:', insertResult);
        }
      } else {
        console.log('RECETA: No se envió receta o no es array. receta=', receta);
      }

      // Recalcular costos dentro de la transacción
      if (receta_base_id) await recalcularCostosPorBase(tx, receta_base_id);
    });

    // Verificar que la receta se guardó
    const recetaGuardada = await db.query('SELECT * FROM recetas WHERE producto_id = $1', [id]);
    console.log('RECETA VERIFICACION: recetas guardadas para producto', id, ':', JSON.stringify(recetaGuardada));

    const updated = await db.query('SELECT * FROM productos WHERE id = $1', [id]);
    console.log('Producto after update:', updated[0]);
    return res.json({ mensaje: 'Producto y receta actualizados.', producto: updated[0] });
  } catch (error) {
    console.error('Error al actualizar producto:', error);
    return res.status(500).json({ error: 'Error al actualizar el producto.', detalle: error.message });
  }
}

// GET /api/productos/:id/receta — Obtener receta de un producto
export async function getProductoReceta(req, res) {
  const { id } = req.params;
  try {
    // Se separan en dos consultas con $1 usado UNA sola vez cada una,
    // para que funcione tanto en PostgreSQL como en SQLite (donde $1 se
    // convierte en "?" posicional y no se puede repetir sin repetir params).
    const [propias, base] = await Promise.all([
      db.query(`
        SELECT r.insumo_id, r.cantidad, i.nombre, i.unidad_medida, i.costo_unitario, 0 AS is_base
        FROM recetas r
        JOIN insumos i ON r.insumo_id = i.id
        WHERE r.producto_id = $1
      `, [id]),
      db.query(`
        SELECT rbi.insumo_id, rbi.cantidad, i.nombre, i.unidad_medida, i.costo_unitario, 1 AS is_base
        FROM productos p
        JOIN recetas_base_insumos rbi ON p.receta_base_id = rbi.receta_base_id
        JOIN insumos i ON rbi.insumo_id = i.id
        WHERE p.id = $1
      `, [id])
    ]);

    const receta = [
      ...propias.map(r => ({ ...r, is_base: 0 })),
      ...base.map(r => ({ ...r, is_base: 1 }))
    ];

    return res.json(receta);
  } catch (error) {
    console.error('Error al obtener receta:', error);
    return res.status(500).json({ error: 'Error al consultar receta.' });
  }
}

export async function deleteProducto(req, res) {
  try {
    const { id } = req.params;
    const existing = await db.query('SELECT id FROM productos WHERE id = $1', [id]);
    if (existing.length === 0) return res.status(404).json({ error: 'Producto no encontrado' });
    await db.execute('UPDATE productos SET activo = FALSE WHERE id = $1', [id]);
    return res.json({ mensaje: 'Producto eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar producto:', error);
    return res.status(500).json({ error: 'Error interno del servidor.' });
  }
}

export async function deleteInsumo(req, res) {
  try {
    const { id } = req.params;
    const existing = await db.query('SELECT id FROM insumos WHERE id = $1', [id]);
    if (existing.length === 0) return res.status(404).json({ error: 'Insumo no encontrado' });
    await db.execute('DELETE FROM insumos WHERE id = $1', [id]);
    return res.json({ mensaje: 'Insumo eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar insumo:', error);
    return res.status(500).json({ error: 'No se pudo eliminar el insumo. Verifica que no esté en uso.' });
  }
}

// ============================================
// RECETAS BASE (Plantillas)
// ============================================

export async function getRecetasBase(req, res) {
  try {
    const recetasBase = await db.query('SELECT * FROM recetas_base ORDER BY nombre ASC');
    for (const rb of recetasBase) {
      rb.insumos = await db.query(`
        SELECT rbi.insumo_id, rbi.cantidad, i.nombre, i.unidad_medida, i.costo_unitario
        FROM recetas_base_insumos rbi
        JOIN insumos i ON rbi.insumo_id = i.id
        WHERE rbi.receta_base_id = $1
      `, [rb.id]);
      const manual = parseFloat(rb.costo_total);
      if (isNaN(manual) || manual < 0) {
        rb.costo_total = rb.insumos.reduce((s, ing) => s + (parseFloat(ing.cantidad) || 0) * (parseFloat(ing.costo_unitario) || 0), 0);
      }
    }
    return res.json(recetasBase);
  } catch (error) {
    return res.status(500).json({ error: 'Error al consultar recetas base.' });
  }
}

export async function createRecetaBase(req, res) {
  const { nombre, insumos, costo_total } = req.body;
  if (!nombre) return res.status(400).json({ error: 'El nombre es obligatorio.' });
  try {
    const costoTotal = normalizeCostoTotal(costo_total, insumos);
    const result = await db.transaction(async (tx) => {
      const isPg = !!(process.env.DATABASE_URL || process.env.PGHOST);
      const sql = isPg ? 'INSERT INTO recetas_base (nombre, costo_total) VALUES ($1, $2) RETURNING id' : 'INSERT INTO recetas_base (nombre, costo_total) VALUES ($1, $2)';
      const res = await tx.execute(sql, [nombre, costoTotal]);
      const rbId = res[0].id;
      if (insumos && Array.isArray(insumos)) {
        for (const item of insumos) {
          await tx.execute('INSERT INTO recetas_base_insumos (receta_base_id, insumo_id, cantidad) VALUES ($1, $2, $3)', [rbId, item.insumo_id, parseFloat(item.cantidad) || 0]);
        }
      }
      return rbId;
    });
    return res.status(201).json({ mensaje: 'Receta base creada.', id: result });
  } catch (error) {
    console.error('Error al crear receta base:', error);
    return res.status(500).json({ error: 'Error al crear receta base.' });
  }
}

export async function updateRecetaBase(req, res) {
  const { id } = req.params;
  const { nombre, insumos, costo_total } = req.body;
  try {
    const costoTotal = normalizeCostoTotal(costo_total, insumos);
    await db.transaction(async (tx) => {
      await tx.execute('UPDATE recetas_base SET nombre = $1, costo_total = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3', [nombre, costoTotal, id]);
      if (insumos && Array.isArray(insumos)) {
        await tx.execute('DELETE FROM recetas_base_insumos WHERE receta_base_id = $1', [id]);
        for (const item of insumos) {
          await tx.execute('INSERT INTO recetas_base_insumos (receta_base_id, insumo_id, cantidad) VALUES ($1, $2, $3)', [id, item.insumo_id, parseFloat(item.cantidad) || 0]);
        }
      }
      // Recalcular el costo de producción de todos los productos que usan esta plantilla
      await recalcularCostosPorBase(tx, id);
      return id;
    });
    return res.json({ mensaje: 'Receta base actualizada. Costos de productos vinculados recalculados.' });
  } catch (error) {
    console.error('Error al actualizar receta base:', error);
    return res.status(500).json({ error: 'Error al actualizar receta base.' });
  }
}

/**
 * Determina el costo TOTAL editable de una receta base.
 * Usa el costo_total enviado, o si no viene, lo calcula desde los insumos.
 */
function normalizeCostoTotal(costo_total, insumos) {
  const manual = parseFloat(costo_total);
  if (!isNaN(manual) && manual >= 0) return manual;
  return (insumos || []).reduce((s, it) => s + (parseFloat(it.cantidad) || 0) * (parseFloat(it.costo) || 0), 0);
}

/**
 * Recalcula y guarda el costo de producción de todos los productos
 * que usan una receta base. El costo del producto = el COSTO TOTAL editable
 * de la receta base (la receta propia del producto NO se suma aquí).
 */
async function recalcularCostosPorBase(tx, recetaBaseId) {
  const base = await tx.query('SELECT costo_total FROM recetas_base WHERE id = $1', [recetaBaseId]);
  let costoBase = parseFloat(base[0]?.costo_total);
  if (isNaN(costoBase) || costoBase < 0) {
    const sum = await tx.query(`
      SELECT COALESCE(SUM(rbi.cantidad * i.costo_unitario), 0) as total
      FROM recetas_base_insumos rbi JOIN insumos i ON rbi.insumo_id = i.id
      WHERE rbi.receta_base_id = $1
    `, [recetaBaseId]);
    costoBase = parseFloat(sum[0]?.total) || 0;
  }
  const productos = await tx.query('SELECT id FROM productos WHERE receta_base_id = $1', [recetaBaseId]);
  for (const prod of productos) {
    await tx.execute(
      'UPDATE productos SET costo_produccion = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [costoBase, prod.id]
    );
  }
}

export async function deleteRecetaBase(req, res) {
  const { id } = req.params;
  try {
    await db.transaction(async (tx) => {
      // Desvincular productos que usan la plantilla (evita referencias huérfanas en SQLite)
      await tx.execute('UPDATE productos SET receta_base_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE receta_base_id = $1', [id]);
      await tx.execute('DELETE FROM recetas_base WHERE id = $1', [id]);
    });
    return res.json({ mensaje: 'Receta base eliminada.' });
  } catch (error) {
    console.error('Error al eliminar receta base:', error);
    return res.status(500).json({ error: 'Error al eliminar receta base.' });
  }
}

/**
 * Marca/desmarca una receta base para que aparezca en las opciones del batido.
 */
export async function toggleRecetaBaseBatido(req, res) {
  const { id } = req.params;
  const { activa_batido } = req.body;
  try {
    await db.execute('UPDATE recetas_base SET activa_batido = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [!!activa_batido, id]);
    return res.json({ mensaje: 'Receta base actualizada.', activa_batido: !!activa_batido });
  } catch (error) {
    console.error('Error al actualizar receta base:', error);
    return res.status(500).json({ error: 'Error al actualizar receta base.' });
  }
}
