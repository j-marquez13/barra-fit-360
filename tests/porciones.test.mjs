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

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);
