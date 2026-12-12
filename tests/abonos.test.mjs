// Prueba del cobro de abonos: el cajero marca qué compras paga (o escribe otro monto en pesos),
// el sistema cobra en Bs/US$ con la tasa del día, la deuda baja exactamente esos pesos, cada abono
// queda ligado a lo que canceló y, si paga de más, le queda saldo a favor (sin límite).
// Se ejecuta después de arqueo (usa la caja abierta y la tasa USD 4000 · VES 100 de las pruebas).
// Uso: npm test   (ver tests/run.mjs)
const BASE = process.argv[2] || 'http://localhost:3999';
let fallos = 0;
const check = (n, c, i = '') => { console.log((c ? '  OK   ' : '  FALLA ') + n + (c ? '' : '  -> ' + JSON.stringify(i))); if (!c) fallos++; };
async function api(method, path, body, token) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { 'x-auth-token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
}
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.011;
const t = (await api('POST', '/api/auth/login', { usuario: 'Admin Principal', password: 'AdminPrueba1' })).data.token;
const tasas = { USD: 4000, VES: 100 };

const estado = (await api('GET', '/api/caja/estado', null, t)).data;
check('hay una caja abierta para la prueba', estado && estado.abierta, estado);

// Un cliente con 3 compras a crédito
const cli = (await api('POST', '/api/clientes', { nombre: 'Pedro Abonos', identificacion: 'V-4242', telefono: '', limite_credito: 0 }, t)).data.cliente;
const prods = (await api('GET', '/api/productos', null, t)).data.productos.filter(p => p.activo !== false && parseFloat(p.precio_venta) > 0);
const prod = prods.find(p => parseFloat(p.precio_venta) % 200 === 0) || prods[0];
const P = parseFloat(prod.precio_venta);
const ventas = [];
for (let i = 0; i < 3; i++) {
  const r = await api('POST', '/api/ventas', { items: [{ producto_id: prod.id, cantidad: 1 }], pagos: [{ metodo_pago: 'Crédito', moneda: 'COP', monto_original: P }], tasas, tipo_transaccion: 'Venta', cliente_id: cli.id }, t);
  check(`venta a crédito ${i + 1}`, r.status === 201, r);
  ventas.push(r.data.venta_id);
}
let pend = (await api('GET', `/api/clientes/${cli.id}/pendientes`, null, t)).data;
check('lo que debe: 3 compras con su producto', pend.pendientes.length === 3 && pend.pendientes.every(p => p.tipo === 'venta' && p.descripcion.includes(prod.nombre.trim())), pend);
check('el total pendiente es la deuda', near(pend.total, 3 * P) && near(pend.saldo, 3 * P), pend);

// 1. Paga la 2.ª compra por Pago Móvil: escribe pesos y el sistema cobra en Bs
let r = await api('POST', '/api/abonos', { cliente_id: cli.id, pagos: [{ metodo_pago: 'Pago Móvil', monto_cop: P }], aplicar: [{ tipo: 'venta', id: ventas[1] }], tasas }, t);
check('abono marcando la 2.ª compra', r.status === 201, r);
check('cobra en Bs con la tasa del día', r.data.pagos[0].moneda === 'VES' && near(r.data.pagos[0].monto_original, Math.round(P / tasas.VES * 100) / 100), r.data.pagos);
check('la deuda baja exactamente esos pesos', near(r.data.nuevo_saldo_deudor, 2 * P), r.data);
check('queda ligado a la compra que pagó', r.data.aplicado.length === 1 && r.data.aplicado[0].ref_id === ventas[1] && near(r.data.aplicado[0].monto_cop, P), r.data.aplicado);
pend = (await api('GET', `/api/clientes/${cli.id}/pendientes`, null, t)).data;
check('ya no aparece la compra pagada', pend.pendientes.map(p => p.id).join() === [ventas[0], ventas[2]].join(), pend.pendientes);

// 2. Otro monto en pesos: se aplica a lo más viejo
r = await api('POST', '/api/abonos', { cliente_id: cli.id, pagos: [{ metodo_pago: 'Efectivo COP', monto_cop: P / 2 }], aplicar: [], tasas }, t);
check('abono de otro monto', r.status === 201 && r.data.aplicado[0].ref_id === ventas[0], r.data);
const abonoParcial = r.data.abono_id;
pend = (await api('GET', `/api/clientes/${cli.id}/pendientes`, null, t)).data;
check('la compra más vieja queda a medias', near(pend.pendientes[0].falta, P / 2) && near(pend.pendientes[0].monto, P), pend.pendientes);

