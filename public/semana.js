// ============================================
// FLUJOS → CIERRE DE LA SEMANA (reemplaza el Excel "Formato flujos y cierre semanal").
// De lunes a domingo; si una semana termina otro día se escoge arriba. Las pestañas son las hojas del Excel de Barra Fit:
// Cierre · Ingresos · Pagos · Reposición · Venta-Costo-Ganancia (Nómina solo si hay empleados). El cálculo lo hace semanaController.js;
// aquí cada casilla que se cambia se guarda sola y el servidor devuelve todo recalculado.
// ============================================
let fluTab = 'semana';   // 'semana' | 'diario' (reparto diario de bolsillos)
let semDatos = null;     // respuesta del servidor
let semHoja = 'cierre';
let semGuardando = Promise.resolve();
const SEM_HOJAS = [['cierre', 'Cierre'], ['ingresos', 'Ingresos'], ['pagos', 'Pagos'], ['reposicion', 'Reposición'], ['ventas', 'Venta · Costo · Ganancia'], ['nomina', 'Nómina']];
const COBRAR = 'Por cobrar';
const SEM_NOMBRES = { 'Efectivo COP': 'Pesos', 'Efectivo USD': 'Dólares', 'Pago Móvil': 'Bolívares (en $)', 'Por cobrar': 'Cuentas por cobrar' };
const semNombre = (c) => escHtml(SEM_NOMBRES[c] || c);

window.verFlujo = function (tab) {
  fluTab = tab;
  document.querySelectorAll('#flu-tabs .bol-tab').forEach(b => b.classList.toggle('activo', b.dataset.tab === tab));
  document.getElementById('flu-periodo').style.display = tab === 'diario' ? '' : 'none';
  document.getElementById('flu-config').style.display = tab === 'diario' ? '' : 'none';
  document.getElementById('bol-contenido').innerHTML = '<div class="loading-cell">Cargando…</div>';
  loadBolsillos();
};

const semDia = (f, conMes = true) => {
  const d = new Date(f + 'T12:00:00Z');
  const s = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'][d.getUTCDay()];
  return `${s} ${f.slice(8, 10)}${conMes ? '/' + f.slice(5, 7) : ''}`;
};
const semSumar = (f, n) => { const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// "lun 30/11 tarde → lun 07/12": arranca justo después de donde terminó la anterior
const semTitulo = (d) => `${d.antes.turno === 'Mañana' ? semDia(d.antes.dia) + ' tarde' : semDia(semSumar(d.antes.dia, 1))} → ${semDia(d.termina.dia)}${d.termina.turno === 'Mañana' ? ' mañana' : ''}`;
window.semTermina = () => semGuardar({ termina: { dia: document.getElementById('sem-fin').value, turno: document.getElementById('sem-fin-turno').value } });
const semPesos = (v) => fmtCuenta(Math.round(Number(v) || 0), 'COP');
const semNada = (v) => Math.abs(Number(v) || 0) < 0.005;
const semMonto = (v, moneda) => semNada(v) ? '' : fmtCuenta(v, moneda);
const semRed = (v) => semNada(v) ? '' : Math.round(v * 100) / 100;

async function semPedir(metodo, ruta, cuerpo) {
  const res = await fetch(ruta, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || 'No se pudo completar.');
  return d;
}

window.loadSemana = async function (semana) {
  const cont = document.getElementById('bol-contenido');
  if (!cont || !STATE.apiOnline) return;
  try {
    const d = await semPedir('GET', '/api/flujos/semana' + (semana ? '?semana=' + semana : ''));
    if (fluTab !== 'semana') return;
    semRecibir(d);
  } catch (e) {
    cont.innerHTML = `<div class="loading-cell">No se pudo calcular la semana: ${escHtml(e.message)}</div>`;
  }
};

// Como en el Excel, los bolívares se ven y se escriben en su equivalente en dólares.
// semFactor = dólares por un bolívar de la semana; al guardar se vuelve a bolívares.
let semFactor = {};
function semEnDolares(d) {
  semFactor = {};
  const pasar = (o, k, f) => { if (o && o[k] !== null && o[k] !== undefined) o[k] *= f; };
  for (const c of d.cuentas) {
    if (c.moneda !== 'VES' || !(c.a_cop > 0) || !(d.tasa.USD > 0)) continue;
    const f = semFactor[c.nombre] = c.a_cop / d.tasa.USD;
    const x = d.control.find(y => y.cuenta === c.nombre);
    for (const k of ['ingresos', 'pagos', 'saldo', 'contado', 'diferencia']) pasar(x.semana, k, f);
    for (const k of ['inicial', 'compras', 'saldo', 'contado', 'diferencia']) pasar(x.reposicion, k, f);
    d.turnos.forEach(t => pasar(t.entradas, c.nombre, f));
    d.movimientos.forEach(m => pasar(m.montos, c.nombre, f));
    for (const k of ['mercado', 'pendiente', 'ganancia']) pasar(d.reparto[k], c.nombre, f);
    x.moneda = c.moneda = 'USD'; x.a_cop = c.a_cop = d.tasa.USD;
  }
}
const semOriginal = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === null || v === '' ? v : v / (semFactor[k] || 1)]));
// Zelle solo aparece si tuvo movimiento
const semVisibles = (d) => d.control.filter(c => c.cuenta !== 'Zelle' || [c.semana.ingresos, c.semana.pagos, c.reposicion.inicial, c.reposicion.compras, d.reparto.mercado[c.cuenta]].some(v => !semNada(v)));

