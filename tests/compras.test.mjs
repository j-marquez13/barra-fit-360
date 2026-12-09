// Prueba de la orden de compra al RECIBIRLA con lo que en verdad se pagó:
// si costó más (o menos), el costo unitario nuevo = lo pagado ÷ lo que llegó, pasa al
// inventario y la plata que se descuenta es lo pagado.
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
const mk = async (nombre, stock, costo) => (await api('POST', '/api/insumos', { nombre, unidad_medida: 'und', stock_actual: stock, stock_minimo: 0, stock_fijo: 20, costo_unitario: costo }, t)).data.insumo.id;
const insumo = async (id) => (await api('GET', '/api/insumos', null, t)).data.find(i => i.id === id);
const gastosDe = async (ordenId) => (await api('GET', '/api/gastos', null, t)).data;

const fresa = await mk('Fresa compra', 5, 1000);   // pedido 10 a $1.000, llegan 10 y se pagan $12.000 -> $1.200 c/u
const mango = await mk('Mango compra', 2, 500);    // pedido 4 a $500, sin cambio de precio
const kiwi = await mk('Kiwi compra', 0, 800);      // pedido 5 a $800, llegan 4 y se pagan $2.800 -> $700 c/u

let r = await api('POST', '/api/inventario/orden-compra/confirmar', {
  metodo_pago: 'Efectivo', moneda: 'COP', tasa_cambio: 1,
  items: [{ insumo_id: fresa, cantidad: 10, costo_unitario: 1000 }, { insumo_id: mango, cantidad: 4, costo_unitario: 500 }, { insumo_id: kiwi, cantidad: 5, costo_unitario: 800 }]
}, t);
check('confirmar la orden', r.status === 200 && near(r.data.total_cop, 16000), r);
const orden = (await api('GET', '/api/inventario/ordenes-compra', null, t)).data[0];
let det = (await api('GET', `/api/inventario/ordenes-compra/${orden.id}`, null, t)).data;
check('el detalle trae el costo que tiene hoy el inventario', det.items.every(i => i.costo_inventario !== undefined) && near(det.items.find(i => i.insumo_id === fresa).costo_inventario, 1000), det.items);
const itemDe = (id) => det.items.find(i => i.insumo_id === id).item_id;

r = await api('POST', `/api/inventario/ordenes-compra/${orden.id}/recibir`, { items: [{ item_id: itemDe(fresa), cantidad_recibida: 10, monto_pagado_cop: -5 }] }, t);
check('lo pagado negativo -> 400 (y no se recibe nada)', r.status === 400, r);
check('con el error no cambió el stock', near((await insumo(fresa)).stock_actual, 5));

r = await api('POST', `/api/inventario/ordenes-compra/${orden.id}/recibir`, {
  items: [
    { item_id: itemDe(fresa), cantidad_recibida: 10, monto_pagado_cop: 12000 },
    { item_id: itemDe(mango), cantidad_recibida: 4 },
    { item_id: itemDe(kiwi), cantidad_recibida: 4, monto_pagado_cop: 2800 }
  ]
}, t);
check('recibir con lo que en verdad se pagó -> 200', r.status === 200, r);
const cambios = r.data.cambios_costo || [];
check('avisa los costos que cambiaron (fresa y kiwi, no el mango)', cambios.length === 2 && cambios.some(c => c.insumo_id === fresa && near(c.costo_anterior, 1000) && near(c.costo_nuevo, 1200)) && cambios.some(c => c.insumo_id === kiwi && near(c.costo_nuevo, 700)), cambios);

const f = await insumo(fresa), m = await insumo(mango), k = await insumo(kiwi);
check('fresa: costo nuevo $1.200 en el inventario y stock 5 + 10', near(f.costo_unitario, 1200) && near(f.stock_actual, 15), f);
check('mango: sin precio pagado queda el costo de la orden', near(m.costo_unitario, 500) && near(m.stock_actual, 6), m);
check('kiwi: llegaron 4 por $2.800 -> $700 c/u', near(k.costo_unitario, 700) && near(k.stock_actual, 4), k);

const gastos = (await gastosDe()).filter(g => /compra/i.test(g.descripcion || '') || /Reposición de/.test(g.descripcion || ''));
const gFresa = gastos.find(g => /Fresa compra/.test(g.descripcion));
const gKiwi = gastos.find(g => /Kiwi compra/.test(g.descripcion));
check('la plata que se descuenta es lo pagado (fresa $12.000, kiwi $2.800)', gFresa && near(gFresa.monto_cop, 12000) && gKiwi && near(gKiwi.monto_cop, 2800), gastos);

