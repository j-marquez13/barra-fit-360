import * as db from '../db.js';
import { localDate, localNow, dateExpr, dateAgo, isPostgres } from '../db.js';
import { nombresOpciones, opcionesDeLinea, idsOpciones, limpiarOpcion } from '../deudas.js';
import { resumenTurno, fechaLocal } from './cashierController.js';

// Fecha y hora de Venezuela para mostrar (PostgreSQL guarda hora local; SQLite, UTC)
function fechaHora(v) {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(isPostgres() || /[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z');
  if (isNaN(d)) return String(v);
  return d.toLocaleString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

/**
 * Ventas a crédito con el nombre del cliente (quién quedó debiendo) y sus productos.
 * Devuelve { ventas: [...], por_cliente: [...] } para los reportes y el ticket de cierre.
 */
export async function ventasACredito(where, params, join = '') {
  const filas = await db.query(`
    SELECT v.id AS venta_id, v.fecha, v.cliente_id, c.nombre AS cliente, c.saldo_deudor, SUM(pv.monto_base) AS monto
    FROM pagos_ventas pv JOIN ventas v ON pv.venta_id = v.id ${join}
    LEFT JOIN clientes c ON c.id = v.cliente_id
    WHERE ${where} AND v.tipo_transaccion = 'Venta' AND pv.metodo_pago = 'Crédito'
    GROUP BY v.id, v.fecha, v.cliente_id, c.nombre, c.saldo_deudor
    ORDER BY v.fecha ASC`, params);
  const productos = {};
  if (filas.length) {
    const ids = filas.map(f => Number(f.venta_id));
    const det = await db.query(`SELECT dv.venta_id, dv.cantidad, p.nombre, dv.receta_base_ids, dv.insumos_manuales FROM detalle_ventas dv JOIN productos p ON p.id = dv.producto_id
      WHERE dv.venta_id IN (${ids.map((_, i) => '$' + (i + 1)).join(', ')})`, ids);
    const nombres = det.some(d => d.receta_base_ids || d.insumos_manuales) ? await nombresOpciones() : null;
    for (const d of det) {
      const op = opcionesDeLinea(d, nombres);
      (productos[d.venta_id] = productos[d.venta_id] || []).push(`${parseFloat(d.cantidad)}x ${d.nombre}${op ? ` (${op})` : ''}`);
    }
  }
  const ventas = filas.map(f => ({
    venta_id: f.venta_id, fecha: fechaHora(f.fecha), cliente: f.cliente || 'Sin cliente', cliente_id: f.cliente_id,
    monto: parseFloat(f.monto) || 0, productos: (productos[f.venta_id] || []).join(', ')
  }));
  const grupos = {};
  for (const f of filas) {
    const k = f.cliente_id || 0;
    grupos[k] = grupos[k] || { cliente: f.cliente || 'Sin cliente', cliente_id: f.cliente_id, ventas: 0, total: 0, debe_hoy: f.saldo_deudor !== null && f.saldo_deudor !== undefined ? parseFloat(f.saldo_deudor) : null };
    grupos[k].ventas++;
    grupos[k].total += parseFloat(f.monto) || 0;
  }
  return { ventas, por_cliente: Object.values(grupos).sort((a, b) => b.total - a.total) };
}

/**
 * Controlador de Reportes — Cierre Diario, Cierre Semanal e Historial
 */

// GET /api/reportes/cierre-diario — Resumen del día actual
export async function cierreDiario(req, res) {
  try {
    const fecha = req.query.fecha || localDate();
    const tasaCierreUsd = parseFloat(req.query.tasa_usd) || null;
    const tasaCierreVes = parseFloat(req.query.tasa_ves) || null;
    const isPg = !!(process.env.DATABASE_URL || process.env.PGHOST);
    const dateFilter = `${dateExpr('v.fecha')} = $1`;

    // 1. Total de ventas del día
    const ventasResumen = await db.query(`
      SELECT 
        COUNT(DISTINCT v.id) as total_transacciones,
        COALESCE(SUM(v.total), 0) as total_ventas_cop
      FROM ventas v
      WHERE ${dateFilter} AND v.tipo_transaccion = 'Venta'
    `, [fecha]);

    // 1.1 Ventas a crédito (cuentas por cobrar) del día
    const creditoResumen = await db.query(`
      SELECT COALESCE(SUM(pv.monto_base), 0) as total_credito_cop
      FROM pagos_ventas pv JOIN ventas v ON pv.venta_id = v.id
      WHERE ${dateFilter} AND v.tipo_transaccion = 'Venta' AND pv.metodo_pago = 'Crédito'
    `, [fecha]);

    // 2. Desglose por método de pago, separando Ventas (contado) de Cobranza (abonos)
    const pagosPorMetodo = await db.query(`
      SELECT origen, metodo_pago, moneda, sum(cantidad_pagos) as cantidad_pagos, sum(total_original) as total_original, sum(total_cop) as total_cop
      FROM (
        SELECT 'Venta' as origen, pv.metodo_pago, pv.moneda, COUNT(*) as cantidad_pagos, SUM(pv.monto_original) as total_original, SUM(pv.monto_base) as total_cop
        FROM pagos_ventas pv JOIN ventas v ON pv.venta_id = v.id
        WHERE ${dateFilter} AND v.tipo_transaccion != 'Anulada' AND pv.metodo_pago != 'Crédito'
        GROUP BY pv.metodo_pago, pv.moneda
        UNION ALL
        SELECT 'Cobranza' as origen, pa.metodo_pago, pa.moneda, COUNT(*) as cantidad_pagos, SUM(pa.monto_original) as total_original, SUM(pa.monto_base) as total_cop
        FROM pagos_abonos pa JOIN abonos_credito a ON pa.abono_id = a.id
        WHERE ${dateFilter.replace('v.fecha', 'a.fecha')}
        GROUP BY pa.metodo_pago, pa.moneda
      ) combined
      GROUP BY origen, metodo_pago, moneda ORDER BY origen, total_cop DESC
    `, [fecha]);
    
    // 2.5 Cobranza de deudas
    const abonosResumen = await db.query(`
      SELECT COALESCE(SUM(monto_total_cop), 0) as total_abonos
      FROM abonos_credito a
      WHERE ${dateFilter.replace('v.fecha', 'a.fecha')}
        AND a.monto_total_cop > 0 -- las deudas manuales se guardan en negativo; no son cobranza
    `, [fecha]);
    const totalAbonos = parseFloat(abonosResumen[0]?.total_abonos || 0);

    // 3. Gastos Operacionales (Nómina y Gastos Generales).
    //    La reposición de inventario NO se resta aquí: es compra de stock y ya
    //    impacta la utilidad por la vía del costo de producción cuando se vende.
    const gastosResumen = await db.query(`
      SELECT COALESCE(SUM(monto_cop), 0) as total_gastos
      FROM gastos WHERE ${dateExpr('fecha')} = $1 AND categoria != 'REPOSICION'
    `, [fecha]);
    const totalGastos = parseFloat(gastosResumen[0]?.total_gastos || 0);

    // 3.1 Reposición de inventario (compra de stock, no es gasto operacional)
    const reposicionResumen = await db.query(`
      SELECT COALESCE(SUM(monto_cop), 0) as total_reposicion
      FROM gastos WHERE ${dateExpr('fecha')} = $1 AND categoria = 'REPOSICION'
    `, [fecha]);
    const totalReposicion = parseFloat(reposicionResumen[0]?.total_reposicion || 0);

    // 3.2 Mermas que el usuario decidió descontar de la ganancia
    const mermaFlag = isPg ? 'TRUE' : '1';
    const mermasResumen = await db.query(`
      SELECT COALESCE(SUM(COALESCE(m.costo, m.cantidad * i.costo_unitario)), 0) as total_mermas
      FROM mermas m JOIN insumos i ON m.insumo_id = i.id
      WHERE ${dateExpr('m.fecha')} = $1 AND m.descontar_ganancia = ${mermaFlag}
    `, [fecha]);
    const totalMermas = parseFloat(mermasResumen[0]?.total_mermas || 0);

    // 3.1 Desglose individual de gastos del día
    const gastosDetalle = await db.query(`
      SELECT id, fecha, categoria, descripcion, monto, moneda, tasa_cambio, monto_cop, metodo_pago
      FROM gastos WHERE ${dateExpr('fecha')} = $1
      ORDER BY fecha DESC
    `, [fecha]);

    // 4. Cortesías
    const cortesiasResumen = await db.query(`
      SELECT COALESCE(SUM(dv.cantidad * COALESCE(dv.costo_unitario, p.costo_produccion)), 0) as costo_cortesias
      FROM detalle_ventas dv
      JOIN ventas v ON dv.venta_id = v.id
      JOIN productos p ON dv.producto_id = p.id
      WHERE ${dateFilter} AND v.tipo_transaccion = 'Cortesia'
    `, [fecha]);
    const costoCortesias = parseFloat(cortesiasResumen[0]?.costo_cortesias || 0);

    // 5. Productos vendidos (Top) y Costo de Producción (Solo ventas reales)
    const topProductos = await db.query(`
      SELECT p.nombre, p.categoria, SUM(dv.cantidad) as unidades_vendidas,
             SUM(dv.subtotal) as ingreso_total, SUM(dv.cantidad * COALESCE(dv.costo_unitario, p.costo_produccion)) as costo_total
      FROM detalle_ventas dv
      JOIN ventas v ON dv.venta_id = v.id JOIN productos p ON dv.producto_id = p.id
      WHERE ${dateFilter} AND v.tipo_transaccion = 'Venta'
      GROUP BY p.id, p.nombre, p.categoria ORDER BY unidades_vendidas DESC
    `, [fecha]);

    // 6. Diferencial Cambiario
    const pagosDivisas = await db.query(`
      SELECT pv.moneda, SUM(pv.monto_original) as total_divisas, SUM(pv.monto_base) as total_cop_recibido, MAX(pv.tasa_cambio) as ultima_tasa
      FROM pagos_ventas pv JOIN ventas v ON pv.venta_id = v.id
      WHERE ${dateFilter} AND pv.moneda != 'COP' AND v.tipo_transaccion != 'Anulada' GROUP BY pv.moneda
    `, [fecha]);

    let diferencialCambiarioTotal = 0;
    const detallesDiferencial = pagosDivisas.map(d => {
      const tasaCierre = d.moneda === 'USD' ? (tasaCierreUsd || d.ultima_tasa) : (tasaCierreVes || d.ultima_tasa);
      const valorActualCop = d.total_divisas * tasaCierre;
      const diferencia = valorActualCop - d.total_cop_recibido;
      diferencialCambiarioTotal += diferencia;
      return { moneda: d.moneda, total_divisas: d.total_divisas, tasa_cierre: tasaCierre, diferencia_cop: diferencia };
    });

    // 7. Cálculos Finales
    const totalVentas = parseFloat(ventasResumen[0]?.total_ventas_cop || 0);
    const ventasCreditoCop = parseFloat(creditoResumen[0]?.total_credito_cop || 0);
    // "Ventas del día" = ventas de contado (excluye cuentas por cobrar y el fondo inicial)
    const ventasContadoCop = Math.max(0, totalVentas - ventasCreditoCop);
    const costoProduccion = topProductos.reduce((sum, p) => sum + parseFloat(p.costo_total || 0), 0);
    
    // Utilidad Neta = Ingresos Totales - Costos Producción - Mermas descontadas
    // Los gastos operacionales se manejan desde tesorería, no restan de la utilidad de ventas
    const utilidadNeta = totalVentas - costoProduccion - totalMermas;

    const insumosAlerta = await db.query(`
      SELECT nombre, stock_actual, stock_minimo, unidad_medida FROM insumos WHERE stock_actual <= stock_minimo AND COALESCE(sin_inventario, 0) = 0 ORDER BY stock_actual ASC
    `);

    const aggFunc = isPg ? "STRING_AGG(DISTINCT pv.metodo_pago, ', ')" : "GROUP_CONCAT(DISTINCT pv.metodo_pago)";
    const ventasDelDia = await db.query(`
      SELECT v.id, v.fecha, v.tipo_transaccion, v.total, v.notas, ${aggFunc} as metodos_pago
      FROM ventas v LEFT JOIN pagos_ventas pv ON pv.venta_id = v.id
      WHERE ${dateFilter} GROUP BY v.id ORDER BY v.fecha DESC
    `, [fecha]);

    const creditos = await ventasACredito(dateFilter, [fecha]);

    return res.json({
      fecha,
      creditos,
      resumen: {
        total_transacciones: parseInt(ventasResumen[0]?.total_transacciones || 0),
        ingresos_totales_cop: ventasContadoCop,
        ventas_credito_cop: ventasCreditoCop,
        total_ventas_cop: totalVentas,
        cobranza_deudas_cop: totalAbonos,
        flujo_caja_ingresos: ventasContadoCop + totalAbonos,
        costo_produccion: costoProduccion,
        gastos_operacionales: totalGastos,
        reposicion_stock_cop: totalReposicion,
        costo_cortesias: costoCortesias,
        mermas_descontadas: totalMermas,
        diferencial_cambiario: diferencialCambiarioTotal,
        utilidad_neta: utilidadNeta
      },
      diferencial_detalles: detallesDiferencial,
      desglose_pagos: pagosPorMetodo,
      productos_vendidos: topProductos,
      desglose_gastos: gastosDetalle,
      alertas_inventario: insumosAlerta,
      ventas: ventasDelDia
    });
  } catch (error) {
    console.error('Error al generar cierre diario:', error);
    return res.status(500).json({ error: 'Error al generar el cierre diario.', detalle: error.message });
  }
}

// GET /api/reportes/cierre-semanal — Resumen de los últimos 7 días
export async function cierreSemanal(req, res) {
  try {
    const isPg = !!(process.env.DATABASE_URL || process.env.PGHOST);
    const dateFilter = `${dateExpr('v.fecha')} >= ${dateAgo(7)}`;
    const dateFilterGastos = `${dateExpr('fecha')} >= ${dateAgo(7)}`;

    // 1. Resumen general de la semana
    const resumenSemana = await db.query(`
      SELECT COUNT(DISTINCT v.id) as total_transacciones, COALESCE(SUM(v.total), 0) as total_ventas_cop
      FROM ventas v WHERE ${dateFilter} AND v.tipo_transaccion = 'Venta'
    `);

    // 1.1 Ventas a crédito (cuentas por cobrar) de la semana
    const creditoSemana = await db.query(`
      SELECT COALESCE(SUM(pv.monto_base), 0) as total_credito_cop
      FROM pagos_ventas pv JOIN ventas v ON pv.venta_id = v.id
      WHERE ${dateFilter} AND v.tipo_transaccion = 'Venta' AND pv.metodo_pago = 'Crédito'
    `);

    // 2. Ventas por día de la semana
    const diaSelect = isPg ? `${dateExpr('v.fecha')}::text` : dateExpr('v.fecha');
    const ventasPorDia = await db.query(`
      SELECT ${diaSelect} as dia, COUNT(*) as transacciones, SUM(v.total) as total_cop
      FROM ventas v WHERE ${dateFilter} AND v.tipo_transaccion = 'Venta'
      GROUP BY ${dateExpr('v.fecha')} ORDER BY dia ASC
    `);

    // 3. Desglose por método de pago semanal (solo ventas de contado, sin crédito)
    const pagosSemanal = await db.query(`
      SELECT 'Venta' as origen, pv.metodo_pago, pv.moneda, COUNT(*) as cantidad_pagos, SUM(pv.monto_original) as total_original, SUM(pv.monto_base) as total_cop
      FROM pagos_ventas pv JOIN ventas v ON pv.venta_id = v.id
      WHERE ${dateFilter} AND v.tipo_transaccion != 'Anulada' AND pv.metodo_pago != 'Crédito'
      GROUP BY pv.metodo_pago, pv.moneda ORDER BY total_cop DESC
    `);

    // 4. Gastos Operacionales (Nómina y Gastos Generales).
    //    La reposición de inventario no se resta aquí: ya impacta la utilidad
    //    por el costo de producción cuando el producto se vende.
    const gastosResumen = await db.query(`
      SELECT COALESCE(SUM(monto_cop), 0) as total_gastos
      FROM gastos WHERE ${dateFilterGastos} AND categoria != 'REPOSICION'
    `);
    const totalGastos = parseFloat(gastosResumen[0]?.total_gastos || 0);

    // 4.1 Reposición de inventario (compra de stock, no es gasto operacional)
    const reposicionResumen = await db.query(`
      SELECT COALESCE(SUM(monto_cop), 0) as total_reposicion
      FROM gastos WHERE ${dateFilterGastos} AND categoria = 'REPOSICION'
    `);
    const totalReposicion = parseFloat(reposicionResumen[0]?.total_reposicion || 0);

    // 5. Cortesías
    const cortesiasResumen = await db.query(`
      SELECT COALESCE(SUM(dv.cantidad * COALESCE(dv.costo_unitario, p.costo_produccion)), 0) as costo_cortesias
      FROM detalle_ventas dv JOIN ventas v ON dv.venta_id = v.id JOIN productos p ON dv.producto_id = p.id
      WHERE ${dateFilter} AND v.tipo_transaccion = 'Cortesia'
    `);
    const costoCortesias = parseFloat(cortesiasResumen[0]?.costo_cortesias || 0);

    // 5.1 Mermas que el usuario decidió descontar de la ganancia
    const mermaFlag = isPg ? 'TRUE' : '1';
    const mermasResumen = await db.query(`
      SELECT COALESCE(SUM(COALESCE(m.costo, m.cantidad * i.costo_unitario)), 0) as total_mermas
      FROM mermas m JOIN insumos i ON m.insumo_id = i.id
      WHERE ${dateExpr('m.fecha')} >= ${dateAgo(7)} AND m.descontar_ganancia = ${mermaFlag}
    `);
    const totalMermas = parseFloat(mermasResumen[0]?.total_mermas || 0);

    // 6. Top productos de la semana
    const topProductos = await db.query(`
      SELECT p.nombre, p.categoria, SUM(dv.cantidad) as unidades_vendidas,
             SUM(dv.subtotal) as ingreso_total, SUM(dv.cantidad * COALESCE(dv.costo_unitario, p.costo_produccion)) as costo_total
      FROM detalle_ventas dv JOIN ventas v ON dv.venta_id = v.id JOIN productos p ON dv.producto_id = p.id
      WHERE ${dateFilter} AND v.tipo_transaccion = 'Venta'
      GROUP BY p.id, p.nombre, p.categoria ORDER BY unidades_vendidas DESC
    `);

    // 7. Calcular utilidad semanal
    const totalVentas = parseFloat(resumenSemana[0]?.total_ventas_cop || 0);
    const ventasCreditoCop = parseFloat(creditoSemana[0]?.total_credito_cop || 0);
    const ventasContadoCop = Math.max(0, totalVentas - ventasCreditoCop);
    const costoProduccion = topProductos.reduce((sum, p) => sum + parseFloat(p.costo_total || 0), 0);
    
    // Utilidad Neta = Ventas - Costo Producción - Mermas descontadas
    // Los gastos operacionales se manejan desde tesorería
    const utilidadNeta = totalVentas - costoProduccion - totalMermas;

    return res.json({
      periodo: 'Últimos 7 días',
      resumen: {
        total_transacciones: parseInt(resumenSemana[0]?.total_transacciones || 0),
        ingresos_totales_cop: ventasContadoCop,
        ventas_credito_cop: ventasCreditoCop,
        total_ventas_cop: totalVentas,
        costo_produccion: costoProduccion,
        gastos_operacionales: totalGastos,
        reposicion_stock_cop: totalReposicion,
        costo_cortesias: costoCortesias,
        mermas_descontadas: totalMermas,
        utilidad_neta: utilidadNeta
      },
      ventas_por_dia: ventasPorDia,
      desglose_pagos: pagosSemanal,
      productos_vendidos: topProductos
    });
  } catch (error) {
    console.error('Error al generar cierre semanal:', error);
    return res.status(500).json({ error: 'Error al generar el cierre semanal.', detalle: error.message });
  }
}

// GET /api/reportes/cierre-rango — Resumen de un rango de fechas personalizado
// Query params: desde (YYYY-MM-DD), hasta (YYYY-MM-DD), turno_desde (Mañana|Tarde|Completo), turno_hasta (Mañana|Tarde|Completo)
// sesion_desde / sesion_hasta (id de sesiones_caja): el periodo empieza en la apertura de ese turno
// y/o termina en su cierre (o ahora, si sigue abierto), en vez de a las 00:00 / 23:59 de la fecha.
// Así un turno que cruza de un mes a otro cuenta entero en el mes que se elija.
export async function cierreRango(req, res) {
  try {
    let hasta = req.query.hasta || localDate();
    // Default: últimos 7 días si no se envía 'desde'
    let desde = req.query.desde || (() => {
      const d = new Date(hasta + 'T12:00:00');
      d.setDate(d.getDate() - 6);
      return d.toISOString().slice(0, 10);
    })();
    const turnoDesde = req.query.turno_desde || null; // Mañana, Tarde, Completo
    const turnoHasta = req.query.turno_hasta || null;

    const isPg = !!(process.env.DATABASE_URL || process.env.PGHOST);

    // Turno de inicio / turno final (opcionales)
    const idDesde = parseInt(req.query.sesion_desde, 10) || null;
    const idHasta = parseInt(req.query.sesion_hasta, 10) || null;
    let inicio = null, fin = null;
    if (idDesde || idHasta) {
      const ids = [idDesde, idHasta].filter(Boolean);
      const ses = await db.query(
        `SELECT id, turno, nombre_cajero, fecha_apertura, fecha_cierre FROM sesiones_caja WHERE id IN (${ids.map((_, i) => '$' + (i + 1)).join(', ')})`,
        ids
      );
      inicio = idDesde ? ses.find(s => Number(s.id) === idDesde) : null;
      fin = idHasta ? ses.find(s => Number(s.id) === idHasta) : null;
      if ((idDesde && !inicio) || (idHasta && !fin)) {
        return res.status(400).json({ error: 'No se encontró el turno de inicio o el turno final.' });
      }
      if (inicio && fin && Number(inicio.id) > Number(fin.id)) {
        return res.status(400).json({ error: 'El turno de inicio es posterior al turno final.' });
      }
    }

    // Filtro del periodo para cualquier columna de fecha. Con turno, se compara la hora exacta:
    // fecha_apertura está en el mismo formato que las demás fechas; fecha_cierre se guarda en hora
    // local, y en SQLite las demás están en UTC (+4 h), igual que en el ticket del turno.
    const finTurnoExpr = isPg ? '$2::timestamp' : "datetime(replace(substr($2, 1, 19), 'T', ' '), '+4 hours')";
    const rango = (col) => `${inicio ? `${col} >= $1` : `${dateExpr(col)} >= $1`} AND ${fin ? `${col} <= ${finTurnoExpr}` : `${dateExpr(col)} <= $2`}`;
    const valorDesde = inicio ? inicio.fecha_apertura : desde;
    const valorHasta = fin ? (fin.fecha_cierre || localNow()) : hasta;
    if (inicio) desde = fechaLocal(inicio.fecha_apertura);
    if (fin) hasta = fechaLocal(fin.fecha_cierre) || localDate();

    // Build date filter for ventas/pagos
    const dateFilterVentas = rango('v.fecha');
    const dateFilterGastos = rango('fecha');
    const dateFilterAbonos = rango('a.fecha');

    // Optional turno filter: cross-reference with sesiones_caja if turno specified
    let turnoJoin = '';
    let turnoCondition = '';
    const params = [valorDesde, valorHasta];
    let paramIdx = 3;

    if (turnoDesde || turnoHasta) {
      turnoJoin = `JOIN sesiones_caja sc ON v.fecha >= sc.fecha_apertura AND (sc.fecha_cierre IS NULL OR v.fecha <= sc.fecha_cierre)`;
      if (turnoDesde) {
        turnoCondition += ` AND sc.turno >= $${paramIdx}`;
        params.push(turnoDesde);
        paramIdx++;
      }
      if (turnoHasta) {
        turnoCondition += ` AND sc.turno <= $${paramIdx}`;
        params.push(turnoHasta);
        paramIdx++;
      }
    }

    const baseParams = [valorDesde, valorHasta]; // Queries that don't need turno

    // 1. Resumen general del rango
    const resumenQuery = `
      SELECT COUNT(DISTINCT v.id) as total_transacciones, COALESCE(SUM(v.total), 0) as total_ventas_cop
      FROM ventas v ${turnoJoin}
      WHERE ${dateFilterVentas} AND v.tipo_transaccion = 'Venta' ${turnoCondition}
    `;
    const resumenRango = await db.query(resumenQuery, params);

    // 1.1 Ventas a crédito (cuentas por cobrar) del rango
    const creditoQuery = `
      SELECT COALESCE(SUM(pv.monto_base), 0) as total_credito_cop
      FROM pagos_ventas pv JOIN ventas v ON pv.venta_id = v.id ${turnoJoin}
      WHERE ${dateFilterVentas} AND v.tipo_transaccion = 'Venta' AND pv.metodo_pago = 'Crédito' ${turnoCondition}
    `;
    const creditoRango = await db.query(creditoQuery, params);

    // 2. Ventas por día
    const diaSelect = isPg ? `${dateExpr('v.fecha')}::text` : dateExpr('v.fecha');
    const ventasPorDia = await db.query(`
      SELECT ${diaSelect} as dia, COUNT(*) as transacciones, SUM(v.total) as total_cop
      FROM ventas v ${turnoJoin}
      WHERE ${dateFilterVentas} AND v.tipo_transaccion = 'Venta' ${turnoCondition}
      GROUP BY ${dateExpr('v.fecha')} ORDER BY dia ASC
    `, params);

    // 3. Desglose por método de pago, separando Ventas (contado) de Cobranza (abonos)
    const pagosRango = await db.query(`
      SELECT origen, metodo_pago, moneda, sum(cantidad_pagos) as cantidad_pagos, sum(total_original) as total_original, sum(total_cop) as total_cop
      FROM (
        SELECT 'Venta' as origen, pv.metodo_pago, pv.moneda, COUNT(*) as cantidad_pagos, SUM(pv.monto_original) as total_original, SUM(pv.monto_base) as total_cop
        FROM pagos_ventas pv JOIN ventas v ON pv.venta_id = v.id
        WHERE ${dateFilterVentas} AND v.tipo_transaccion != 'Anulada' AND pv.metodo_pago != 'Crédito'
        GROUP BY pv.metodo_pago, pv.moneda
        UNION ALL
        SELECT 'Cobranza' as origen, pa.metodo_pago, pa.moneda, COUNT(*) as cantidad_pagos, SUM(pa.monto_original) as total_original, SUM(pa.monto_base) as total_cop
        FROM pagos_abonos pa JOIN abonos_credito a ON pa.abono_id = a.id
        WHERE ${dateFilterAbonos}
        GROUP BY pa.metodo_pago, pa.moneda
      ) combined
      GROUP BY origen, metodo_pago, moneda ORDER BY origen, total_cop DESC
    `, baseParams);

    // 3.5 Cobranza de deudas
    const abonosResumen = await db.query(`
      SELECT COALESCE(SUM(monto_total_cop), 0) as total_abonos
      FROM abonos_credito a
      WHERE ${dateFilterAbonos}
        AND a.monto_total_cop > 0 -- las deudas manuales se guardan en negativo; no son cobranza
    `, baseParams);
    const totalAbonos = parseFloat(abonosResumen[0]?.total_abonos || 0);

    // 4. Gastos Operacionales (excluye reposición)
    const gastosResumen = await db.query(`
      SELECT COALESCE(SUM(monto_cop), 0) as total_gastos
      FROM gastos WHERE ${dateFilterGastos} AND categoria != 'REPOSICION'
    `, baseParams);
    const totalGastos = parseFloat(gastosResumen[0]?.total_gastos || 0);

    // 4.1 Reposición de inventario
    const reposicionResumen = await db.query(`
      SELECT COALESCE(SUM(monto_cop), 0) as total_reposicion
      FROM gastos WHERE ${dateFilterGastos} AND categoria = 'REPOSICION'
    `, baseParams);
    const totalReposicion = parseFloat(reposicionResumen[0]?.total_reposicion || 0);

    // 5. Cortesías
    const cortesiasResumen = await db.query(`
      SELECT COALESCE(SUM(dv.cantidad * COALESCE(dv.costo_unitario, p.costo_produccion)), 0) as costo_cortesias
      FROM detalle_ventas dv JOIN ventas v ON dv.venta_id = v.id JOIN productos p ON dv.producto_id = p.id
      WHERE ${dateFilterVentas} AND v.tipo_transaccion = 'Cortesia'
    `, baseParams);
    const costoCortesias = parseFloat(cortesiasResumen[0]?.costo_cortesias || 0);

    // 5.1 Mermas que el usuario decidió descontar de la ganancia
    const mermaFlag = isPg ? 'TRUE' : '1';
    const mermasResumen = await db.query(`
      SELECT COALESCE(SUM(COALESCE(m.costo, m.cantidad * i.costo_unitario)), 0) as total_mermas
      FROM mermas m JOIN insumos i ON m.insumo_id = i.id
      WHERE ${rango('m.fecha')} AND m.descontar_ganancia = ${mermaFlag}
    `, baseParams);
    const totalMermas = parseFloat(mermasResumen[0]?.total_mermas || 0);

    // 6. Top productos
    const topProductos = await db.query(`
      SELECT p.nombre, p.categoria, SUM(dv.cantidad) as unidades_vendidas,
             SUM(dv.subtotal) as ingreso_total, SUM(dv.cantidad * COALESCE(dv.costo_unitario, p.costo_produccion)) as costo_total
      FROM detalle_ventas dv JOIN ventas v ON dv.venta_id = v.id JOIN productos p ON dv.producto_id = p.id
      WHERE ${dateFilterVentas} AND v.tipo_transaccion = 'Venta'
      GROUP BY p.id, p.nombre, p.categoria ORDER BY unidades_vendidas DESC
    `, baseParams);

    // 7. Calcular totales financieros
    const totalVentas = parseFloat(resumenRango[0]?.total_ventas_cop || 0);
    const ventasCreditoCop = parseFloat(creditoRango[0]?.total_credito_cop || 0);
    const ventasContadoCop = Math.max(0, totalVentas - ventasCreditoCop);
    const costoProduccion = topProductos.reduce((sum, p) => sum + parseFloat(p.costo_total || 0), 0);
    // Ganancia de ventas = lo facturado (contado + crédito) - costo de lo vendido (incluye lo vendido
    // a crédito, que también salió del inventario). Es lo mismo que guarda cada ticket de turno.
    // La utilidad neta además descuenta las mermas marcadas para restar de la ganancia.
    // Los gastos operacionales y la reposición se manejan desde tesorería, no restan de la utilidad.
    const gananciaVentas = totalVentas - costoProduccion;
    const utilidadNeta = gananciaVentas - totalMermas;
    const margenUtilidad = totalVentas > 0 ? Math.round((utilidadNeta / totalVentas) * 10000) / 100 : 0;

    const creditos = await ventasACredito(`${dateFilterVentas} ${turnoCondition}`, params, turnoJoin);

    // Cuadre con los tickets de turno: suma de lo que guardó cada cierre de caja del periodo.
    // Con turno de inicio/fin: los turnos entre ambos; por fecha: los que abrieron en esas fechas.
    // (No aplica con el filtro viejo de turno del cierre semanal.)
    let cuadreTurnos = null;
    if (!turnoDesde && !turnoHasta) {
      const conds = [], ps = [];
      if (inicio) { ps.push(inicio.id); conds.push(`id >= $${ps.length}`); } else { ps.push(desde); conds.push(`${dateExpr('fecha_apertura')} >= $${ps.length}`); }
      if (fin) { ps.push(fin.id); conds.push(`id <= $${ps.length}`); } else { ps.push(hasta); conds.push(`${dateExpr('fecha_apertura')} <= $${ps.length}`); }
      const [t] = await db.query(`
        SELECT
          COALESCE(SUM(CASE WHEN estado = 'Cerrada' THEN 1 ELSE 0 END), 0) AS cerrados,
          COALESCE(SUM(CASE WHEN estado = 'Cerrada' THEN 0 ELSE 1 END), 0) AS abiertos,
          COALESCE(SUM(total_ventas_cop), 0) AS ventas,
          COALESCE(SUM(total_ventas_credito_cop), 0) AS credito,
          COALESCE(SUM(costo_produccion), 0) AS costo,
          COALESCE(SUM(utilidad_neta), 0) AS ganancia
        FROM sesiones_caja WHERE ${conds.join(' AND ')}
      `, ps);
      cuadreTurnos = {
        turnos_cerrados: parseInt(t?.cerrados || 0, 10),
        turnos_abiertos: parseInt(t?.abiertos || 0, 10),
        ventas_cop: parseFloat(t?.ventas || 0),
        credito_cop: parseFloat(t?.credito || 0),
        costo_cop: parseFloat(t?.costo || 0),
        ganancia_cop: parseFloat(t?.ganancia || 0)
      };
    }

    return res.json({
      periodo: {
        desde, hasta, turno_desde: turnoDesde, turno_hasta: turnoHasta,
        inicio: inicio ? resumenTurno(inicio) : null,
        fin: fin ? resumenTurno(fin) : null,
        total_turnos: cuadreTurnos ? cuadreTurnos.turnos_cerrados + cuadreTurnos.turnos_abiertos : null
      },
      creditos,
      cuadre_turnos: cuadreTurnos,
      resumen: {
        total_transacciones: parseInt(resumenRango[0]?.total_transacciones || 0),
        ingresos_totales_cop: ventasContadoCop,
        ventas_credito_cop: ventasCreditoCop,
        total_ventas_cop: totalVentas,
        cobranza_deudas_cop: totalAbonos,
        costo_produccion: costoProduccion,
        gastos_operacionales: totalGastos,
        reposicion_stock_cop: totalReposicion,
        costo_cortesias: costoCortesias,
        mermas_descontadas: totalMermas,
        ganancia_ventas_cop: gananciaVentas,
        utilidad_neta: utilidadNeta,
        margen_utilidad_pct: margenUtilidad
      },
      ventas_por_dia: ventasPorDia,
      desglose_pagos: pagosRango,
      productos_vendidos: topProductos
    });
  } catch (error) {
    console.error('Error al generar cierre por rango:', error);
    return res.status(500).json({ error: 'Error al generar el cierre por rango.', detalle: error.message });
  }
}

// GET /api/reportes/ventas — Historial de ventas con filtros
export async function historialVentas(req, res) {
  try {
    const { desde, hasta } = req.query;
    const incluirAnuladas = req.query.anuladas === '1' || req.query.anuladas === 'true';
    const limite = Math.min(Math.max(parseInt(req.query.limit, 10) || 500, 1), 2000);

    const conditions = [];
    const params = [];
    if (desde) { params.push(desde); conditions.push(`${dateExpr('v.fecha')} >= $${params.length}`); }
    if (hasta) { params.push(hasta); conditions.push(`${dateExpr('v.fecha')} <= $${params.length}`); }
    if (!incluirAnuladas) conditions.push(`v.tipo_transaccion != 'Anulada'`);
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    // Cajero y turno: el turno de caja en el que cayó la venta
    const ventas = await db.query(`
      SELECT v.id, v.fecha, v.total, v.tasa_cambio, v.notas, v.tipo_transaccion, v.cliente_id,
        c.nombre AS cliente_nombre,
        (SELECT u.nombre FROM sesiones_caja s JOIN usuarios u ON u.id = s.usuario_id
          WHERE v.fecha >= s.fecha_apertura AND (s.fecha_cierre IS NULL OR v.fecha <= s.fecha_cierre)
          ORDER BY s.id DESC LIMIT 1) AS cajero,
        (SELECT s.turno FROM sesiones_caja s
          WHERE v.fecha >= s.fecha_apertura AND (s.fecha_cierre IS NULL OR v.fecha <= s.fecha_cierre)
          ORDER BY s.id DESC LIMIT 1) AS turno
      FROM ventas v
      LEFT JOIN clientes c ON v.cliente_id = c.id
      ${whereClause}
      ORDER BY v.fecha DESC, v.id DESC
      LIMIT ${limite}
    `, params);

    // Productos y pagos de todas las ventas en dos consultas (no una por venta)
    const ids = ventas.map(v => Number(v.id));
    const marcas = ids.map((_, i) => '$' + (i + 1)).join(', ');
    const detalles = ids.length ? await db.query(`
      SELECT dv.venta_id, dv.cantidad, dv.precio_unitario, dv.subtotal, p.nombre AS producto, dv.receta_base_ids, dv.insumos_manuales
      FROM detalle_ventas dv JOIN productos p ON dv.producto_id = p.id
      WHERE dv.venta_id IN (${marcas}) ORDER BY dv.id`, ids) : [];
    const nombresOp = detalles.some(d => d.receta_base_ids || d.insumos_manuales) ? await nombresOpciones() : null;
    const pagos = ids.length ? await db.query(`
      SELECT venta_id, metodo_pago, moneda, monto_original, tasa_cambio, monto_base, referencia
      FROM pagos_ventas WHERE venta_id IN (${marcas}) ORDER BY id`, ids) : [];
    const agrupar = (filas) => filas.reduce((m, f) => { (m[f.venta_id] = m[f.venta_id] || []).push(f); return m; }, {});
    const detPorVenta = agrupar(detalles), pagPorVenta = agrupar(pagos);

    const fechaTexto = (v) => {
      if (!v) return '';
      const d = v instanceof Date ? v : new Date(isPostgres() || /[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z');
      return isNaN(d) ? String(v) : d.toLocaleString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
    };

    const resumen = { ventas: 0, total_cop: 0, contado_cop: 0, credito_cop: 0, cortesias: 0, anuladas: 0, por_metodo: {} };
    const ventasDetalladas = ventas.map(v => {
      const pagosVenta = (pagPorVenta[v.id] || []).map(p => ({
        metodo_pago: p.metodo_pago, moneda: p.moneda, monto_original: parseFloat(p.monto_original) || 0,
        monto_base: parseFloat(p.monto_base) || 0, tasa_cambio: parseFloat(p.tasa_cambio) || 1, referencia: p.referencia || null
      }));
      if (v.tipo_transaccion === 'Anulada') resumen.anuladas++;
      else {
        resumen.ventas++;
        resumen.total_cop += parseFloat(v.total) || 0;
        if (v.tipo_transaccion === 'Cortesia') resumen.cortesias++;
        for (const p of pagosVenta) {
          if (p.metodo_pago === 'Crédito') resumen.credito_cop += p.monto_base; else resumen.contado_cop += p.monto_base;
          const k = p.metodo_pago;
          resumen.por_metodo[k] = resumen.por_metodo[k] || { moneda: p.moneda, monto: 0, cop: 0, pagos: 0 };
          resumen.por_metodo[k].monto += p.monto_original;
          resumen.por_metodo[k].cop += p.monto_base;
          resumen.por_metodo[k].pagos++;
        }
      }
      return {
        ...v,
        fecha_txt: fechaTexto(v.fecha),
        detalles: (detPorVenta[v.id] || []).map(d => ({
          producto: d.producto, opciones: opcionesDeLinea(d, nombresOp), cantidad: parseFloat(d.cantidad) || 0,
          precio_unitario: parseFloat(d.precio_unitario) || 0, subtotal: parseFloat(d.subtotal) || 0
        })),
        pagos: pagosVenta
      };
    });

    return res.json({
      total_resultados: ventasDetalladas.length,
      limite_alcanzado: ventasDetalladas.length === limite,
      resumen,
      ventas: ventasDetalladas
    });
  } catch (error) {
    console.error('Error al consultar historial:', error);
    return res.status(500).json({ error: 'Error al consultar historial de ventas.', detalle: error.message });
  }
}

// GET /api/reportes/errores-cierre?desde=AAAA-MM-DD&hasta=AAAA-MM-DD
// Errores de cierre por cajero: cuántos cierres tuvo, en cuántos no cuadró la caja, cuánto faltó o
// sobró, cuántas veces el sistema le avisó antes de cerrar y en qué métodos se equivoca más.
const UMBRAL_DIFERENCIA_CIERRE = 1000; // menos de $1.000 de diferencia se toma como redondeo
export async function erroresCierre(req, res) {
  try {
    const hoy = localDate();
    const hace30 = new Date(Date.parse(hoy + 'T00:00:00Z') - 29 * 86400000).toISOString().slice(0, 10);
    const desde = /^\d{4}-\d{2}-\d{2}$/.test(req.query.desde || '') ? req.query.desde : hace30;
    const hasta = /^\d{4}-\d{2}-\d{2}$/.test(req.query.hasta || '') ? req.query.hasta : hoy;
    const sesiones = await db.query(`
      SELECT s.id, s.turno, s.nombre_cajero, s.fecha_apertura, s.diferencia_caja, s.fondo_completo, s.detalle_declarado,
             ${dateExpr('s.fecha_apertura')} AS dia,
             (SELECT COALESCE(MAX(cn.items_con_diferencia), 0) FROM conteos_nevera cn WHERE cn.sesion_caja_id = s.id) AS nevera_dif
      FROM sesiones_caja s
      WHERE s.estado = 'Cerrada' AND ${dateExpr('s.fecha_apertura')} >= $1 AND ${dateExpr('s.fecha_apertura')} <= $2
      ORDER BY s.fecha_apertura DESC`, [desde, hasta]);

    const porCajero = new Map();
    for (const s of sesiones) {
      const nombre = String(s.nombre_cajero || 'Sin nombre').trim();
      if (!porCajero.has(nombre)) {
        porCajero.set(nombre, { cajero: nombre, cierres: 0, con_diferencia: 0, faltante: 0, sobrante: 0, avisos: 0, fondo_incompleto: 0, nevera_con_diferencia: 0, metodos: {}, turnos: [] });
      }
      const c = porCajero.get(nombre);
      const dif = parseFloat(s.diferencia_caja) || 0;
      let det = null;
      try { det = s.detalle_declarado ? JSON.parse(s.detalle_declarado) : null; } catch (e) { det = null; }
      const noCuadraba = Array.isArray(det?.no_cuadraba) ? det.no_cuadraba : [];
      const fondoOk = [1, true, '1', 't'].includes(s.fondo_completo);
      c.cierres++;
      if (Math.abs(dif) >= UMBRAL_DIFERENCIA_CIERRE) {
        c.con_diferencia++;
        if (dif < 0) c.faltante += -dif; else c.sobrante += dif;
      }
      if (noCuadraba.length) c.avisos++;
      noCuadraba.forEach(r => {
        const k = r.metodo + (r.seccion === 'abonos' ? ' (abonos)' : '');
        c.metodos[k] = (c.metodos[k] || 0) + 1;
      });
      if (!fondoOk) c.fondo_incompleto++;
      if ((parseInt(s.nevera_dif, 10) || 0) > 0) c.nevera_con_diferencia++;
      const dia = s.dia instanceof Date ? s.dia.toISOString().slice(0, 10) : String(s.dia).slice(0, 10);
      c.turnos.push({
        id: s.id, fecha: dia, turno: s.turno, diferencia: Math.round(dif),
        problema: Math.abs(dif) >= UMBRAL_DIFERENCIA_CIERRE || noCuadraba.length > 0 || !fondoOk,
        avisos: noCuadraba.map(r => r.metodo + (r.seccion === 'abonos' ? ' (abonos)' : '')), fondo_completo: fondoOk
      });
    }
    const cajeros = [...porCajero.values()].map(c => ({
      ...c,
      faltante: Math.round(c.faltante),
      sobrante: Math.round(c.sobrante),
      porcentaje_error: c.cierres ? Math.round((c.con_diferencia / c.cierres) * 100) : 0,
      metodos: Object.entries(c.metodos).sort((a, b) => b[1] - a[1]).map(([metodo, veces]) => ({ metodo, veces }))
    })).sort((a, b) => b.porcentaje_error - a.porcentaje_error || b.faltante - a.faltante);
    return res.json({ desde, hasta, umbral: UMBRAL_DIFERENCIA_CIERRE, cajeros });
  } catch (error) {
    console.error('Error en el reporte de errores de cierre:', error);
    return res.status(500).json({ error: 'Error al armar el reporte de errores de cierre.' });
  }
}

// GET /api/reportes/sabores?desde=AAAA-MM-DD&hasta=AAAA-MM-DD
// Sabores más vendidos: de cada batido vendido, qué fruta, qué leche y qué extras llevaba.
// El tipo sale de los insumos: con "sabor/fruta" es fruta; con "base líquida" es leche.
export async function saboresMasVendidos(req, res) {
  try {
    const hoy = localDate();
    const hace30 = new Date(Date.parse(hoy + 'T00:00:00Z') - 29 * 86400000).toISOString().slice(0, 10);
    const desde = /^\d{4}-\d{2}-\d{2}$/.test(req.query.desde || '') ? req.query.desde : hace30;
    const hasta = /^\d{4}-\d{2}-\d{2}$/.test(req.query.hasta || '') ? req.query.hasta : hoy;
    const verdadero = isPostgres() ? 'TRUE' : '1';
    const filas = await db.query(`
      SELECT dv.cantidad, dv.receta_base_ids, dv.insumos_manuales, p.nombre AS producto
      FROM detalle_ventas dv JOIN ventas v ON v.id = dv.venta_id JOIN productos p ON p.id = dv.producto_id
      WHERE p.es_batido = ${verdadero} AND v.tipo_transaccion = 'Venta'
        AND ${dateExpr('v.fecha')} >= $1 AND ${dateExpr('v.fecha')} <= $2`, [desde, hasta]);

    const si = (v) => [1, true, '1', 't', 'true'].includes(v);
    const insumos = new Map((await db.query('SELECT id, nombre, es_para_batidos, es_sabor_batido, es_base_liquida FROM insumos')).map(i => [Number(i.id), i]));
    const recetas = new Map((await db.query('SELECT id, nombre FROM recetas_base')).map(x => [Number(x.id), x]));
    const insDeReceta = {};
    (await db.query('SELECT receta_base_id, insumo_id FROM recetas_base_insumos')).forEach(x => {
      (insDeReceta[x.receta_base_id] = insDeReceta[x.receta_base_id] || []).push(insumos.get(Number(x.insumo_id)));
    });
    const tipoDeInsumos = (lista) => lista.some(i => i && si(i.es_sabor_batido)) ? 'fruta' : lista.some(i => i && si(i.es_base_liquida)) ? 'leche' : 'extra';

    const cuenta = { fruta: {}, leche: {}, extra: {} };
    const combos = {};
    const porProducto = {};
    let total = 0;
    for (const f of filas) {
      const n = parseFloat(f.cantidad) || 0;
      total += n;
      const prod = String(f.producto).trim();
      porProducto[prod] = (porProducto[prod] || 0) + n;
      const { recetas: rIds, insumos: iIds } = idsOpciones(f);
      // Se cuenta por INGREDIENTE del inventario (la receta "batido de fresa" y el combinado con
      // "Fresas" suman en el mismo lado); vasos, pitillos y stickers no cuentan.
      const tipoDe = (i) => si(i.es_sabor_batido) ? 'fruta' : si(i.es_base_liquida) ? 'leche' : 'extra';
      const deReceta = (id) => {
        const propios = (insDeReceta[id] || []).filter(i => i && si(i.es_para_batidos));
        if (propios.length) return propios.map(i => ({ nombre: i.nombre, tipo: tipoDe(i) }));
        const rb = recetas.get(id); // receta sin ingredientes de batido: se cuenta por su nombre
        return rb ? [{ nombre: rb.nombre, tipo: tipoDeInsumos(insDeReceta[id] || []) }] : [];
      };
      const vistos = new Set();
      const elegidas = [
        ...rIds.flatMap(deReceta),
        ...iIds.map(id => insumos.get(id)).filter(Boolean).map(i => ({ nombre: i.nombre, tipo: tipoDe(i) }))
      ].map(x => ({ ...x, nombre: limpiarOpcion(x.nombre) }))
        .filter(x => x.nombre && !vistos.has(x.nombre) && vistos.add(x.nombre));
      for (const e of elegidas) cuenta[e.tipo][e.nombre] = (cuenta[e.tipo][e.nombre] || 0) + n;
      if (elegidas.length) {
        const orden = { fruta: 0, leche: 1, extra: 2 };
        const clave = [...elegidas].sort((a, b) => orden[a.tipo] - orden[b.tipo] || a.nombre.localeCompare(b.nombre)).map(e => e.nombre).join(' + ');
        combos[clave] = (combos[clave] || 0) + n;
      }
    }
    const ranking = (obj, max = 20) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, max).map(([nombre, veces]) => ({ nombre, veces }));
    return res.json({
      desde, hasta, total_batidos: total,
      por_producto: ranking(porProducto),
      frutas: ranking(cuenta.fruta), leches: ranking(cuenta.leche), extras: ranking(cuenta.extra),
      combinaciones: ranking(combos, 10)
    });
  } catch (error) {
    console.error('Error en el reporte de sabores:', error);
    return res.status(500).json({ error: 'Error al armar el reporte de sabores.' });
  }
}