// 3. Pago mixto (Binance + efectivo) de todo lo que falta: queda en 0
r = await api('POST', '/api/abonos', { cliente_id: cli.id, pagos: [{ metodo_pago: 'Binance', monto_cop: P }, { metodo_pago: 'Efectivo COP', monto_cop: P / 2 }], aplicar: pend.pendientes.map(p => ({ tipo: p.tipo, id: p.id })), tasas }, t);
check('pago mixto de todo', r.status === 201 && near(r.data.nuevo_saldo_deudor, 0), r.data);
check('Binance se cobra en US$', r.data.pagos[0].moneda === 'USD' && near(r.data.pagos[0].monto_original, Math.round(P / tasas.USD * 100) / 100), r.data.pagos);
pend = (await api('GET', `/api/clientes/${cli.id}/pendientes`, null, t)).data;
check('ya no debe nada', pend.pendientes.length === 0 && near(pend.total, 0), pend);

// 4. Sin límite: si paga de más le queda saldo a favor
r = await api('POST', '/api/abonos', { cliente_id: cli.id, pagos: [{ metodo_pago: 'Efectivo COP', monto_cop: 1000 }], tasas }, t);
check('abono sin deuda: se acepta', r.status === 201, r);
check('queda saldo a favor', near(r.data.nuevo_saldo_deudor, -1000) && near(r.data.saldo_a_favor, 1000) && /a favor/.test(r.data.mensaje), r.data);

// Historial del cliente: con qué pagó cada abono y qué compras canceló; productos de cada compra
const det = (await api('GET', `/api/clientes/${cli.id}`, null, t)).data;
const abPM = det.abonos.find(a => a.pagos.some(p => p.metodo_pago === 'Pago Móvil'));
check('historial: el abono dice con qué pagó', abPM && abPM.pagos[0].moneda === 'VES' && near(abPM.pagos[0].monto_cop, P), abPM);
check('historial: y qué compra canceló', abPM && abPM.cancelo.length === 1 && /^Compra del /.test(abPM.cancelo[0].descripcion), abPM && abPM.cancelo);
check('historial: cada compra trae sus productos', det.compras.every(c => c.productos.includes(prod.nombre.trim())), det.compras.map(c => c.productos));

// Borrar un abono: devuelve la deuda y quita a qué se aplicó
r = await api('DELETE', `/api/abonos/${abonoParcial}`, { admin_password: 'AdminPrueba1' }, t);
check('borrar un abono', r.status === 200, r);
pend = (await api('GET', `/api/clientes/${cli.id}/pendientes`, null, t)).data;
check('la deuda vuelve (saldo a favor menos lo borrado)', near(pend.saldo, -1000 + P / 2), pend);

// Deudas anotadas a mano también se pueden marcar
const cli2 = (await api('POST', '/api/clientes', { nombre: 'Luisa Fiado', identificacion: 'V-4343', telefono: '', limite_credito: 0 }, t)).data.cliente;
r = await api('POST', `/api/clientes/${cli2.id}/deuda`, { monto: 7000, notas: 'Fiado del sábado' }, t);
check('deuda anotada a mano', r.status === 201, r);
pend = (await api('GET', `/api/clientes/${cli2.id}/pendientes`, null, t)).data;
check('sale en lo que debe con su nota', pend.pendientes.length === 1 && pend.pendientes[0].tipo === 'deuda' && pend.pendientes[0].descripcion === 'Fiado del sábado' && near(pend.total, 7000), pend);
r = await api('POST', '/api/abonos', { cliente_id: cli2.id, pagos: [{ metodo_pago: 'Efectivo USD', monto_cop: 7000 }], aplicar: [{ tipo: 'deuda', id: pend.pendientes[0].id }], tasas }, t);
check('se paga en dólares en efectivo', r.status === 201 && r.data.pagos[0].moneda === 'USD' && near(r.data.pagos[0].monto_original, 1.75) && near(r.data.nuevo_saldo_deudor, 0), r.data);

// En el historial, una deuda anotada a mano es una DEUDA (no un abono negativo) y se puede borrar
r = await api('POST', `/api/clientes/${cli2.id}/deuda`, { monto: 4000, notas: 'Anotada por error' }, t);
let det2 = (await api('GET', `/api/clientes/${cli2.id}`, null, t)).data;
const deudaH = det2.abonos.find(a => a.es_deuda && a.notas === 'Anotada por error');
check('historial: la deuda sale como deuda, con su nota limpia', !!deudaH && parseFloat(deudaH.monto_total_cop) === -4000 && deudaH.pagos.length === 0, det2.abonos);
check('historial: los abonos no se marcan como deuda', det2.abonos.filter(a => !a.es_deuda).every(a => parseFloat(a.monto_total_cop) > 0), det2.abonos);
const saldoAntes = parseFloat(det2.cliente.saldo_deudor);
r = await api('DELETE', `/api/abonos/${deudaH.id}`, { admin_password: 'AdminPrueba1' }, t);
check('borrar una deuda anotada por error', r.status === 200 && /Deuda borrada/.test(r.data.mensaje), r.data);
det2 = (await api('GET', `/api/clientes/${cli2.id}`, null, t)).data;
check('al borrarla se le quita al cliente', near(parseFloat(det2.cliente.saldo_deudor), saldoAntes - 4000), det2.cliente.saldo_deudor);

