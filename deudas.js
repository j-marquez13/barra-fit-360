// ============================================
// DEUDAS DE CLIENTES, COMPRA POR COMPRA
// Lo usan el cobro de abonos, el recibo por WhatsApp, las deudas por antigüedad y los
// recordatorios de cobro. Los montos salen de cada venta (lo que costó de verdad ese día).
// ============================================
import * as db from './db.js';

export const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

// PostgreSQL devuelve Date; SQLite guarda texto en UTC ("2026-11-14 18:04:00")
function aFecha(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(db.isPostgres() || /[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z');
  return isNaN(d) ? null : d;
}

// Fecha de Venezuela para mostrar: 14/11/26
export function fechaCorta(v) {
  const d = aFecha(v);
  if (!d) return v ? String(v) : '';
  return d.toLocaleString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit', year: '2-digit' });
}

// Fecha y hora de Venezuela: 14/11/26 18:04
export function fechaHoraCorta(v) {
  const d = aFecha(v);
  if (!d) return v ? String(v) : '';
  return d.toLocaleString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

// Días desde una fecha hasta hoy
export function diasDesde(v) {
  const d = aFecha(v);
  return d ? Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000)) : null;
}

// "[DEUDA MANUAL] Fiado de ayer - Registrada el 2026-…" -> "Fiado de ayer"
export function notaDeuda(notas) {
  const t = String(notas || '').replace(/^\[DEUDA MANUAL\]\s*/, '').replace(/\s*-\s*Registrada el .*$/, '').trim();
  return t && t !== 'Sin notas' ? t : 'Deuda anotada a mano';
}

const pesos = (n) => '$' + Number(r2(n)).toLocaleString('es-CO', { maximumFractionDigits: 2 });
const cant = (n) => Number(parseFloat(n).toFixed(2)).toLocaleString('es-CO');

// ---- De qué es cada batido ----
// Cada línea de venta de un batido guarda las recetas base elegidas (receta_base_ids) o los
// ingredientes del combinado (insumos_manuales). Con eso se arma "Fresa + Leche entera".
export async function nombresOpciones(q = db.query) {
  const rb = await q('SELECT id, nombre FROM recetas_base');
  const ins = await q('SELECT id, nombre FROM insumos');
  return { rb: new Map(rb.map(x => [Number(x.id), x.nombre])), ins: new Map(ins.map(x => [Number(x.id), x.nombre])) };
}
// "batido de fresa" -> "Fresa", "Fresas (65GR)" -> "Fresas", "Leche Almendra (150ML) 21 unds" -> "Leche Almendra"
export function limpiarOpcion(t) {
  const s = String(t || '').replace(/\(.*?\)/g, '').replace(/\b\d+\s*unds?\b/gi, '')
    .replace(/^\s*(batido|merengada)\s+(de\s+)?/i, '').replace(/\s+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}
const listaJson = (v) => { if (!v) return []; if (Array.isArray(v)) return v; try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch (e) { return []; } };
export function idsOpciones(linea) {
  return {
    recetas: listaJson(linea.receta_base_ids).map(Number).filter(Boolean),
    insumos: listaJson(linea.insumos_manuales).map(x => Number(x && typeof x === 'object' ? x.insumo_id : x)).filter(Boolean)
  };
}
export function opcionesDeLinea(linea, nombres) {
  if (!nombres) return '';
  const { recetas, insumos } = idsOpciones(linea);
  const partes = [...recetas.map(id => nombres.rb.get(id)), ...insumos.map(id => nombres.ins.get(id))]
    .filter(Boolean).map(limpiarOpcion).filter(Boolean);
  return [...new Set(partes)].join(' + ');
}

// Productos de cada venta con lo que costaron EN ESA VENTA y de qué era cada batido:
// { venta_id: [{ cantidad, nombre, subtotal, opciones }] }
export async function lineasDeVentas(ids, q = db.query) {
  if (!ids.length) return {};
  const marcas = ids.map((_, i) => '$' + (i + 1)).join(', ');
  const filas = await q(`
    SELECT dv.venta_id, p.nombre, dv.cantidad, dv.subtotal, dv.receta_base_ids, dv.insumos_manuales
    FROM detalle_ventas dv JOIN productos p ON p.id = dv.producto_id
    WHERE dv.venta_id IN (${marcas}) ORDER BY dv.id`, ids);
  const nombres = filas.some(f => f.receta_base_ids || f.insumos_manuales) ? await nombresOpciones(q) : null;
  const out = {};
  for (const f of filas) {
    const lista = (out[f.venta_id] = out[f.venta_id] || []);
    const nombre = String(f.nombre).trim();
    const opciones = opcionesDeLinea(f, nombres);
    const igual = lista.find(l => l.nombre === nombre && l.opciones === opciones);
    if (igual) { igual.cantidad += parseFloat(f.cantidad) || 0; igual.subtotal += parseFloat(f.subtotal) || 0; }
    else lista.push({ cantidad: parseFloat(f.cantidad) || 0, nombre, subtotal: parseFloat(f.subtotal) || 0, opciones });
  }
  return out;
}
const nombreConOpciones = (l) => `${l.nombre}${l.opciones ? ` (${l.opciones})` : ''}`;

// "2 Agua, 1 Batido (Fresa + Leche entera)" (sin precios, para listas cortas)
export function textoSinPrecios(lineas) {
  return (lineas || []).map(l => `${cant(l.cantidad)} ${nombreConOpciones(l)}`).join(', ');
}
export async function productosDeVentas(ids, q = db.query) {
  const lineas = await lineasDeVentas(ids, q);
  return Object.fromEntries(Object.entries(lineas).map(([k, v]) => [k, textoSinPrecios(v)]));
}

// "1 Batido (Fresa + Leche entera) $16.000, 2 Agua $6.000" (con lo que costó cada cosa en esa venta)
export function textoConPrecios(lineas) {
  return (lineas || []).map(l => `${cant(l.cantidad)} ${nombreConOpciones(l)} ${pesos(l.subtotal)}`).join(', ');
}

/**
 * Núcleo: con el saldo del cliente, sus compras a crédito, deudas anotadas a mano, abonos y a
 * qué se aplicó cada abono, calcula cuánto falta de cada compra (lo más viejo primero).
 * - Los abonos nuevos guardan a qué compras se aplicaron (abonos_aplicaciones).
 * - Los abonos viejos, sin ese dato, se reparten de lo más viejo a lo más nuevo.
 * - El saldo del cliente manda: si debe más de lo que explican las compras, la diferencia es
 *   "deuda anterior"; si debe menos, se da por pagado lo más viejo.
 */
function calcularPendientes({ saldo, ventas, deudas, abonos, aplic }) {
  const items = [
    ...ventas.map(v => ({ tipo: 'venta', id: Number(v.id), fecha: v.fecha, monto: parseFloat(v.monto) || 0 })),
    ...deudas.map(d => ({ tipo: 'deuda', id: Number(d.id), fecha: d.fecha, monto: -(parseFloat(d.monto_total_cop) || 0), notas: d.notas }))
  ].sort((a, b) => ((aFecha(a.fecha) || 0) - (aFecha(b.fecha) || 0)) || (a.id - b.id));
  items.forEach(i => { i.pagado = 0; });
  const porClave = new Map(items.map(i => [`${i.tipo}:${i.id}`, i]));

  let bolsa = abonos.reduce((s, a) => s + (parseFloat(a.monto_total_cop) || 0), 0); // abonos sin repartir
  for (const ap of aplic) {
    const m = parseFloat(ap.monto_cop) || 0;
    const it = porClave.get(`${ap.tipo}:${Number(ap.ref_id)}`);
    if (it) { it.pagado += m; bolsa -= m; }
    else if (ap.tipo === 'saldo') bolsa -= m; // pagó la deuda anterior (sin detalle)
    // aplicado a una venta que después se anuló: esa plata vuelve a la bolsa
  }
  for (const it of items) { // abonos viejos: de lo más viejo a lo más nuevo
    const usa = Math.min(Math.max(0, it.monto - it.pagado), Math.max(0, bolsa));
    it.pagado += usa;
    bolsa -= usa;
  }
  items.forEach(it => { it.falta = Math.max(0, it.monto - it.pagado); });

  const sumaFalta = items.reduce((s, i) => s + i.falta, 0);
  let anterior = 0;
  if (saldo - sumaFalta > 0.005) anterior = saldo - sumaFalta;
  else if (sumaFalta - Math.max(0, saldo) > 0.005) {
    let sobra = sumaFalta - Math.max(0, saldo);
    for (const it of items) { const quita = Math.min(it.falta, sobra); it.falta -= quita; sobra -= quita; }
  }
  return { pendientes: items.filter(i => i.falta > 0.005), anterior };
}

const SQL_VENTAS_CREDITO = `
  SELECT v.cliente_id, v.id, v.fecha, SUM(pv.monto_base) AS monto
  FROM ventas v JOIN pagos_ventas pv ON pv.venta_id = v.id
  WHERE pv.metodo_pago = 'Crédito' AND v.tipo_transaccion != 'Anulada' AND v.cliente_id IS NOT NULL`;

// Lo que debe un cliente, compra por compra, con la descripción de cada una
export async function pendientesCliente(clienteId, q = db.query) {
  const cli = await q('SELECT id, saldo_deudor FROM clientes WHERE id = $1', [clienteId]);
  if (!cli.length) return null;
  const saldo = parseFloat(cli[0].saldo_deudor) || 0;
  const { pendientes, anterior } = calcularPendientes({
    saldo,
    ventas: await q(`${SQL_VENTAS_CREDITO} AND v.cliente_id = $1 GROUP BY v.cliente_id, v.id, v.fecha`, [clienteId]),
    deudas: await q('SELECT id, fecha, monto_total_cop, notas FROM abonos_credito WHERE cliente_id = $1 AND monto_total_cop < 0', [clienteId]),
    abonos: await q('SELECT id, monto_total_cop FROM abonos_credito WHERE cliente_id = $1 AND monto_total_cop > 0', [clienteId]),
    aplic: await q(`SELECT ap.tipo, ap.ref_id, ap.monto_cop FROM abonos_aplicaciones ap
                    JOIN abonos_credito a ON a.id = ap.abono_id WHERE a.cliente_id = $1`, [clienteId])
  });
  const lineas = await lineasDeVentas(pendientes.filter(p => p.tipo === 'venta').map(p => p.id), q);
  const lista = pendientes.map(p => ({
    tipo: p.tipo,
    id: p.id,
    fecha_txt: fechaCorta(p.fecha),
    dias: diasDesde(p.fecha),
    monto: r2(p.monto),
    falta: r2(p.falta),
    descripcion: p.tipo === 'venta'
      ? (textoSinPrecios(lineas[p.id]) || 'Compra a crédito')
      : notaDeuda(p.notas),
    productos: p.tipo === 'venta' ? (lineas[p.id] || []) : []
  }));
  if (anterior > 0.005) {
    lista.unshift({ tipo: 'saldo', id: 0, fecha_txt: '', dias: null, monto: r2(anterior), falta: r2(anterior), descripcion: 'Deuda anterior (sin detalle de productos)', productos: [] });
  }
  return { saldo: r2(saldo), pendientes: lista, total: r2(lista.reduce((s, p) => s + p.falta, 0)) };
}

// Lo mismo para todos los clientes que deben, con pocas consultas: Map cliente_id -> { saldo, pendientes, anterior }
export async function pendientesTodos(q = db.query) {
  const clientes = await q('SELECT id, nombre, telefono, saldo_deudor FROM clientes WHERE saldo_deudor > 0');
  if (!clientes.length) return new Map();
  const ventas = await q(`${SQL_VENTAS_CREDITO} GROUP BY v.cliente_id, v.id, v.fecha`);
  const deudas = await q('SELECT cliente_id, id, fecha, monto_total_cop, notas FROM abonos_credito WHERE monto_total_cop < 0');
  const abonos = await q('SELECT cliente_id, id, monto_total_cop FROM abonos_credito WHERE monto_total_cop > 0');
  const aplic = await q('SELECT a.cliente_id, ap.tipo, ap.ref_id, ap.monto_cop FROM abonos_aplicaciones ap JOIN abonos_credito a ON a.id = ap.abono_id');
  const de = (filas, id) => filas.filter(f => Number(f.cliente_id) === Number(id));
  const out = new Map();
  for (const c of clientes) {
    const saldo = parseFloat(c.saldo_deudor) || 0;
    const { pendientes, anterior } = calcularPendientes({ saldo, ventas: de(ventas, c.id), deudas: de(deudas, c.id), abonos: de(abonos, c.id), aplic: de(aplic, c.id) });
    out.set(Number(c.id), { cliente: c, saldo, pendientes, anterior });
  }
  return out;
}

// Detalle para el recordatorio de cobro: { cliente_id: ["• 03/11/26: 1 Batido de fresa $16.000", ...] }
export async function detalleRecordatorio(maxLineas = 8, q = db.query) {
  const todos = await pendientesTodos(q);
  const ids = [...todos.values()].flatMap(t => t.pendientes.filter(p => p.tipo === 'venta').map(p => p.id));
  const lineas = await lineasDeVentas(ids, q);
  const out = {};
  for (const [id, t] of todos) {
    const filas = [];
    if (t.anterior > 0.005) filas.push(`• Deuda anterior: ${pesos(t.anterior)}`);
    for (const p of t.pendientes) {
      const que = p.tipo === 'venta' ? (textoConPrecios(lineas[p.id]) || 'Compra a crédito') : notaDeuda(p.notas);
      const parcial = p.falta < p.monto - 0.5 ? ` — te falta ${pesos(p.falta)}` : '';
      filas.push(`• ${fechaCorta(p.fecha)}: ${que}${parcial}`);
    }
    out[id] = filas.length > maxLineas ? [...filas.slice(0, maxLineas), `• …y ${filas.length - maxLineas} más`] : filas;
  }
  return out;
}

// Texto del recibo de un abono, con lo que pagó (método, moneda, referencia) y qué compras canceló
// con lo que costó cada cosa en esa venta. Devuelve { texto, telefono, cliente } o null.
export async function textoReciboAbono(abonoId, q = db.query) {
  const ab = await q(`SELECT a.id, a.cliente_id, a.monto_total_cop, a.fecha, c.nombre, c.telefono
                      FROM abonos_credito a JOIN clientes c ON c.id = a.cliente_id WHERE a.id = $1`, [abonoId]);
  if (!ab.length || parseFloat(ab[0].monto_total_cop) <= 0) return null;
  const a = ab[0];
  const pagos = await q('SELECT metodo_pago, moneda, monto_original, monto_base, referencia FROM pagos_abonos WHERE abono_id = $1 ORDER BY id', [abonoId]);
  const aplic = await q('SELECT tipo, ref_id, monto_cop FROM abonos_aplicaciones WHERE abono_id = $1 ORDER BY id', [abonoId]);
  const idsVentas = aplic.filter(x => x.tipo === 'venta').map(x => Number(x.ref_id));
  const lineas = await lineasDeVentas(idsVentas, q);
  const ventas = idsVentas.length
    ? await q(`${SQL_VENTAS_CREDITO.replace('v.cliente_id IS NOT NULL', `v.id IN (${idsVentas.map((_, i) => '$' + (i + 1)).join(', ')})`)} GROUP BY v.cliente_id, v.id, v.fecha`, idsVentas)
    : [];
  const ventaPorId = new Map(ventas.map(v => [Number(v.id), v]));
  const deudas = new Map((await q('SELECT id, fecha, monto_total_cop, notas FROM abonos_credito WHERE cliente_id = $1 AND monto_total_cop < 0', [a.cliente_id])).map(d => [Number(d.id), d]));
  const despues = await pendientesCliente(a.cliente_id, q);
  const faltaDe = new Map((despues?.pendientes || []).map(p => [`${p.tipo}:${p.id}`, p.falta]));

  const moneda = (m, v) => m === 'VES' ? `Bs ${Number(v).toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : m === 'USD' ? `US$${Number(v).toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : pesos(v);
  const lineasPago = pagos.map(p => `• ${p.metodo_pago}: ${moneda(p.moneda, p.monto_original)}${p.moneda !== 'COP' ? ` (= ${pesos(p.monto_base)})` : ''}${p.referencia ? ` · Ref. ${p.referencia}` : ''}`);
  const lineasCancelo = aplic.map(x => {
    const m = parseFloat(x.monto_cop) || 0;
    const falta = faltaDe.get(`${x.tipo}:${Number(x.ref_id)}`) || 0;
    const estado = falta > 0.5 ? ` → abonaste ${pesos(m)}, quedan ${pesos(falta)}` : ` → ✅ pagada${m > 0.5 ? ` (${pesos(m)})` : ''}`;
    if (x.tipo === 'venta') {
      const v = ventaPorId.get(Number(x.ref_id));
      return `• Compra del ${fechaCorta(v?.fecha)}: ${textoConPrecios(lineas[x.ref_id]) || 'compra a crédito'}${estado}`;
    }
    if (x.tipo === 'deuda') {
      const d = deudas.get(Number(x.ref_id));
      return `• ${notaDeuda(d?.notas)} (${fechaCorta(d?.fecha)})${estado}`;
    }
    return `• Deuda anterior${estado}`;
  });
  const saldo = despues ? despues.saldo : 0;
  const cierre = saldo > 0.5 ? `*Te queda pendiente:* ${pesos(saldo)}` : saldo < -0.5 ? `*Saldo a favor:* ${pesos(-saldo)} (se descuenta en tu próxima compra)` : '*¡Quedaste al día!* No debes nada. 🎉';

  const texto = `🧾 *Recibo de abono* — Fit 360

Hola ${String(a.nombre).trim()}, recibimos tu abono. ¡Gracias! 🩵

• Fecha: ${fechaHoraCorta(a.fecha)}
• Total abonado: *${pesos(a.monto_total_cop)}*

*Pagaste con:*
${lineasPago.join('\n')}
${lineasCancelo.length ? `\n*Con esto pagaste:*\n${lineasCancelo.join('\n')}\n` : ''}
${cierre}

Si ves algo que no cuadra, escríbenos y lo revisamos.`;
  return { texto, telefono: a.telefono || '', cliente: String(a.nombre).trim() };
}
