// Prueba del cierre de la semana (Flujos): de lunes en la tarde a lunes en la mañana.
// Usa su propia base SQLite temporal con dos semanas pasadas armadas a mano, para que las cuentas
// se puedan revisar una por una. Al final revisa las rutas contra el servidor.
// Uso: npm test   (ver tests/run.mjs)
import os from 'os';
import path from 'path';

const BASE = process.argv[2] || 'http://localhost:3999';
let fallos = 0;
const check = (n, c, i = '') => { console.log((c ? '  OK   ' : '  FALLA ') + n + (c ? '' : '  -> ' + JSON.stringify(i))); if (!c) fallos++; };
const near = (a, b, tol = 0.01) => Math.abs(Number(a) - b) < tol;

for (const k of Object.keys(process.env)) if (k === 'DATABASE_URL' || k.startsWith('PG')) delete process.env[k];
process.env.DB_PATH = path.join(os.tmpdir(), `semana-${process.pid}.sqlite`);
const log = console.log; console.log = () => {};
const db = await import('../db.js');
const { initializeDatabase } = await import('../initDb.js');
await initializeDatabase();
console.log = log;
const sem = await import('../controllers/semanaController.js');

// Hora local de Venezuela → como la guarda SQLite (UTC)
const f = (dia, hora) => db.marcaLocal(dia, hora + ':00');
const ins = async (tabla, o) => {
  const k = Object.keys(o);
  await db.execute(`INSERT INTO ${tabla} (${k.join(', ')}) VALUES (${k.map((_, i) => '$' + (i + 1)).join(', ')})`, Object.values(o));
  return (await db.query(`SELECT MAX(id) AS id FROM ${tabla}`))[0].id;
};
const llamar = async (h, body, query = {}) => {
  let status = 200, data;
  await h({ body, query, usuario: { nombre: 'Prueba' } }, { status(s) { status = s; return this; }, json(d) { data = d; return this; } });
  return { status, data };
};
const [A, B, C] = ['2026-11-16', '2026-11-23', '2026-11-30'];

