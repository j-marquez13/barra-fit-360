// ============================================
// REVISIÓN DE UN CIERRE (solo administrador)
// Junta todos los pagos del turno, los compara con lo que anotó el cajero y explica cada
// diferencia buscando los errores típicos: ceros de menos, coma olvidada, el fondo contado como
// venta o abono, un pago anotado en otro método, un pago repetido, uno sin registrar en el
// sistema o uno que no se anotó. Lo que no tiene explicación puede ser un faltante real.
// El dueño cierra la revisión con un resultado y una nota.
// ============================================
import * as db from '../db.js';
import { isPostgres } from '../db.js';
import { toleranciaArqueo, horaLocal } from './cashierController.js';
import { lineasDeVentas, textoConPrecios, fechaCorta } from '../deudas.js';

const METODOS = [
  { metodo: 'Pago Móvil', moneda: 'VES', claves: ['Pago Móvil', 'Pago Movil'], nombre: 'Pago Móvil', declarado: 'declarado_pago_movil', lista: true },
  { metodo: 'Bancolombia', moneda: 'COP', claves: ['Bancolombia'], nombre: 'Bancolombia', declarado: 'declarado_bancolombia', lista: true },
  { metodo: 'Binance', moneda: 'USD', claves: ['Binance'], nombre: 'Binance', declarado: 'declarado_binance', lista: true },
  { metodo: 'Efectivo COP', moneda: 'COP', claves: ['Efectivo COP', 'Efectivo'], nombre: 'Efectivo pesos', declarado: 'declarado_efectivo_pesos', lista: false },
  { metodo: 'Efectivo USD', moneda: 'USD', claves: ['Efectivo USD', 'Efectivo'], nombre: 'Efectivo dólares', declarado: 'declarado_efectivo_usd', lista: false }
];
const RESULTADOS = ['cuadra', 'error_cajero', 'faltante_real', 'sobrante', 'pendiente'];

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
function fmt(v, moneda) {
  const n = Math.abs(Number(v) || 0);
  if (moneda === 'COP') return '$' + n.toLocaleString('es-CO', { maximumFractionDigits: 0 });
  const t = n.toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return moneda === 'VES' ? `Bs ${t}` : `US$${t}`;
}
// Tolerancia para emparejar UN pago escrito con UN pago del sistema
function tolPago(moneda, monto) {
  if (moneda === 'COP') return 100;
  if (moneda === 'VES') return Math.max(2, Math.abs(monto) * 0.003);
  return 0.05;
}
const parecido = (a, b, moneda) => Math.abs(a - b) <= tolPago(moneda, Math.max(Math.abs(a), Math.abs(b)));

async function cargarTurno(id) {
  const rows = await db.query("SELECT * FROM sesiones_caja WHERE id = $1 AND estado = 'Cerrada'", [id]);
  if (!rows.length) return null;
  const s = rows[0];
  // fecha_cierre se guarda en hora local; en SQLite los pagos están en UTC (+4 h)
  const hastaExpr = isPostgres() ? '$2::timestamp' : "datetime(replace(substr($2, 1, 19), 'T', ' '), '+4 hours')";
  const params = [s.fecha_apertura, s.fecha_cierre];
  const ventas = await db.query(`
    SELECT pv.id, pv.venta_id, pv.metodo_pago, pv.moneda, pv.monto_original, pv.monto_base, pv.referencia, pv.fecha
    FROM pagos_ventas pv JOIN ventas v ON v.id = pv.venta_id
    WHERE pv.fecha >= $1 AND pv.fecha <= ${hastaExpr} AND pv.metodo_pago != 'Crédito' AND v.tipo_transaccion != 'Anulada'
    ORDER BY pv.fecha, pv.id`, params);
  const abonos = await db.query(`
    SELECT pa.id, pa.abono_id, pa.metodo_pago, pa.moneda, pa.monto_original, pa.monto_base, pa.referencia, pa.fecha, c.nombre AS cliente
    FROM pagos_abonos pa JOIN abonos_credito a ON a.id = pa.abono_id LEFT JOIN clientes c ON c.id = a.cliente_id
    WHERE pa.fecha >= $1 AND pa.fecha <= ${hastaExpr}
    ORDER BY pa.fecha, pa.id`, params);
  const lineas = await lineasDeVentas([...new Set(ventas.map(v => Number(v.venta_id)))]);
  return { s, ventas, abonos, lineas };
}

