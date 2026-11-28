// Prueba de los bolsillos Reposición / Ganancia de la tesorería (reemplazan los Excel de flujo).
// 1) El reparto de un día (función pura): Reposición toma el costo primero del efectivo, después
//    de las cuentas virtuales y, solo si no alcanza, del crédito.
// 2) Contra el servidor: configuración, compras, gastos, pasos entre bolsillos, transferencias y
//    abonos; y que los dos bolsillos siempre sumen el saldo real de cada cuenta.
// Uso: npm test   (ver tests/run.mjs)
import os from 'os';
import path from 'path';

const BASE = process.argv[2] || 'http://localhost:3999';
let fallos = 0;
const check = (n, c, i = '') => { console.log((c ? '  OK   ' : '  FALLA ') + n + (c ? '' : '  -> ' + JSON.stringify(i))); if (!c) fallos++; };
const near = (a, b, tol = 0.01) => Math.abs((a || 0) - (b || 0)) < tol;

// ---------- 1) Reparto de un día ----------
// Importar el controlador abre la base de datos: se apunta a una SQLite temporal (nunca a la real)
for (const k of Object.keys(process.env)) if (k === 'DATABASE_URL' || k.startsWith('PG')) delete process.env[k];
process.env.DB_PATH = path.join(os.tmpdir(), `bolsillos-unidad-${process.pid}.sqlite`);
const { repartirDia, ORDEN_REPOSICION } = await import('../controllers/bolsillosController.js');

let r = repartirDia(30000, [{ cuenta: 'Bancolombia', cop: 50000 }, { cuenta: 'Efectivo COP', cop: 20000 }, { cuenta: 'Pago Móvil', cop: 10000 }, { cuenta: 'Crédito', cop: 40000 }], ORDEN_REPOSICION);
check('día 1: primero todo el efectivo', near(r.r['Efectivo COP'], 1), r);
check('día 1: después Pago Móvil, y Bancolombia no se toca', near(r.r['Pago Móvil'], 1) && !r.r['Bancolombia'], r);
check('día 1: el crédito va todo a Ganancia', near(r.creditoRep, 0) && near(r.creditoTotal, 40000) && near(r.faltante, 0), r);

r = repartirDia(100000, [{ cuenta: 'Efectivo COP', cop: 20000 }, { cuenta: 'Bancolombia', cop: 30000 }, { cuenta: 'Crédito', cop: 80000 }], ORDEN_REPOSICION);
check('día 2: la plata no alcanza: toma toda y completa con crédito', near(r.r['Efectivo COP'], 1) && near(r.r['Bancolombia'], 1) && near(r.creditoRep, 50000) && near(r.faltante, 0), r);

r = repartirDia(200000, [{ cuenta: 'Efectivo COP', cop: 20000 }, { cuenta: 'Crédito', cop: 50000 }], ORDEN_REPOSICION);
check('día 3: vendido por debajo del costo: avisa lo que faltó', near(r.creditoRep, 50000) && near(r.faltante, 130000), r);

r = repartirDia(15000, [{ cuenta: 'Efectivo COP', cop: 10000 }, { cuenta: 'Efectivo USD', cop: 20000 }], ORDEN_REPOSICION);
check('día 4: parte de una cuenta (lo justo del costo)', near(r.r['Efectivo COP'], 1) && near(r.r['Efectivo USD'], 0.25), r);

r = repartirDia(5000, [{ cuenta: 'Cuenta Nueva', cop: 10000 }, { cuenta: 'Binance', cop: 10000 }], ORDEN_REPOSICION);
check('día 5: una cuenta que no está en el orden va de última', near(r.r['Binance'], 0.5) && !r.r['Cuenta Nueva'], r);