function semRecibir(d) {
  semDatos = d;
  // El formulario de gastos usa los saldos de bolDatos: aquí son los de esta semana
  bolDatos = { configurado: true, saldos: d.control.filter(c => c.cuenta !== COBRAR).map(c => ({ cuenta: c.cuenta, moneda: c.moneda, fin: { rep: c.reposicion.saldo, gan: c.semana.saldo } })) };
  semEnDolares(d);
  pintarSemana();
}

// Guarda un cambio y vuelve a pintar, en orden, sin perder la casilla donde se está escribiendo
function semGuardar(cambios) {
  const semana = semDatos.semana;
  semGuardando = semGuardando.then(async () => {
    try {
      const d = await semPedir('PUT', '/api/flujos/semana', { semana, cambios: typeof cambios === 'function' ? cambios() : cambios });
      if (semDatos.semana !== semana || fluTab !== 'semana') return;
      const foco = document.activeElement?.dataset?.sem;
      const escrito = foco ? document.activeElement.value : null;
      semRecibir(d);
      const inp = foco && document.querySelector(`[data-sem="${CSS.escape(foco)}"]`);
      if (inp) { inp.focus(); if (inp.value !== escrito) inp.value = escrito; }
    } catch (e) { showToast(e.message, 'danger'); loadSemana(semana); }
  });
}

// Casilla para escribir. `clave` = ruta del dato (ej. "contado_semana|Efectivo COP")
function semInput(clave, valor, ayuda = '') {
  if (semDatos.cerrada) return `<span class="font-outfit">${valor === '' || valor === null || valor === undefined ? '—' : Number(valor).toLocaleString('de-DE', { maximumFractionDigits: 2 })}</span>`;
  return `<input type="number" step="any" class="bol-input sem-input" data-sem="${escHtml(clave)}" value="${valor ?? ''}" aria-label="${escHtml(ayuda)}" onchange="semCambio(this)">`;
}

window.semCambio = function (inp) {
  const [grupo, a, b] = inp.dataset.sem.split('|');
  const v = inp.value.trim();
  const d = semDatos;
  if (grupo === 'reposicion_semana') return semGuardar({ reposicion_semana: v === '' ? null : v, reparto: null });
  if (grupo === 'pago_personal') return semGuardar({ pago_personal: v === '' ? null : v, reparto: null });
  if (grupo === 'tasa') return semGuardar({ tasa: { ...d.tasa, [a]: v } });
  if (grupo === 'reparto') {
    // Al tocar una casilla el reparto queda a mano: se parte de lo que se ve en pantalla
    const r = { mercado: { ...d.reparto.mercado }, pendiente: { ...d.reparto.pendiente } };
    r[a][b] = parseFloat(v) || 0;
    d.reparto = { ...d.reparto, ...r };
    return semGuardar({ reparto: { mercado: semOriginal(r.mercado), pendiente: semOriginal(r.pendiente) } });
  }
  if (grupo === 'nomina') {
    const f = d.nomina.filas.find(x => x.id === a);
    f[b] = v;
    return semGuardar({ nomina: Object.fromEntries(d.nomina.filas.map(x => [x.id, { dias: x.dias, adicional: x.adicional, descuentos: x.descuentos }])) });
  }
  const campo = { saldo_inicial: ['reposicion', 'inicial'], contado_semana: ['semana', 'contado'], contado_reposicion: ['reposicion', 'contado'] }[grupo];
  const c = d.control.find(x => x.cuenta === a);
  c[campo[0]][campo[1]] = v === '' ? null : parseFloat(v);
  semGuardar({ [grupo]: semOriginal(Object.fromEntries(d.control.map(x => [x.cuenta, x[campo[0]][campo[1]]]).filter(([, x]) => x !== null))) });
};

