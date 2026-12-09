// Prueba de la leche a escoger al vender (matcha, lattes…): la bebida con leche base deja escoger
// otra leche, cobra su adicional, descuenta la leche escogida (no la base) y al anular la devuelve.
// Uso: npm test   (ver tests/run.mjs)
const BASE = process.argv[2] || 'http://localhost:3999';
let fallos = 0;
const check = (n, c, i = '') => { console.log((c ? '  OK   ' : '  FALLA ') + n + (c ? '' : '  -> ' + JSON.stringify(i))); if (!c) fallos++; };
async function api(method, path, body, token) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { 'x-auth-token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
}
const near = (a, b) => Math.abs(a - b) < 0.01;

const t = (await api('POST', '/api/auth/login', { usuario: 'Admin Principal', password: 'AdminPrueba1' })).data.token;
const tasas = { USD: 4000, VES: 100 };

const crearIns = async (nombre, unidad, costo, stock) => {
  await api('POST', '/api/insumos', { nombre, unidad_medida: unidad, costo_unitario: costo, stock_actual: stock, stock_minimo: 0 }, t);
  return (await api('GET', '/api/insumos', null, t)).data.find(i => i.nombre.trim() === nombre);
};
const completa = await crearIns('Leche Completa (150ML)', 'porcion', 600, 10);
const almendra = await crearIns('Leche Almendra (150ML)', 'porcion', 1500, 10);
const matcha = await crearIns('Matcha prueba', 'gr', 100, 100);
const stock = async (ins) => parseFloat((await api('GET', '/api/insumos', null, t)).data.find(i => i.id === ins.id).stock_actual);

let r = await api('GET', '/api/opciones-leche', null, t);
const ops = r.data;
check('leches por defecto: entera (base) y almendra con adicional', r.status === 200 && ops[0].insumo_id === completa.id && ops[0].base
  && ops.some(o => o.insumo_id === almendra.id && o.recargo === 4000), ops);
check('sin sesión no se ven', (await api('GET', '/api/opciones-leche')).status === 401);

r = await api('POST', '/api/productos', { nombre: 'Matcha Latte prueba', categoria: 'Matcha', precio_venta: 13000, costo_produccion: 780,
  receta: [{ insumo_id: completa.id, cantidad: 0.8 }, { insumo_id: matcha.id, cantidad: 3 }] }, t);
let prods = (await api('GET', '/api/productos', null, t)).data.productos;
const ml = prods.find(p => p.nombre === 'Matcha Latte prueba');
check('el matcha deja escoger leche (usa_leche)', ml && ml.usa_leche === true, ml);
const otro = prods.find(p => p.nombre !== 'Matcha Latte prueba' && !p.usa_leche);
check('un producto sin leche no la pide', !prods.some(p => p.usa_leche && p.id !== ml.id) || !!otro, prods.filter(p => p.usa_leche).map(p => p.nombre));

const est = (await api('GET', '/api/caja/estado', null, t)).data;
if (!est.abierta) await api('POST', '/api/caja/abrir', { fondo_inicial_cop: 0, turno: 'Tarde' }, t);

// Con almendra: cobra 13.000 + 4.000 y descuenta almendra en vez de la entera
const c0 = await stock(completa), a0 = await stock(almendra);
r = await api('POST', '/api/ventas', { items: [{ producto_id: ml.id, cantidad: 2, leche_insumo_id: almendra.id }], pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: 26000 }], tasas, tipo_transaccion: 'Venta' }, t);
check('pagar sin el adicional no alcanza', r.status === 400, r);
r = await api('POST', '/api/ventas', { items: [{ producto_id: ml.id, cantidad: 2, leche_insumo_id: almendra.id }], pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: 34000 }], tasas, tipo_transaccion: 'Venta' }, t);
check('venta con almendra: total 2 × 17.000', r.status === 201 && near(r.data.resumen.total_venta_cop, 34000), r);
const ventaId = r.data.venta_id;
check('no se descontó leche entera', near(await stock(completa), c0), { antes: c0, despues: await stock(completa) });
check('se descontó 1,6 de almendra', near(await stock(almendra), a0 - 1.6), { antes: a0, despues: await stock(almendra) });

// Con la leche de la receta: precio normal y descuenta la entera
r = await api('POST', '/api/ventas', { items: [{ producto_id: ml.id, cantidad: 1 }], pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: 13000 }], tasas, tipo_transaccion: 'Venta' }, t);
check('venta con leche entera: precio normal', r.status === 201 && near(r.data.resumen.total_venta_cop, 13000), r);
check('descontó 0,8 de leche entera', near(await stock(completa), c0 - 0.8), await stock(completa));

// Leche que no está en la lista: se ignora (precio normal, leche de la receta)
r = await api('POST', '/api/ventas', { items: [{ producto_id: ml.id, cantidad: 1, leche_insumo_id: matcha.id }], pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: 13000 }], tasas, tipo_transaccion: 'Venta' }, t);
check('leche inválida: se vende con la de la receta', r.status === 201 && near(r.data.resumen.total_venta_cop, 13000) && near(await stock(completa), c0 - 1.6), r);

// Anular la venta con almendra devuelve la almendra (y no toca la entera)
const cAntes = await stock(completa);
r = await api('POST', `/api/ventas/${ventaId}/anular`, { admin_password: 'AdminPrueba1' }, t);
check('anular venta con almendra', r.status === 200, r);
check('al anular vuelve la almendra', near(await stock(almendra), a0), await stock(almendra));
check('al anular la entera no cambia', near(await stock(completa), cAntes), await stock(completa));

// Configurar: almendra cuesta 5.000 de más
r = await api('PUT', '/api/opciones-leche', { opciones: [
  { insumo_id: completa.id, nombre: 'Entera', recargo: 0, equivalencia: 1, base: true },
  { insumo_id: almendra.id, nombre: 'Almendra', recargo: 5000, equivalencia: 1 }] }, t);
check('guardar leches', r.status === 200 && r.data.opciones.find(o => o.insumo_id === almendra.id).recargo === 5000, r);
r = await api('PUT', '/api/opciones-leche', { opciones: [{ insumo_id: completa.id, nombre: 'Entera', recargo: 0 }] }, t);
check('sin leche de receta -> 400', r.status === 400, r);
r = await api('PUT', '/api/opciones-leche', { opciones: [{ insumo_id: completa.id, nombre: 'A', base: true }, { insumo_id: completa.id, nombre: 'B' }] }, t);
check('leche repetida -> 400', r.status === 400, r);
r = await api('POST', '/api/ventas', { items: [{ producto_id: ml.id, cantidad: 1, leche_insumo_id: almendra.id }], pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: 18000 }], tasas, tipo_transaccion: 'Venta' }, t);
check('el nuevo adicional se cobra', r.status === 201 && near(r.data.resumen.total_venta_cop, 18000), r);

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);