// ---------- 2) Contra el servidor ----------
async function api(method, p, body, token) {
  const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { 'x-auth-token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const t = (await api('POST', '/api/auth/login', { usuario: 'Admin Principal', password: 'AdminPrueba1' })).data.token;
const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Caracas' });
const tasas = { USD: 4000, VES: 100 };
const bols = async () => (await api('GET', `/api/flujos?desde=${hoy}&hasta=${hoy}`, null, t)).data;
const saldoDe = (d, cuenta) => d.saldos.find(s => s.cuenta === cuenta).fin;

// Que los dos bolsillos sumen el saldo real de cada cuenta
async function cuadraConTesoreria(nombre) {
  const d = await bols();
  const tes = (await api('GET', '/api/tesoreria/resumen', null, t)).data.cuentas;
  const mal = d.saldos.filter(s => !near(s.fin.rep + s.fin.gan, tes.find(c => c.nombre === s.cuenta).saldo, 0.02));
  check(`${nombre}: Reposición + Ganancia = saldo de cada cuenta`, mal.length === 0, mal);
  return d;
}

let x = await api('GET', '/api/flujos', null, t);
check('sin configurar: lo dice', x.status === 200 && x.data.configurado === false, x.data);
x = await api('POST', '/api/flujos/config', { fecha_inicio: hoy, reposicion_inicial: { 'Efectivo COP': 1000 }, reposicion_por_cobrar_inicial: 0 }, t);
check('configurar desde hoy', x.status === 200 && x.data.config.fecha_inicio === hoy, x);
x = await api('GET', `/api/flujos/config?fecha=${hoy}`, null, t);
check('configuración: saldo de cada cuenta al empezar el día y el orden', x.status === 200 && x.data.cuentas.length > 0 && x.data.orden_reposicion[0] === 'Efectivo COP', x.data);

let d = await cuadraConTesoreria('al configurar');
check('el flujo trae el día de hoy con venta y costo', d.diario.length === 1 && d.diario[0].dia === hoy && d.diario[0].venta > 0, d.diario);
check('lo que entró hoy a Reposición en crédito no pasa del costo', d.diario[0].credito.rep <= d.diario[0].costo + 0.01, d.diario[0]);

// Caja abierta para poder vender
const est = (await api('GET', '/api/caja/estado', null, t)).data;
if (!est.abierta) await api('POST', '/api/caja/abrir', { fondo_inicial_cop: 0, turno: 'Tarde' }, t);

// Compra de inventario: sale de Reposición
let antes = saldoDe(d, 'Efectivo COP');
const ins = (await api('GET', '/api/insumos', null, t)).data;
const insumo = (Array.isArray(ins) ? ins : ins.insumos).find(i => parseFloat(i.costo_unitario) > 0);
x = await api('POST', `/api/insumos/${insumo.id}/restock`, { cantidad: 2, costo_unitario: parseFloat(insumo.costo_unitario), metodo_pago: 'Efectivo COP', moneda: 'COP', tasa_cambio: 1 }, t);
const compra = 2 * parseFloat(insumo.costo_unitario);
d = await bols();
check('compra de inventario: sale de Reposición', x.status === 200 && near(saldoDe(d, 'Efectivo COP').rep, antes.rep - compra) && near(saldoDe(d, 'Efectivo COP').gan, antes.gan), { antes, despues: saldoDe(d, 'Efectivo COP'), compra });

// Gasto general: sale de Ganancia; con bolsillo elegido, de ese
antes = saldoDe(d, 'Efectivo COP');
await api('POST', '/api/gastos', { categoria: 'GASTOS', descripcion: 'Trapos', monto: 3000, moneda: 'COP', tasa_cambio: 1, metodo_pago: 'Efectivo COP' }, t);
await api('POST', '/api/gastos', { categoria: 'GASTOS', descripcion: 'Bolsas para reponer', monto: 700, moneda: 'COP', tasa_cambio: 1, metodo_pago: 'Efectivo COP', bolsillo: 'reposicion' }, t);
d = await bols();
check('gasto general de Ganancia; el elegido de Reposición', near(saldoDe(d, 'Efectivo COP').gan, antes.gan - 3000) && near(saldoDe(d, 'Efectivo COP').rep, antes.rep - 700), { antes, despues: saldoDe(d, 'Efectivo COP') });
check('salen en la lista de movimientos', d.movimientos.some(m => /Trapos/.test(m.concepto) && near(m.gan, -3000)) && d.movimientos.some(m => /reponer/.test(m.concepto) && near(m.rep, -700)), d.movimientos);

// Pasar entre bolsillos (la cuenta no cambia)
antes = saldoDe(d, 'Efectivo COP');
x = await api('POST', '/api/flujos/mover', { cuenta: 'Efectivo COP', desde: 'reposicion', monto: 1500, motivo: 'cambio a ganancia' }, t);
d = await bols();
check('pasar de Reposición a Ganancia', x.status === 201 && near(saldoDe(d, 'Efectivo COP').rep, antes.rep - 1500) && near(saldoDe(d, 'Efectivo COP').gan, antes.gan + 1500), { antes, despues: saldoDe(d, 'Efectivo COP') });
x = await api('POST', '/api/flujos/mover', { cuenta: 'Efectivo COP', desde: 'reposicion', monto: 0, motivo: 'x' }, t);
check('pasar: el monto debe ser mayor a 0', x.status === 400, x);

// Transferencia solo de Ganancia: sale de Ganancia de una cuenta y entra a Ganancia de la otra
antes = { ef: saldoDe(d, 'Efectivo COP'), ba: saldoDe(d, 'Bancolombia') };
x = await api('POST', '/api/tesoreria/transferir', { cuenta_origen: 'Efectivo COP', cuenta_destino: 'Bancolombia', monto_origen: 500, tasa_cambio: 1, motivo: 'consignación', bolsillo: 'ganancia' }, t);
d = await bols();
check('transferencia de Ganancia', x.status === 201 && near(saldoDe(d, 'Efectivo COP').gan, antes.ef.gan - 500) && near(saldoDe(d, 'Efectivo COP').rep, antes.ef.rep)
  && near(saldoDe(d, 'Bancolombia').gan, antes.ba.gan + 500) && near(saldoDe(d, 'Bancolombia').rep, antes.ba.rep), { antes, despues: { ef: saldoDe(d, 'Efectivo COP'), ba: saldoDe(d, 'Bancolombia') } });

// Una venta nueva: entra completa a la cuenta (repartida entre los dos bolsillos)
antes = saldoDe(d, 'Efectivo COP');
const prod = (await api('GET', '/api/productos', null, t)).data.productos.find(p => p.activo !== false && parseFloat(p.precio_venta) > 0);
const P = parseFloat(prod.precio_venta);
x = await api('POST', '/api/ventas', { items: [{ producto_id: prod.id, cantidad: 1 }], pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: P }], tasas, tipo_transaccion: 'Venta' }, t);
d = await bols();
const desp = saldoDe(d, 'Efectivo COP');
check('venta: la cuenta sube lo cobrado, repartido en los dos bolsillos', x.status === 201 && near(desp.rep + desp.gan, antes.rep + antes.gan + P), { antes, desp, P });

