import * as db from '../db.js';
import { localDate, marcaLocal } from '../db.js';
import { leerConfigBolsillos, ORDEN_REPOSICION } from './bolsillosController.js';

/**
 * CIERRE DE LA SEMANA (reemplaza el Excel "FORMATO FLUJOS Y CIERRE SEMANAL").
 *
 * La semana va de LUNES A DOMINGO y se cierra el lunes. Si una termina otro día (o solo con el turno
 * de la mañana) se escoge en la pantalla, y la siguiente arranca justo después.
 * Se identifica por la fecha de su lunes. La plata de la semana queda entera y se
 * reparte UNA vez, al cerrar: para mercado, pagos pendientes (nómina) y ganancia.
 *
 *  - Ingresos: ventas por turno y por cuenta (el crédito es "Por cobrar").
 *  - Pagos: lo que sale de la plata de la semana. Positivo = sale, negativo = entra.
 *  - Reposición: saldo que se dejó para mercado en el cierre anterior, menos las compras.
 *  - Reposición de la semana (para mercado) = "Costo Reposición" del Inventario al terminar la semana:
 *    lo que cuesta volver a llenar todo hasta el stock fijo. Mientras no abra el turno siguiente se lee
 *    en vivo (así entra el conteo del lunes); al abrirlo queda guardado (guardarInventarioSemana).
 *    Si de una semana vieja no quedó guardado, se sugiere lo que queda en reposición + costo vendido.
 *  - Lo apartado en el cierre anterior (nómina pendiente y ganancia sin entregar) no es plata de
 *    esta semana: cuando se paga, se marca "de la semana pasada" y no toca el flujo.
 * Una semana cerrada guarda su foto: no cambia aunque después cambien costos o tasas.
 */

