// Prueba del cierre mensual por turnos: el periodo puede empezar en la apertura de un turno y
// terminar en el cierre de otro (para los turnos que cruzan de un mes a otro).
// Se arman tres turnos seguidos (A, B, C) con una venta cada uno y se consulta el rango por turnos.
// Uso: npm test   (ver tests/run.mjs)
const BASE = process.argv[2] || 'http://localhost:3999';
let fallos = 0;
const check = (n, c, i = '') => { console.log((c ? '  OK   ' : '  FALLA ') + n + (c ? '' : '  -> ' + JSON.stringify(i))); if (!c) fallos++; };
async function api(method, path, body, token) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { 'x-auth-token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
}
const t = (await api('POST', '/api/auth/login', { usuario: 'Admin Principal', password: 'AdminPrueba1' })).data.token;
const tasas = { USD: 4000, VES: 100 };
const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Caracas' });
const dormir = (ms) => new Promise(r => setTimeout(r, ms));

async function cerrar() {
  const nev = (await api('GET', '/api/caja/conteo-nevera', null, t)).data;
  if (nev.items.length && !nev.conteo) await api('POST', '/api/caja/conteo-nevera', { conteos: nev.items.map(i => ({ insumo_id: i.insumo_id, contado: 0 })) }, t);
  return api('POST', '/api/caja/cerrar', { monto_declarado_cop: 0, tasas }, t);
}

const prod = (await api('GET', '/api/productos', null, t)).data.productos.find(p => p.activo !== false && parseFloat(p.precio_venta) > 0);
const P = parseFloat(prod.precio_venta);
const vender = () => api('POST', '/api/ventas', { items: [{ producto_id: prod.id, cantidad: 1 }], pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: P }], tasas, tipo_transaccion: 'Venta' }, t);

// Un turno con una venta. Se espera 1,1 s entre turnos porque las fechas se guardan al segundo.
async function turnoConVenta(turno) {
  await dormir(1100);
  const r = await api('POST', '/api/caja/abrir', { fondo_inicial_cop: 0, turno }, t);
  const v = await vender();
  const c = await cerrar();
  check(`turno ${turno}: abre, vende y cierra`, (r.status === 201) && v.status === 201 && c.status === 200, { abrir: r, venta: v.status, cerrar: c.status });
  return r.data.sesion.id;
}

const estado = (await api('GET', '/api/caja/estado', null, t)).data;
if (estado.abierta) await cerrar();
const A = await turnoConVenta('Mañana');
const B = await turnoConVenta('Tarde');
const C = await turnoConVenta('Completo');

// Lista de turnos del periodo
let r = await api('GET', `/api/reportes/turnos?desde=${hoy}&hasta=${hoy}`, null, t);
const tB = r.data && r.data.turnos.find(x => x.id === B);
check('lista de turnos: trae los tres turnos en orden', r.status === 200 && [A, B, C].every(id => r.data.turnos.some(x => x.id === id)) && r.data.turnos.findIndex(x => x.id === A) < r.data.turnos.findIndex(x => x.id === C), r.data);
check('lista de turnos: fecha, hora, turno y cajero', tB && tB.fecha_apertura === hoy && tB.turno === 'Tarde' && tB.cajero === 'Admin Principal' && /^\d\d:\d\d$/.test(tB.hora_apertura) && tB.fecha_cierre === hoy && !tB.abierta, tB);
check('lista de turnos: pide fechas válidas', (await api('GET', '/api/reportes/turnos?desde=ayer', null, t)).status === 400);

// Cierre por turnos
const rango = (q) => api('GET', `/api/reportes/cierre-rango?desde=${hoy}&hasta=${hoy}&${q}`, null, t);
const soloB = await rango(`sesion_desde=${B}&sesion_hasta=${B}`);
check('rango de un solo turno: solo su venta', soloB.status === 200 && soloB.data.resumen.total_transacciones === 1 && Math.abs(soloB.data.resumen.total_ventas_cop - P) < 0.01, soloB.data && soloB.data.resumen);
check('rango por turnos: dice en qué turno empieza y termina', soloB.data.periodo.inicio.id === B && soloB.data.periodo.inicio.turno === 'Tarde' && soloB.data.periodo.fin.id === B && soloB.data.periodo.total_turnos === 1, soloB.data.periodo);
r = await rango(`sesion_desde=${A}&sesion_hasta=${B}`);
check('rango A→B: dos ventas, dos turnos', r.data.resumen.total_transacciones === 2 && r.data.periodo.total_turnos === 2, r.data && r.data.periodo);
r = await rango(`sesion_desde=${B}`);
check('solo turno de inicio (hasta fin del día): B y C', r.status === 200 && r.data.resumen.total_transacciones === 2 && r.data.periodo.fin === null, r.data && r.data.resumen);
r = await rango(`sesion_hasta=${A}`);
const sinTurno = (await api('GET', `/api/reportes/cierre-rango?desde=${hoy}&hasta=${hoy}`, null, t)).data.resumen.total_transacciones;
check('solo turno final: lo de C queda fuera', r.status === 200 && r.data.resumen.total_transacciones === sinTurno - 2, { conA: r.data.resumen.total_transacciones, dia: sinTurno });
check('turno de inicio posterior al final: error', (await rango(`sesion_desde=${C}&sesion_hasta=${A}`)).status === 400);
check('turno que no existe: error', (await rango('sesion_desde=999999')).status === 400);

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);