det = (await api('GET', `/api/inventario/ordenes-compra/${orden.id}`, null, t)).data;
check('total de la orden = lo pagado (12.000 + 2.000 + 2.800)', near(det.orden.total_cop, 16800), det.orden);
const itFresa = det.items.find(i => i.insumo_id === fresa);
check('el detalle guarda el costo pedido y el pagado', near(itFresa.costo_unitario, 1000) && near(itFresa.costo_real, 1200) && near(itFresa.cantidad_recibida, 10), itFresa);

r = await api('POST', `/api/inventario/ordenes-compra/${orden.id}/recibir`, { items: [{ item_id: itFresa.item_id, cantidad_recibida: 1 }] }, t);
check('una orden ya recibida no se recibe dos veces', r.status === 400, r);

// ---------- Compra por PAQUETE (agua: 1 paquete = 16 und) ----------
console.log('== Compra por paquete ==');
r = await api('POST', '/api/insumos', { nombre: 'Agua paquete', unidad_medida: 'und', stock_actual: 3, stock_minimo: 0, stock_fijo: 40, costo_unitario: 500, unidades_por_paquete: 16, nombre_paquete: 'paquete' }, t);
check('crear insumo que se compra por paquete de 16', r.status === 201 && near(r.data.insumo.unidades_por_paquete, 16) && r.data.insumo.nombre_paquete === 'paquete', r);
const agua = r.data.insumo.id;
r = await api('POST', '/api/insumos', { nombre: 'Insumo paquete malo', unidad_medida: 'und', unidades_por_paquete: -2 }, t);
check('unidades por paquete negativas -> 400', r.status === 400, r);
// Editar sin mandar el paquete (otras pantallas) no lo borra
const aguaIns = await insumo(agua);
r = await api('PUT', `/api/insumos/${agua}`, { ...aguaIns, unidades_por_paquete: undefined, nombre_paquete: undefined, stock_fijo: 48 }, t);
check('editar sin mandar el paquete lo deja igual', r.status === 200 && near(r.data.insumo.unidades_por_paquete, 16) && near(r.data.insumo.stock_fijo, 48), r.data);
const sug = (await api('GET', '/api/inventario/orden-compra', null, t)).data.items.find(i => i.id === agua);
check('la orden sugerida trae el paquete', sug && near(sug.unidades_por_paquete, 16) && sug.nombre_paquete === 'paquete', sug);

// Se piden 2 paquetes = 32 und (la pantalla manda unidades y por_paquete)
r = await api('POST', '/api/inventario/orden-compra/confirmar', { metodo_pago: 'Efectivo', moneda: 'COP', tasa_cambio: 1, items: [{ insumo_id: agua, cantidad: 32, costo_unitario: 500, por_paquete: true }] }, t);
check('confirmar 2 paquetes (32 und) = $16.000', r.status === 200 && near(r.data.total_cop, 16000), r);
const ordenPaq = (await api('GET', '/api/inventario/ordenes-compra', null, t)).data[0];
det = (await api('GET', `/api/inventario/ordenes-compra/${ordenPaq.id}`, null, t)).data;
const itAgua = det.items[0];
check('la orden guarda el paquete con el que se pidió', near(itAgua.cantidad, 32) && near(itAgua.unidades_por_paquete, 16) && itAgua.nombre_paquete === 'paquete', itAgua);

// Cambiar el paquete del insumo después NO cambia la orden ya hecha
await api('PUT', `/api/insumos/${agua}`, { ...(await insumo(agua)), unidades_por_paquete: 24 }, t);
det = (await api('GET', `/api/inventario/ordenes-compra/${ordenPaq.id}`, null, t)).data;
check('la orden conserva su paquete de 16 aunque el insumo cambie a 24', near(det.items[0].unidades_por_paquete, 16), det.items[0]);

// Llegan los 2 paquetes (32 und) y se pagaron $17.600 -> $550 c/u
r = await api('POST', `/api/inventario/ordenes-compra/${ordenPaq.id}/recibir`, { items: [{ item_id: itAgua.item_id, cantidad_recibida: 32, monto_pagado_cop: 17600 }] }, t);
check('recibir los 2 paquetes', r.status === 200, r);
const a2 = await insumo(agua);
check('inventario en UNIDADES: 3 + 32 = 35 und, costo $550 c/u', near(a2.stock_actual, 35) && near(a2.costo_unitario, 550), a2);

// Un pedido por unidad (sin por_paquete) no guarda paquete
await api('POST', '/api/inventario/orden-compra/confirmar', { metodo_pago: 'Efectivo', moneda: 'COP', tasa_cambio: 1, items: [{ insumo_id: agua, cantidad: 5, costo_unitario: 550 }] }, t);
const ordenUnd = (await api('GET', '/api/inventario/ordenes-compra', null, t)).data[0];
det = (await api('GET', `/api/inventario/ordenes-compra/${ordenUnd.id}`, null, t)).data;
check('pedido por unidad: sin paquete', det.items[0].unidades_por_paquete === null || det.items[0].unidades_por_paquete === undefined, det.items[0]);