export const POR_COBRAR = 'Por cobrar';
// Con qué devuelve Reposición lo que la semana le cambió, en orden
const CAMBIO = ['Binance', 'Bancolombia', 'Efectivo USD', 'Efectivo COP'];
const CLAVE_EMPLEADOS = 'nomina_empleados';
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const esLunes = (f) => /^\d{4}-\d{2}-\d{2}$/.test(f || '') && new Date(f + 'T12:00:00Z').getUTCDay() === 1;
const masDias = (f, n) => { const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const lunesDe = (f) => masDias(f, -((new Date(f + 'T12:00:00Z').getUTCDay() + 6) % 7));
const error = (mensaje, status = 400) => Object.assign(new Error(mensaje), { status });

// Instante real (ms) de una fecha de la base. PostgreSQL devuelve Date; en SQLite las fechas están
// en UTC ('AAAA-MM-DD HH:MM:SS') salvo las que se guardan en hora local (con 'T').
function ms(v) {
  if (!v) return null;
  if (v instanceof Date) return v.getTime();
  const s = String(v);
  if (/[zZ]$/.test(s)) return new Date(s).getTime();
  return s.includes('T') ? new Date(s + 'Z').getTime() + 4 * 3600000 : new Date(s.replace(' ', 'T') + 'Z').getTime();
}
const diaLocal = (t) => new Date(t - 4 * 3600000).toISOString().slice(0, 10);
const esManana = (turno) => /^ma/i.test(String(turno || ''));

async function leerFila(semana) {
  const f = (await db.query('SELECT * FROM flujo_semanas WHERE semana = $1', [semana]))[0];
  if (!f) return null;
  const json = (t) => { try { return JSON.parse(t) || null; } catch (e) { return null; } };
  return { ...f, datos: json(f.datos) || {}, resumen: json(f.resumen), cerrada: f.estado === 'cerrada' };
}

// Con qué día y turno termina una semana: el domingo completo, salvo que se haya escogido otra fecha
// en la pantalla (datos.termina = { dia, turno: 'todo' | 'Mañana' }).
const terminaDe = (semana, fila) => fila?.datos?.termina || fila?.resumen?.termina || { dia: masDias(semana, 6), turno: 'todo' };

/**
 * Momento en que termina una semana y empieza la otra. `lunes` es el de la que empieza; manda la fecha
 * de la anterior. null = todavía no ha llegado. Si la anterior ya se cerró, vale el momento guardado.
 *  - "todo": al acabar ese día (o al cerrar el turno que se pasó de medianoche).
 *  - "Mañana": al abrir el turno de la tarde de ese día o, si no hubo, al cerrar el de la mañana.
 */
async function corte(lunes) {
  const previa = await leerFila(masDias(lunes, -7));
  if (previa?.cerrada && previa.fin_ms) return Number(previa.fin_ms);
  const { dia, turno } = terminaDe(masDias(lunes, -7), previa);
  const hoy = localDate();
  if (dia > hoy || (dia === hoy && turno === 'todo')) return null;
  const ses = (await db.query('SELECT id, turno, fecha_apertura, fecha_cierre FROM sesiones_caja WHERE fecha_apertura >= $1 AND fecha_apertura < $2',
    [marcaLocal(dia, '00:00:00'), marcaLocal(masDias(dia, 1), '00:00:00')])).sort((a, b) => ms(a.fecha_apertura) - ms(b.fecha_apertura));
  const tarde = turno === 'Mañana' ? ses.find(s => !esManana(s.turno)) : null;
  if (tarde) return ms(tarde.fecha_apertura);
  if (ses.some(s => !s.fecha_cierre)) return null;
  const ultimo = ses.length ? Math.max(...ses.map(s => ms(s.fecha_cierre))) + 1 : 0;
  if (turno === 'todo') return Math.max(ms(masDias(dia, 1) + 'T00:00:00'), ultimo);
  return ultimo || (dia === hoy ? null : ms(dia + 'T14:00:00'));
}

async function semanaActual() {
  const lunes = lunesDe(localDate());
  for (const s of [masDias(lunes, 7), lunes]) { const c = await corte(s); if (c !== null && c <= Date.now()) return s; }
  return masDias(lunes, -7);
}

// "Costo Reposición" de Inventario: lo que falta de cada insumo para llegar a su stock fijo, por su costo
async function costoReposicion() {
  const r = (await db.query('SELECT SUM((COALESCE(stock_fijo, 0) - COALESCE(stock_actual, 0)) * COALESCE(costo_unitario, 0)) AS valor FROM insumos WHERE COALESCE(sin_inventario, 0) = 0'))[0];
  return num(r?.valor);
}
const aperturasDesde = async (t) => (await db.query('SELECT fecha_apertura FROM sesiones_caja WHERE fecha_apertura >= $1', [marcaLocal(diaLocal(t), '00:00:00')]))
  .filter(s => ms(s.fecha_apertura) >= t).length;

/**
 * Se llama al abrir un turno. Si es el primero de una semana nueva, guarda cuánto costaba la
 * reposición del inventario en ese momento: es el dato del cierre de la semana que acaba de terminar.
 */
export async function guardarInventarioSemana() {
  const actual = await semanaActual(), inicio = await corte(actual);
  if (inicio === null || await aperturasDesde(inicio) !== 1) return;
  const semana = masDias(actual, -7), fila = await leerFila(semana);
  if (fila?.cerrada || fila?.datos.inventario) return;
  await guardarFila(semana, { estado: 'abierta', datos: JSON.stringify({ ...(fila?.datos || {}), inventario: { valor: await costoReposicion(), en: new Date().toISOString() } }) });
}

async function leerEmpleados() {
  const r = (await db.query('SELECT valor FROM configuracion WHERE clave = $1', [CLAVE_EMPLEADOS]))[0];
  try { const v = JSON.parse(r.valor); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}

/**
 * Reparto al cerrar, en la moneda de cada cuenta. cuentas: [{ nombre, f (a COP), rep, sem }] en orden,
 * con "Por cobrar" de última. Primero usa lo que ya está en reposición, después la plata de la semana.
 */
export function repartirCierre(cuentas, objetivoCop, pendienteCop) {
  const mercado = {}, pendiente = {}, libre = {};
  for (const c of cuentas) { libre[c.nombre] = Math.max(0, c.rep + c.sem); mercado[c.nombre] = 0; pendiente[c.nombre] = 0; }
  let falta = Math.max(0, objetivoCop);
  const tomar = (c, destino, tope) => {
    if (!(c.f > 0)) return;
    const t = Math.min(libre[c.nombre], tope, falta / c.f);
    if (!(t > 0)) return;
    destino[c.nombre] += t; libre[c.nombre] -= t; falta -= t * c.f;
  };
  for (const c of cuentas) tomar(c, mercado, Math.max(0, c.rep));
  // Lo fiado va de primero a mercado: la nómina y la ganancia se entregan en plata
  for (const c of cuentas) if (c.nombre === POR_COBRAR) tomar(c, mercado, Infinity);
  for (const c of cuentas) tomar(c, mercado, Infinity);
  falta = Math.max(0, pendienteCop);
  for (const c of cuentas) if (c.nombre !== POR_COBRAR) tomar(c, pendiente, Infinity);
  return { mercado, pendiente };
}

export async function calcularSemana(semana) {
  const fila = await leerFila(semana);
  const previa = await leerFila(masDias(semana, -7));
  const siguiente = await leerFila(masDias(semana, 7));
  if (fila?.cerrada && fila.resumen) {
    return { ...fila.resumen, cerrada: true, cerrado_por: fila.cerrado_por, cerrado_en: fila.cerrado_en, se_puede_reabrir: !siguiente?.cerrada };
  }
  const datos = fila?.datos || {};
  const inicio = await corte(semana);
  const fin = await corte(masDias(semana, 7));
  const dentro = (t) => t !== null && inicio !== null && t >= inicio && (fin === null || t < fin);
  // Se trae un margen de días y se filtra por la hora exacta del corte
  const desdeBD = marcaLocal(inicio === null ? semana : diaLocal(inicio), '00:00:00'), hastaBD = marcaLocal(masDias(fin === null ? masDias(semana, 13) : diaLocal(fin), 1), '00:00:00');
  const enRango = (col) => `${col} >= $1 AND ${col} < $2`;
  const rango = [desdeBD, hastaBD];

  const bolsillos = await leerConfigBolsillos();
  const base = bolsillos?.orden_reposicion?.length ? bolsillos.orden_reposicion : ORDEN_REPOSICION;
  const cuentasBD = await db.query('SELECT nombre, moneda, saldo FROM cuentas_bancarias ORDER BY nombre');
  const pos = (n) => { const i = base.indexOf(n); return i < 0 ? 999 : i; };
  cuentasBD.sort((a, b) => pos(a.nombre) - pos(b.nombre));

  // Tasa de la semana: la escrita en el cierre o la última fijada
  const t = (await db.query('SELECT usd, ves FROM tasas_cambio WHERE fecha <= $1 ORDER BY id DESC LIMIT 1', [masDias(semana, 7)]))[0];
  const tasa = { USD: num(datos.tasa?.USD) || num(t?.usd), VES: num(datos.tasa?.VES) || num(t?.ves) };
  const aCop = (moneda) => { const m = String(moneda || 'COP').toUpperCase(); return m === 'COP' ? 1 : m === 'VES' ? tasa.VES : tasa.USD; };
  const cuentas = [...cuentasBD.map(c => ({ nombre: c.nombre, moneda: c.moneda, f: aCop(c.moneda) })), { nombre: POR_COBRAR, moneda: 'COP', f: 1 }];
  const de = new Map(cuentas.map(c => [c.nombre, c]));
  const cero = () => Object.fromEntries(cuentas.map(c => [c.nombre, 0]));
  const enCop = (o) => cuentas.reduce((s, c) => s + num(o[c.nombre]) * c.f, 0);

  // ---------- 1. Ingresos por turno ----------
  const sesiones = (await db.query(`SELECT id, turno, nombre_cajero, fecha_apertura, fecha_cierre FROM sesiones_caja WHERE ${enRango('fecha_apertura')}`, rango))
    .map(s => ({ id: Number(s.id), turno: s.turno, cajero: s.nombre_cajero || '', ini: ms(s.fecha_apertura), fin: ms(s.fecha_cierre) }))
    .filter(s => dentro(s.ini)).sort((a, b) => a.ini - b.ini);
  const turnos = sesiones.map(s => ({ id: s.id, dia: diaLocal(s.ini), turno: s.turno, cajero: s.cajero, abierto: !s.fin, entradas: {}, venta: 0, costo: 0 }));
  const sinTurno = { id: null, dia: null, turno: 'Sin turno', cajero: '', entradas: {}, venta: 0, costo: 0 };
  const turnoDe = (x) => {
    let i = -1;
    sesiones.forEach((s, j) => { if (s.ini <= x && (s.fin === null || x <= s.fin + 1000)) i = j; });
    return i < 0 ? sinTurno : turnos[i];
  };
  const ventas = (await db.query(`
    SELECT v.id, v.fecha, v.total, v.tipo_transaccion, v.fecha_anulacion,
      (SELECT SUM(pv.monto_base) FROM pagos_ventas pv WHERE pv.venta_id = v.id) AS pagado,
      COALESCE((SELECT SUM(dv.cantidad * COALESCE(dv.costo_unitario, p.costo_produccion)) FROM detalle_ventas dv JOIN productos p ON p.id = dv.producto_id WHERE dv.venta_id = v.id), 0) AS costo
    FROM ventas v WHERE v.tipo_transaccion IN ('Venta', 'Anulada') AND ${enRango('v.fecha')}`, rango))
    // Al anular, el total de la venta queda en 0: se toma lo que se había cobrado
    .map(v => ({ ...v, total: v.tipo_transaccion === 'Anulada' ? v.pagado : v.total, t: ms(v.fecha), anulada: v.tipo_transaccion === 'Anulada' ? ms(v.fecha_anulacion || v.fecha) : null }))
    // Una venta anulada después del cierre de esta semana sí entró aquí (la anulación sale en la otra)
    .filter(v => dentro(v.t) && (v.anulada === null || (fin !== null && v.anulada >= fin)));
  const ventaDe = new Map(ventas.map(v => [Number(v.id), v]));
  const ingresos = cero();
  let totalVentas = 0, totalCosto = 0;
  for (const v of ventas) {
    const x = turnoDe(v.t);
    x.venta += num(v.total); x.costo += num(v.costo);
    totalVentas += num(v.total); totalCosto += num(v.costo);
  }
  const pagosVentas = await db.query(`SELECT pv.venta_id, pv.metodo_pago, pv.monto_original, pv.monto_base
    FROM pagos_ventas pv JOIN ventas v ON v.id = pv.venta_id WHERE ${enRango('v.fecha')}`, rango);
  for (const p of pagosVentas) {
    const v = ventaDe.get(Number(p.venta_id));
    if (!v) continue;
    const cuenta = p.metodo_pago === 'Crédito' ? POR_COBRAR : p.metodo_pago;
    if (!de.has(cuenta)) continue;
    const monto = cuenta === POR_COBRAR ? num(p.monto_base) : num(p.monto_original);
    const x = turnoDe(v.t);
    x.entradas[cuenta] = (x.entradas[cuenta] || 0) + monto;
    ingresos[cuenta] += monto;
  }
  if (sinTurno.venta > 0) turnos.push(sinTurno);

  // ---------- 2. Saldo con que arranca Reposición y lo apartado en el cierre anterior ----------
  const r0 = previa?.cerrada ? previa.resumen : null;
  const saldoInicial = cero();
  for (const c of cuentas) saldoInicial[c.nombre] = num(r0 ? r0.reparto?.mercado?.[c.nombre] : datos.saldo_inicial?.[c.nombre]);
  const apartado = { nomina: num(r0?.nomina?.pendiente) + num(r0?.apartado?.nomina_restante), ganancia: num(r0?.ganancia_restante) + num(r0?.apartado?.ganancia_restante) };
  let nominaApartada = apartado.nomina, gananciaApartada = apartado.ganancia;

  // ---------- 3. Pagos de la semana y movimientos de Reposición (positivo = sale) ----------
  const empleados = await leerEmpleados();
  const asignados = datos.asignados || {};
  const movs = []; // { clave, t, bolsillo: 'semana'|'reposicion', tipo, concepto, montos: { cuenta: monto que sale }, fijo? }
  const agregar = (m) => { if (dentro(m.t)) movs.push(m); };

  for (const g of await db.query(`SELECT id, categoria, descripcion, monto, metodo_pago, bolsillo, fecha FROM gastos WHERE ${enRango('fecha')}`, rango)) {
    if (!de.has(g.metodo_pago)) continue; // "Dueño" no sale de ninguna cuenta
    const bol = g.bolsillo || (g.categoria === 'REPOSICION' ? 'reposicion' : 'ganancia');
    agregar({ clave: 'g' + g.id, t: ms(g.fecha), bolsillo: bol === 'reposicion' ? 'reposicion' : 'semana',
      tipo: g.categoria === 'REPOSICION' ? 'Inventario' : g.categoria === 'NOMINA' ? 'Nómina' : 'Gasto', concepto: g.descripcion, montos: { [g.metodo_pago]: num(g.monto) } });
  }
  for (const m of await db.query(`SELECT id, cuenta_origen, cuenta_destino, monto_origen, monto_destino, motivo, bolsillo, fecha FROM movimientos_tesoreria WHERE ${enRango('fecha')}`, rango)) {
    const montos = {};
    if (de.has(m.cuenta_origen)) montos[m.cuenta_origen] = num(m.monto_origen);
    if (de.has(m.cuenta_destino)) montos[m.cuenta_destino] = (montos[m.cuenta_destino] || 0) - num(m.monto_destino);
    agregar({ clave: 't' + m.id, t: ms(m.fecha), bolsillo: m.bolsillo === 'reposicion' ? 'reposicion' : 'semana', tipo: 'Cambio',
      concepto: `${m.cuenta_origen} → ${m.cuenta_destino}${m.motivo ? ': ' + m.motivo : ''}`, montos });
  }
  for (const a of await db.query(`SELECT id, tipo, cuenta, monto, motivo, bolsillo, fecha FROM ajustes_tesoreria WHERE ${enRango('fecha')}`, rango)) {
    if (!de.has(a.cuenta)) continue;
    agregar({ clave: 'a' + a.id, t: ms(a.fecha), bolsillo: a.bolsillo === 'reposicion' ? 'reposicion' : 'semana',
      tipo: a.tipo === 'retiro' ? 'Entrega' : a.tipo === 'aporte' ? 'Aporte' : 'Cuadre', concepto: a.motivo, montos: { [a.cuenta]: -num(a.monto) } });
  }
  for (const p of await db.query(`SELECT id, cuenta, desde, monto, motivo, fecha FROM movimientos_bolsillo WHERE ${enRango('fecha')}`, rango)) {
    if (!de.has(p.cuenta)) continue;
    const s = p.desde === 'reposicion' ? 1 : -1;
    agregar({ clave: 'p' + p.id, t: ms(p.fecha), bolsillo: 'reposicion', tipo: 'Paso', fijo: true, concepto: `${s > 0 ? 'A la semana' : 'Desde la semana'}: ${p.motivo}`, montos: { [p.cuenta]: s * num(p.monto) } });
    agregar({ clave: 'q' + p.id, t: ms(p.fecha), bolsillo: 'semana', tipo: 'Paso', fijo: true, concepto: `${s > 0 ? 'Desde reposición' : 'A reposición'}: ${p.motivo}`, montos: { [p.cuenta]: -s * num(p.monto) } });
  }
  // Ventas de semanas anteriores que se anularon en esta: la plata salió ahora
  for (const p of await db.query(`SELECT pv.id, pv.venta_id, pv.metodo_pago, pv.monto_original, pv.monto_base, v.fecha, v.fecha_anulacion
    FROM pagos_ventas pv JOIN ventas v ON v.id = pv.venta_id WHERE v.tipo_transaccion = 'Anulada' AND ${enRango('v.fecha_anulacion')}`, rango)) {
    const cuenta = p.metodo_pago === 'Crédito' ? POR_COBRAR : p.metodo_pago;
    if (inicio === null || ms(p.fecha) >= inicio || !de.has(cuenta)) continue;
    agregar({ clave: 'v' + p.id, t: ms(p.fecha_anulacion), bolsillo: 'semana', tipo: 'Anulación', fijo: true, concepto: `Venta #${p.venta_id} de una semana anterior`,
      montos: { [cuenta]: cuenta === POR_COBRAR ? num(p.monto_base) : num(p.monto_original) } });
  }
  movs.sort((a, b) => a.t - b.t);

  // Abonos (cobro de fiado): entra plata y baja lo por cobrar, donde esté esa deuda:
  //  - ventas a crédito de esta semana → la semana
  //  - ventas de semanas ya cerradas aquí → Reposición, que se quedó con ese "por cobrar"
  //  - deudas viejas → aparte ("Control nuevo stock" del Excel): no tocan la semana ni Reposición
  const abonos = new Map();
  for (const a of await db.query(`SELECT pa.abono_id, pa.metodo_pago, pa.monto_original, pa.monto_base, pa.fecha, c.nombre
    FROM pagos_abonos pa JOIN abonos_credito ab ON ab.id = pa.abono_id LEFT JOIN clientes c ON c.id = ab.cliente_id WHERE ${enRango('pa.fecha')}`, rango)) {
    const x = ms(a.fecha);
    if (!dentro(x)) continue;
    const id = Number(a.abono_id);
    const g = abonos.get(id) || { t: x, nombre: a.nombre, total: 0, montos: {}, semana: 0, cerradas: 0 };
    g.total += num(a.monto_base);
    if (de.has(a.metodo_pago)) g.montos[a.metodo_pago] = (g.montos[a.metodo_pago] || 0) - num(a.monto_original);
    abonos.set(id, g);
  }
  if (abonos.size) {
    const primera = (await db.query("SELECT MIN(semana) AS s FROM flujo_semanas WHERE estado = 'cerrada'"))[0]?.s;
    const desdePrimera = primera ? await corte(primera) : null;
    for (const p of await db.query(`SELECT ap.abono_id, ap.monto_cop, v.fecha FROM abonos_aplicaciones ap JOIN ventas v ON v.id = ap.ref_id
      WHERE ap.tipo = 'venta' AND ap.abono_id IN (${[...abonos.keys()].join(', ')})`)) {
      const g = abonos.get(Number(p.abono_id)), x = ms(p.fecha);
      if (dentro(x)) g.semana += num(p.monto_cop);
      else if (desdePrimera !== null && x >= desdePrimera) g.cerradas += num(p.monto_cop);
    }
  }
  let cobrarRep = Math.max(0, saldoInicial[POR_COBRAR]);
  for (const [id, a] of [...abonos].sort((x, y) => x[1].t - y[1].t)) {
    if (!(a.total > 0)) continue;
    const enSemana = Math.min(a.semana, a.total);
    // Si el saldo inicial se escribió a mano, no se sabe de qué ventas es su "por cobrar": vale cualquier deuda
    const enRep = Math.min(cobrarRep, r0 ? a.cerradas : a.total - enSemana, a.total - enSemana);
    cobrarRep -= enRep;
    for (const [bolsillo, monto] of [['reposicion', enRep], ['semana', enSemana], ['aparte', a.total - enRep - enSemana]]) {
      if (monto < 0.01) continue;
      const montos = Object.fromEntries(Object.entries(a.montos).map(([c, v]) => [c, v * monto / a.total]));
      if (bolsillo !== 'aparte') montos[POR_COBRAR] = monto;
      movs.push({ clave: 'b' + id + bolsillo[0], t: a.t, bolsillo, tipo: 'Cobro fiado', fijo: true, concepto: a.nombre || 'Cliente', montos });
    }
  }
  movs.sort((a, b) => a.t - b.t);

  // Intercambio automático: si se compra mercancía con una moneda que Reposición no tiene (ej. bolívares),
  // la pone la semana y Reposición se la devuelve con otra cuenta, en el orden de CAMBIO. Nadie gana ni pierde.
  const haber = { ...saldoInicial };
  let sinCubrir = 0;
  for (const m of movs.filter(x => x.bolsillo === 'reposicion')) {
    for (const [c, v] of Object.entries(m.montos)) haber[c] -= v;
    if (m.tipo !== 'Inventario') continue;
    for (const c of Object.keys(m.montos)) {
      const f = de.get(c).f;
      let falta = Math.max(0, -haber[c]) * f; // en pesos
      for (const o of CAMBIO) {
        const fo = de.get(o)?.f;
        if (o === c || falta < 1 || !(fo > 0) || !(haber[o] > 0)) continue;
        const cop = Math.min(falta, haber[o] * fo);
        falta -= cop; haber[o] -= cop / fo; haber[c] += cop / f;
        const base = { t: m.t, tipo: 'Intercambio', fijo: true };
        movs.push({ ...base, clave: 'i' + m.clave + o, bolsillo: 'reposicion', concepto: `${c} de la semana por ${o}: ${m.concepto}`, montos: { [o]: cop / fo, [c]: -cop / f } });
        movs.push({ ...base, clave: 'j' + m.clave + o, bolsillo: 'semana', concepto: `${c} para reposición por ${o}: ${m.concepto}`, montos: { [c]: cop / f, [o]: -cop / fo } });
      }
      if (falta >= 1) sinCubrir = Math.max(sinCubrir, falta);
    }
  }
  movs.sort((a, b) => a.t - b.t);

  // De quién es cada pago de nómina, y qué se pagó con lo apartado en el cierre anterior
  const sinTilde = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const adelantos = {};
  let adelantosSinNombre = 0;
  for (const m of movs) {
    const cop = enCop(m.montos);
    let a = m.fijo ? null : asignados[m.clave];
    if (m.bolsillo === 'semana' && m.tipo === 'Nómina') {
      if (!a) {
        if (nominaApartada > 0 && cop <= nominaApartada * 1.01) a = 'anterior';
        else a = empleados.find(e => e.nombre && sinTilde(m.concepto).includes(sinTilde(e.nombre).split(' ')[0]))?.id || '';
      }
      if (a === 'anterior') nominaApartada = Math.max(0, nominaApartada - cop);
    } else if (m.bolsillo === 'semana' && m.tipo === 'Entrega') {
      if (!a) a = gananciaApartada > 0 && cop <= gananciaApartada * 1.01 ? 'anterior' : '';
      if (a === 'anterior') gananciaApartada = Math.max(0, gananciaApartada - cop);
    }
    m.asignado = a || '';
    m.anterior = m.bolsillo === 'semana' && a === 'anterior';
    m.cop = cop;
    if (m.tipo === 'Nómina' && !m.anterior) {
      if (empleados.some(e => e.id === a)) adelantos[a] = (adelantos[a] || 0) + cop; else adelantosSinNombre += cop;
    }
  }

  const sale = { semana: cero(), reposicion: cero() };
  for (const m of movs) if (!m.anterior && sale[m.bolsillo]) for (const [c, v] of Object.entries(m.montos)) sale[m.bolsillo][c] += v;
  const suma = (f) => movs.filter(m => !m.anterior && f(m)).reduce((s, m) => s + m.cop, 0);

  // ---------- 4. Nómina ----------
  const filasNomina = empleados.filter(e => e.activo !== false || adelantos[e.id] || datos.nomina?.[e.id]).map(e => {
    const d = datos.nomina?.[e.id] || {};
    const dias = d.dias === undefined || d.dias === null || d.dias === '' ? (e.activo === false ? 0 : 6) : num(d.dias);
    const total = num(e.salario) / 6 * dias + num(d.adicional);
    const ade = adelantos[e.id] || 0;
    return { id: e.id, nombre: e.nombre, area: e.area || '', salario: num(e.salario), dias, adicional: num(d.adicional), descuentos: num(d.descuentos), total, adelantos: ade, falta: total - num(d.descuentos) - ade };
  });
  const nominaAdelantos = suma(m => m.tipo === 'Nómina');
  // "Pagos personal" del formato: un solo total de la semana. Si no se escribe, sale de la lista de empleados.
  const personal = datos.pago_personal === undefined ? null : num(datos.pago_personal);
  const nominaPendiente = personal === null ? filasNomina.reduce((s, f) => s + Math.max(0, f.falta), 0) : Math.max(0, personal - nominaAdelantos);

  // ---------- 5. Cierre ----------
  const control = cuentas.map(c => {
    const sem = ingresos[c.nombre] - sale.semana[c.nombre], rep = saldoInicial[c.nombre] - sale.reposicion[c.nombre];
    const contado = (o) => { const v = o?.[c.nombre]; return v === undefined || v === null || v === '' ? null : num(v); };
    const cs = contado(datos.contado_semana), cr = contado(datos.contado_reposicion);
    return {
      cuenta: c.nombre, moneda: c.moneda, a_cop: c.f,
      semana: { ingresos: ingresos[c.nombre], pagos: sale.semana[c.nombre], saldo: sem, contado: cs, diferencia: cs === null ? null : cs - sem },
      reposicion: { inicial: saldoInicial[c.nombre], compras: sale.reposicion[c.nombre], saldo: rep, contado: cr, diferencia: cr === null ? null : cr - rep }
    };
  });
  const semanaCop = control.reduce((s, c) => s + c.semana.saldo * c.a_cop, 0);
  const repCop = control.reduce((s, c) => s + c.reposicion.saldo * c.a_cop, 0);
  const gastos = suma(m => m.tipo === 'Gasto');
  // Lo que se pagó con reposición y no era mercancía lo devuelve la semana; la mercancía que pagó la semana ya no hay que reponerla
  const noInventarioRep = suma(m => m.bolsillo === 'reposicion' && (m.tipo === 'Gasto' || m.tipo === 'Nómina'));
  const inventarioSem = suma(m => m.bolsillo === 'semana' && m.tipo === 'Inventario');
  const enVivo = inicio !== null && (fin === null || (!datos.inventario && await aperturasDesde(fin) === 0));
  const inventario = enVivo ? await costoReposicion() : datos.inventario ? num(datos.inventario.valor) : null;
  const sugerido = inventario !== null ? Math.max(0, inventario) : Math.max(0, repCop + totalCosto + noInventarioRep - inventarioSem);
  const escrito = datos.reposicion_semana !== undefined && datos.reposicion_semana !== null && datos.reposicion_semana !== '';
  const objetivo = escrito ? num(datos.reposicion_semana) : sugerido;

  const auto = repartirCierre(control.map(c => ({ nombre: c.cuenta, f: c.a_cop, rep: c.reposicion.saldo, sem: c.semana.saldo })), objetivo, nominaPendiente);
  const manual = !!datos.reparto;
  const mercado = {}, pendiente = {}, ganancia = {};
  for (const c of control) {
    mercado[c.cuenta] = manual ? num(datos.reparto.mercado?.[c.cuenta]) : auto.mercado[c.cuenta];
    pendiente[c.cuenta] = manual ? num(datos.reparto.pendiente?.[c.cuenta]) : auto.pendiente[c.cuenta];
    ganancia[c.cuenta] = c.semana.saldo + c.reposicion.saldo - mercado[c.cuenta] - pendiente[c.cuenta];
  }
  const entregas = suma(m => m.bolsillo === 'semana' && m.tipo === 'Entrega');
  const restante = semanaCop + repCop - objetivo - nominaPendiente;
  const gananciaTotal = restante + entregas;
  const costoRepuesto = objetivo - repCop - noInventarioRep + inventarioSem;
  const porCompletar = objetivo - repCop;
  const gastosSemana = suma(m => m.bolsillo === 'semana' && m.tipo === 'Gasto');
  const listaMermas = (await db.query(`SELECT m.costo, m.cantidad, m.fecha, i.nombre, i.unidad_medida, i.costo_unitario FROM mermas m JOIN insumos i ON i.id = m.insumo_id WHERE ${enRango('m.fecha')}`, rango))
    .filter(m => dentro(ms(m.fecha))).map(m => ({ nombre: m.nombre, unidad: m.unidad_medida || '', cantidad: num(m.cantidad), costo: m.costo === null ? num(m.cantidad) * num(m.costo_unitario) : num(m.costo) }));
  const mermas = listaMermas.reduce((s, m) => s + m.costo, 0);

  const avisos = [];
  if (inicio === null) avisos.push('Esta semana todavía no empieza: arranca cuando termine la anterior.');
  if (cuentas.some(c => !(c.f > 0))) avisos.push('Falta la tasa del dólar o del bolívar: escríbela arriba.');
  if (!r0 && !Object.keys(datos.saldo_inicial || {}).length) avisos.push(previa ? 'La semana anterior no está cerrada. Ciérrala primero, o escribe el saldo con que arranca Reposición.' : 'Es la primera semana: escribe el saldo con que arranca Reposición en cada cuenta.');
  if (inventario === null && !escrito && inicio !== null) avisos.push('De esta semana no quedó guardado el costo de reposición del inventario: escríbelo en "Reposición de la semana".');
  if (sinCubrir > 0 && Object.values(saldoInicial).some(v => v > 0)) avisos.push(`Las compras pasaron lo que había en Reposición: faltaron $${Math.round(sinCubrir).toLocaleString('es-CO')}. Revisa el saldo inicial y las compras.`);
  if (adelantosSinNombre > 0.5 && empleados.length) avisos.push('Hay pagos de nómina sin empleado: elige de quién es cada uno en Pagos de la semana.');

  return {
    semana, cerrada: false, terminada: fin !== null, inicio_ms: inicio, fin_ms: fin, antes: terminaDe(masDias(semana, -7), previa), termina: terminaDe(semana, fila),
    cuentas: cuentas.map(c => ({ nombre: c.nombre, moneda: c.moneda, a_cop: c.f })), tasa, turnos, control,
    movimientos: movs.map(m => ({ clave: m.clave, dia: diaLocal(m.t), bolsillo: m.bolsillo, tipo: m.tipo, concepto: m.concepto, montos: m.montos, cop: m.cop, asignado: m.asignado, anterior: m.anterior, fijo: !!m.fijo })),
    saldo_inicial_editable: !r0, empleados,
    nomina: { filas: filasNomina, pendiente: nominaPendiente, adelantos: nominaAdelantos, escrito: personal !== null, sin_nombre: adelantosSinNombre, total: nominaPendiente + nominaAdelantos },
    apartado: { ...apartado, nomina_restante: nominaApartada, ganancia_restante: gananciaApartada },
    reposicion_semana: { sugerido, inventario, en_vivo: enVivo, escrito, valor: objetivo, en_reposicion: repCop, costo_vendido: totalCosto },
    reparto: { manual, mercado, pendiente, ganancia, mercado_cop: enCop(mercado), pendiente_cop: enCop(pendiente), ganancia_cop: enCop(ganancia) },
    resultado: {
      ventas: totalVentas, costo: totalCosto, gastos, nomina: nominaPendiente + nominaAdelantos, reposicion: costoRepuesto,
      otros: gananciaTotal - (totalVentas - gastos - nominaPendiente - nominaAdelantos - costoRepuesto), ganancia: gananciaTotal, entregas, mermas,
      gastos_semana: gastosSemana, por_completar: porCompletar, saldo: gananciaTotal + porCompletar
    },
    ganancia_restante: restante, mermas: listaMermas,
    avisos, notas: datos.notas || ''
  };
}

// ---------- HTTP ----------
const responder = (nombre, f) => async (req, res) => {
  try { return res.json(await f(req)); } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error(`Error en ${nombre}:`, err);
    return res.status(500).json({ error: 'Error interno del flujo de la semana.' });
  }
};
const semanaPedida = (v) => { if (!esLunes(v)) throw error('Elige una semana válida (debe empezar un lunes).'); return v; };

// GET /api/flujos/semana?semana=AAAA-MM-DD (lunes; por defecto la semana en curso)
export const getSemana = responder('la semana', async (req) => {
  const actual = await semanaActual();
  return { ...await calcularSemana(req.query.semana ? semanaPedida(req.query.semana) : actual), actual };
});

// Solo lo que se puede escribir, y solo números ('' = borrar)
function limpiarDatos(d, cuentas) {
  const validas = new Set([...cuentas, POR_COBRAR]);
  const monto = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
  const porCuenta = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => validas.has(k) && monto(v) !== null).map(([k, v]) => [k, monto(v)]));
  const sal = {};
  for (const k of ['saldo_inicial', 'contado_semana', 'contado_reposicion']) if (d[k]) sal[k] = porCuenta(d[k]);
  if (d.tasa) sal.tasa = { USD: Math.max(0, monto(d.tasa.USD) || 0), VES: Math.max(0, monto(d.tasa.VES) || 0) };
  if (monto(d.reposicion_semana) !== null) sal.reposicion_semana = Math.max(0, monto(d.reposicion_semana));
  if (monto(d.pago_personal) !== null) sal.pago_personal = Math.max(0, monto(d.pago_personal));
  if (d.reparto) sal.reparto = { mercado: porCuenta(d.reparto.mercado), pendiente: porCuenta(d.reparto.pendiente) };
  if (d.asignados) sal.asignados = Object.fromEntries(Object.entries(d.asignados).filter(([k, v]) => /^[gta]\d+$/.test(k) && v).map(([k, v]) => [k, String(v).slice(0, 40)]));
  if (d.nomina) {
    sal.nomina = {};
    for (const [id, n] of Object.entries(d.nomina)) {
      const f = {};
      for (const k of ['dias', 'adicional', 'descuentos']) if (monto(n?.[k]) !== null) f[k] = Math.max(0, monto(n[k]));
      sal.nomina[String(id).slice(0, 40)] = f;
    }
  }
  if (d.termina?.dia) sal.termina = { dia: String(d.termina.dia).slice(0, 10), turno: d.termina.turno === 'Mañana' ? 'Mañana' : 'todo' };
  if (d.inventario) sal.inventario = { valor: num(d.inventario.valor), en: String(d.inventario.en || '') };
  if (d.notas) sal.notas = String(d.notas).slice(0, 1000);
  return sal;
}