// Estas semanas terminan el lunes con el turno de la mañana (lo normal es el domingo; se prueba más abajo)
for (const s of ['2026-09-28', '2026-10-05', '2026-11-09', A, B]) {
  const fin = new Date(Date.parse(s + 'T12:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
  await db.execute("INSERT INTO flujo_semanas (semana, estado, datos) VALUES ($1, 'abierta', $2)", [s, JSON.stringify({ termina: { dia: fin, turno: 'Mañana' } })]);
}
await ins('tasas_cambio', { fecha: A, usd: 4000, ves: 100 });
const usuario = (await db.query('SELECT id FROM usuarios LIMIT 1'))[0].id;
const cliente = await ins('clientes', { nombre: 'Cliente Semana', identificacion: 'CS1' });
const prod = await ins('productos', { nombre: 'Cosa', costo_produccion: 1, precio_venta: 1 });
const turno = (dia, t, de, a) => ins('sesiones_caja', { usuario_id: usuario, turno: t, nombre_cajero: 'Caja', fecha_apertura: f(dia, de), fecha_cierre: `${dia}T${a}:00.000`, estado: 'Cerrada' });
await turno(A, 'Mañana', '06:00', '13:50'); await turno(A, 'Tarde', '14:05', '22:00');
await turno('2026-11-17', 'Mañana', '06:00', '14:00');
await turno(B, 'Mañana', '06:00', '13:00'); await turno(B, 'Tarde', '14:00', '22:00');
await turno(C, 'Mañana', '06:00', '13:00');
const venta = async (dia, hora, costo, pagos, extra = {}) => {
  const base = (p) => p[1] * (p[0] === 'Efectivo USD' ? 4000 : 1);
  const id = await ins('ventas', { fecha: f(dia, hora), tipo_transaccion: 'Venta', total: pagos.reduce((s, p) => s + base(p), 0), ...extra });
  await ins('detalle_ventas', { venta_id: id, producto_id: prod, cantidad: 1, precio_unitario: 1, subtotal: 1, costo_unitario: costo });
  for (const p of pagos) await ins('pagos_ventas', { venta_id: id, metodo_pago: p[0], moneda: p[0] === 'Efectivo USD' ? 'USD' : 'COP', monto_original: p[1], monto_base: base(p), fecha: f(dia, hora) });
};
await venta(A, '10:00', 1000, [['Efectivo COP', 5000]]);               // lunes en la mañana: semana anterior
await venta(A, '15:00', 40000, [['Efectivo COP', 100000]]);
await venta('2026-11-17', '09:00', 25000, [['Efectivo USD', 10], ['Crédito', 20000]]);
await venta('2026-11-17', '10:00', 3000, [['Efectivo COP', 9000]], { tipo_transaccion: 'Anulada', total: 0, fecha_anulacion: f('2026-11-17', '10:05') });
await venta(B, '09:00', 10000, [['Bancolombia', 30000]]);              // lunes en la mañana: todavía esta semana
await venta(B, '15:00', 2000, [['Efectivo COP', 7000]]);               // lunes en la tarde: semana siguiente
const gasto = (dia, categoria, descripcion, monto, bolsillo = null) => ins('gastos', { categoria, descripcion, monto, moneda: 'COP', tasa_cambio: 1, monto_cop: monto, metodo_pago: 'Efectivo COP', fecha: f(dia, '12:00'), bolsillo });
await gasto('2026-11-18', 'GASTOS', 'Bolsas', 8000);
await gasto('2026-11-18', 'NOMINA', 'Adelanto a Ana', 10000);
await gasto('2026-11-18', 'REPOSICION', 'Leche', 30000);
await gasto('2026-11-18', 'GASTOS', 'Taxi pagado con reposición', 5000, 'reposicion');
const abono = await ins('abonos_credito', { cliente_id: cliente, monto_total_cop: 6000, fecha: f('2026-11-19', '12:00') });
// 4.000 pagan la venta a crédito de esta semana; los otros 2.000, lo por cobrar con que arrancó Reposición
const aCredito = (await db.query("SELECT venta_id FROM pagos_ventas WHERE metodo_pago = 'Crédito'"))[0].venta_id;
await ins('abonos_aplicaciones', { abono_id: abono, tipo: 'venta', ref_id: aCredito, monto_cop: 4000 });
await ins('pagos_abonos', { abono_id: abono, metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: 6000, monto_base: 6000, fecha: f('2026-11-19', '12:00') });
await ins('movimientos_tesoreria', { cuenta_origen: 'Efectivo COP', cuenta_destino: 'Efectivo USD', monto_origen: 4000, monto_destino: 1, motivo: 'cambio', fecha: f('2026-11-19', '13:00') });
await ins('ajustes_tesoreria', { cuenta: 'Efectivo COP', tipo: 'retiro', monto: -15000, motivo: 'Retiro', fecha: f('2026-11-20', '13:00') });

let x = await llamar(sem.guardarEmpleados, { empleados: [{ nombre: 'Ana', salario: 60000 }, { nombre: 'Luis', salario: 30000 }] });
const [ana, luis] = x.data.empleados;
x = await llamar(sem.guardarSemana, { semana: A, cambios: { saldo_inicial: { 'Efectivo COP': 50000, 'Por cobrar': 2000 }, nomina: { [luis.id]: { dias: 3 } }, contado_semana: { 'Efectivo COP': 60000 } } });
let d = x.data;
const cta = (dd, n) => dd.control.find(c => c.cuenta === n);
check('turnos: lunes tarde, martes mañana y lunes siguiente en la mañana', d.turnos.map(t => t.dia + t.turno[0]).join() === `${A}T,2026-11-17M,${B}M`, d.turnos);
check('ventas y costo de la semana (sin la anulada ni las de las otras semanas)', near(d.resultado.ventas, 190000) && near(d.resultado.costo, 75000), d.resultado);
check('cada turno con sus entradas', near(d.turnos[0].entradas['Efectivo COP'], 100000) && near(d.turnos[1].entradas['Efectivo USD'], 10) && near(d.turnos[1].entradas['Por cobrar'], 20000) && near(d.turnos[2].entradas['Bancolombia'], 30000), d.turnos);
check('reposición: saldo inicial − compras + abono que le tocaba', near(cta(d, 'Efectivo COP').reposicion.saldo, 17000) && near(cta(d, 'Por cobrar').reposicion.saldo, 0), cta(d, 'Efectivo COP'));
// 100.000 − bolsas 8.000 − adelanto 10.000 − cambio 4.000 − retiro 15.000 + abono 4.000
check('efectivo de la semana', near(cta(d, 'Efectivo COP').semana.saldo, 67000), cta(d, 'Efectivo COP'));
check('cambio de moneda: entra al otro lado', near(cta(d, 'Efectivo USD').semana.saldo, 11), cta(d, 'Efectivo USD'));
check('lo contado muestra la diferencia', near(cta(d, 'Efectivo COP').semana.diferencia, -7000), cta(d, 'Efectivo COP'));
const nom = Object.fromEntries(d.nomina.filas.map(n => [n.nombre, n]));
check('nómina: el adelanto se reconoce por el nombre y los días cuentan', near(nom.Ana.adelantos, 10000) && near(nom.Ana.falta, 50000) && near(nom.Luis.falta, 15000), d.nomina);
check('para mercado sugerido = queda en reposición + costo vendido + gasto que no era mercancía', near(d.reposicion_semana.sugerido, 97000), d.reposicion_semana);
check('ganancia = venta − costo − gastos − nómina', near(d.resultado.ganancia, 190000 - 75000 - 13000 - 75000) && near(d.resultado.otros, 0), d.resultado);
check('el retiro es entrega de ganancia', near(d.resultado.entregas, 15000) && near(d.ganancia_restante, 12000), d.resultado);
check('el reparto suma todo el dinero', near(d.reparto.mercado_cop, 97000) && near(d.reparto.pendiente_cop, 65000) && near(d.reparto.ganancia_cop, 12000), d.reparto);

// Reparto a mano que no cuadra: no deja cerrar
await llamar(sem.guardarSemana, { semana: A, cambios: { reparto: { mercado: { 'Efectivo COP': 1000 }, pendiente: {} } } });
x = await llamar(sem.cerrarSemana, { semana: A });
check('reparto que no cuadra: no se cierra', x.status === 400 && /mercado/.test(x.data.error), x);
await llamar(sem.guardarSemana, { semana: A, cambios: { reparto: null } });
x = await llamar(sem.cerrarSemana, { semana: A });
check('cerrar la semana', x.status === 200 && x.data.cerrada === true, x.data.error);
x = await llamar(sem.guardarSemana, { semana: A, cambios: { notas: 'x' } });
check('cerrada: no se puede cambiar', x.status === 409, x);

// La foto no cambia aunque se registre algo después con fecha vieja
await gasto('2026-11-18', 'GASTOS', 'Tarde', 500);
d = (await llamar(sem.getSemana, {}, { semana: A })).data;
check('cerrada: la foto no cambia', near(d.resultado.gastos, 13000) && near(d.ganancia_restante, 12000), d.resultado);
const mercado = d.reparto.mercado;

// Semana siguiente: arranca con lo de mercado; la nómina y la ganancia apartadas no son de esta semana
await gasto('2026-11-24', 'NOMINA', 'Pago a Ana', 50000);
await gasto('2026-11-25', 'NOMINA', 'Pago a Luis', 15000);
await gasto('2026-11-27', 'NOMINA', 'Adelanto a Ana', 9000);
await ins('ajustes_tesoreria', { cuenta: 'Efectivo COP', tipo: 'retiro', monto: -12000, motivo: 'Ganancia', fecha: f('2026-11-24', '13:00') });
d = (await llamar(sem.getSemana, {}, { semana: B })).data;
check('arranca con lo que se dejó para mercado', d.control.every(c => near(c.reposicion.inicial, mercado[c.cuenta] || 0)) && !d.saldo_inicial_editable, d.control);
check('la venta del lunes en la tarde es de esta semana', near(d.resultado.ventas, 7000), d.resultado);
check('lo pagado con lo apartado no toca la semana', near(d.resultado.entregas, 0) && near(d.nomina.adelantos, 9000) && near(d.apartado.nomina_restante, 0) && near(d.apartado.ganancia_restante, 0), { n: d.nomina, a: d.apartado });
check('efectivo: solo la venta menos el adelanto', near(cta(d, 'Efectivo COP').semana.saldo, 7000 - 9000), cta(d, 'Efectivo COP'));

// Elegir a mano: un pago "de la semana pasada" pasa a ser de Luis
const pago = d.movimientos.find(m => m.concepto === 'Pago a Luis');
d = (await llamar(sem.guardarSemana, { semana: B, cambios: { asignados: { ...Object.fromEntries(d.movimientos.filter(m => m.asignado).map(m => [m.clave, m.asignado])), [pago.clave]: luis.id } } })).data;
check('cambiar de quién es un pago', near(d.nomina.filas.find(n => n.id === luis.id).adelantos, 15000) && near(d.nomina.filas.find(n => n.id === ana.id).adelantos, 9000) && near(d.apartado.nomina_restante, 15000), d.nomina);

// Anular ahora una venta de la semana cerrada: la plata sale en esta
await db.execute("UPDATE ventas SET tipo_transaccion = 'Anulada', total = 0, fecha_anulacion = $1 WHERE fecha = $2", [f('2026-11-26', '12:00'), f(B, '09:00')]);
d = (await llamar(sem.getSemana, {}, { semana: B })).data;
check('anulación de una venta de la semana anterior', near(cta(d, 'Bancolombia').semana.saldo, -30000), cta(d, 'Bancolombia'));

x = await llamar(sem.cerrarSemana, { semana: B });
check('cerrar con reparto que no alcanza avisa', x.status === 200 || (x.status === 400 && /repartiste/.test(x.data.error)), x);
if (x.status === 200) await llamar(sem.reabrirSemana, { semana: B });
x = await llamar(sem.reabrirSemana, { semana: A });
check('reabrir la última cerrada', x.status === 200 && x.data.cerrada === false, x);
check('reabierta: la venta anulada después sigue contando en su semana', near(x.data.resultado.ventas, 190000), x.data.resultado);
x = await llamar(sem.getSemana, {}, { semana: '2026-11-18' });
check('la semana debe empezar un lunes', x.status === 400, x);

// Fechas: una semana se alarga hasta el lunes completo, la otra va de martes a domingo y la tercera es normal
{
  const [w1, w2, w3] = ['2026-08-03', '2026-08-10', '2026-08-17'];
  for (const [dia, monto] of [['2026-08-09', 1], ['2026-08-10', 10], ['2026-08-11', 100], ['2026-08-16', 1000], ['2026-08-17', 10000]]) {
    await turno(dia, 'Mañana', '07:00', '13:00'); await turno(dia, 'Tarde', '14:00', '19:00');
    await venta(dia, '08:00', 0, [['Efectivo COP', monto]]); await venta(dia, '15:00', 0, [['Efectivo COP', monto]]);
  }
  const total = async (s) => (await llamar(sem.getSemana, {}, { semana: s })).data.resultado.ventas;
  check('fechas: lo normal es de lunes a domingo', near(await total(w1), 2) && near(await total(w2), 2220) && near(await total(w3), 20000), [await total(w1), await total(w2), await total(w3)]);
  let y = await llamar(sem.guardarSemana, { semana: w1, cambios: { termina: { dia: '2026-08-10', turno: 'todo' } } });
  check('fechas: la semana toma todo el lunes', y.status === 200 && near(y.data.resultado.ventas, 22) && y.data.termina.dia === '2026-08-10', y.data.error);
  check('fechas: la siguiente va de martes a domingo, y la otra sigue normal', near(await total(w2), 2200) && near(await total(w3), 20000), [await total(w2), await total(w3)]);
  await llamar(sem.guardarSemana, { semana: w1, cambios: { termina: { dia: '2026-08-10', turno: 'Mañana' } } });
  check('fechas: solo con la mañana del lunes', near(await total(w1), 12) && near(await total(w2), 2210), [await total(w1), await total(w2)]);
  y = await llamar(sem.guardarSemana, { semana: w1, cambios: { termina: { dia: '2026-08-30', turno: 'todo' } } });
  check('fechas: no deja una fecha que no es de la semana', y.status === 400, y);
}

// Intercambio automático y abonos de deudas viejas (semana propia, sin tocar las de arriba)
{
  const Z = '2026-10-05', z2 = '2026-10-12';
  await turno(Z, 'Tarde', '14:00', '22:00'); await turno(z2, 'Mañana', '06:00', '13:00');
  await venta(Z, '15:00', 0, [['Efectivo COP', 9000]]);
  await llamar(sem.guardarSemana, { semana: Z, cambios: { tasa: { USD: 4000, VES: 100 }, saldo_inicial: { Binance: 10, Bancolombia: 30000, 'Efectivo USD': 5, 'Efectivo COP': 50000 } } });
  const comprar = (monto, descripcion) => ins('gastos', { categoria: 'REPOSICION', descripcion, monto, moneda: 'VES', tasa_cambio: 100, monto_cop: monto * 100, metodo_pago: 'Pago Móvil', fecha: f('2026-10-07', '12:00') });
  const ver = async () => (await llamar(sem.getSemana, {}, { semana: Z })).data;
  await comprar(300, 'Coca Cola'); // 30.000 pesos en bolívares: alcanza con Binance (40.000)
  let z = await ver(), k = (c) => cta(z, c);
  check('intercambio: los bolívares los pone la semana', near(k('Pago Móvil').semana.saldo, -300) && near(k('Pago Móvil').reposicion.saldo, 0), z.control);
  check('intercambio: Reposición devuelve con Binance', near(k('Binance').reposicion.saldo, 2.5) && near(k('Binance').semana.saldo, 7.5) && near(k('Bancolombia').reposicion.saldo, 30000), z.control);
  check('intercambio: Reposición baja justo el costo de la compra y la ganancia no cambia', near(z.reposicion_semana.en_reposicion, 140000 - 30000) && near(z.resultado.otros, 0, 1), z.resultado);
  await comprar(500, 'Leche'); // 50.000: Binance 10.000, Bancolombia 30.000, dólares 10.000
  z = await ver();
  check('intercambio: sigue con Bancolombia, dólares y pesos', near(k('Binance').reposicion.saldo, 0) && near(k('Bancolombia').reposicion.saldo, 0) && near(k('Efectivo USD').reposicion.saldo, 2.5) && near(k('Efectivo COP').reposicion.saldo, 50000), z.control);
  await comprar(700, 'Proteína'); // 70.000 y solo quedan 60.000
  z = await ver();
  check('intercambio: avisa si no alcanza', z.avisos.some(a => /faltaron \$10.000/.test(a)), z.avisos);
  // Abono de una venta de antes: la plata no entra en la semana
  const antes = k('Efectivo COP').semana.saldo;
  const ab = await ins('abonos_credito', { cliente_id: cliente, monto_total_cop: 8000, fecha: f('2026-10-08', '12:00') });
  await ins('pagos_abonos', { abono_id: ab, metodo_pago: 'Efectivo COP', moneda: 'COP', monto_original: 8000, monto_base: 8000, fecha: f('2026-10-08', '12:00') });
  z = await ver();
  check('abono de deuda vieja: queda aparte', near(k('Efectivo COP').semana.saldo, antes) && near(k('Por cobrar').semana.saldo, 0) && z.movimientos.some(m => m.bolsillo === 'aparte' && near(m.montos['Efectivo COP'], -8000)), z.control);
}

// Reposición de la semana = "Costo Reposición" del inventario. Se arma la semana que terminó este lunes.
{
  const hoy = db.localDate(), dw = (new Date(hoy + 'T12:00:00Z').getUTCDay() + 6) % 7;
  const mas = (dia, n) => new Date(Date.parse(dia + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const L = mas(hoy, -dw), P = mas(L, -7), P2 = mas(L, -14);
  const costo = async () => Number((await db.query('SELECT SUM((COALESCE(stock_fijo,0)-COALESCE(stock_actual,0))*COALESCE(costo_unitario,0)) AS v FROM insumos'))[0].v) || 0;
  await ins('insumos', { nombre: 'Insumo reposición', unidad_medida: 'g', stock_actual: 400, stock_fijo: 1000, costo_unitario: 50 });
  const v1 = await costo();
  const ver = async (s) => (await llamar(sem.getSemana, {}, { semana: s })).data.reposicion_semana;
  // Ya terminó (pasó el lunes en la mañana) y nadie ha abierto otro turno: se lee en vivo
  if (dw > 0) {
    let r0 = await ver(P);
    check('inventario: en vivo mientras no abra el turno siguiente', r0.en_vivo && near(r0.sugerido, v1), { r0, v1 });
    await ins('sesiones_caja', { usuario_id: usuario, turno: 'Tarde', nombre_cajero: 'Caja', fecha_apertura: f(L, '14:00'), estado: 'Abierta' });
    await sem.guardarInventarioSemana();
    await db.execute("UPDATE insumos SET stock_actual = 100 WHERE nombre = 'Insumo reposición'");
    r0 = await ver(P);
    check('inventario: al abrir el turno siguiente queda guardado', !r0.en_vivo && near(r0.inventario, v1), { r0, v1 });
    check('inventario: la semana en curso sigue en vivo', near((await ver(L)).inventario, v1 + 15000), await ver(L));
    await ins('sesiones_caja', { usuario_id: usuario, turno: 'Tarde', nombre_cajero: 'Caja', fecha_apertura: f(L, '20:00'), estado: 'Abierta' });
    await sem.guardarInventarioSemana();
    await llamar(sem.guardarSemana, { semana: P, cambios: { notas: 'x', inventario: { valor: 1 } } });
    check('inventario: otro turno o guardar la semana no lo cambian', near((await ver(P)).inventario, v1), await ver(P));
  }
  check('inventario: semana vieja sin guardar → lo que queda + costo vendido', (await ver(P2)).inventario === null, await ver(P2));
}

// "Pagos personal" escrito como un solo total: manda sobre la lista de empleados y descuenta lo ya pagado
d = (await llamar(sem.getSemana, {}, { semana: A })).data;
const antesP = d.nomina.adelantos;
d = (await llamar(sem.guardarSemana, { semana: A, cambios: { pago_personal: antesP + 20000, reparto: null } })).data;
check('pagos personal: total escrito y lo que falta pagar', near(d.resultado.nomina, antesP + 20000) && near(d.nomina.pendiente, 20000), d.nomina);
check('cierre: saldo − por completar = ganancia', near(d.resultado.saldo - d.resultado.por_completar, d.resultado.ganancia) && near(d.resultado.por_completar, d.reposicion_semana.valor - d.reposicion_semana.en_reposicion), d.resultado);
d = (await llamar(sem.guardarSemana, { semana: A, cambios: { pago_personal: null } })).data;
check('pagos personal: vacío vuelve a la lista', !d.nomina.escrito, d.nomina);

// Reparto: a mercado va lo de reposición, después lo fiado y al final la plata; la nómina nunca con fiado
const r = sem.repartirCierre([{ nombre: 'Efectivo COP', f: 1, rep: 0, sem: 100 }, { nombre: 'Binance', f: 10, rep: 5, sem: 0 }, { nombre: 'Por cobrar', f: 1, rep: 0, sem: 40 }], 120, 30);
check('reparto: usa reposición y después efectivo', near(r.mercado.Binance, 5) && near(r.mercado['Por cobrar'], 40) && near(r.mercado['Efectivo COP'], 30) && near(r.pendiente['Efectivo COP'], 30), r);

// ---------- Contra el servidor ----------
const api = async (method, p, body, token) => {
  const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { 'x-auth-token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
check('sin entrar no se ve', (await api('GET', '/api/flujos/semana')).status === 401);
const t = (await api('POST', '/api/auth/login', { usuario: 'Admin Principal', password: 'AdminPrueba1' })).data.token;
x = await api('GET', '/api/flujos/semana', null, t);
check('el servidor calcula la semana en curso', x.status === 200 && x.data.semana === x.data.actual && Array.isArray(x.data.control), x);
const res = x.data.resultado;
const dinero = x.data.control.reduce((s, c) => s + (c.semana.saldo + c.reposicion.saldo) * c.a_cop, 0);
check('el dinero de la semana se reparte completo', near(x.data.reposicion_semana.valor + x.data.nomina.pendiente + x.data.ganancia_restante, dinero, 1), { res, dinero });
if (!x.data.terminada) {
  x = await api('POST', '/api/flujos/semana/cerrar', { semana: x.data.semana }, t);
  check('una semana en curso no se puede cerrar', x.status === 400, x);
}

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exitCode = fallos ? 1 : 0;