// ---------- Proveedores, número de orden y filtros ----------
console.log('== Proveedores ==');
r = await api('POST', '/api/inventario/proveedores', { nombre: 'Frutas Don José', telefono: '3001234567', nit: '900123' }, t);
check('crear proveedor', r.status === 201 && r.data.proveedor.nombre === 'Frutas Don José', r);
const provId = r.data.proveedor.id;
r = await api('POST', '/api/inventario/proveedores', { nombre: 'frutas don josé' }, t);
check('nombre repetido -> 409', r.status === 409, r);
r = await api('POST', '/api/inventario/proveedores', { nombre: '  ' }, t);
check('sin nombre -> 400', r.status === 400, r);
r = await api('PUT', `/api/inventario/proveedores/${provId}`, { nombre: 'Frutas Don José', telefono: '3009998877' }, t);
check('editar proveedor', r.status === 200 && r.data.proveedor.telefono === '3009998877', r);

r = await api('POST', '/api/inventario/orden-compra/confirmar', { metodo_pago: 'Efectivo', moneda: 'COP', tasa_cambio: 1, proveedor_id: provId, notas: 'Entregar temprano', items: [{ insumo_id: agua, cantidad: 2, costo_unitario: 550 }] }, t);
check('orden con proveedor trae número OC-', r.status === 200 && /^OC-\d{6}$/.test(r.data.numero) && r.data.id, r);
const ocProv = r.data.id;
const numOc = r.data.numero;
det = (await api('GET', `/api/inventario/ordenes-compra/${ocProv}`, null, t)).data;
check('el detalle trae proveedor, teléfono, notas y número', det.orden.proveedor_nombre === 'Frutas Don José' && det.orden.proveedor_telefono === '3009998877' && det.orden.notas === 'Entregar temprano' && det.orden.numero === numOc, det.orden);
r = await api('POST', '/api/inventario/orden-compra/confirmar', { metodo_pago: 'Efectivo', moneda: 'COP', proveedor_id: 999999, items: [{ insumo_id: agua, cantidad: 1, costo_unitario: 1 }] }, t);
check('proveedor que no existe -> 400', r.status === 400, r);

let lista = (await api('GET', `/api/inventario/ordenes-compra?proveedor_id=${provId}`, null, t)).data;
check('filtro por proveedor', lista.length === 1 && lista[0].id === ocProv && lista[0].num_items === 1 && lista[0].proveedor_nombre === 'Frutas Don José', lista);
const esRecibida = (o) => o.recibida === true || o.recibida === 1;
lista = (await api('GET', '/api/inventario/ordenes-compra?estado=pendiente', null, t)).data;
check('filtro pendientes', lista.length > 0 && lista.every(o => !esRecibida(o)), lista.map(o => o.recibida));
lista = (await api('GET', '/api/inventario/ordenes-compra?estado=recibida', null, t)).data;
check('filtro recibidas', lista.length > 0 && lista.every(esRecibida), lista.map(o => o.recibida));
const manana = new Date(Date.now() + 86400000).toISOString();
lista = (await api('GET', `/api/inventario/ordenes-compra?desde=${encodeURIComponent(manana)}`, null, t)).data;
check('filtro desde mañana: ninguna', lista.length === 0, lista.length);
const ayer = new Date(Date.now() - 86400000).toISOString();
lista = (await api('GET', `/api/inventario/ordenes-compra?desde=${encodeURIComponent(ayer)}&hasta=${encodeURIComponent(manana)}`, null, t)).data;
check('filtro de ayer a mañana: todas', lista.length >= 4, lista.length);

r = await api('POST', `/api/inventario/ordenes-compra/${ocProv}/recibir`, { items: [{ item_id: det.items[0].item_id, cantidad_recibida: 2 }] }, t);
check('recibir orden con proveedor', r.status === 200, r);

// Borrar proveedor con órdenes: se oculta y la orden conserva el nombre
r = await api('DELETE', `/api/inventario/proveedores/${provId}`, null, t);
check('borrar proveedor', r.status === 200, r);
const provs = (await api('GET', '/api/inventario/proveedores', null, t)).data;
check('ya no aparece en la lista', !provs.some(p => p.id === provId), provs);
det = (await api('GET', `/api/inventario/ordenes-compra/${ocProv}`, null, t)).data;
check('la orden vieja conserva el nombre del proveedor', det.orden.proveedor_nombre === 'Frutas Don José', det.orden);

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);