window.semAsignar = function (clave, valor) {
  const m = semDatos.movimientos.find(x => x.clave === clave);
  if (m) m.asignado = valor;
  const asignados = {};
  for (const x of semDatos.movimientos) if (!x.fijo && ['Nómina', 'Entrega', 'Cambio'].includes(x.tipo) && x.bolsillo === 'semana') asignados[x.clave] = x.asignado || 'semana';
  semGuardar({ asignados });
};
window.semRepartoSolo = () => semGuardar({ reparto: null });
window.semNotas = (t) => semGuardar({ notas: t.value });
window.verHojaSemana = function (h) { semHoja = h; pintarSemana(); };

function pintarSemana() {
  const d = semDatos, cont = document.getElementById('bol-contenido');
  if (!d || !cont) return;
  const r = d.resultado;
  const esActual = d.semana >= d.actual;
  const estado = d.cerrada ? '<span class="status-pill status-ok">Cerrada</span>'
    : d.terminada ? '<span class="status-pill status-warn">Lista para cerrar</span>' : '<span class="status-pill status-warn">En curso</span>';
  const boton = d.cerrada
    ? (d.se_puede_reabrir && esAdminTes() ? '<button class="action-btn" onclick="semReabrir()"><i data-lucide="lock-open"></i> Reabrir</button>' : '')
    : `<button class="action-btn btn-success" onclick="semCerrar()" ${d.terminada ? '' : 'disabled title="Se puede cerrar cuando termine la semana"'}><i data-lucide="lock"></i> Cerrar semana</button>`;

  cont.innerHTML = `
    <div class="sem-cab">
      <div class="sem-nav">
        <button class="action-btn" aria-label="Semana anterior" onclick="loadSemana('${semSumar(d.semana, -7)}')"><i data-lucide="chevron-left"></i></button>
        <div><strong>${semTitulo(d)}</strong> ${estado}
          ${d.cerrada ? `<div class="text-muted sem-chico">Cerró ${escHtml(d.cerrado_por || '')} el ${new Date(d.cerrado_en).toLocaleString('es-VE', { dateStyle: 'short', timeStyle: 'short' })}</div>` : ''}</div>
        <button class="action-btn" aria-label="Semana siguiente" ${esActual ? 'disabled' : ''} onclick="loadSemana('${semSumar(d.semana, 7)}')"><i data-lucide="chevron-right"></i></button>
      </div>
      <div class="sem-tasas">${d.cerrada ? '' : `<label>Termina <input type="date" id="sem-fin" class="bol-input" data-sem="fin" value="${d.termina.dia}" min="${d.semana}" max="${semSumar(d.semana, 12)}" onchange="semTermina()"></label>
        <select id="sem-fin-turno" class="bol-input" data-sem="fin-turno" aria-label="¿Hasta qué turno de ese día?" onchange="semTermina()"><option value="todo">todo el día</option><option value="Mañana" ${d.termina.turno === 'Mañana' ? 'selected' : ''}>solo la mañana</option></select>`}<label>Tasa $ ${semInput('tasa|USD', d.tasa.USD, 'Pesos por un dólar')}</label><label>Tasa Bs ${semInput('tasa|VES', d.tasa.VES, 'Pesos por un bolívar')}</label>${boton}</div>
    </div>
    ${d.avisos.map(a => `<div class="inv-aviso sem-aviso">${escHtml(a)}</div>`).join('')}
    <div class="bol-tarjetas">
      ${[['Ventas de la semana', semEntro(d), ''], ['Pagos personal', r.nomina, ''], ['Saldo al cierre', r.saldo, ''], [r.ganancia < 0 ? 'Pérdida' : 'Ganancia', r.ganancia, r.ganancia < 0 ? 'sem-mal' : 'bol-gan']]
        .map(([n, v, c]) => `<div class="bol-tarjeta ${c}"><div class="bol-tarjeta-titulo">${n}</div><div class="bol-tarjeta-valor">${semPesos(v)}</div><div class="bol-tarjeta-sub">${d.tasa.USD > 0 ? '≈ ' + fmtCuenta(v / d.tasa.USD, 'USD') : ''}</div></div>`).join('')}
    </div>
    <div class="sem-hojas" role="tablist">${SEM_HOJAS.filter(([id]) => id !== 'nomina' || d.empleados.length).map(([id, n]) => `<button role="tab" aria-selected="${semHoja === id}" class="sem-hoja ${semHoja === id ? 'activo' : ''}" onclick="verHojaSemana('${id}')">${n}</button>`).join('')}</div>
    ${{ cierre: semCierre, ingresos: semIngresos, pagos: () => semPagos('semana'), reposicion: semReposicion, ventas: semVentas, nomina: semNomina }[semHoja](d)}`;
  lucide.createIcons();
}