async function guardarFila(semana, campos) {
  const cols = Object.keys(campos);
  await db.execute(`INSERT INTO flujo_semanas (semana, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => '$' + (i + 2)).join(', ')})
    ON CONFLICT(semana) DO UPDATE SET ${cols.map(c => `${c} = excluded.${c}`).join(', ')}`, [semana, ...Object.values(campos)]);
}

// PUT /api/flujos/semana { semana, cambios: {...} } — cada clave enviada reemplaza a la guardada (null la borra)
export const guardarSemana = responder('guardar la semana', async (req) => {
  const semana = semanaPedida(req.body?.semana);
  const fila = await leerFila(semana);
  if (fila?.cerrada) throw error('Esta semana ya está cerrada. Reábrela para cambiarla.', 409);
  const termina = req.body.cambios?.termina;
  if (termina) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(termina.dia || '') || termina.dia < semana || termina.dia > masDias(semana, 12)) throw error('La semana debe terminar entre su lunes y el sábado de la semana siguiente.');
    if ((await leerFila(masDias(semana, 7)))?.cerrada) throw error('La semana siguiente ya está cerrada: no se puede cambiar dónde empieza.', 409);
  }
  const cuentas = (await db.query('SELECT nombre FROM cuentas_bancarias')).map(c => c.nombre);
  const datos = limpiarDatos({ ...(fila?.datos || {}), ...(req.body.cambios || {}), inventario: fila?.datos.inventario }, cuentas);
  await guardarFila(semana, { datos: JSON.stringify(datos), estado: 'abierta' });
  return { ...await calcularSemana(semana), actual: await semanaActual() };
});