// El formato anterior (monto en la moneda del pago) sigue funcionando
r = await api('POST', '/api/abonos', { cliente_id: cli2.id, pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: 500 }], tasas }, t);
check('formato anterior de abono', r.status === 201 && near(r.data.monto_abonado_cop, 500), r);
// y sigue sin dejar mezclar método y moneda
r = await api('POST', '/api/abonos', { cliente_id: cli2.id, pagos: [{ metodo_pago: 'Efectivo COP', moneda: 'USD', monto_original: 5 }], tasas }, t);
check('"Efectivo COP" en dólares se rechaza', r.status === 400, r);

// ---- Recibo por WhatsApp: con lo que costó cada cosa en esa venta y la referencia ----
const cli3 = (await api('POST', '/api/clientes', { nombre: 'Rocío Recibo', identificacion: 'V-4444', telefono: '584140000001', limite_credito: 0 }, t)).data.cliente;
// Una venta con un precio distinto al de lista (el recibo debe decir lo que costó EN ESA VENTA)
r = await api('POST', '/api/ventas', { items: [{ producto_id: prod.id, cantidad: 2 }], pagos: [{ metodo_pago: 'Crédito', moneda: 'COP', monto_original: 2 * P }], tasas, tipo_transaccion: 'Venta', cliente_id: cli3.id }, t);
check('venta a crédito para el recibo', r.status === 201, r);
const vRecibo = r.data.venta_id;
r = await api('POST', '/api/abonos', { cliente_id: cli3.id, pagos: [{ metodo_pago: 'Pago Móvil', monto_cop: P, referencia: '123456789' }], aplicar: [{ tipo: 'venta', id: vRecibo }], tasas }, t);
check('abono con referencia', r.status === 201 && r.data.pagos[0].referencia === '123456789', r.data);
check('el abono dice qué pasó con el recibo (sin WhatsApp en pruebas)', ['sin_whatsapp', 'enviando'].includes(r.data.recibo), r.data.recibo);
const abRecibo = r.data.abono_id;
const rec = (await api('GET', `/api/abonos/${abRecibo}/recibo`, null, t)).data;
const pesosTxt = (n) => '$' + Number(n).toLocaleString('es-CO');
check('recibo: a quién se manda', rec.telefono === '584140000001' && rec.cliente === 'Rocío Recibo', rec);
check('recibo: con qué pagó, en Bs y con la referencia', rec.texto.includes('Pago Móvil: Bs') && rec.texto.includes('Ref. 123456789'), rec.texto);
check('recibo: el producto con lo que costó en esa venta', rec.texto.includes(`2 ${prod.nombre.trim()} ${pesosTxt(2 * P)}`), rec.texto);
check('recibo: lo que abonó y lo que queda de esa compra', rec.texto.includes(`abonaste ${pesosTxt(P)}, quedan ${pesosTxt(P)}`), rec.texto);
check('recibo: lo que le queda pendiente', rec.texto.includes(`Te queda pendiente:* ${pesosTxt(P)}`), rec.texto);
r = await api('POST', `/api/abonos/${abRecibo}/recibo`, null, t);
check('reenviar recibo responde el estado', r.status === 200 && ['sin_whatsapp', 'enviando'].includes(r.data.estado), r.data);
r = await api('POST', '/api/abonos', { cliente_id: cli3.id, pagos: [{ metodo_pago: 'Efectivo COP', monto_cop: P }], tasas, enviar_recibo: false }, t);
check('se puede no enviar el recibo', r.status === 201 && r.data.recibo === 'no_enviar', r.data.recibo);
const recFinal = (await api('GET', `/api/abonos/${r.data.abono_id}/recibo`, null, t)).data;
check('recibo: quedó al día', recFinal.texto.includes('Quedaste al día') && recFinal.texto.includes('✅ pagada'), recFinal.texto);

// ---- Deudas por antigüedad ----
const cli4 = (await api('POST', '/api/clientes', { nombre: 'Tomás Debe', identificacion: 'V-4545', telefono: '584140000002', limite_credito: 0 }, t)).data.cliente;
await api('POST', '/api/ventas', { items: [{ producto_id: prod.id, cantidad: 1 }], pagos: [{ metodo_pago: 'Crédito', moneda: 'COP', monto_original: P }], tasas, tipo_transaccion: 'Venta', cliente_id: cli4.id }, t);
r = await api('GET', '/api/clientes/antiguedad', null, t);
const fila = r.data && r.data.clientes.find(c => c.id === cli4.id);
check('antigüedad: aparece quien debe, con días y desde cuándo', r.status === 200 && fila && fila.dias === 0 && fila.compras === 1 && near(fila.debe, P) && fila.desde_txt, fila);
check('antigüedad: los tramos suman lo que se debe', near(r.data.tramos.reduce((s, x) => s + x.total, 0), r.data.total), r.data.tramos);