const semTabla = (cab, filas, clase = '') => `<div class="data-table-container"><table class="data-table sem-tabla ${clase}"><thead><tr>${cab.map((c, i) => `<th${i ? ' class="num"' : ''}>${c}</th>`).join('')}</tr></thead><tbody>${filas}</tbody></table></div>`;
const semFila = (celdas, clase = '') => `<tr class="${clase}">${celdas.map((c, i) => `<td${i ? ' class="num font-outfit"' : ''}>${c}</td>`).join('')}</tr>`;
const semDif = (v, moneda) => v === null || v === undefined ? '' : semNada(v) ? '<span class="sem-ok">cuadra</span>' : `<span class="${v < 0 ? 'text-danger' : 'sem-ok'}">${v > 0 ? '+' : ''}${fmtCuenta(v, moneda)}</span>`;

// "Ventas" del cierre = todo lo registrado en Ingresos, como en el Excel
const semEntro = (d) => d.control.reduce((s, c) => s + c.semana.ingresos * c.a_cop, 0);
const semTurnoCop = (d, t) => d.cuentas.reduce((s, c) => s + (Number(t.entradas[c.nombre]) || 0) * c.a_cop, 0);

// Hoja INGRESOS: lo que entró por turno y el control por cuenta
function semIngresos(d) {
  const cuentas = d.cuentas.filter(c => d.turnos.some(t => !semNada(t.entradas[c.nombre])));
  const cab = ['Cuenta', ...d.turnos.map(t => t.dia ? `${semDia(t.dia)}<br><small>${escHtml(t.turno)}${t.abierto ? ' · abierto' : ''}</small>` : 'Sin turno'), 'Total'];
  const total = (f) => d.turnos.reduce((s, t) => s + (Number(f(t)) || 0), 0);
  const linea = (n, f, moneda, clase) => semFila([n, ...d.turnos.map(t => semMonto(f(t), moneda)), `<strong>${semMonto(total(f), moneda)}</strong>`], clase);
  const tabla = d.turnos.length ? semTabla(cab, cuentas.map(c => linea(semNombre(c.nombre), t => t.entradas[c.nombre], c.moneda, c.nombre === COBRAR ? 'bol-fila-cobrar' : '')).join('')
    + linea('Total turno', t => semTurnoCop(d, t), 'COP', 'tes-saldo-fila'), 'bol-flujo')
    : '<div class="inv-aviso">Todavía no hay turnos en esta semana.</div>';
  const control = semTabla(['Cuenta', 'Ingresos', 'Movimientos', 'Debería haber', 'Tengo en efectivo', 'Diferencia', 'Saldo en COP'], semVisibles(d).map(c => semFila([
    semNombre(c.cuenta), semMonto(c.semana.ingresos, c.moneda), semMonto(c.semana.pagos, c.moneda), `<strong>${fmtCuenta(c.semana.saldo, c.moneda)}</strong>`,
    c.cuenta === COBRAR ? '' : semInput('contado_semana|' + c.cuenta, c.semana.contado, 'Contado de la semana en ' + c.cuenta), semDif(c.semana.diferencia, c.moneda), semPesos(c.semana.saldo * c.a_cop)])).join('')
    + semFila(['Total en pesos', semPesos(d.control.reduce((s, c) => s + c.semana.ingresos * c.a_cop, 0)), semPesos(d.control.reduce((s, c) => s + c.semana.pagos * c.a_cop, 0)), '', '', '', semPesos(d.control.reduce((s, c) => s + c.semana.saldo * c.a_cop, 0))], 'tes-saldo-fila'));
  return `<h4 class="bol-subtitulo">Lo que entró en cada turno</h4>${tabla}
    <h4 class="bol-subtitulo">Control de la plata de la semana</h4><p class="text-muted sem-chico">En "Tengo" escribe lo que contaste de la semana, sin lo de reposición ni lo apartado del cierre anterior.</p>${control}`;
}

