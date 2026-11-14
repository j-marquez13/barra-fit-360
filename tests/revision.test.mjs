// Prueba de la revisión de cierres: se arman cierres con errores típicos de cajero y la revisión
// debe explicarlos (coma olvidada, ceros de menos, fondo como abono, pago sin registrar, pago no
// anotado, pago anotado en otro método) y dejar guardado el resultado que pone el dueño.
// Se ejecuta al final (usa la tasa USD 4000 · VES 100 de las pruebas anteriores).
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
const FONDO = 100000;

// Contar la nevera (obligatorio) y cerrar con lo que "escribió" el cajero
async function cerrar(detalle, declarados) {
  const nev = (await api('GET', '/api/caja/conteo-nevera', null, t)).data;
  if (nev.items.length && !nev.conteo) await api('POST', '/api/caja/conteo-nevera', { conteos: nev.items.map(i => ({ insumo_id: i.insumo_id, contado: 0 })) }, t);
  const cop = (m, v) => v * (m === 'Pago Móvil' ? tasas.VES : (m === 'Binance' || m === 'Efectivo USD') ? tasas.USD : 1);
  const total = Object.entries(declarados).reduce((s, [m, v]) => s + cop(m, v), 0);
  return api('POST', '/api/caja/cerrar', {
    monto_declarado_cop: total, fondo_completo: true, tasas, detalle_declarado: detalle,
    declarado_pago_movil: declarados['Pago Móvil'] || 0, declarado_bancolombia: declarados['Bancolombia'] || 0,
    declarado_binance: declarados['Binance'] || 0, declarado_efectivo_pesos: declarados['Efectivo COP'] || 0,
    declarado_efectivo_usd: declarados['Efectivo USD'] || 0, declarado_ventas_cop: total, declarado_abonos_cop: 0
  }, t);
}
const dormir = (ms) => new Promise(r => setTimeout(r, ms));
const vender = (prod, metodo, moneda, monto, extra = {}) => api('POST', '/api/ventas', { items: [{ producto_id: prod.id, cantidad: 1 }], pagos: [{ metodo_pago: metodo, moneda, monto_original: monto }], tasas, tipo_transaccion: 'Venta', ...extra }, t);

// Cerrar la caja que dejaron abierta las pruebas anteriores y abrir una limpia
let estado = (await api('GET', '/api/caja/estado', null, t)).data;
if (estado.abierta) await cerrar(null, {});
await dormir(1100);
let r = await api('POST', '/api/caja/abrir', { fondo_inicial_cop: FONDO, fondo_inicial_usd: 20, turno: 'Tarde' }, t);
check('caja abierta para la prueba', r.status === 200 || r.status === 201, r);

const prods = (await api('GET', '/api/productos', null, t)).data.productos.filter(p => p.activo !== false && parseFloat(p.precio_venta) > 0);
const prod = prods.find(p => parseFloat(p.precio_venta) % 400 === 0 && parseFloat(p.precio_venta) >= 1000) || prods[0];
const P = parseFloat(prod.precio_venta);
const bs = P / tasas.VES, usd = P / tasas.USD;

// ---- Cierre 1: varios errores de escritura ----
check('venta Pago Móvil', (await vender(prod, 'Pago Móvil', 'VES', bs)).status === 201);
check('venta Efectivo pesos', (await vender(prod, 'Efectivo COP', 'COP', P)).status === 201);
// Un abono por Binance que el cajero no anotará
const cli = (await api('POST', '/api/clientes', { nombre: 'Rita Revisión', identificacion: 'V-5151', telefono: '', limite_credito: 0 }, t)).data.cliente;
await vender(prod, 'Crédito', 'COP', P, { cliente_id: cli.id });
r = await api('POST', '/api/abonos', { cliente_id: cli.id, pagos: [{ metodo_pago: 'Binance', monto_cop: P, referencia: '7777' }], tasas, enviar_recibo: false }, t);
check('abono por Binance', r.status === 201, r);

const escrito = {
  ventas: { 'Pago Móvil': [bs * 100, 29.04], 'Efectivo COP': [P / 1000] },  // coma olvidada + un pago que no existe; efectivo sin ceros
  abonos: { 'Efectivo COP': [FONDO] },                                        // el fondo anotado como abono
  no_cuadraba: [{ seccion: 'ventas', metodo: 'Pago Móvil' }]
};
r = await cerrar(escrito, { 'Pago Móvil': bs * 100 + 29.04, 'Efectivo COP': P / 1000 + FONDO });
check('cerrar el turno con errores', r.status === 200, r);
const id1 = r.data.sesion.id;

