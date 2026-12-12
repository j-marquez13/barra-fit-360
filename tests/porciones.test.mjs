// Prueba de las porciones de fruta del batido: al vender se escogen (2 de una fruta o 1 de cada)
// y se descuenta exactamente eso; sin porciones se usa la cantidad configurada (como antes).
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

const crearFruta = async (nombre) => {
  await api('POST', '/api/insumos', { nombre, unidad_medida: 'porcion', costo_unitario: 400, stock_actual: 20, stock_minimo: 0,
    es_para_batidos: true, es_sabor_batido: true, cantidad_sola: 2, cantidad_combinada: 1 }, t);
  return (await api('GET', '/api/insumos', null, t)).data.find(i => i.nombre.trim() === nombre);
};
const fresa = await crearFruta('Fresa porciones');
const mango = await crearFruta('Mango porciones');
const stock = async (ins) => parseFloat((await api('GET', '/api/insumos', null, t)).data.find(i => i.id === ins.id).stock_actual);

await api('POST', '/api/productos', { nombre: 'Batido porciones', categoria: 'Batidos', precio_venta: 16000, costo_produccion: 5000, es_batido: true, es_combinado: true }, t);
const bat = (await api('GET', '/api/productos', null, t)).data.productos.find(p => p.nombre === 'Batido porciones');

const est = (await api('GET', '/api/caja/estado', null, t)).data;
if (!est.abierta) await api('POST', '/api/caja/abrir', { fondo_inicial_cop: 0, turno: 'Tarde' }, t);

const vender = (manuales, cantidad = 1, precio = 16000) => api('POST', '/api/ventas', { items: [{ producto_id: bat.id, cantidad, insumos_manuales: manuales }],
  pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: precio * cantidad }], tasas, tipo_transaccion: 'Venta' }, t);

let f0 = await stock(fresa), m0 = await stock(mango);
let r = await vender([{ insumo_id: fresa.id, cantidad: 2, porciones: 2 }]);
check('batido de fresa (2 porciones)', r.status === 201, r);
check('descontó 2 de fresa', near(await stock(fresa), f0 - 2), await stock(fresa));
const ventaFresa = r.data.venta_id;

f0 = await stock(fresa);
check('el catálogo avisa el recargo del combinado ($4.000)', bat.recargo_combinado === 4000, bat.recargo_combinado);
const mitad = [{ insumo_id: fresa.id, cantidad: 1, porciones: 1 }, { insumo_id: mango.id, cantidad: 1, porciones: 1 }];
r = await vender(mitad, 1, 16000);
check('fresa + mango pagando $16.000 → no alcanza', r.status === 400, r);
r = await vender(mitad, 2, 20000);
check('2 batidos fresa + mango (1 y 1) a $20.000', r.status === 201, r);
check('total cobrado: 2 × $20.000', r.data && Math.abs(r.data.resumen.total_venta_cop - 40000) < 0.01, r.data && r.data.resumen);
check('descontó 2 de fresa y 2 de mango (1 por batido)', near(await stock(fresa), f0 - 2) && near(await stock(mango), m0 - 2), { f: await stock(fresa), m: await stock(mango) });
r = await vender([{ insumo_id: mango.id, cantidad: 2, porciones: 2 }], 1, 16000);
check('2 porciones de la misma fruta sigue en $16.000', r.status === 201 && Math.abs(r.data.resumen.total_venta_cop - 16000) < 0.01, r.data);

// Sin porciones (pantalla vieja / tablet sin actualizar): como antes, la cantidad configurada
f0 = await stock(fresa);
r = await vender([{ insumo_id: fresa.id, cantidad: 1 }]);
check('sin porciones: usa la cantidad configurada (1)', r.status === 201 && near(await stock(fresa), f0 - 1), await stock(fresa));

// Porciones raras se limitan
f0 = await stock(fresa);
r = await vender([{ insumo_id: fresa.id, cantidad: 1, porciones: 999 }]);
check('porciones exageradas se limitan a 10', r.status === 201 && near(await stock(fresa), f0 - 10), await stock(fresa));

// Anular devuelve las porciones exactas
f0 = await stock(fresa);
r = await api('POST', `/api/ventas/${ventaFresa}/anular`, { admin_password: 'AdminPrueba1' }, t);
check('anular el batido de fresa devuelve 2 porciones', r.status === 200 && near(await stock(fresa), f0 + 2), { r, f: await stock(fresa) });

// ---- Sin fruta, extras dobles (doble proteína / doble leche) y recargos que se suman ----
await api('POST', '/api/insumos', { nombre: 'Proteina dobles', unidad_medida: 'scoop', costo_unitario: 1000, stock_actual: 1, stock_minimo: 0, es_para_batidos: true, cantidad_sola: 1 }, t);
await api('POST', '/api/insumos', { nombre: 'Leche dobles', unidad_medida: 'porcion', costo_unitario: 500, stock_actual: 10, stock_minimo: 0, es_para_batidos: true, es_base_liquida: true, cantidad_sola: 1 }, t);
const todos = (await api('GET', '/api/insumos', null, t)).data;
const prote = todos.find(i => i.nombre.trim() === 'Proteina dobles');
const leche = todos.find(i => i.nombre.trim() === 'Leche dobles');
const bat2 = (await api('GET', '/api/productos', null, t)).data.productos.find(p => p.nombre === 'Batido porciones');
check('el catálogo avisa el recargo por doble ($4.000)', bat2.recargo_doble === 4000, bat2.recargo_doble);

