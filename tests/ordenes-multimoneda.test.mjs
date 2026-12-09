// Prueba de la orden de compra multimoneda:
//  - precios escritos en la moneda del proveedor (USD/VES) se pasan a pesos con la tasa;
//  - al recibir se puede pagar con varias cuentas/monedas (un gasto por cada pago, en su moneda);
//  - las órdenes en pesos con un solo pago siguen como antes (un gasto por insumo).
// Uso: npm test   (ver tests/run.mjs)
const BASE = process.argv[2] || 'http://localhost:3999';
let fallos = 0;
const check = (n, c, i = '') => { console.log((c ? '  OK   ' : '  FALLA ') + n + (c ? '' : '  -> ' + JSON.stringify(i))); if (!c) fallos++; };
async function api(method, path, body, token) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { 'x-auth-token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
}
const near = (a, b, tol = 0.01) => Math.abs(parseFloat(a) - b) < tol;

const t = (await api('POST', '/api/auth/login', { usuario: 'Admin Principal', password: 'AdminPrueba1' })).data.token;
await api('POST', '/api/tasas', { USD: 4000, VES: 100 }, t);
const est = (await api('GET', '/api/caja/estado', null, t)).data;
if (!est.abierta) await api('POST', '/api/caja/abrir', { fondo_inicial_cop: 0, turno: 'Tarde' }, t);

await api('POST', '/api/insumos', { nombre: 'Proteína importada OC', unidad_medida: 'und', costo_unitario: 40000, stock_actual: 0, stock_minimo: 0 }, t);
await api('POST', '/api/insumos', { nombre: 'Vasos OC multi', unidad_medida: 'und', costo_unitario: 300, stock_actual: 0, stock_minimo: 0 }, t);
const insumos = (await api('GET', '/api/insumos', null, t)).data;
const prot = insumos.find(i => i.nombre.trim() === 'Proteína importada OC');
const vasos = insumos.find(i => i.nombre.trim() === 'Vasos OC multi');
const gastosDe = async (id) => (await api('GET', '/api/gastos', null, t)).data.filter(g => String(g.orden_compra_id) === String(id));

// 1. Orden con precios en dólares: 2 proteínas a US$12 y 100 vasos a US$0,05, tasa 4.000
let r = await api('POST', '/api/inventario/orden-compra/confirmar', {
  metodo_pago: 'Mixto', moneda_precios: 'USD', tasa_precios: 4000,
  items: [{ insumo_id: prot.id, cantidad: 2, costo_original: 12 }, { insumo_id: vasos.id, cantidad: 100, costo_original: 0.05 }]
}, t);
check('orden en USD creada', r.status === 200, r);
const idUsd = r.data?.id;
check('total en pesos = (24 + 5) × 4.000', near(r.data?.total_cop, 116000), r.data?.total_cop);

let d = (await api('GET', `/api/inventario/ordenes-compra/${idUsd}`, null, t)).data;
check('la orden guarda moneda y tasa de los precios', d.orden.moneda_precios === 'USD' && near(d.orden.tasa_precios, 4000), d.orden);
const itProt = d.items.find(i => i.insumo_id === prot.id);
const itVas = d.items.find(i => i.insumo_id === vasos.id);
check('el item guarda el precio en USD y en pesos', near(itProt.costo_original, 12) && near(itProt.costo_unitario, 48000), itProt);

// Orden "varias cuentas" sin decir cómo se pagó: no se puede recibir
r = await api('POST', `/api/inventario/ordenes-compra/${idUsd}/recibir`, { items: [{ item_id: itProt.item_id, cantidad_recibida: 2 }] }, t);
check('recibir orden mixta sin pagos → 400', r.status === 400, r);

// Pagos que no cuadran → 400
r = await api('POST', `/api/inventario/ordenes-compra/${idUsd}/recibir`, {
  items: [{ item_id: itProt.item_id, cantidad_recibida: 2, monto_pagado: 24 }, { item_id: itVas.item_id, cantidad_recibida: 100, monto_pagado: 5 }],
  pagos: [{ metodo_pago: 'Efectivo USD', monto_original: 10 }]
}, t);
check('pagos que no cuadran → 400', r.status === 400 && /coincidir/.test(r.data?.error || ''), r);

// Recibir con tasa nueva (4.100) y pago mixto: US$20 en efectivo + Bs 400 por Pago Móvil + el resto en pesos
// Mercancía: 29 USD × 4.100 = 118.900 COP. US$20 = 82.000 (tasa del día 4.000→ ojo: los pagos usan la tasa del día 4.000)
// Pagos: 20 × 4.000 = 80.000 + 400 × 100 = 40.000 → 120.000; con tolerancia 0,5% (594) no cuadra → ajustar pesos
// Usamos: US$20 (80.000) + Bs 300 (30.000) + 8.900 COP = 118.900
r = await api('POST', `/api/inventario/ordenes-compra/${idUsd}/recibir`, {
  tasa_precios: 4100,
  items: [{ item_id: itProt.item_id, cantidad_recibida: 2, monto_pagado: 24 }, { item_id: itVas.item_id, cantidad_recibida: 100, monto_pagado: 5 }],
  pagos: [{ metodo_pago: 'Efectivo USD', monto_original: 20 }, { metodo_pago: 'Pago Móvil', monto_original: 300 }, { metodo_pago: 'Efectivo COP', monto_original: 8900 }]
}, t);
check('recibir con pago mixto', r.status === 200, r);
const ins2 = (await api('GET', '/api/insumos', null, t)).data;
const p2 = ins2.find(i => i.id === prot.id), v2 = ins2.find(i => i.id === vasos.id);
check('stock sumado', near(p2.stock_actual, 2) && near(v2.stock_actual, 100), { p: p2.stock_actual, v: v2.stock_actual });
check('costo nuevo en pesos con la tasa de la recepción (12 × 4.100)', near(p2.costo_unitario, 49200) && near(v2.costo_unitario, 205), { p: p2.costo_unitario, v: v2.costo_unitario });