// Hojas PAGOS y REPOSICIÓN: positivo = sale, negativo = entra
function semPagos(bolsillo) {
  const d = semDatos;
  const movs = d.movimientos.filter(m => m.bolsillo === bolsillo);
  const cuentas = d.cuentas.filter(c => movs.some(m => !semNada(m.montos[c.nombre])));
  const opciones = (m) => {
    const lista = m.tipo === 'Nómina' ? [['semana', 'Sin empleado'], ...d.empleados.map(e => [e.id, e.nombre]), ['anterior', 'De la semana pasada']]
      : m.tipo === 'Entrega' || m.tipo === 'Cambio' ? [['semana', 'De esta semana'], ['anterior', 'De la semana pasada']] : null;
    if (bolsillo !== 'semana' || m.fijo || !lista) return '';
    const sel = m.asignado || 'semana';
    if (d.cerrada) return escHtml((lista.find(x => x[0] === sel) || ['', ''])[1]);
    return `<select class="bol-input sem-de" aria-label="¿De quién o de qué semana?" onchange="semAsignar('${m.clave}', this.value)">${lista.map(([v, t]) => `<option value="${escHtml(v)}" ${v === sel ? 'selected' : ''}>${escHtml(t)}</option>`).join('')}</select>`;
  };
  const filas = movs.map(m => semFila([
    `${semDia(m.dia)} · <span class="text-muted">${escHtml(m.tipo)}</span><div class="sem-concepto">${escHtml(m.concepto || '')}</div>`,
    ...(bolsillo === 'semana' ? [opciones(m)] : []), ...cuentas.map(c => semMonto(m.montos[c.nombre], c.moneda))], m.anterior ? 'bol-fila-info' : '')).join('');
  const totales = semFila(['Total que salió', ...(bolsillo === 'semana' ? [''] : []), ...cuentas.map(c => fmtCuenta(movs.reduce((s, m) => s + (m.anterior ? 0 : Number(m.montos[c.nombre]) || 0), 0), c.moneda))], 'tes-saldo-fila');
  const boton = d.cerrada ? '' : `<button type="button" class="action-btn btn-primary sem-auto" onclick="showGastoBolsilloModal('${bolsillo === 'semana' ? 'ganancia' : 'reposicion'}')"><i data-lucide="plus"></i> ${bolsillo === 'semana' ? 'Registrar pago' : 'Registrar compra'}</button>`;
  const ap = d.apartado;
  const apartado = bolsillo === 'semana' && (ap.nomina > 0.5 || ap.ganancia > 0.5)
    ? `<div class="inv-aviso">Del cierre anterior quedó apartado: nómina ${semPesos(ap.nomina)} (falta pagar ${semPesos(ap.nomina_restante)}) y ganancia ${semPesos(ap.ganancia)} (falta entregar ${semPesos(ap.ganancia_restante)}). Los pagos "De la semana pasada" salen de ahí y no tocan esta semana.</div>` : '';
  return `<div class="bol-flujo-head"><h4 class="bol-subtitulo">${bolsillo === 'semana' ? 'Pagos de la semana' : 'Compras y movimientos'} <small class="text-muted">positivo sale, negativo entra</small></h4>${boton}</div>${apartado}
    ${movs.length ? semTabla(['Fecha y concepto', ...(bolsillo === 'semana' ? ['De'] : []), ...cuentas.map(c => semNombre(c.nombre))], filas + totales) : '<div class="inv-aviso">Nada registrado en esta semana.</div>'}`;
}

function semReposicion(d) {
  const tabla = semTabla(['Cuenta', 'Saldo inicial', 'Compras realizadas', 'Debería haber', 'Tengo en efectivo', 'Diferencia', 'Saldo en COP'], semVisibles(d).map(c => semFila([
    semNombre(c.cuenta), d.saldo_inicial_editable ? semInput('saldo_inicial|' + c.cuenta, semRed(c.reposicion.inicial), 'Saldo inicial de reposición en ' + c.cuenta) : fmtCuenta(c.reposicion.inicial, c.moneda),
    semMonto(c.reposicion.compras, c.moneda), `<strong>${fmtCuenta(c.reposicion.saldo, c.moneda)}</strong>`,
    c.cuenta === COBRAR ? '' : semInput('contado_reposicion|' + c.cuenta, c.reposicion.contado, 'Contado de reposición en ' + c.cuenta), semDif(c.reposicion.diferencia, c.moneda), semPesos(c.reposicion.saldo * c.a_cop)])).join('')
    + semFila(['Total en pesos', semPesos(d.control.reduce((s, c) => s + c.reposicion.inicial * c.a_cop, 0)), semPesos(d.control.reduce((s, c) => s + c.reposicion.compras * c.a_cop, 0)), '', '', '', semPesos(d.reposicion_semana.en_reposicion)], 'tes-saldo-fila'));
  // "Control nuevo stock": abonos de deudas viejas, por cuenta
  const viejos = d.movimientos.filter(m => m.bolsillo === 'aparte');
  const ctas = d.cuentas.filter(c => viejos.some(m => !semNada(m.montos[c.nombre])));
  const nuevoStock = viejos.length ? `<h4 class="bol-subtitulo">Control nuevo stock: abonos de deudas viejas</h4>
    <p class="text-muted sem-chico">Son ventas de antes: esta plata está en tus cuentas, pero no cuenta en la semana ni en Reposición.</p>
    ${semTabla(['Fecha y cliente', ...ctas.map(c => semNombre(c.nombre))], viejos.map(m => semFila([`${semDia(m.dia)} · ${escHtml(m.concepto)}`, ...ctas.map(c => semMonto(-(m.montos[c.nombre] || 0), c.moneda))])).join('')
      + semFila(['Total', ...ctas.map(c => fmtCuenta(viejos.reduce((s, m) => s - (m.montos[c.nombre] || 0), 0), c.moneda))], 'tes-saldo-fila'))}` : '';
  return `<h4 class="bol-subtitulo">Plata para el mercado</h4><p class="text-muted sem-chico">El saldo inicial es lo que se dejó para mercado en el cierre anterior.</p>${tabla}${semPagos('reposicion')}${nuevoStock}`;
}