// Abonos: con Reposición sin nada por cobrar van a Ganancia; si Reposición tiene por cobrar, primero a ella
const conAbonos = d.diario[0].abonos;
if (conAbonos.rep + conAbonos.gan > 0) {
  check('abonos: sin nada por cobrar de Reposición, van a Ganancia', near(conAbonos.rep, 0), conAbonos);
  await api('POST', '/api/flujos/config', { fecha_inicio: hoy, reposicion_inicial: { 'Efectivo COP': 1000 }, reposicion_por_cobrar_inicial: 10000000 }, t);
  d = await bols();
  const total = d.diario[0].abonos.rep + d.diario[0].abonos.gan;
  check('abonos: si Reposición tiene por cobrar, primero le devuelven a ella', near(d.diario[0].abonos.gan, 0) && near(d.diario[0].abonos.rep, total), d.diario[0].abonos);
  check('abonos: baja lo que Reposición tiene por cobrar', near(d.por_cobrar.reposicion_fin, 10000000 + d.diario[0].credito.rep - total), d.por_cobrar);
} else {
  check('(no hubo abonos hoy en las pruebas anteriores)', true);
}
await cuadraConTesoreria('al final');

// Gasto registrado desde el módulo Flujos: sale del bolsillo elegido
antes = saldoDe(d, 'Efectivo COP');
x = await api('POST', '/api/flujos/gasto', { categoria: 'FIJO', descripcion: 'Pago nómina', monto: 2500, moneda: 'COP', tasa_cambio: 1, metodo_pago: 'Efectivo COP', bolsillo: 'ganancia' }, t);
d = await bols();
check('gasto desde Flujos: sale de Ganancia', x.status === 201 && near(saldoDe(d, 'Efectivo COP').gan, antes.gan - 2500) && near(saldoDe(d, 'Efectivo COP').rep, antes.rep), { status: x.status, antes, despues: saldoDe(d, 'Efectivo COP') });

