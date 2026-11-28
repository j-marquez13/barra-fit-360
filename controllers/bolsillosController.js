import * as db from '../db.js';
import { isPostgres, dateExpr, localDate, fechaPasadaValida, marcaLocal } from '../db.js';
import { obtenerTasas } from '../tasas.js';
import { SQL_MOVIMIENTOS, concepto } from './treasuryController.js';
import { pendientesTodos } from '../deudas.js';

/**
 * BOLSILLOS DE LA TESORERÍA: Reposición y Ganancia (reemplaza los Excel "FLUJO DE INGRESOS
 * REPOSICIÓN" y "FLUJO DE INGRESOS GANANCIA").
 *
 * El dinero de cada cuenta (Efectivo COP, Bancolombia, Binance, Pago Móvil...) se reparte en dos
 * bolsillos. No hay que anotar nada a mano; se arma solo desde lo que ya registra el sistema.
 *
 * Reglas (las del negocio):
 *  - Cada día, Reposición recibe el COSTO de lo vendido ese día. Lo toma de la plata de las ventas
 *    del día en orden: primero EFECTIVO, después las cuentas virtuales (orden configurable).
 *  - Las ventas a crédito (por cobrar) van a Ganancia. Solo si la plata del día no alcanza para el
 *    costo, Reposición completa con crédito ("Reposición por cobrar").
 *  - Los abonos de clientes primero devuelven lo que Reposición tenga por cobrar; el resto, Ganancia.
 *  - Gastos y compras: compras de inventario salen de Reposición, lo demás de Ganancia (o el
 *    bolsillo que se eligió al registrarlo).
 *  - Transferencias (p. ej. Pago Móvil -> Binance) y cuadres: en la proporción que tenga la cuenta
 *    de origen en ese momento (o el bolsillo elegido). Aportes y retiros del dueño: Ganancia.
 *  - Pasos entre bolsillos (movimientos_bolsillo): "cambio a ganancia" / "para reposición".
 * Arranca en una fecha con lo que había en Reposición en cada cuenta (y por cobrar); Ganancia
 * empieza con el resto del saldo de cada cuenta. Así los dos bolsillos siempre suman el saldo real.
 */

export const BOLSILLOS = ['reposicion', 'ganancia'];
const CLAVE_CONFIG = 'bolsillos';
// Orden en que Reposición toma la plata del día: primero efectivo, después las virtuales
export const ORDEN_REPOSICION = ['Efectivo COP', 'Efectivo USD', 'Pago Móvil', 'Bancolombia', 'Binance', 'Zelle'];
const num = (v) => parseFloat(v) || 0;
const esFecha = (f) => /^\d{4}-\d{2}-\d{2}$/.test(f || '');
const limitar = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const textoFecha = (v) => (v instanceof Date ? v.toISOString() : String(v ?? ''));