function semNomina(d) {
  const n = d.nomina;
  const boton = d.cerrada ? '' : '<button type="button" class="action-btn btn-primary sem-auto" onclick="semEmpleados()"><i data-lucide="users"></i> Empleados y sueldos</button>';
  const num = (f, k) => semInput(`nomina|${f.id}|${k}`, k === 'dias' ? f[k] : semRed(f[k]), `${k} de ${f.nombre}`);
  return `<div class="bol-flujo-head"><h4 class="bol-subtitulo">Nómina de la semana</h4>${boton}</div>
    <p class="text-muted sem-chico">El sueldo es por 6 días. Los adelantos se suman solos desde Pagos, según el empleado que elijas en cada uno.</p>
    ${n.filas.length ? semTabla(['Empleado', 'Sueldo semanal', 'Días', 'Adicional', 'Total', 'Adelantos', 'Descuentos', 'Falta pagar'], n.filas.map(f => semFila([
      `<strong>${escHtml(f.nombre)}</strong>${f.area ? `<div class="text-muted sem-chico">${escHtml(f.area)}</div>` : ''}`, semPesos(f.salario), num(f, 'dias'), num(f, 'adicional'), semPesos(f.total), semPesos(f.adelantos), num(f, 'descuentos'),
      `<strong class="${f.falta < -0.5 ? 'text-danger' : ''}">${semPesos(f.falta)}</strong>`])).join('')
      + semFila(['Total', '', '', '', semPesos(n.filas.reduce((s, f) => s + f.total, 0)), semPesos(n.adelantos - n.sin_nombre), semPesos(n.filas.reduce((s, f) => s + f.descuentos, 0)), semPesos(n.pendiente)], 'tes-saldo-fila'))
    : '<div class="inv-aviso">No hay empleados. Agrégalos para que el cierre calcule lo que falta pagar.</div>'}`;
}

// Hoja VENTA - COSTO - GANANCIA: cada cierre diario, comparado con lo registrado en Ingresos
function semVentas(d) {
  const pct = (v, c) => v > 0 ? ((v - c) / v * 100).toFixed(1).replace('.', ',') + '%' : '';
  const r = d.resultado, entro = d.turnos.reduce((s, t) => s + semTurnoCop(d, t), 0);
  const fila = (n, v, c, g, clase) => semFila([n, semPesos(v), semPesos(c), semPesos(v - c), pct(v, c), semPesos(g), Math.abs(g - v) < 1 ? '<span class="sem-ok">cuadra</span>' : semDif(g - v, 'COP')], clase);
  const tabla = d.turnos.length ? semTabla(['Turno', 'Venta', 'Costo', 'Ganancia', 'Margen', 'Ingreso registrado', 'Diferencia'],
    d.turnos.map(t => fila(t.dia ? `${semDia(t.dia)} · ${escHtml(t.turno)}` : 'Sin turno', t.venta, t.costo, semTurnoCop(d, t))).join('') + fila('Total', r.ventas, r.costo, entro, 'tes-saldo-fila'))
    : '<div class="inv-aviso">Todavía no hay turnos en esta semana.</div>';
  const mermas = d.mermas?.length ? semTabla(['Producto', 'Cantidad perdida', 'Costo merma'], d.mermas.map(m => semFila([escHtml(m.nombre), `${Number(m.cantidad).toLocaleString('de-DE')} ${escHtml(m.unidad)}`, semPesos(m.costo)])).join('') + semFila(['Total mermas', '', semPesos(r.mermas)], 'tes-saldo-fila'))
    : '<p class="text-muted sem-chico">Sin mermas en esta semana.</p>';
  return `<h4 class="bol-subtitulo">Consolidado de cierres diarios</h4>${tabla}<h4 class="bol-subtitulo">Mermas</h4>${mermas}`;
}

