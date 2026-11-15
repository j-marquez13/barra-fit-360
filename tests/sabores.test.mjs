// Prueba de "de qué es cada batido": al vender un batido se ve lo que se eligió en el historial
// de ventas, en lo que debe el cliente, en el recibo del abono y en el reporte de sabores.
// Usa el "Batido" y las recetas "Base Fresa" / "Base Mango" que crea flujos.test.mjs.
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

const estado = (await api('GET', '/api/caja/estado', null, t)).data;
if (!estado.abierta) await api('POST', '/api/caja/abrir', { fondo_inicial_cop: 100000, fondo_inicial_usd: 20, turno: 'Tarde' }, t);
const batido = (await api('GET', '/api/productos', null, t)).data.productos.find(p => p.nombre === 'Batido');
const recetas = (await api('GET', '/api/recetas-base', null, t)).data;
const fresa = recetas.find(x => x.nombre === 'Base Fresa'), mango = recetas.find(x => x.nombre === 'Base Mango');
check('hay batido y recetas para la prueba', batido && fresa && mango, { batido, recetas: recetas.map(x => x.nombre) });
const P = parseFloat(batido.precio_venta);

// Un batido de fresa fiado y uno de mango de contado
const cli = (await api('POST', '/api/clientes', { nombre: 'Sara Sabores', identificacion: 'V-6161', telefono: '', limite_credito: 0 }, t)).data.cliente;
let r = await api('POST', '/api/ventas', { items: [{ producto_id: batido.id, cantidad: 1, receta_base_ids: [fresa.id] }], pagos: [{ metodo_pago: 'Crédito', moneda: 'COP', monto_original: P }], tasas, tipo_transaccion: 'Venta', cliente_id: cli.id }, t);
check('venta de batido de fresa a crédito', r.status === 201, r);
const ventaFresa = r.data.venta_id;
r = await api('POST', '/api/ventas', { items: [{ producto_id: batido.id, cantidad: 2, receta_base_ids: [mango.id] }], pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: 2 * P }], tasas, tipo_transaccion: 'Venta' }, t);
check('venta de 2 batidos de mango', r.status === 201, r);

// Historial de ventas
r = await api('GET', '/api/reportes/ventas', null, t);
const vf = (r.data.ventas || r.data).find(v => Number(v.id) === Number(ventaFresa));
check('historial: el batido dice de qué era', vf && vf.detalles[0].opciones === 'Base Fresa', vf && vf.detalles);

// Lo que debe el cliente y el recibo del abono
const pend = (await api('GET', `/api/clientes/${cli.id}/pendientes`, null, t)).data;
check('lo que debe: "1 Batido (Base Fresa)"', pend.pendientes[0] && pend.pendientes[0].descripcion === '1 Batido (Base Fresa)', pend.pendientes);
r = await api('POST', '/api/abonos', { cliente_id: cli.id, pagos: [{ metodo_pago: 'Efectivo COP', monto_cop: P }], aplicar: [{ tipo: 'venta', id: ventaFresa }], tasas, enviar_recibo: false }, t);
const rec = (await api('GET', `/api/abonos/${r.data.abono_id}/recibo`, null, t)).data;
check('el recibo dice de qué era el batido', /1 Batido \(Base Fresa\) \$/.test(rec.texto), rec.texto);

// Reporte de sabores
r = await api('GET', '/api/reportes/sabores', null, t);
const fr = (n) => (r.data.frutas || []).find(x => x.nombre === n);
// Se cuenta por ingrediente del inventario (Fresa / Mango), no por el nombre de la receta
check('sabores: cuenta las frutas por ingrediente', r.status === 200 && fr('Fresa')?.veces >= 1 && fr('Mango')?.veces >= 2, r.data);
check('sabores: total de batidos y por producto', r.data.total_batidos >= 3 && r.data.por_producto.some(p => p.nombre === 'Batido'), r.data);
check('sabores: combinaciones más pedidas', r.data.combinaciones.some(c => c.nombre.startsWith('Mango')), r.data.combinaciones);
r = await api('GET', '/api/reportes/sabores?desde=2000-01-01&hasta=2000-01-31', null, t);
check('sabores: fechas sin ventas', r.status === 200 && r.data.total_batidos === 0, r.data);

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);
