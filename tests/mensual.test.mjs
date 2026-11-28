// Prueba de los números del cierre mensual / semanal (cierre-rango): las ventas son TODO lo
// facturado (contado + crédito), el costo y la ganancia salen del mismo total, la reposición se
// muestra aparte, las mermas solo restan de la ganancia final, y el cuadre con los tickets de turno.
// Uso: npm test   (ver tests/run.mjs)
const BASE = process.argv[2] || 'http://localhost:3999';
let fallos = 0;
const check = (n, c, i = '') => { console.log((c ? '  OK   ' : '  FALLA ') + n + (c ? '' : '  -> ' + JSON.stringify(i))); if (!c) fallos++; };
async function api(method, path, body, token) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { 'x-auth-token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
}
const near = (a, b) => Math.abs((a || 0) - (b || 0)) < 0.01;
const t = (await api('POST', '/api/auth/login', { usuario: 'Admin Principal', password: 'AdminPrueba1' })).data.token;
const tasas = { USD: 4000, VES: 100 };
const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Caracas' });
const dormir = (ms) => new Promise(r => setTimeout(r, ms));

async function cerrar(declarado = 0) {
  const nev = (await api('GET', '/api/caja/conteo-nevera', null, t)).data;
  if (nev.items.length && !nev.conteo) await api('POST', '/api/caja/conteo-nevera', { conteos: nev.items.map(i => ({ insumo_id: i.insumo_id, contado: 0 })) }, t);
  return api('POST', '/api/caja/cerrar', { monto_declarado_cop: declarado, declarado_efectivo_pesos: declarado, declarado_ventas_cop: declarado, declarado_abonos_cop: 0, fondo_completo: true, tasas }, t);
}

// Turno limpio para la prueba
const estado = (await api('GET', '/api/caja/estado', null, t)).data;
if (estado.abierta) await cerrar();
await dormir(1100);
let r = await api('POST', '/api/caja/abrir', { fondo_inicial_cop: 0, turno: 'Mañana' }, t);
check('abrir turno', r.status === 201, r);
const sid = r.data.sesion.id;

const prod = (await api('GET', '/api/productos', null, t)).data.productos.find(p => p.activo !== false && parseFloat(p.precio_venta) > 0);
const P = parseFloat(prod.precio_venta);

// 2 de contado y 3 a crédito
r = await api('POST', '/api/ventas', { items: [{ producto_id: prod.id, cantidad: 2 }], pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: 2 * P }], tasas, tipo_transaccion: 'Venta' }, t);
check('venta de contado', r.status === 201, r);
let cli = (await api('GET', '/api/clientes', null, t)).data.find(c => c.identificacion === 'V-MENSUAL');
if (!cli) cli = (await api('POST', '/api/clientes', { nombre: 'Cliente Mensual', identificacion: 'V-MENSUAL', telefono: '584140000001', limite_credito: 0 }, t)).data.cliente;
r = await api('POST', '/api/ventas', { items: [{ producto_id: prod.id, cantidad: 3 }], pagos: [{ metodo_pago: 'Crédito', moneda: 'COP', monto_original: 3 * P }], tasas, tipo_transaccion: 'Venta', cliente_id: cli.id }, t);
check('venta a crédito', r.status === 201, r);

// Compra de reposición y una merma que resta de la ganancia
const insumos = (await api('GET', '/api/insumos', null, t)).data;
const ins = (Array.isArray(insumos) ? insumos : insumos.insumos).find(i => parseFloat(i.costo_unitario) > 0);
const costoIns = parseFloat(ins.costo_unitario);
r = await api('POST', `/api/insumos/${ins.id}/restock`, { cantidad: 10, costo_unitario: costoIns, metodo_pago: 'Efectivo COP', moneda: 'COP', tasa_cambio: 1 }, t);
check('compra de reposición', r.status === 200, r);
const motivo = `merma prueba mensual ${Date.now()}`;
r = await api('POST', '/api/mermas', { insumo_id: ins.id, cantidad: 1, motivo }, t);
check('merma registrada', r.status === 201, r);
const merma = (await api('GET', '/api/mermas', null, t)).data.find(m => m.motivo === motivo);
if (merma && !merma.descontar_ganancia) await api('POST', `/api/mermas/${merma.id}/descontar-ganancia`, null, t);

r = await cerrar(2 * P);
check('cerrar turno', r.status === 200, r);
const ticket = r.data.resumen;

// Reporte de ese turno
r = await api('GET', `/api/reportes/cierre-rango?desde=${hoy}&hasta=${hoy}&sesion_desde=${sid}&sesion_hasta=${sid}`, null, t);
check('reporte del turno', r.status === 200, r);
const R = r.data.resumen, C = r.data.cuadre_turnos;
check('ventas = contado + crédito (todo lo facturado)', near(R.total_ventas_cop, 5 * P) && near(R.ingresos_totales_cop, 2 * P) && near(R.ventas_credito_cop, 3 * P), R);
check('ventas del reporte = facturado del ticket', near(R.total_ventas_cop, ticket.total_ventas_real_cop), { reporte: R.total_ventas_cop, ticket: ticket.total_ventas_real_cop });
check('costo incluye lo vendido a crédito (igual al ticket)', R.costo_produccion > 0 && near(R.costo_produccion, ticket.costo_produccion), { reporte: R.costo_produccion, ticket: ticket.costo_produccion });
check('ganancia de ventas = ventas - costo = ticket', near(R.ganancia_ventas_cop, R.total_ventas_cop - R.costo_produccion) && near(R.ganancia_ventas_cop, ticket.utilidad_neta), R);
check('reposición aparte (compras del periodo)', near(R.reposicion_stock_cop, 10 * costoIns), R.reposicion_stock_cop);
check('mermas solo restan de la ganancia final', R.mermas_descontadas > 0 && near(R.utilidad_neta, R.ganancia_ventas_cop - R.mermas_descontadas), R);
check('margen sobre el total facturado', near(R.margen_utilidad_pct, Math.round((R.utilidad_neta / R.total_ventas_cop) * 10000) / 100), R);
check('cuadre: 1 ticket, sin turnos abiertos', C && C.turnos_cerrados === 1 && C.turnos_abiertos === 0 && r.data.periodo.total_turnos === 1, C);
check('cuadre: tickets = reporte', C && near(C.ventas_cop, R.total_ventas_cop) && near(C.credito_cop, R.ventas_credito_cop) && near(C.costo_cop, R.costo_produccion) && near(C.ganancia_cop, R.ganancia_ventas_cop), { C, R });

// Por fecha (todo el día): el cuadre suma los turnos que abrieron hoy
r = await api('GET', `/api/reportes/cierre-rango?desde=${hoy}&hasta=${hoy}`, null, t);
check('por fecha: cuadre con los turnos del día', r.status === 200 && r.data.cuadre_turnos && r.data.cuadre_turnos.turnos_cerrados >= 1, r.data && r.data.cuadre_turnos);
// Con el filtro viejo de turno del semanal no hay cuadre
r = await api('GET', `/api/reportes/cierre-rango?desde=${hoy}&hasta=${hoy}&turno_desde=Mañana`, null, t);
check('con filtro de turno del semanal: sin cuadre', r.status === 200 && r.data.cuadre_turnos === null, r.data && r.data.cuadre_turnos);

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);