/**
 * Arma la revisión: métodos, pagos del sistema, lo que anotó el cajero (emparejado) y hallazgos.
 */
export function armarRevision({ s, ventas, abonos, lineas }) {
  let det = null;
  try { det = s.detalle_declarado ? JSON.parse(s.detalle_declarado) : null; } catch (e) { det = null; }
  const tasaUsd = parseFloat(s.tasa_usd) || 0;
  const tasaVes = parseFloat(s.tasa_ves) || 0;
  const aCop = (v, moneda) => moneda === 'USD' ? v * tasaUsd : moneda === 'VES' ? v * tasaVes : v;
  const fondoCop = parseFloat(s.fondo_inicial_cop) || 0;
  const fondoUsd = parseFloat(s.fondo_inicial_usd) || 0;
  const hallazgos = [];
  const agregar = (tipo, nivel, metodo, texto, explica = 0) => hallazgos.push({ tipo, nivel, metodo, texto, explica });

  // 1. Pagos del sistema, cada uno en su método
  const metodoDe = (p) => METODOS.find(m => m.moneda === String(p.moneda || '').toUpperCase() && m.claves.includes(p.metodo_pago));
  const pagos = [
    ...ventas.map(p => ({ clave: 'v' + p.id, tipo: 'venta', ref_id: Number(p.venta_id), detalle: textoConPrecios(lineas[p.venta_id]) || `Venta #${p.venta_id}`, ...p })),
    ...abonos.map(p => ({ clave: 'a' + p.id, tipo: 'abono', ref_id: Number(p.abono_id), detalle: `Abono de ${String(p.cliente || 'cliente').trim()}`, ...p }))
  ].map(p => {
    const m = metodoDe(p);
    return {
      clave: p.clave, tipo: p.tipo, ref_id: p.ref_id, detalle: p.detalle,
      hora: horaLocal(p.fecha), metodo: m ? m.metodo : null, metodo_registrado: p.metodo_pago,
      moneda: String(p.moneda || '').toUpperCase(), monto: r2(p.monto_original), monto_cop: r2(p.monto_base),
      referencia: p.referencia || null, emparejado: false
    };
  });

  // 2. Método por método
  const metodos = [];
  const anotados = {};
  for (const m of METODOS) {
    const delMetodo = pagos.filter(p => p.metodo === m.metodo);
    const sisV = r2(delMetodo.filter(p => p.tipo === 'venta').reduce((s2, p) => s2 + p.monto, 0));
    const sisA = r2(delMetodo.filter(p => p.tipo === 'abono').reduce((s2, p) => s2 + p.monto, 0));
    const sistema = r2(sisV + sisA);
    const listaV = (det?.ventas?.[m.metodo] || []).map(Number).filter(v => v > 0);
    const listaA = (det?.abonos?.[m.metodo] || []).map(Number).filter(v => v > 0);
    const cajero = r2(parseFloat(s[m.declarado]) || 0);
    const dif = r2(cajero - sistema);
    const cuadra = Math.abs(dif) <= toleranciaArqueo(m.moneda, sistema);
    if (!sistema && !cajero) continue;
    metodos.push({
      metodo: m.metodo, nombre: m.nombre, moneda: m.moneda,
      sistema_ventas: sisV, sistema_abonos: sisA, sistema,
      cajero_ventas: det ? r2(listaV.reduce((a, b) => a + b, 0)) : null,
      cajero_abonos: det ? r2(listaA.reduce((a, b) => a + b, 0)) : null,
      cajero, diferencia: dif, diferencia_cop: r2(aCop(dif, m.moneda)), cuadra
    });

    // 2a. Emparejar lo que escribió el cajero con los pagos del sistema (pagos digitales)
    if (det && m.lista) {
      const escritos = [...listaV.map(v => ({ monto: v, seccion: 'ventas' })), ...listaA.map(v => ({ monto: v, seccion: 'abonos' }))]
        .map(e => ({ ...e, estado: null }));
      const libres = (seccion) => delMetodo.filter(p => !p.emparejado && (!seccion || (seccion === 'abonos' ? p.tipo === 'abono' : p.tipo === 'venta')));
      const pendientesEsc = () => escritos.filter(x => !x.estado);
      // Uno a uno: primero ventas con ventas y abonos con abonos; después en cualquier sección
      for (const pase of ['seccion', 'cualquiera']) for (const e of pendientesEsc()) {
        const p = libres(pase === 'seccion' ? e.seccion : null).find(x => parecido(e.monto, x.monto, m.moneda));
        if (p) { p.emparejado = true; e.estado = 'ok'; e.pago = p.clave; }
      }
      // Coma olvidada y ceros de menos
      for (const e of pendientesEsc()) {
        const conComa = libres().find(x => parecido(e.monto / 100, x.monto, m.moneda));
        const conCeros = m.moneda === 'COP' && e.monto < 1000 ? libres().find(x => parecido(e.monto * 1000, x.monto, m.moneda)) : null;
        if (conComa) {
          conComa.emparejado = true; e.estado = 'coma'; e.pago = conComa.clave;
          agregar('coma', 'error', m.metodo, `${m.nombre}: escribió ${fmt(e.monto, m.moneda)} y en el sistema hay ${fmt(conComa.monto, m.moneda)} (${conComa.detalle}). Olvidó la coma.`, aCop(e.monto - conComa.monto, m.moneda));
        } else if (conCeros) {
          conCeros.emparejado = true; e.estado = 'ceros'; e.pago = conCeros.clave;
          agregar('ceros', 'error', m.metodo, `${m.nombre}: escribió ${fmt(e.monto, m.moneda)} y en el sistema hay ${fmt(conCeros.monto, m.moneda)}. Le faltaron los ceros.`, aCop(e.monto - conCeros.monto, m.moneda));
        }
      }
      // Lo escrito es un pago que quedó registrado con un método que no corresponde a su moneda
      for (const e of pendientesEsc()) {
        const raro = pagos.find(p => !p.metodo && !p.emparejado && p.moneda === m.moneda && parecido(e.monto, p.monto, m.moneda));
        if (raro) {
          raro.emparejado = true; raro.metodo_probable = m.metodo; e.estado = 'metodo_raro'; e.pago = raro.clave;
          agregar('metodo_raro_es', 'error', m.metodo, `${m.nombre}: anotó ${fmt(e.monto, m.moneda)} y eso es el ${raro.detalle.toLowerCase()}, que quedó registrado como "${raro.metodo_registrado}" en ${raro.moneda}. Ese pago fue por ${m.nombre}: hay que corregir el método.`, aCop(e.monto, m.moneda));
        }
      }
      // Escribió el total en una sola línea en vez de pago por pago
      const U = pendientesEsc(), R = libres();
      if (U.length && R.length >= 2) {
        const sumU = U.reduce((a, e) => a + e.monto, 0), sumR = R.reduce((a, p) => a + p.monto, 0);
        if (Math.abs(sumU - sumR) <= toleranciaArqueo(m.moneda, sumR)) {
          U.forEach(e => { e.estado = 'suma'; });
          R.forEach(p => { p.emparejado = true; });
          agregar('suma', 'info', m.metodo, `${m.nombre}: escribió el total (${fmt(sumU, m.moneda)}) ${U.length === 1 ? 'en una sola línea' : `en ${U.length} líneas`} en vez de pago por pago, pero cuadra con los ${R.length} pagos del sistema.`, 0);
        } else if (U.length === 1 && U[0].monto > Math.max(...R.map(p => p.monto)) + tolPago(m.moneda, U[0].monto)) {
          U[0].estado = 'total';
          R.forEach(p => { p.emparejado = true; });
          agregar('total_linea', 'info', m.metodo, `${m.nombre}: escribió todo junto ${fmt(U[0].monto, m.moneda)} en una sola línea en vez de pago por pago. Los ${R.length} pagos del sistema suman ${fmt(sumR, m.moneda)}.`, 0);
          const falta = sumR - U[0].monto;
          if (falta > tolPago(m.moneda, falta)) {
            const p = R.find(x => parecido(x.monto, falta, m.moneda));
            if (p) {
              p.emparejado = false;
              agregar('no_anotado', 'error', m.metodo, `${m.nombre}: no sumó el pago de ${fmt(p.monto, m.moneda)} (${p.detalle}, ${p.hora}): falta justo eso. Búscalo en el banco.`, aCop(-p.monto, m.moneda));
              p.ya_avisado = true;
            }
          }
        }
      }
      for (const e of pendientesEsc()) {
        // ¿sumó dos pagos en una sola línea?
        const ls = libres();
        let suma = null;
        for (let i = 0; i < ls.length && !suma; i++) for (let j = i + 1; j < ls.length && !suma; j++) {
          if (parecido(e.monto, ls[i].monto + ls[j].monto, m.moneda)) suma = [ls[i], ls[j]];
        }
        if (suma) {
          suma.forEach(x => { x.emparejado = true; });
          e.estado = 'suma';
          agregar('suma', 'info', m.metodo, `${m.nombre}: escribió ${fmt(e.monto, m.moneda)} en una sola línea, que es la suma de 2 pagos (${fmt(suma[0].monto, m.moneda)} + ${fmt(suma[1].monto, m.moneda)}). Está bien, pero deben ir uno por uno.`, 0);
          continue;
        }
        const repetido = escritos.find(o => o !== e && o.estado === 'ok' && parecido(o.monto, e.monto, m.moneda));
        if (repetido) {
          e.estado = 'repetido';
          agregar('repetido', 'error', m.metodo, `${m.nombre}: anotó dos veces ${fmt(e.monto, m.moneda)} y en el sistema ese pago está una sola vez.`, aCop(e.monto, m.moneda));
          continue;
        }
        e.estado = 'sin_registrar';
        agregar('sin_registrar', 'alerta', m.metodo, `${m.nombre}: anotó un pago de ${fmt(e.monto, m.moneda)} que no está en el sistema. ¿Un cobro que no se registró? Revisa en el banco de quién es.`, aCop(e.monto, m.moneda));
      }
      for (const p of delMetodo.filter(x => !x.emparejado && !x.ya_avisado)) {
        agregar('no_anotado', 'error', m.metodo, `${m.nombre}: en el sistema hay ${fmt(p.monto, m.moneda)} (${p.detalle}, ${p.hora}) que no anotó en el cierre. Búscalo en el banco.`, aCop(-p.monto, m.moneda));
      }
      delMetodo.forEach(p => { delete p.ya_avisado; });
      anotados[m.metodo] = escritos.map(e => ({ monto: e.monto, seccion: e.seccion, estado: e.estado, pago: e.pago || null }));
    } else if (det) {
      anotados[m.metodo] = [...listaV.map(v => ({ monto: v, seccion: 'ventas', estado: 'total' })), ...listaA.map(v => ({ monto: v, seccion: 'abonos', estado: 'total' }))];
    }

    // 2b. Efectivo y totales: ceros, fondo
    if (!cuadra) {
      const sinCeros = (escrito, real) => m.moneda === 'COP' && escrito > 0 && real > 0 && Math.abs(escrito * 1000 - real) <= Math.max(1000, real * 0.01);
      if (det && !m.lista) {
        // Efectivo: el cajero escribe un total en ventas y otro en abonos; se revisa cada uno
        for (const [seccion, escrito, real] of [['ventas', listaV.reduce((a, b) => a + b, 0), sisV], ['abonos', listaA.reduce((a, b) => a + b, 0), sisA]]) {
          if (sinCeros(escrito, real)) {
            agregar('ceros', 'error', m.metodo, `${m.nombre} (${seccion}): escribió ${fmt(escrito, 'COP')} y el sistema tiene ${fmt(real, 'COP')}. Le faltaron los ceros.`, aCop(escrito - real, m.moneda));
          }
        }
      } else if (sinCeros(cajero, sistema)) {
        agregar('ceros', 'error', m.metodo, `${m.nombre}: escribió ${fmt(cajero, 'COP')} y el sistema tiene ${fmt(sistema, 'COP')}. Le faltaron los ceros.`, aCop(dif, m.moneda));
      }
      const fondo = m.metodo === 'Efectivo COP' ? fondoCop : m.metodo === 'Efectivo USD' ? fondoUsd : 0;
      const enAbonos = (m.metodo === 'Efectivo COP' || m.metodo === 'Efectivo USD') && fondo > 0 && listaA.some(v => parecido(v, fondo, m.moneda));
      if (enAbonos) {
        agregar('fondo_en_abonos', 'error', m.metodo, `${m.nombre}: anotó ${fmt(fondo, m.moneda)} como abono y es justo el fondo de caja. El fondo no va en abonos.`, aCop(fondo, m.moneda));
      } else if (fondo > 0 && dif > 0 && Math.abs(dif - fondo) <= (m.moneda === 'COP' ? 1000 : 0.5)) {
        agregar('fondo', 'error', m.metodo, `${m.nombre}: sobran ${fmt(dif, m.moneda)}, justo el fondo de caja. Contó el fondo junto con las ventas.`, aCop(fondo, m.moneda));
      }
    }

    if (!cuadra && !m.lista) {
      for (const raro of pagos.filter(p => !p.metodo && !p.emparejado && p.moneda === m.moneda)) {
        if (dif > 0 && dif + tolPago(m.moneda, raro.monto) >= raro.monto) {
          raro.emparejado = true; raro.metodo_probable = m.metodo;
          agregar('metodo_raro_es', 'error', m.metodo, `${m.nombre}: sobran ${fmt(dif, m.moneda)} y ${fmt(raro.monto, m.moneda)} de eso es el ${raro.detalle.toLowerCase()}, que quedó registrado como "${raro.metodo_registrado}" en ${raro.moneda}. Lo más seguro es que fue ${m.nombre}: hay que corregir el método.`, aCop(raro.monto, m.moneda));
        }
      }
    }

    // 2c. Ventas y abonos mezclados (el total del método cuadra o no, pero lo repartió mal)
    if (det) {
      const difV = r2(listaV.reduce((a, b) => a + b, 0) - sisV);
      const difA = r2(listaA.reduce((a, b) => a + b, 0) - sisA);
      const tol = toleranciaArqueo(m.moneda, sistema);
      if (Math.abs(difV) > tol && Math.abs(difA) > tol && Math.sign(difV) !== Math.sign(difA) && Math.min(Math.abs(difV), Math.abs(difA)) / Math.max(Math.abs(difV), Math.abs(difA)) >= 0.5) {
        agregar('mezcla', 'info', m.metodo, `${m.nombre}: mezcló ventas y abonos (puso ${fmt(Math.abs(difV), m.moneda)} ${difV > 0 ? 'de más en ventas y de menos en abonos' : 'de menos en ventas y de más en abonos'}). Por método, el total ${cuadra ? 'sí cuadra' : 'no cuadra'}.`, 0);
      }
    }
  }

  // 3 y 4. Lo que queda sin explicar en cada método (después de los errores encontrados arriba).
  // Si en un método sobra lo mismo que falta en otro, parece un pago anotado en el método equivocado
  // (para ese cruce no cuenta "no lo anotó": el pago pudo quedar anotado en el otro método).
  const tasaDe = (moneda) => moneda === 'USD' ? tasaUsd : moneda === 'VES' ? tasaVes : 1;
  const enSuMoneda = (cop, moneda) => { const tz = tasaDe(moneda); return tz ? cop / tz : cop; };
  const umbral = (p) => Math.max(1000, Math.abs(p.x.diferencia_cop) * 0.05);
  const info = metodos.filter(x => !x.cuadra).map(x => {
    const hs = hallazgos.filter(h => h.metodo === x.metodo);
    const explica = hs.reduce((s2, h) => s2 + (h.explica || 0), 0);
    const explicaCruce = hs.filter(h => h.tipo !== 'no_anotado').reduce((s2, h) => s2 + (h.explica || 0), 0);
    return { x, explica, resto: x.diferencia_cop - explica, restoCruce: x.diferencia_cop - explicaCruce };
  });
  const candidatos = info.filter(p => Math.abs(p.restoCruce) > umbral(p));
  for (let i = 0; i < candidatos.length; i++) for (let j = i + 1; j < candidatos.length; j++) {
    const a = candidatos[i], b = candidatos[j];
    if (a.cruzado || b.cruzado || Math.sign(a.restoCruce) === Math.sign(b.restoCruce)) continue;
    if (Math.abs(a.restoCruce + b.restoCruce) <= Math.max(1000, Math.abs(a.restoCruce) * 0.03)) {
      const falta = a.restoCruce < 0 ? a : b, sobra = a.restoCruce < 0 ? b : a;
      agregar('metodo_cruzado', 'error', `${falta.x.metodo}/${sobra.x.metodo}`,
        `Parece que un pago de unos ${fmt(Math.abs(falta.restoCruce), 'COP')} lo anotó en ${sobra.x.nombre} y era de ${falta.x.nombre}: en ${falta.x.nombre} faltan ${fmt(enSuMoneda(falta.restoCruce, falta.x.moneda), falta.x.moneda)} y en ${sobra.x.nombre} sobran ${fmt(enSuMoneda(sobra.restoCruce, sobra.x.moneda), sobra.x.moneda)}.`, 0);
      a.cruzado = b.cruzado = true;
    }
  }
  for (const p of info.filter(p => !p.cruzado && Math.abs(p.resto) > umbral(p))) {
    const { x, explica, resto } = p;
    agregar('sin_explicar', resto < 0 ? 'alerta' : 'info', x.metodo,
      explica
        ? `${x.nombre}: después de lo de arriba, todavía ${resto < 0 ? 'faltan' : 'sobran'} unos ${fmt(enSuMoneda(resto, x.moneda), x.moneda)} y no encontré explicación. ${resto < 0 ? 'Puede ser un faltante real o un pago que se registró mal.' : 'Puede ser un pago que no se registró en el sistema.'}`
        : `${x.nombre}: ${x.diferencia < 0 ? 'faltan' : 'sobran'} ${fmt(x.diferencia, x.moneda)} y no encontré explicación. ${resto < 0 ? 'Puede ser un faltante real o un pago que se registró mal.' : 'Puede ser un pago que no se registró en el sistema.'}`, 0);
  }
  for (const p of pagos.filter(x => !x.metodo && !x.emparejado)) {
    agregar('metodo_raro', 'error', p.metodo_registrado,
      `${p.detalle}: quedó registrado como "${p.metodo_registrado}" pero en ${p.moneda} (${fmt(p.monto, p.moneda)}). El método no corresponde a la moneda, así que no entra en ningún método del cierre.`, 0);
  }
  if (![1, true, '1', 't'].includes(s.fondo_completo)) agregar('fondo_incompleto', 'alerta', null, 'El cajero marcó el fondo como INCOMPLETO.', 0);
  if (!det) agregar('sin_detalle', 'info', null, 'Este cierre es de antes del cierre a ciegas: solo hay totales por método, sin la lista de pagos que escribió el cajero.', 0);
  if (!hallazgos.some(h => h.nivel !== 'info') && metodos.every(x => x.cuadra)) agregar('cuadra', 'ok', null, '✅ El cierre cuadra en todos los métodos.', 0);

  let revision = null;
  try { revision = s.revision ? JSON.parse(s.revision) : null; } catch (e) { revision = null; }
  return {
    turno: {
      id: s.id, turno: s.turno, cajero: s.nombre_cajero || 'Cajero', fecha_txt: fechaCorta(s.fecha_apertura),
      hora_apertura: horaLocal(s.fecha_apertura), hora_cierre: horaLocal(s.fecha_cierre),
      fondo_cop: fondoCop, fondo_usd: fondoUsd, fondo_completo: [1, true, '1', 't'].includes(s.fondo_completo),
      tasas: { USD: tasaUsd, VES: tasaVes }, no_cuadraba: det?.no_cuadraba || []
    },
    metodos: metodos.map(({ explicado, ...x }) => x),
    pagos,
    anotados,
    hallazgos: hallazgos
      .map((h, i) => ({ ...h, i }))
      .sort((a, b) => (['alerta', 'error', 'info', 'ok'].indexOf(a.nivel) - ['alerta', 'error', 'info', 'ok'].indexOf(b.nivel)) || a.i - b.i)
      .map(({ explica, i, ...h }) => h),
    diferencia_total: r2(parseFloat(s.diferencia_caja) || 0),
    revision
  };
}