// Hoja CIERRE: resultado, dónde está el dinero y su reparto
function semCierre(d) {
  const r = d.resultado, rep = d.reposicion_semana;
  const usd = (v) => d.tasa.USD > 0 ? fmtCuenta(v / d.tasa.USD, 'USD') : '';
  const linea = (n, v, clase = '') => semFila([n, semPesos(v), usd(v)], clase);
  const casilla = (n, clave, valor, sugerido, v) => semFila([n, d.cerrada ? semPesos(v)
    : `<input type="number" step="any" min="0" class="bol-input sem-input sem-ancho" data-sem="${clave}" value="${valor}" placeholder="${Math.round(sugerido)}" aria-label="${n}" onchange="semCambio(this)">`, usd(v)]);
  const otros = r.saldo - (semEntro(d) - r.nomina - r.gastos_semana);
  const resultado = semTabla(['Resultado de la semana', 'COP', '$'],
    linea('Ventas', semEntro(d)) + casilla('Pagos personal', 'pago_personal', d.nomina.escrito ? r.nomina : '', r.nomina, r.nomina)
    + (r.gastos_semana > 0.5 ? linea('Gastos', -r.gastos_semana) : '') + (Math.abs(otros) > 0.5 ? linea('Otros pagos y diferencia de tasa', otros) : '')
    + linea('Saldo', r.saldo, 'tes-saldo-fila')
    + casilla('Reposición de la semana', 'reposicion_semana', rep.escrito ? rep.valor : '', rep.sugerido, rep.valor)
    + linea('Stock flujo de reposición', rep.en_reposicion) + linea('Reposición de inventario por completar', r.por_completar)
    + linea(r.ganancia < 0 ? 'Pérdida' : 'Ganancia', r.ganancia, 'tes-saldo-fila')
    + (r.entregas > 0.5 ? linea('Total entregado', -r.entregas) + linea('Restante ganancia de la semana', d.ganancia_restante, 'tes-saldo-fila') : ''));
  const filas = semVisibles(d).map(c => {
    const x = c.cuenta, g = d.reparto.ganancia[x];
    return semFila([semNombre(x), fmtCuenta(c.semana.saldo, c.moneda), fmtCuenta(c.reposicion.saldo, c.moneda), `<strong>${fmtCuenta(c.semana.saldo + c.reposicion.saldo, c.moneda)}</strong>`,
      semInput('reparto|mercado|' + x, semRed(d.reparto.mercado[x]), 'Para mercado en ' + x), x === COBRAR ? '' : semInput('reparto|pendiente|' + x, semRed(d.reparto.pendiente[x]), 'Pagos pendientes en ' + x),
      `<strong class="${g < -0.01 ? 'text-danger' : ''}">${fmtCuenta(g, c.moneda)}</strong>`]);
  }).join('');
  const t = (f) => d.control.reduce((s, c) => s + f(c) * c.a_cop, 0);
  const verifica = (hay, debe) => Math.abs(hay - debe) <= 100 ? '<span class="sem-ok">cuadra</span>' : `<span class="text-danger">debe ser ${semPesos(debe)}</span>`;
  const reparto = semTabla(['Cuenta', 'En la semana', 'En reposición', 'Total', 'Para mercado', 'Pagos pendientes', 'Queda ganancia'], filas
    + semFila(['Total en pesos', semPesos(t(c => c.semana.saldo)), semPesos(t(c => c.reposicion.saldo)), semPesos(t(c => c.semana.saldo + c.reposicion.saldo)), semPesos(d.reparto.mercado_cop), semPesos(d.reparto.pendiente_cop), semPesos(d.reparto.ganancia_cop)], 'tes-saldo-fila')
    + semFila(['Verificación', '', '', '', verifica(d.reparto.mercado_cop, rep.valor), verifica(d.reparto.pendiente_cop, d.nomina.pendiente), verifica(d.reparto.ganancia_cop, d.ganancia_restante)]));
  const porVentas = r.ventas - r.costo - r.gastos - r.nomina - r.mermas;
  const compara = semTabla(['Comparación', 'COP', '$'], linea('Ganancia diaria', porVentas) + linea('Ganancia al cierre', r.ganancia) + linea('Diferencia', r.ganancia - porVentas, 'tes-saldo-fila'));
  return `<div class="sem-dos"><div>${resultado}</div><div>${compara}
      <p class="text-muted sem-chico">Ganancia diaria = venta − costo − mermas − gastos − personal.${d.cerrada ? '' : rep.inventario === null || rep.inventario === undefined ? ` Si dejas vacía la reposición de la semana se usa ${semPesos(rep.sugerido)}: lo que queda en reposición más el costo de lo vendido.` : ` La reposición de la semana es el "Costo Reposición" del Inventario: ${semPesos(rep.inventario)}${rep.en_vivo ? ' en este momento' : ' al terminar la semana'}. Solo escríbela si quieres usar otro monto.`}</p>
      <label class="sem-chico" for="sem-notas">Notas</label>${d.cerrada ? `<p>${escHtml(d.notas) || '—'}</p>` : `<textarea id="sem-notas" data-sem="notas" class="bol-input sem-notas" rows="2" maxlength="1000" onchange="semNotas(this)">${escHtml(d.notas)}</textarea>`}</div></div>
    <div class="bol-flujo-head"><h4 class="bol-subtitulo">¿Dónde está el dinero y para qué es?</h4>${!d.cerrada && d.reparto.manual ? '<button type="button" class="action-btn sem-auto" onclick="semRepartoSolo()"><i data-lucide="wand-2"></i> Repartir solo</button>' : ''}</div>
    ${reparto}`;
}