let g = await gastosDe(idUsd);
check('un gasto por cada pago (3)', g.length === 3, g);
const gUsd = g.find(x => x.metodo_pago === 'Efectivo USD');
const gVes = g.find(x => x.metodo_pago === 'Pago Móvil');
const gCop = g.find(x => x.metodo_pago === 'Efectivo COP');
check('gasto USD: 20 dólares = 80.000', gUsd && gUsd.moneda === 'USD' && near(gUsd.monto, 20) && near(gUsd.monto_cop, 80000), gUsd);
check('gasto VES: Bs 300 = 30.000', gVes && gVes.moneda === 'VES' && near(gVes.monto, 300) && near(gVes.monto_cop, 30000), gVes);
check('gasto COP: 8.900', gCop && gCop.moneda === 'COP' && near(gCop.monto_cop, 8900), gCop);
d = (await api('GET', `/api/inventario/ordenes-compra/${idUsd}`, null, t)).data;
check('orden recibida, total 118.900 y método Mixto', near(d.orden.total_cop, 118900) && d.orden.metodo_pago === 'Mixto' && JSON.parse(d.orden.pagos).length === 3, d.orden);

// 2. Orden en pesos con un solo pago: como siempre (un gasto por insumo)
r = await api('POST', '/api/inventario/orden-compra/confirmar', {
  metodo_pago: 'Bancolombia', moneda: 'COP', tasa_cambio: 1,
  items: [{ insumo_id: vasos.id, cantidad: 50, costo_unitario: 200 }, { insumo_id: prot.id, cantidad: 1, costo_unitario: 50000 }]
}, t);
check('orden en pesos creada', r.status === 200 && near(r.data.total_cop, 60000), r);
const idCop = r.data.id;
d = (await api('GET', `/api/inventario/ordenes-compra/${idCop}`, null, t)).data;
r = await api('POST', `/api/inventario/ordenes-compra/${idCop}/recibir`, {
  items: d.items.map(i => ({ item_id: i.item_id, cantidad_recibida: i.cantidad, monto_pagado_cop: i.cantidad * i.costo_unitario }))
}, t);
check('recibir orden en pesos (sin pagos)', r.status === 200, r);
g = await gastosDe(idCop);
check('como siempre: un gasto por insumo, Bancolombia', g.length === 2 && g.every(x => x.metodo_pago === 'Bancolombia'), g);

// 3. Orden en pesos pagada en dos cuentas
r = await api('POST', '/api/inventario/orden-compra/confirmar', {
  metodo_pago: 'Efectivo COP', items: [{ insumo_id: vasos.id, cantidad: 10, costo_unitario: 1000 }]
}, t);
const id3 = r.data.id;
d = (await api('GET', `/api/inventario/ordenes-compra/${id3}`, null, t)).data;
r = await api('POST', `/api/inventario/ordenes-compra/${id3}/recibir`, {
  items: [{ item_id: d.items[0].item_id, cantidad_recibida: 10, monto_pagado_cop: 10000 }],
  pagos: [{ metodo_pago: 'Efectivo COP', monto_original: 6000 }, { metodo_pago: 'Dueño', monto_original: 4000 }]
}, t);
check('orden en pesos pagada con caja y dueño', r.status === 200, r);
g = await gastosDe(id3);
check('dos gastos: 6.000 caja y 4.000 dueño', g.length === 2 && g.some(x => x.metodo_pago === 'Dueño' && near(x.monto_cop, 4000)), g);

// Cuenta inexistente → 400
r = await api('POST', '/api/inventario/orden-compra/confirmar', { metodo_pago: 'Efectivo COP', items: [{ insumo_id: vasos.id, cantidad: 1, costo_unitario: 1 }] }, t);
d = (await api('GET', `/api/inventario/ordenes-compra/${r.data.id}`, null, t)).data;
r = await api('POST', `/api/inventario/ordenes-compra/${r.data.id}/recibir`, {
  items: [{ item_id: d.items[0].item_id, cantidad_recibida: 1, monto_pagado_cop: 1 }], pagos: [{ metodo_pago: 'Cuenta falsa', monto_original: 1 }]
}, t);
check('cuenta de pago que no existe → 400', r.status === 400, r);

// Precio en USD sin tasa → 400
r = await api('POST', '/api/inventario/orden-compra/confirmar', { metodo_pago: 'Efectivo USD', moneda_precios: 'USD', items: [{ insumo_id: vasos.id, cantidad: 1, costo_original: 1 }] }, t);
check('precios en USD sin tasa → 400', r.status === 400, r);

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