// Registrar con la fecha real (compras y cambios que se anotaron después)
const ayer = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Caracas' });
const manana = new Date(Date.now() + 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Caracas' });
x = await api('POST', '/api/flujos/gasto', { categoria: 'REPOSICION', descripcion: 'Barritas de ayer', monto: 4321, moneda: 'COP', tasa_cambio: 1, metodo_pago: 'Efectivo COP', bolsillo: 'reposicion', fecha: ayer }, t);
const movAyer = (await api('GET', `/api/tesoreria/movimientos?desde=${ayer}&hasta=${ayer}`, null, t)).data.movimientos;
const movHoy = (await api('GET', `/api/tesoreria/movimientos?desde=${hoy}&hasta=${hoy}`, null, t)).data.movimientos;
check('gasto con fecha de ayer: queda ayer, no hoy', x.status === 201 && movAyer.some(m => /Barritas de ayer/.test(m.concepto)) && !movHoy.some(m => /Barritas de ayer/.test(m.concepto)), { status: x.status });
x = await api('POST', '/api/flujos/gasto', { categoria: 'FIJO', descripcion: 'futuro', monto: 1, moneda: 'COP', tasa_cambio: 1, metodo_pago: 'Efectivo COP', bolsillo: 'ganancia', fecha: manana }, t);
check('gasto con fecha futura: no se acepta', x.status === 400, x);
x = await api('POST', '/api/tesoreria/transferir', { cuenta_origen: 'Efectivo COP', cuenta_destino: 'Efectivo USD', monto_origen: 8000, tasa_cambio: 0.00025, motivo: 'cambio de ayer', bolsillo: 'ganancia', fecha: ayer }, t);
const cambioAyer = (await api('GET', `/api/tesoreria/movimientos?desde=${ayer}&hasta=${ayer}&cuenta=Efectivo%20USD`, null, t)).data.movimientos;
check('cambio de moneda con fecha de ayer', x.status === 201 && cambioAyer.some(m => /cambio de ayer/.test(m.concepto) && Math.abs(m.monto - 2) < 0.001), { status: x.status, cambioAyer });
x = await api('POST', '/api/flujos/mover', { cuenta: 'Efectivo COP', desde: 'ganancia', monto: 100, motivo: 'para reposición (ayer)', fecha: ayer }, t);
check('pasar entre bolsillos con fecha de ayer', x.status === 201, x);
await cuadraConTesoreria('con lo registrado con fecha de ayer');

// Permiso aparte: Flujos solo para quien lo tenga (los cajeros con Tesorería no lo ven)
x = await api('POST', '/api/flujos/config', { fecha_inicio: hoy }, null);
check('sin sesión no se puede configurar', x.status === 401 || x.status === 403, x.status);
await api('POST', '/api/usuarios', { nombre: 'Cajero Con Tesoreria', turno: 'Mañana', password: 'cajerotes1', permisos: ['pos', 'caja', 'tesoreria'] }, t);
const tc = (await api('POST', '/api/auth/login', { usuario: 'Cajero Con Tesoreria', password: 'cajerotes1' })).data.token;
await api('POST', '/api/auth/cambiar-password', { password_nueva: 'cajerotes2' }, tc);
check('un cajero con Tesorería no ve los Flujos', (await api('GET', '/api/flujos', null, tc)).status === 403);
check('ni registra gastos de los bolsillos', (await api('POST', '/api/flujos/gasto', { categoria: 'FIJO', descripcion: 'x', monto: 1, moneda: 'COP', tasa_cambio: 1, metodo_pago: 'Efectivo COP', bolsillo: 'ganancia' }, tc)).status === 403);
await api('POST', '/api/usuarios', { nombre: 'Encargado Flujos', turno: 'Mañana', password: 'flujos1', permisos: ['flujos'] }, t);
const tf = (await api('POST', '/api/auth/login', { usuario: 'Encargado Flujos', password: 'flujos1' })).data.token;
await api('POST', '/api/auth/cambiar-password', { password_nueva: 'flujos22' }, tf);
check('el usuario de Flujos los ve', (await api('GET', `/api/flujos?desde=${hoy}&hasta=${hoy}`, null, tf)).status === 200);
check('y registra sus gastos', (await api('POST', '/api/flujos/gasto', { categoria: 'EXTRA', descripcion: 'Azúcar', monto: 1000, moneda: 'COP', tasa_cambio: 1, metodo_pago: 'Efectivo COP', bolsillo: 'reposicion' }, tf)).status === 201);
check('pero no ve la Tesorería si no se la dan', (await api('GET', '/api/tesoreria/resumen', null, tf)).status === 403);
await cuadraConTesoreria('con el gasto del usuario de Flujos');

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);