// POST /api/flujos/semana/cerrar { semana }
export const cerrarSemana = responder('cerrar la semana', async (req) => {
  const semana = semanaPedida(req.body?.semana);
  const r = await calcularSemana(semana);
  if (r.cerrada) throw error('Esta semana ya está cerrada.', 409);
  if (!r.terminada) throw error('La semana todavía no termina. Si ya terminó, cambia arriba la fecha en que termina.');
  if (r.cuentas.some(c => !(c.a_cop > 0))) throw error('Falta la tasa del dólar o del bolívar.');
  const pesos = (v) => '$' + Math.round(v).toLocaleString('es-CO');
  if (Math.abs(r.reparto.mercado_cop - r.reposicion_semana.valor) > 100) throw error(`Para mercado repartiste ${pesos(r.reparto.mercado_cop)} y deben ser ${pesos(r.reposicion_semana.valor)}. Corrige el reparto o baja la reposición de la semana.`);
  if (Math.abs(r.reparto.pendiente_cop - r.nomina.pendiente) > 100) throw error(`Para pagos pendientes repartiste ${pesos(r.reparto.pendiente_cop)} y deben ser ${pesos(r.nomina.pendiente)}. Corrige el reparto o, si la plata no alcanza, baja la reposición de la semana.`);
  await guardarFila(semana, { estado: 'cerrada', resumen: JSON.stringify(r), fin_ms: String(r.fin_ms), cerrado_por: req.usuario?.nombre || null, cerrado_en: new Date().toISOString() });
  return { ...await calcularSemana(semana), actual: await semanaActual() };
});