window.semCerrar = async function () {
  await semGuardando;
  const d = semDatos;
  openGenericModal('Cerrar la semana', `
    <p>${semTitulo(d)}</p>
    ${semTabla(['', 'Pesos'], semFila(['Para mercado', semPesos(d.reparto.mercado_cop)]) + semFila(['Pagos pendientes', semPesos(d.reparto.pendiente_cop)]) + semFila(['Queda ganancia', semPesos(d.reparto.ganancia_cop)], 'tes-saldo-fila'))}
    <p class="text-muted" style="margin-top:10px;">La semana queda guardada y la siguiente arranca con lo que dejas para mercado. El cierre no mueve plata de las cuentas.</p>`, async () => {
    DOM.btnSubmitGeneric.disabled = true;
    try {
      semRecibir(await semPedir('POST', '/api/flujos/semana/cerrar', { semana: d.semana }));
      closeGenericModal(); showToast('Semana cerrada.', 'success');
    } catch (e) { showToast(e.message, 'danger'); DOM.btnSubmitGeneric.disabled = false; }
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="lock"></i> Cerrar semana';
  lucide.createIcons();
};
window.semReabrir = async function () {
  if (!confirm('¿Reabrir esta semana? La siguiente dejará de arrancar con su reparto hasta que la cierres otra vez.')) return;
  try { semRecibir(await semPedir('POST', '/api/flujos/semana/reabrir', { semana: semDatos.semana })); showToast('Semana reabierta.', 'success'); } catch (e) { showToast(e.message, 'danger'); }
};

window.semEmpleadoNuevo = function (e = {}) {
  document.getElementById('sem-emp').insertAdjacentHTML('beforeend', `<div class="sem-emp-fila" data-id="${escHtml(e.id || '')}">
    <input type="text" class="bol-input" data-k="nombre" placeholder="Nombre" aria-label="Nombre" maxlength="80" value="${escHtml(e.nombre || '')}">
    <input type="text" class="bol-input" data-k="area" placeholder="Área" aria-label="Área" maxlength="40" value="${escHtml(e.area || '')}">
    <input type="number" class="bol-input" data-k="salario" placeholder="Sueldo semanal" aria-label="Sueldo semanal en pesos" min="0" step="any" value="${e.salario ?? ''}">
    <label class="sem-chico"><input type="checkbox" data-k="activo" ${e.activo === false ? '' : 'checked'}> Activo</label></div>`);
};
window.semEmpleados = function () {
  openGenericModal('Empleados y sueldos', `<p class="text-muted sem-chico">Sueldo semanal en pesos. Si alguien ya no trabaja, quítale "Activo".</p><div id="sem-emp"></div>
    <button type="button" class="action-btn sem-auto" onclick="semEmpleadoNuevo()"><i data-lucide="plus"></i> Agregar empleado</button>`, async () => {
    const empleados = [...document.querySelectorAll('.sem-emp-fila')].map(f => ({
      id: f.dataset.id, nombre: f.querySelector('[data-k=nombre]').value.trim(), area: f.querySelector('[data-k=area]').value.trim(),
      salario: f.querySelector('[data-k=salario]').value, activo: f.querySelector('[data-k=activo]').checked
    })).filter(e => e.id || e.nombre);
    try {
      await semPedir('PUT', '/api/flujos/empleados', { empleados });
      closeGenericModal(); showToast('Empleados guardados.', 'success'); loadSemana(semDatos.semana);
    } catch (e) { showToast(e.message, 'danger'); }
  });
  (semDatos.empleados.length ? semDatos.empleados : [{}]).forEach(e => semEmpleadoNuevo(e));
  lucide.createIcons();
};
