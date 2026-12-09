// Prueba del inventario SEMANAL (la semana se identifica por la fecha de su lunes).
// Usa el admin de flujos.test.mjs. Uso: npm test   (ver tests/run.mjs)
const BASE = process.argv[2] || 'http://localhost:3999';
let fallos = 0;
const check = (n, c, i = '') => { console.log((c ? '  OK   ' : '  FALLA ') + n + (c ? '' : '  -> ' + JSON.stringify(i))); if (!c) fallos++; };
async function api(method, path, body, token) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { 'x-auth-token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
}
const near = (a, b) => Math.abs(a - b) < 0.01;

const t = (await api('POST', '/api/auth/login', { usuario: 'Admin Principal', password: 'AdminPrueba1' })).data.token;
const mk = async (nombre, stock, costo) => (await api('POST', '/api/insumos', { nombre, unidad_medida: 'und', stock_actual: stock, stock_minimo: 2, stock_fijo: 30, costo_unitario: costo }, t)).data.insumo.id;
const stockDe = async (id) => parseFloat((await api('GET', '/api/insumos', null, t)).data.find(i => i.id === id).stock_actual);

const galleta = await mk('Galleta semanal', 20, 500);
let r;

// ---------- Inventario semanal ----------
console.log('== Inventario semanal ==');
// Semanas de marzo de 2025 (lunes 3 y lunes 17) para no chocar con las otras pruebas
const S1 = '2025-03-03', S2 = '2025-03-17';
r = await api('GET', '/api/admin/inventario-mensual?mes=2025-03-04', null, t);
check('una fecha que no es lunes -> 400', r.status === 400, r);
r = await api('GET', '/api/admin/inventario-mensual?mes=2025-02-30', null, t);
check('una fecha que no existe -> 400', r.status === 400, r);
r = await api('GET', `/api/admin/inventario-mensual?mes=${S1}`, null, t);
check('la semana se abre con el lunes', r.status === 200 && r.data.mes === S1 && !r.data.cierre && r.data.items.some(i => i.insumo_id === galleta), r.data);
check('conteo a ciegas: no trae lo que dice el sistema', r.data.items.every(i => !('esperado' in i)), r.data.items[0]);

// Semana 1: faltan 2 galletas (-$1.000)
r = await api('POST', '/api/admin/inventario-mensual', { mes: S1, conteos: [{ insumo_id: galleta, contado: 18 }], cerrar: true }, t);
check('cerrar la semana 1', r.status === 200 && r.data.cerrado === true, r);
r = await api('GET', `/api/admin/inventario-mensual?mes=${S1}`, null, t);
const gal1 = r.data.items.find(i => i.insumo_id === galleta);
check('semana 1: sistema 20, físico 18, faltan 2', gal1 && near(gal1.esperado, 20) && near(gal1.contado, 18) && near(gal1.diferencia, -2), gal1);
r = await api('POST', '/api/admin/inventario-mensual', { mes: S1, conteos: [{ insumo_id: galleta, contado: 20 }] }, t);
check('la semana cerrada no se puede modificar', r.status === 409, r);

// Semana 2 (sin ajustar la 1): faltan 3 (-$1.500)
r = await api('POST', '/api/admin/inventario-mensual', { mes: S2, conteos: [{ insumo_id: galleta, contado: 17 }], cerrar: true }, t);
check('cerrar la semana 2', r.status === 200 && r.data.cerrado === true, r);

r = await api('GET', '/api/reportes/inventario-mes?mes=2025-03', null, t);
check('cierre mensual: muestra el ÚLTIMO conteo semanal del mes', r.status === 200 && r.data.inventario && r.data.inventario.mes === S2, r.data && r.data.inventario);
check('cierre mensual: trae las dos semanas contadas', r.data.semanas && r.data.semanas.length === 2 && r.data.semanas[0].mes === S1 && r.data.semanas[1].mes === S2, r.data.semanas);
check('cierre mensual: los faltantes NO se suman entre semanas (son del último conteo)', r.data.top_faltantes.some(f => f.nombre === 'Galleta semanal' && near(f.diferencia, -3)), r.data.top_faltantes);
r = await api('GET', '/api/reportes/inventario-mes?mes=2025-04', null, t);
check('un mes sin semanas contadas: sin inventario', r.status === 200 && r.data.inventario === null && r.data.semanas.length === 0, r.data);

// Ajustar la semana 2 deja el stock igual a lo contado
const id2 = (await api('GET', `/api/admin/inventario-mensual?mes=${S2}`, null, t)).data.cierre.id;
r = await api('POST', `/api/admin/inventario-mensual/${id2}/ajustar`, { descontar: false }, t);
check('reajustar la semana 2 -> 200', r.status === 200, r);
check('stock reajustado a lo contado (17)', near(await stockDe(galleta), 17));

// Reabrir una semana cerrada (con la clave del admin)
r = await api('POST', '/api/inventario-mensual/reabrir', { mes: S1, admin_password: 'AdminPrueba1' }, t);
check('reabrir la semana 1', r.status === 200, r);
r = await api('GET', `/api/admin/inventario-mensual?mes=${S1}`, null, t);
check('semana 1 vuelve a borrador con lo contado', r.data.cierre.estado === 'borrador' && r.data.items.find(i => i.insumo_id === galleta).contado === 18 && r.data.reaperturas.length === 1, r.data);
r = await api('POST', '/api/inventario-mensual/reabrir', { mes: '2025-03-05', admin_password: 'AdminPrueba1' }, t);
check('reabrir con una fecha que no es lunes -> 400', r.status === 400, r);

// Los cierres mensuales viejos (AAAA-MM) se siguen aceptando
r = await api('GET', '/api/admin/inventario-mensual?mes=2025-03', null, t);
check('un cierre mensual viejo se sigue pudiendo ver', r.status === 200 && r.data.mes === '2025-03', r);

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);