// POST /api/flujos/semana/reabrir { semana } — solo la última cerrada (la siguiente arranca con su reparto)
export const reabrirSemana = responder('reabrir la semana', async (req) => {
  const semana = semanaPedida(req.body?.semana);
  if (!(await leerFila(semana))?.cerrada) throw error('Esta semana no está cerrada.');
  if ((await leerFila(masDias(semana, 7)))?.cerrada) throw error('Primero reabre la semana siguiente: arranca con el saldo de esta.', 409);
  await guardarFila(semana, { estado: 'abierta', resumen: null, fin_ms: null, cerrado_por: null, cerrado_en: null });
  return { ...await calcularSemana(semana), actual: await semanaActual() };
});

// PUT /api/flujos/empleados { empleados: [{ id?, nombre, area, salario, activo }] }
export const guardarEmpleados = responder('guardar empleados', async (req) => {
  if (!Array.isArray(req.body?.empleados) || req.body.empleados.length > 100) throw error('Lista de empleados inválida.');
  const usados = new Set();
  const lista = req.body.empleados.map((e, i) => {
    const nombre = String(e.nombre || '').trim().slice(0, 80);
    const salario = parseFloat(e.salario);
    if (!nombre) throw error('Cada empleado debe tener nombre.');
    if (!Number.isFinite(salario) || salario < 0) throw error(`El sueldo de ${nombre} no es válido.`);
    let id = /^e[a-z0-9]{1,30}$/.test(e.id || '') ? e.id : 'e' + Date.now().toString(36) + i;
    if (usados.has(id)) id += 'x' + i;
    usados.add(id);
    return { id, nombre, area: String(e.area || '').trim().slice(0, 40), salario, activo: e.activo !== false };
  });
  await db.execute('INSERT INTO configuracion (clave, valor) VALUES ($1, $2) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor', [CLAVE_EMPLEADOS, JSON.stringify(lista)]);
  return { ok: true, empleados: lista };
});