// GET /api/admin/cierres/turno/:id/revision
export async function revisionCierre(req, res) {
  try {
    const datos = await cargarTurno(req.params.id);
    if (!datos) return res.status(404).json({ error: 'Turno no encontrado o aún abierto.' });
    return res.json(armarRevision(datos));
  } catch (error) {
    console.error('Error armando la revisión del cierre:', error);
    return res.status(500).json({ error: 'Error al revisar el cierre.' });
  }
}

// POST /api/admin/cierres/turno/:id/revision  { resultado, monto_real, nota, vistos: [claves] }
export async function guardarRevisionCierre(req, res) {
  try {
    const { resultado, nota, vistos } = req.body || {};
    if (!RESULTADOS.includes(resultado)) return res.status(400).json({ error: 'Elige el resultado de la revisión.' });
    const montoReal = parseFloat(req.body.monto_real);
    if (['faltante_real', 'sobrante'].includes(resultado) && !(montoReal > 0)) {
      return res.status(400).json({ error: 'Escribe cuánto faltó o sobró de verdad (en pesos).' });
    }
    const rows = await db.query("SELECT id FROM sesiones_caja WHERE id = $1 AND estado = 'Cerrada'", [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Turno no encontrado o aún abierto.' });
    const revision = {
      resultado,
      monto_real: ['faltante_real', 'sobrante'].includes(resultado) ? r2(montoReal) : 0,
      nota: String(nota || '').trim().slice(0, 1000),
      vistos: Array.isArray(vistos) ? vistos.filter(v => /^[va]\d+$/.test(String(v))).slice(0, 500) : [],
      por: req.usuario?.nombre || 'Administrador',
      fecha: new Date().toISOString()
    };
    await db.execute('UPDATE sesiones_caja SET revision = $1 WHERE id = $2', [JSON.stringify(revision), req.params.id]);
    return res.json({ ok: true, revision });
  } catch (error) {
    console.error('Error guardando la revisión del cierre:', error);
    return res.status(500).json({ error: 'Error al guardar la revisión.' });
  }
}