// Fecha y hora de Venezuela para mostrar (PostgreSQL guarda hora local; SQLite, UTC)
function fechaTexto(v) {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(isPostgres() || /[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z');
  if (isNaN(d)) return String(v);
  return d.toLocaleString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

function tasaACop(moneda, t) {
  const m = String(moneda || '').toUpperCase();
  if (m === 'COP') return 1;
  if (m === 'USD' || m === 'USDT') return t ? num(t.usd ?? t.USD) : 0;
  if (m === 'VES') return t ? num(t.ves ?? t.VES) : 0;
  return 0;
}

// ---------- Configuración ----------
export async function leerConfigBolsillos() {
  const r = (await db.query('SELECT valor FROM configuracion WHERE clave = $1', [CLAVE_CONFIG]))[0];
  if (!r) return null;
  try { return JSON.parse(r.valor); } catch (e) { return null; }
}

async function guardarConfigBolsillos(cfg) {
  await db.execute(
    `INSERT INTO configuracion (clave, valor) VALUES ($1, $2)
     ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`,
    [CLAVE_CONFIG, JSON.stringify(cfg)]
  );
}

// Orden final: el configurado, y después las cuentas que no estén en él
function ordenCuentas(cfgOrden, nombres) {
  const base = (Array.isArray(cfgOrden) && cfgOrden.length ? cfgOrden : ORDEN_REPOSICION).filter(n => nombres.includes(n));
  return [...base, ...nombres.filter(n => !base.includes(n))];
}

/**
 * Reparto de un día: Reposición toma `costo` (en COP) de la plata de las ventas del día en el
 * orden dado; si no alcanza, completa con el crédito del día.
 * pagos: [{ cuenta, cop }] (incluye 'Crédito'). Devuelve { r: { cuenta: fracción }, creditoRep, creditoTotal, faltante }
 */
export function repartirDia(costo, pagos, orden) {
  let falta = Math.max(0, costo);
  const r = {};
  const dinero = pagos.filter(p => p.cuenta !== 'Crédito' && p.cop > 0)
    .sort((a, b) => {
      const ia = orden.indexOf(a.cuenta), ib = orden.indexOf(b.cuenta);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    });
  for (const p of dinero) {
    const toma = Math.min(falta, p.cop);
    r[p.cuenta] = toma / p.cop;
    falta -= toma;
  }
  const creditoTotal = pagos.filter(p => p.cuenta === 'Crédito').reduce((s, p) => s + p.cop, 0);
  const creditoRep = Math.min(falta, creditoTotal);
  return { r, creditoRep, creditoTotal, faltante: falta - creditoRep };
}

// Tasa de cada día (la última fijada ese día o, si no hubo, la anterior)
async function tasasPorDia() {
  const filas = await db.query('SELECT fecha, usd, ves FROM tasas_cambio ORDER BY fecha ASC, id ASC');
  return (dia) => {
    let t = null;
    for (const f of filas) { if (String(f.fecha) <= dia) t = f; else break; }
    return t;
  };
}

const SQL_COSTO_VENTA = `COALESCE((SELECT SUM(dv.cantidad * COALESCE(dv.costo_unitario, p.costo_produccion))
  FROM detalle_ventas dv JOIN productos p ON p.id = dv.producto_id WHERE dv.venta_id = v.id), 0)`;

// ---------- Cálculo principal ----------
export async function calcularBolsillos({ desde, hasta } = {}) {
  const cfg = await leerConfigBolsillos();
  if (!cfg || !esFecha(cfg.fecha_inicio)) return { configurado: false };
  const inicio = cfg.fecha_inicio;
  hasta = esFecha(hasta) ? hasta : localDate();
  desde = esFecha(desde) ? desde : hasta.slice(0, 8) + '01';
  if (desde < inicio) desde = inicio;
  if (hasta < desde) hasta = desde;

  const cuentas = (await db.query('SELECT nombre, moneda, saldo FROM cuentas_bancarias ORDER BY nombre')).map(c => ({ nombre: c.nombre, moneda: c.moneda, saldo: num(c.saldo) }));
  const nombres = cuentas.map(c => c.nombre);
  const monedaDe = Object.fromEntries(cuentas.map(c => [c.nombre, c.moneda]));
  const orden = ordenCuentas(cfg.orden_reposicion, nombres);
  const dia = (col) => `CAST(${dateExpr(col)} AS TEXT)`;

  // Todos los movimientos de las cuentas desde el arranque (los mismos de la Tesorería)
  const movs = await db.query(`SELECT mov.*, ${dia('fecha')} AS dia FROM (${SQL_MOVIMIENTOS}) mov
    WHERE ${dateExpr('fecha')} >= $1 AND cuenta IN (SELECT nombre FROM cuentas_bancarias)`, [inicio]);
  const pasos = await db.query(`SELECT id, cuenta, desde, hacia, monto, motivo, usuario_nombre, fecha, ${dia('fecha')} AS dia
    FROM movimientos_bolsillo WHERE ${dateExpr('fecha')} >= $1 AND cuenta IN (SELECT nombre FROM cuentas_bancarias)`, [inicio]);

  // Saldo de cada cuenta al empezar el día de arranque = saldo de hoy - lo que se movió desde entonces
  const movidoDesdeInicio = {};
  for (const m of movs) movidoDesdeInicio[m.cuenta] = (movidoDesdeInicio[m.cuenta] || 0) + num(m.monto);
  const bal = {};
  for (const c of cuentas) {
    const saldoArranque = c.saldo - (movidoDesdeInicio[c.nombre] || 0);
    const rep = num(cfg.reposicion_inicial?.[c.nombre]);
    bal[c.nombre] = { rep, gan: saldoArranque - rep };
  }

  // Ventas reales de cada día (desde el arranque): costo y plata cobrada por cuenta
  const ventasDia = await db.query(`
    SELECT ${dia('v.fecha')} AS dia, COUNT(*) AS n, COALESCE(SUM(v.total), 0) AS venta, COALESCE(SUM(${SQL_COSTO_VENTA}), 0) AS costo
    FROM ventas v WHERE v.tipo_transaccion = 'Venta' AND ${dateExpr('v.fecha')} >= $1 AND ${dateExpr('v.fecha')} <= $2
    GROUP BY ${dia('v.fecha')}`, [inicio, hasta]);
  const pagosDia = await db.query(`
    SELECT ${dia('pv.fecha')} AS dia, pv.metodo_pago AS cuenta, SUM(pv.monto_base) AS cop
    FROM pagos_ventas pv JOIN ventas v ON v.id = pv.venta_id
    WHERE v.tipo_transaccion = 'Venta' AND ${dateExpr('pv.fecha')} >= $1 AND ${dateExpr('pv.fecha')} <= $2
    GROUP BY ${dia('pv.fecha')}, pv.metodo_pago`, [inicio, hasta]);
  const repartos = {}; // dia -> resultado de repartirDia
  const diasConVentas = new Set([...ventasDia.map(v => String(v.dia)), ...pagosDia.map(p => String(p.dia))]);
  for (const d of diasConVentas) {
    const costo = num(ventasDia.find(v => String(v.dia) === d)?.costo);
    // Solo la plata que entró a una cuenta de la tesorería (y el crédito)
    const pagos = pagosDia.filter(p => String(p.dia) === d && (p.cuenta === 'Crédito' || nombres.includes(p.cuenta)))
      .map(p => ({ cuenta: p.cuenta, cop: num(p.cop) }));
    repartos[d] = repartirDia(costo, pagos, orden);
  }

  // Tipo de cada venta con movimientos (las anuladas no entran a ningún bolsillo: venta y anulación se cancelan)
  const tipoVenta = new Map();
  const idsVentas = [...new Set(movs.filter(m => m.tipo === 'venta' || m.tipo === 'anulacion').map(m => Number(m.ref)))];
  for (let i = 0; i < idsVentas.length; i += 300) {
    const parte = idsVentas.slice(i, i + 300);
    for (const v of await db.query(`SELECT id, tipo_transaccion FROM ventas WHERE id IN (${parte.map((_, j) => '$' + (j + 1)).join(', ')})`, parte)) {
      tipoVenta.set(Number(v.id), v.tipo_transaccion);
    }
  }
  // Total en COP de cada abono (para repartirlo entero de una vez)
  const totalAbono = new Map((await db.query(`SELECT abono_id, SUM(monto_base) AS cop FROM pagos_abonos
    WHERE ${dateExpr('fecha')} >= $1 GROUP BY abono_id`, [inicio])).map(a => [Number(a.abono_id), num(a.cop)]));
  const gastos = new Map((await db.query(`SELECT id, categoria, bolsillo FROM gastos WHERE ${dateExpr('fecha')} >= $1`, [inicio])).map(g => [Number(g.id), g]));
  const transf = new Map((await db.query(`SELECT id, bolsillo FROM movimientos_tesoreria WHERE ${dateExpr('fecha')} >= $1`, [inicio])).map(t => [Number(t.id), t.bolsillo]));
  const ajustes = new Map((await db.query(`SELECT id, bolsillo FROM ajustes_tesoreria WHERE ${dateExpr('fecha')} >= $1`, [inicio])).map(a => [Number(a.id), a.bolsillo]));

  const proporcion = (b) => { const t = (b?.rep || 0) + (b?.gan || 0); return t > 0.0001 ? limitar((b.rep || 0) / t) : 0; };
  // El crédito que toma Reposición se suma al final de cada día
  const creditoEventos = Object.entries(repartos).filter(([, r]) => r.creditoRep > 0.0001)
    .map(([d, r]) => ({ tipo: 'credito_rep', dia: d, monto: r.creditoRep, orden: 1 }));
  const eventos = [
    ...movs,
    ...pasos.map(p => ({ tipo: 'bolsillo', cuenta: p.cuenta, fecha: p.fecha, dia: p.dia, monto: num(p.monto), ref: p.id, desde: p.desde, detalle: p.motivo, otra: p.usuario_nombre })),
    ...creditoEventos
  ].filter(e => String(e.dia) <= hasta)
    .sort((a, b) => (String(a.dia) < String(b.dia) ? -1 : String(a.dia) > String(b.dia) ? 1
      : ((a.orden || 0) - (b.orden || 0)) || textoFecha(a.fecha).localeCompare(textoFecha(b.fecha)) || (Number(a.ref || 0) - Number(b.ref || 0))));

  const copia = (o) => JSON.parse(JSON.stringify(o));
  let repPorCobrar = num(cfg.reposicion_por_cobrar_inicial);
  let saldoInicioPeriodo = null, porCobrarInicioPeriodo = null;
  const entradas = {}; // dia -> cuenta -> { rep, gan }
  const abonosDia = {}; // dia -> { rep, gan } en COP
  const otros = [];    // salidas, transferencias, pasos y cuadres del período
  const rTransf = new Map();
  const rAbono = new Map();

  for (const e of eventos) {
    const d = String(e.dia);
    if (!saldoInicioPeriodo && d >= desde) { saldoInicioPeriodo = copia(bal); porCobrarInicioPeriodo = repPorCobrar; }
    if (e.tipo === 'credito_rep') { repPorCobrar += e.monto; continue; }
    if (!bal[e.cuenta]) bal[e.cuenta] = { rep: 0, gan: 0 };
    const monto = num(e.monto);
    let rep, gan;
    switch (e.tipo) {
      case 'venta': case 'anulacion': {
        const tipo = tipoVenta.get(Number(e.ref));
        rep = (e.tipo === 'venta' && tipo === 'Venta') ? monto * (repartos[d]?.r[e.cuenta] || 0) : 0;
        break;
      }
      case 'abono': {
        let r = rAbono.get(Number(e.ref));
        if (r === undefined) {
          const total = totalAbono.get(Number(e.ref)) || 0;
          const toma = Math.min(Math.max(0, repPorCobrar), total);
          r = total > 0 ? toma / total : 0;
          repPorCobrar -= toma;
          rAbono.set(Number(e.ref), r);
          if (d >= desde) {
            const a = (abonosDia[d] = abonosDia[d] || { rep: 0, gan: 0 });
            a.rep += toma; a.gan += total - toma;
          }
        }
        rep = monto * r; break;
      }
      case 'compra': case 'gasto': {
        const g = gastos.get(Number(e.ref));
        const b = (g && g.bolsillo) || (e.tipo === 'compra' ? 'reposicion' : 'ganancia');
        rep = b === 'reposicion' ? monto : 0; break;
      }
      case 'transferencia_sale': case 'transferencia_entra': {
        let r = rTransf.get(Number(e.ref));
        if (r === undefined) {
          const b = transf.get(Number(e.ref));
          r = b ? (b === 'reposicion' ? 1 : 0) : proporcion(bal[e.tipo === 'transferencia_sale' ? e.cuenta : e.otra]);
          rTransf.set(Number(e.ref), r);
        }
        rep = monto * r; break;
      }
      case 'ajuste': case 'aporte': case 'retiro': {
        const b = ajustes.get(Number(e.ref));
        const r = b ? (b === 'reposicion' ? 1 : 0) : (e.tipo === 'ajuste' ? proporcion(bal[e.cuenta]) : 0);
        rep = monto * r; break;
      }
      case 'bolsillo':
        rep = e.desde === 'reposicion' ? -monto : monto;
        gan = -rep; break;
      default: rep = 0;
    }
    if (gan === undefined) gan = monto - rep;
    bal[e.cuenta].rep += rep;
    bal[e.cuenta].gan += gan;

    if (d < desde) continue;
    if (e.tipo === 'venta' || e.tipo === 'anulacion' || e.tipo === 'abono') {
      const porCuenta = (entradas[d] = entradas[d] || {});
      const x = (porCuenta[e.cuenta] = porCuenta[e.cuenta] || { rep: 0, gan: 0, ventas: 0, abonos: 0 });
      x.rep += rep; x.gan += gan;
      if (e.tipo === 'abono') x.abonos += monto; else x.ventas += monto;
    } else {
      otros.push({
        fecha: fechaTexto(e.fecha), dia: d, tipo: e.tipo, cuenta: e.cuenta, moneda: monedaDe[e.cuenta] || 'COP',
        concepto: e.tipo === 'bolsillo'
          ? `Paso de ${e.desde === 'reposicion' ? 'Reposición a Ganancia' : 'Ganancia a Reposición'}: ${e.detalle || ''}${e.otra ? ' (' + e.otra + ')' : ''}`
          : concepto(e),
        rep, gan
      });
    }
  }
  if (!saldoInicioPeriodo) { saldoInicioPeriodo = copia(bal); porCobrarInicioPeriodo = repPorCobrar; }

  // Cada día del período: venta, costo (lo que le toca a Reposición), ganancia, crédito y abonos
  const dias = [];
  for (let d = new Date(desde + 'T12:00:00Z'); d.toISOString().slice(0, 10) <= hasta; d.setUTCDate(d.getUTCDate() + 1)) dias.push(d.toISOString().slice(0, 10));
  const diario = dias.map(d => {
    const v = ventasDia.find(x => String(x.dia) === d);
    const venta = num(v?.venta), costo = num(v?.costo);
    const rp = repartos[d] || { creditoRep: 0, creditoTotal: 0, faltante: 0 };
    return {
      dia: d, ventas: Number(v?.n || 0), venta, costo, ganancia: venta - costo,
      entradas: entradas[d] || {},
      credito: { rep: rp.creditoRep, gan: rp.creditoTotal - rp.creditoRep },
      abonos: abonosDia[d] || { rep: 0, gan: 0 },
      faltante_reposicion: rp.faltante
    };
  });

  // Semanas de 7 días desde el primer día del período
  const semanas = [];
  for (let i = 0; i < diario.length; i += 7) {
    const parte = diario.slice(i, i + 7);
    semanas.push({
      desde: parte[0].dia, hasta: parte[parte.length - 1].dia,
      venta: parte.reduce((s, x) => s + x.venta, 0), costo: parte.reduce((s, x) => s + x.costo, 0),
      ganancia: parte.reduce((s, x) => s + x.ganancia, 0)
    });
  }

  // Cambios de moneda del período (p. ej. Bs -> Binance): cuánto se ganó o perdió con la tasa del día
  const tasaDe = await tasasPorDia();
  const cambios = (await db.query(`SELECT id, cuenta_origen, cuenta_destino, monto_origen, monto_destino, motivo, fecha, ${dia('fecha')} AS dia
      FROM movimientos_tesoreria WHERE ${dateExpr('fecha')} >= $1 AND ${dateExpr('fecha')} <= $2 ORDER BY fecha`, [desde, hasta]))
    .filter(t => monedaDe[t.cuenta_origen] && monedaDe[t.cuenta_destino] && monedaDe[t.cuenta_origen] !== monedaDe[t.cuenta_destino])
    .map(t => {
      const tasa = tasaDe(String(t.dia));
      const origenCop = num(t.monto_origen) * tasaACop(monedaDe[t.cuenta_origen], tasa);
      const destinoCop = num(t.monto_destino) * tasaACop(monedaDe[t.cuenta_destino], tasa);
      return {
        fecha: fechaTexto(t.fecha), origen: t.cuenta_origen, destino: t.cuenta_destino,
        monto_origen: num(t.monto_origen), moneda_origen: monedaDe[t.cuenta_origen],
        monto_destino: num(t.monto_destino), moneda_destino: monedaDe[t.cuenta_destino],
        diferencia_cop: tasa ? destinoCop - origenCop : null, motivo: t.motivo
      };
    });

  // Por cobrar: lo que deben hoy los clientes; de eso, lo que es de Reposición (al final del período)
  const pendientes = await pendientesTodos();
  let porCobrarHoy = 0;
  for (const p of pendientes.values()) porCobrarHoy += p.pendientes.reduce((s, it) => s + it.falta, 0) + Math.max(0, p.anterior || 0);

  // Totales al final del período en pesos y dólares (con la tasa de hoy)
  const { hoy, ultima } = await obtenerTasas();
  const tasa = hoy || ultima || null;
  const totales = { rep_cop: 0, gan_cop: 0, incompleto: false };
  const saldos = cuentas.map(c => {
    const ini = saldoInicioPeriodo[c.nombre] || { rep: 0, gan: 0 };
    const fin = bal[c.nombre] || { rep: 0, gan: 0 };
    const f = tasaACop(c.moneda, tasa);
    if (f) { totales.rep_cop += fin.rep * f; totales.gan_cop += fin.gan * f; }
    else if (Math.abs(fin.rep) + Math.abs(fin.gan) > 0.005) totales.incompleto = true;
    return { cuenta: c.nombre, moneda: c.moneda, inicio: ini, fin, a_cop: f || null };
  });
  const usd = tasa ? num(tasa.USD) : 0;
  totales.rep_usd = usd ? totales.rep_cop / usd : null;
  totales.gan_usd = usd ? totales.gan_cop / usd : null;

  return {
    configurado: true,
    config: { fecha_inicio: inicio, orden_reposicion: orden, reposicion_inicial: cfg.reposicion_inicial || {}, reposicion_por_cobrar_inicial: num(cfg.reposicion_por_cobrar_inicial) },
    periodo: { desde, hasta },
    cuentas: cuentas.map(c => ({ nombre: c.nombre, moneda: c.moneda })),
    saldos, totales,
    por_cobrar: { reposicion_inicio: porCobrarInicioPeriodo, reposicion_fin: repPorCobrar, total_hoy: porCobrarHoy },
    diario, semanas, movimientos: otros, cambios,
    tasas: tasa ? { USD: num(tasa.USD), VES: num(tasa.VES), fecha: tasa.fecha } : null
  };
}

// GET /api/tesoreria/bolsillos?desde&hasta
export async function getBolsillos(req, res) {
  try {
    return res.json(await calcularBolsillos({ desde: req.query.desde, hasta: req.query.hasta }));
  } catch (err) {
    console.error('Error calculando los bolsillos:', err);
    return res.status(500).json({ error: 'Error interno al calcular los bolsillos.' });
  }
}

// GET /api/tesoreria/bolsillos/config?fecha=AAAA-MM-DD — configuración y, para armarla, el saldo
// de cada cuenta al empezar ese día.
export async function getConfigBolsillos(req, res) {
  try {
    const cfg = await leerConfigBolsillos();
    const fecha = esFecha(req.query.fecha) ? req.query.fecha : (cfg?.fecha_inicio || localDate());
    const cuentas = await db.query('SELECT nombre, moneda, saldo FROM cuentas_bancarias ORDER BY nombre');
    const movido = await db.query(`SELECT cuenta, COALESCE(SUM(monto), 0) AS s FROM (${SQL_MOVIMIENTOS}) mov
      WHERE ${dateExpr('fecha')} >= $1 GROUP BY cuenta`, [fecha]);
    return res.json({
      config: cfg,
      fecha,
      orden_reposicion: ordenCuentas(cfg?.orden_reposicion, cuentas.map(c => c.nombre)),
      cuentas: cuentas.map(c => ({ nombre: c.nombre, moneda: c.moneda, saldo_al_empezar: num(c.saldo) - num(movido.find(x => x.cuenta === c.nombre)?.s) }))
    });
  } catch (err) {
    console.error('Error leyendo la configuración de bolsillos:', err);
    return res.status(500).json({ error: 'Error interno.' });
  }
}

// POST /api/tesoreria/bolsillos/config (admin)
// { fecha_inicio, reposicion_inicial: { cuenta: monto }, reposicion_por_cobrar_inicial, orden_reposicion: [cuentas] }
export async function guardarConfigBolsillosHttp(req, res) {
  try {
    const b = req.body || {};
    if (!esFecha(b.fecha_inicio)) return res.status(400).json({ error: 'Elige la fecha de arranque.' });
    const nombres = (await db.query('SELECT nombre FROM cuentas_bancarias')).map(c => c.nombre);
    const rep = {};
    for (const [cuenta, v] of Object.entries(b.reposicion_inicial || {})) {
      if (!nombres.includes(cuenta)) continue;
      const n = parseFloat(v);
      if (Number.isFinite(n) && Math.abs(n) > 0.0001) rep[cuenta] = n;
    }
    const porCobrar = parseFloat(b.reposicion_por_cobrar_inicial);
    const orden = Array.isArray(b.orden_reposicion) ? b.orden_reposicion.filter(n => nombres.includes(n)) : null;
    const cfg = {
      fecha_inicio: b.fecha_inicio,
      reposicion_inicial: rep,
      reposicion_por_cobrar_inicial: Number.isFinite(porCobrar) && porCobrar > 0 ? porCobrar : 0,
      orden_reposicion: orden && orden.length ? orden : null,
      guardado_por: req.usuario?.nombre || null,
      guardado_en: new Date().toISOString()
    };
    await guardarConfigBolsillos(cfg);
    return res.json({ ok: true, config: cfg });
  } catch (err) {
    console.error('Error guardando la configuración de bolsillos:', err);
    return res.status(500).json({ error: 'Error interno.' });
  }
}

// POST /api/tesoreria/bolsillos/mover (admin) { cuenta, desde: 'reposicion'|'ganancia', monto, motivo }
// Pasa plata de un bolsillo al otro dentro de la misma cuenta (la cuenta no cambia).
export async function moverEntreBolsillos(req, res) {
  try {
    const { cuenta, desde } = req.body || {};
    const monto = parseFloat(req.body?.monto);
    const motivo = String(req.body?.motivo || '').trim();
    if (!BOLSILLOS.includes(desde)) return res.status(400).json({ error: 'Elige de qué bolsillo sale.' });
    if (!(monto > 0)) return res.status(400).json({ error: 'El monto debe ser mayor a 0.' });
    if (!motivo) return res.status(400).json({ error: 'Escribe el motivo.' });
    const c = (await db.query('SELECT nombre FROM cuentas_bancarias WHERE nombre = $1', [cuenta]))[0];
    if (!c) return res.status(400).json({ error: 'La cuenta no existe.' });
    if (req.body.fecha && !fechaPasadaValida(req.body.fecha)) return res.status(400).json({ error: 'La fecha no es válida (no puede ser futura).' });
    const fechaAnterior = req.body.fecha && req.body.fecha !== localDate() ? req.body.fecha : null;
    const hacia = desde === 'reposicion' ? 'ganancia' : 'reposicion';
    await db.execute(`INSERT INTO movimientos_bolsillo (cuenta, desde, hacia, monto, motivo, usuario_id, usuario_nombre${fechaAnterior ? ', fecha' : ''})
      VALUES ($1, $2, $3, $4, $5, $6, $7${fechaAnterior ? ', $8' : ''})`,
      [c.nombre, desde, hacia, monto, motivo.slice(0, 300), req.usuario?.usuario_id || null, req.usuario?.nombre || null, ...(fechaAnterior ? [marcaLocal(fechaAnterior)] : [])]);
    return res.status(201).json({ ok: true });
  } catch (err) {
    console.error('Error moviendo entre bolsillos:', err);
    return res.status(500).json({ error: 'Error interno.' });
  }
}