let p0 = await stock(prote), l0 = await stock(leche);
r = await vender([{ insumo_id: leche.id, cantidad: 1 }, { insumo_id: prote.id, cantidad: 1 }], 1, 16000);
check('batido sin fruta (leche + vainilla) a $16.000', r.status === 201 && Math.abs(r.data.resumen.total_venta_cop - 16000) < 0.01, r.data);
check('sin fruta: descuenta 1 leche y 1 proteína', near(await stock(leche), l0 - 1) && near(await stock(prote), p0 - 1), { l: await stock(leche), p: await stock(prote) });

p0 = await stock(prote);
r = await vender([{ insumo_id: leche.id, cantidad: 1 }, { insumo_id: prote.id, cantidad: 1, veces: 2 }], 1, 16000);
check('doble proteína pagando $16.000 → no alcanza', r.status === 400, r);
r = await vender([{ insumo_id: leche.id, cantidad: 1 }, { insumo_id: prote.id, cantidad: 1, veces: 2 }], 1, 20000);
check('doble proteína a $20.000', r.status === 201 && Math.abs(r.data.resumen.total_venta_cop - 20000) < 0.01, r.data);
check('doble proteína descuenta 2 aunque quede en negativo', near(await stock(prote), p0 - 2) && (await stock(prote)) < 0, await stock(prote));
const ventaDoble = r.data.venta_id;

r = await vender([...mitad, { insumo_id: leche.id, cantidad: 1, veces: 2 }, { insumo_id: prote.id, cantidad: 1, veces: 2 }], 1, 28000);
check('2 frutas distintas + doble leche + doble proteína = $28.000 (se suman)', r.status === 201 && Math.abs(r.data.resumen.total_venta_cop - 28000) < 0.01, r.data);
r = await vender([{ insumo_id: fresa.id, cantidad: 1, porciones: 1 }, { insumo_id: leche.id, cantidad: 1, veces: 7 }], 1, 16000);
check('veces raras cuentan como 1 (sin recargo)', r.status === 201 && Math.abs(r.data.resumen.total_venta_cop - 16000) < 0.01, r.data);

p0 = await stock(prote);
r = await api('POST', `/api/ventas/${ventaDoble}/anular`, { admin_password: 'AdminPrueba1' }, t);
check('anular la doble proteína devuelve 2', r.status === 200 && near(await stock(prote), p0 + 2), { r, p: await stock(prote) });

// ---- Agua e hielo: siguen en la receta pero no se cuentan en inventario ----
const crearIns = async (nombre, extra) => {
  await api('POST', '/api/insumos', { nombre, unidad_medida: 'ml', costo_unitario: 1, stock_actual: 0, stock_minimo: 0, ...extra }, t);
  return (await api('GET', '/api/insumos', null, t)).data.find(i => i.nombre.trim() === nombre);
};
const hielo = await crearIns('Hielo sininv', { sin_inventario: true });
const vaso = await crearIns('Vaso sininv', { stock_actual: 10 });
const agua = await crearIns('Agua sininv', {});
check('el hielo se crea marcado "no se cuenta"', Number(hielo.sin_inventario) === 1, hielo);
let ra = await api('PUT', `/api/insumos/${agua.id}`, { ...agua, sin_inventario: true }, t);
check('el agua se marca al editar', ra.status === 200 && Number(ra.data.insumo.sin_inventario) === 1, ra);
ra = await api('PUT', `/api/insumos/${vaso.id}`, { ...vaso }, t);
check('editar sin mandar la marca la deja como estaba', Number(ra.data.insumo.sin_inventario || 0) === 0, ra.data);
await api('POST', '/api/productos', { nombre: 'Limonada sininv', categoria: 'Limonadas', precio_venta: 10000, costo_produccion: 0,
  receta: [{ insumo_id: hielo.id, cantidad: 250 }, { insumo_id: agua.id, cantidad: 90 }, { insumo_id: vaso.id, cantidad: 1 }] }, t);
const limo = (await api('GET', '/api/productos', null, t)).data.productos.find(p => p.nombre === 'Limonada sininv');
check('no sale agotada por hielo y agua en 0 (alcanza para 10 por los vasos)', Number(limo.stock_disponible) === 10, limo.stock_disponible);
ra = await api('POST', '/api/ventas', { items: [{ producto_id: limo.id, cantidad: 2 }],
  pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: 20000 }], tasas, tipo_transaccion: 'Venta' }, t);
check('vende 2 limonadas', ra.status === 201, ra);
check('hielo y agua no se descuentan (siguen en 0)', near(await stock(hielo), 0) && near(await stock(agua), 0), { h: await stock(hielo), a: await stock(agua) });
check('el vaso sí se descuenta (10 → 8)', near(await stock(vaso), 8), await stock(vaso));
ra = await api('POST', `/api/ventas/${ra.data.venta_id}/anular`, { admin_password: 'AdminPrueba1' }, t);
check('anular devuelve el vaso y no toca hielo ni agua', ra.status === 200 && near(await stock(vaso), 10) && near(await stock(hielo), 0) && near(await stock(agua), 0),
  { v: await stock(vaso), h: await stock(hielo), a: await stock(agua) });
const orden = (await api('GET', '/api/inventario/orden-compra', null, t)).data;
check('hielo y agua no salen en la orden de compra', !JSON.stringify(orden).includes('Hielo sininv') && !JSON.stringify(orden).includes('Agua sininv'));

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);