r = await api('GET', `/api/admin/cierres/turno/${id1}/revision`, null, t);
check('la revisión responde', r.status === 200 && Array.isArray(r.data.hallazgos), r);
const tipos = (r.data.hallazgos || []).map(h => h.tipo);
const texto = (tipo) => (r.data.hallazgos.find(h => h.tipo === tipo) || {}).texto || '';
check('explica la coma olvidada', tipos.includes('coma') && /Olvidó la coma/.test(texto('coma')), r.data.hallazgos);
check('explica el pago que no está en el sistema', tipos.includes('sin_registrar') && /no está en el sistema/.test(texto('sin_registrar')), r.data.hallazgos);
check('explica los ceros de menos en efectivo', tipos.includes('ceros'), r.data.hallazgos);
check('explica el fondo anotado como abono', tipos.includes('fondo_en_abonos'), r.data.hallazgos);
check('explica el abono de Binance que no se anotó', tipos.includes('no_anotado') && /Binance/.test(texto('no_anotado')), r.data.hallazgos);
const pm = r.data.metodos.find(m => m.metodo === 'Pago Móvil');
check('por método: sistema contra cajero', pm && Math.abs(pm.sistema - bs) < 0.01 && !pm.cuadra, pm);
check('lista los pagos del turno con su referencia', r.data.pagos.some(p => p.tipo === 'abono' && p.metodo === 'Binance' && p.referencia === '7777' && !p.emparejado), r.data.pagos);
check('lo que escribió el cajero queda marcado', r.data.anotados['Pago Móvil'].map(a => a.estado).sort().join() === 'coma,sin_registrar', r.data.anotados);

// El dueño cierra la revisión
r = await api('POST', `/api/admin/cierres/turno/${id1}/revision`, { resultado: 'faltante_real', nota: 'x' }, t);
check('faltante real sin monto: pide el monto', r.status === 400, r);
const vistoClave = (await api('GET', `/api/admin/cierres/turno/${id1}/revision`, null, t)).data.pagos[0].clave;
r = await api('POST', `/api/admin/cierres/turno/${id1}/revision`, { resultado: 'error_cajero', nota: 'Olvidó la coma y contó el fondo', vistos: [vistoClave, 'zzz'] }, t);
check('guardar la revisión', r.status === 200 && r.data.revision.resultado === 'error_cajero' && r.data.revision.por === 'Admin Principal', r.data);
r = await api('GET', `/api/admin/cierres/turno/${id1}/revision`, null, t);
check('la revisión queda guardada con los pagos vistos en el banco', r.data.revision && r.data.revision.nota === 'Olvidó la coma y contó el fondo' && r.data.revision.vistos.join() === vistoClave, r.data.revision);
const lista = (await api('GET', '/api/admin/cierres', null, t)).data.cierres.flatMap(c => c.turnos);
check('el listado de cierres dice que ya se revisó', lista.find(x => x.id === id1)?.revisado === 'error_cajero', lista.find(x => x.id === id1));

// ---- Cierre 2: un pago anotado en otro método ----
await dormir(1100);
await api('POST', '/api/caja/abrir', { fondo_inicial_cop: FONDO, fondo_inicial_usd: 20, turno: 'Tarde' }, t);
check('venta Bancolombia', (await vender(prod, 'Bancolombia', 'COP', P)).status === 201);
r = await cerrar({ ventas: { 'Efectivo COP': [P] }, abonos: {}, no_cuadraba: [] }, { 'Efectivo COP': P });
const id2 = r.data.sesion.id;
r = await api('GET', `/api/admin/cierres/turno/${id2}/revision`, null, t);
check('explica el pago anotado en otro método', r.data.hallazgos.some(h => h.tipo === 'metodo_cruzado' && /Bancolombia/.test(h.texto)), r.data.hallazgos);

// ---- Cierre 3: todo bien ----
await dormir(1100);
await api('POST', '/api/caja/abrir', { fondo_inicial_cop: FONDO, fondo_inicial_usd: 20, turno: 'Tarde' }, t);
await vender(prod, 'Efectivo COP', 'COP', P);
r = await cerrar({ ventas: { 'Efectivo COP': [P] }, abonos: {}, no_cuadraba: [] }, { 'Efectivo COP': P });
r = await api('GET', `/api/admin/cierres/turno/${r.data.sesion.id}/revision`, null, t);
check('un cierre bien hecho: dice que cuadra', r.data.hallazgos.some(h => h.tipo === 'cuadra') && r.data.metodos.every(m => m.cuadra), r.data);

r = await api('GET', '/api/admin/cierres/turno/999999/revision', null, t);
check('turno que no existe: 404', r.status === 404, r);

// Dejar una caja abierta para revisar la interfaz
await dormir(1100);
await api('POST', '/api/caja/abrir', { fondo_inicial_cop: FONDO, fondo_inicial_usd: 20, turno: 'Tarde' }, t);
console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);