// ---- Recordatorio de cobro con el detalle de cada compra ----
r = await api('POST', '/api/whatsapp/recordatorios/vista-previa', { tasas }, t);
const msj = r.data && r.data.mensajes.find(m => m.cliente_id === cli4.id);
check('recordatorio: trae lo que debe con el precio de cada compra', msj && msj.mensaje.includes('Lo que debes') && msj.mensaje.includes(`1 ${prod.nombre.trim()} ${pesosTxt(P)}`), msj && msj.mensaje);

// ---- Errores de cierre por cajero ----
r = await api('GET', '/api/reportes/errores-cierre', null, t);
const admin = r.data && r.data.cajeros.find(c => c.cajero === 'Admin Principal');
check('errores de cierre: hay datos por cajero', r.status === 200 && admin && admin.cierres > 0 && Array.isArray(admin.turnos), r.data);
check('errores de cierre: cuenta los avisos del sistema por método', admin && admin.avisos >= 1 && admin.metodos.some(m => m.metodo === 'Pago Móvil'), admin && admin.metodos);
r = await api('GET', '/api/reportes/errores-cierre?desde=2000-01-01&hasta=2000-01-31', null, t);
check('errores de cierre: fechas sin cierres', r.status === 200 && r.data.cajeros.length === 0, r.data);

// ---- Pasar a pérdidas (no va a pagar) y recuperar ----
const totalCobrar = async () => (await api('GET', '/api/clientes', null, t)).data.reduce((s, c) => s + Math.max(0, parseFloat(c.saldo_deudor) || 0), 0);
const antes = await totalCobrar();
r = await api('POST', `/api/clientes/${cli4.id}/perdida`, { motivo: 'Se fue del gimnasio' }, t);
check('pérdidas: pasa toda la deuda', r.status === 201 && near(r.data.monto_cop, P), r);
check('pérdidas: deja de sumar en cuentas por cobrar', near(await totalCobrar(), antes - P));
pend = (await api('GET', `/api/clientes/${cli4.id}/pendientes`, null, t)).data;
check('pérdidas: ya no tiene compras pendientes', pend.pendientes.length === 0 && near(pend.total, 0), pend);
r = await api('GET', '/api/clientes/antiguedad', null, t);
check('pérdidas: sale de deudas viejas', !r.data.clientes.some(c => c.id === cli4.id), r.data.clientes);
r = await api('GET', '/api/perdidas', null, t);
let perd = r.data && r.data.perdidas.find(p => p.cliente_id === cli4.id);
check('pérdidas: queda en la lista con monto y motivo', perd && !perd.recuperada && near(perd.monto_cop, P) && perd.motivo === 'Se fue del gimnasio' && near(r.data.total, P), r.data);
r = await api('GET', `/api/clientes/${cli4.id}`, null, t);
check('pérdidas: la compra sigue en el historial', r.data.compras.length === 1 && r.data.perdidas.length === 1, r.data);
check('pérdidas: la lista de clientes la marca', near((await api('GET', '/api/clientes', null, t)).data.find(c => c.id === cli4.id).perdida_cop, P));
r = await api('POST', `/api/clientes/${cli4.id}/perdida`, {}, t);
check('pérdidas: sin deuda no se puede pasar otra vez', r.status === 400, r);
r = await api('POST', `/api/perdidas/${perd.id}/recuperar`, {}, t);
check('pérdidas: recuperar', r.status === 200 && near(r.data.monto_cop, P), r);
pend = (await api('GET', `/api/clientes/${cli4.id}/pendientes`, null, t)).data;
check('pérdidas: al recuperar vuelve a deber la misma compra', pend.pendientes.length === 1 && pend.pendientes[0].tipo === 'venta' && near(pend.total, P), pend);
check('pérdidas: vuelve a sumar en cuentas por cobrar', near(await totalCobrar(), antes));
r = await api('POST', `/api/perdidas/${perd.id}/recuperar`, {}, t);
check('pérdidas: no se recupera dos veces', r.status === 400, r);
r = await api('GET', '/api/perdidas', null, t);
check('pérdidas: la recuperada queda marcada y no suma', r.data.perdidas.find(p => p.id === perd.id).recuperada && near(r.data.total, 0), r.data);
r = await api('GET', '/api/perdidas');
check('pérdidas: sin entrar no se ve', r.status === 401, r.status);

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);
