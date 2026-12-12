// ==========================================
// Barra Fit 360 - POS Application Logic
// Sistema Integral: POS + Inventario + Crédito + Reportes
// ==========================================

// Helper: Fecha local Venezuela (UTC-4) como string YYYY-MM-DD
function localDateStr() {
  const now = new Date();
  const local = new Date(now.getTime() - 4 * 60 * 60 * 1000);
  return local.toISOString().slice(0, 10);
}

// ==========================================
// AUTH — Inyecta el token en cada petición /api
// y vuelve a la pantalla de turno si la sesión expiró.
// ==========================================
(function () {
  const _fetch = window.fetch;
  // Datos que el POS necesita para vender. Cada vez que llegan bien se guarda una copia en la
  // tablet; si no hay internet se usa esa copia, para poder seguir vendiendo (las ventas se
  // guardan como pendientes y se suben solas al volver la conexión).
  const CON_RESPALDO = /^\/api\/(productos(\/\d+\/receta)?|recetas-base|insumos|clientes|tasas|caja\/estado|ventas-espera)$/;
  window.fetch = async function (input, init) {
    const url = (typeof input === 'string') ? input : input.url;
    const opts = init || {};
    const headers = new Headers(opts.headers || {});
    try {
      const auth = JSON.parse(sessionStorage.getItem('bf360_auth') || 'null');
      if (auth && auth.token) headers.set('x-auth-token', auth.token);
    } catch (e) {}
    const ruta = typeof url === 'string' ? url.split('?')[0] : '';
    const metodo = String(opts.method || (typeof input !== 'string' && input.method) || 'GET').toUpperCase();
    const claveRespaldo = metodo === 'GET' && CON_RESPALDO.test(ruta) ? 'bf360_respaldo:' + ruta : null;
    let res;
    try {
      res = await _fetch.call(window, input, { ...opts, headers });
    } catch (err) {
      // Sin conexión: usar la última copia guardada, si existe
      if (claveRespaldo) {
        let guardado = null;
        try { guardado = localStorage.getItem(claveRespaldo); } catch (e) {}
        if (guardado !== null) {
          return new Response(guardado, { status: 200, headers: { 'Content-Type': 'application/json', 'X-Desde-Respaldo': '1' } });
        }
      }
      throw err;
    }
    if (claveRespaldo && res.ok) {
      res.clone().text().then(t => { try { localStorage.setItem(claveRespaldo, t); } catch (e) {} }).catch(() => {});
    }

    if (res.status === 401 && typeof url === 'string' && url.startsWith('/api/') && !url.includes('/api/auth/login')) {
      sessionStorage.removeItem('bf360_auth');
      if (typeof showTurnoScreen === 'function') {
        try { showTurnoScreen(); } catch (e) {}
      }
    }
    return res;
  };
})();

// Helpers de teléfono: siempre guardamos 58 + 10 dígitos
function waBuildPhone(v) {
  let d = String(v || '').replace(/[^0-9]/g, '');
  if (!d) return '';
  if (d.indexOf('58') === 0) return d;
  d = d.replace(/^0+/, '');
  return '58' + d;
}
function waLocalPhone(raw) {
  let d = String(raw || '').replace(/[^0-9]/g, '');
  if (d.indexOf('58') === 0) d = d.slice(2);
  return d.replace(/^0+/, '');
}

// 1. ESTADO DE LA APLICACIÓN
const STATE = {
  // Catálogo (Fallback en caso de que el backend esté offline)
  products: [],
  categories: [
    { id: 'todos', nombre: 'Todos', icon: 'layout-grid' },
    { id: 'Batidos', nombre: 'Batidos', icon: 'cup-soda' },
    { id: 'Nevera', nombre: 'Nevera', icon: 'refrigerator' },
    { id: 'Extras', nombre: 'Extras', icon: 'plus-circle' },
    { id: 'Meriendas', nombre: 'Meriendas', icon: 'cookie' }
  ],
  cart: [],
  currentCategory: 'todos',
  searchQuery: '',
  // Tasa del día: la fija el administrador y se lee del servidor (ver cargarTasas).
  // Vacía = no hay tasa de hoy → solo se puede cobrar en pesos.
  tasas: { USD: '', VES: '' },
  // Tasa de referencia para convertir en el cierre de caja: la de hoy o, si no hay, la última fijada.
  tasasRef: { USD: '', VES: '' },
  apiOnline: false,
  currentView: 'pos',
  insumos: [],
  clientes: [],
  recetasBase: [],
  selectedClientId: null
};

// 2. ELEMENTOS DEL DOM
const DOM = {
  // Sidebar
  sidebar: document.getElementById('sidebar'),
  sidebarToggle: document.getElementById('sidebar-toggle'),
  navItems: document.querySelectorAll('.nav-item'),
  sidebarApiStatus: document.getElementById('sidebar-api-status'),
  sidebarTime: document.getElementById('sidebar-time'),
  viewTitle: document.getElementById('view-title'),

  // Catálogo POS
  categoriesContainer: document.getElementById('categories-container'),
  productsGrid: document.getElementById('products-grid'),
  searchInput: document.getElementById('search-input'),
  cartItemsContainer: document.getElementById('cart-items-container'),
  emptyCartView: document.getElementById('empty-cart-view'),
  cartCount: document.getElementById('cart-count'),
  summarySubtotal: document.getElementById('summary-subtotal'),
  summaryTotalCop: document.getElementById('summary-total-cop'),
  summaryTotalUsd: document.getElementById('summary-total-usd'),
  summaryTotalVes: document.getElementById('summary-total-ves'),
  btnMixto: document.getElementById('btn-mixto'),
  btnCreditoDirecto: document.getElementById('btn-credito-directo'),
  btnCortesiaDirecto: document.getElementById('btn-cortesia-directo'),
  btnCortesiaGym: document.getElementById('btn-cortesia-gym'),
  
  // Modal de Pago
  paymentModal: document.getElementById('payment-modal'),
  btnClosePayment: document.getElementById('btn-close-payment'),
  btnConfirmPayment: document.getElementById('btn-confirm-payment'),
  modalTotalSale: document.getElementById('modal-total-sale'),
  modalTotalPaid: document.getElementById('modal-total-paid'),
  paymentStatusBox: document.getElementById('payment-status-box'),
  statusBoxIcon: document.getElementById('status-box-icon'),
  statusBoxTitle: document.getElementById('status-box-title'),
  statusBoxDesc: document.getElementById('status-box-desc'),
  statusBoxValue: document.getElementById('status-box-value'),
  rateUsd: document.getElementById('rate-usd'),
  rateVes: document.getElementById('rate-ves'),
  saleNotes: document.getElementById('sale-notes'),
  payInputs: document.querySelectorAll('.payment-input'),
  refInputs: document.querySelectorAll('.ref-input'),
  
  // Modal Crédito
  creditModal: document.getElementById('credit-modal'),
  btnOpenCreditModal: document.getElementById('btn-open-credit-modal'),
  btnCloseCreditModal: document.getElementById('btn-close-credit-modal'),
  btnCancelCredit: document.getElementById('btn-cancel-credit'),
  btnConfirmCredit: document.getElementById('btn-confirm-credit'),
  creditSummaryText: document.getElementById('credit-summary-text'),
  
  // Modal Recibo
  receiptModal: document.getElementById('receipt-modal'),
  receiptId: document.getElementById('receipt-id'),
  receiptDate: document.getElementById('receipt-date'),
  receiptItemsList: document.getElementById('receipt-items-list'),
  receiptTotal: document.getElementById('receipt-total'),
  receiptPaid: document.getElementById('receipt-paid'),
  receiptChange: document.getElementById('receipt-change'),
  receiptChangeRow: document.getElementById('receipt-change-row'),
  receiptPaymentsList: document.getElementById('receipt-payments-list'),
  receiptAlertsContainer: document.getElementById('receipt-alerts-container'),
  btnNewSale: document.getElementById('btn-new-sale'),
  
  // Modal Genérico
  genericModal: document.getElementById('generic-modal'),
  genericModalTitle: document.getElementById('generic-modal-title'),
  genericModalBody: document.getElementById('generic-modal-body'),
  btnCloseGeneric: document.getElementById('btn-close-generic'),
  btnCancelGeneric: document.getElementById('btn-cancel-generic'),
  btnSubmitGeneric: document.getElementById('btn-submit-generic'),
  
  // Estado Servidor
  apiStatusBadge: document.getElementById('api-status-badge'),
  liveTime: document.getElementById('live-time')
};

// 3. INICIALIZACIÓN
document.addEventListener('DOMContentLoaded', () => {
  renderCategories();
  renderProducts();
  
  if (DOM.rateUsd) DOM.rateUsd.value = '';
  if (DOM.rateVes) DOM.rateVes.value = '';

checkApiHealth();
  updateTime();
  setInterval(updateTime, 1000);
  setInterval(checkApiHealth, 15000);

  // ⭐ Inicializar sistema de turnos
  initTurnoSystem();

  // ⭐ Aviso automático de cierre según el horario del turno
  verificarHorarioCierre();
  setInterval(verificarHorarioCierre, 30000);

  // Búsqueda en catálogo POS
  DOM.searchInput.addEventListener('input', (e) => {
    STATE.searchQuery = e.target.value;
    renderProducts();
  });

  // ⭐ Mobile Sidebar Toggle Logic
  if (DOM.sidebarToggle) {
    DOM.sidebarToggle.addEventListener('click', () => {
      DOM.sidebar.classList.toggle('open');
      const overlay = document.getElementById('sidebar-overlay');
      if (overlay) overlay.classList.toggle('open');
    });
  }

  const overlay = document.getElementById('sidebar-overlay');
  if (overlay) {
    overlay.addEventListener('click', () => {
      DOM.sidebar.classList.remove('open');
      overlay.classList.remove('open');
    });
  }

  // Cerrar sidebar al hacer clic en un item de navegación en móvil
  DOM.navItems.forEach(item => {
    item.addEventListener('click', () => {
      if (window.innerWidth <= 1024) {
        DOM.sidebar.classList.remove('open');
        if (overlay) overlay.classList.remove('open');
      }
    });
  });

  if(DOM.btnMixto) {
    DOM.btnMixto.addEventListener('click', () => {
      STATE.directCredit = false;
      openPaymentModal();
    });
  }
  
  if(DOM.btnCreditoDirecto) {
    DOM.btnCreditoDirecto.addEventListener('click', () => {
      STATE.directCredit = true;
      DOM.payInputs.forEach(i => { if(i.id !== 'pay-credito') i.value = '' });
      document.getElementById('pay-credito').value = calculateCartTotal();
      DOM.creditModal.classList.add('open');
      populateCreditClientSelector();
    });
  }

  if(DOM.btnCortesiaDirecto) {
    DOM.btnCortesiaDirecto.addEventListener('click', () => {
      if (confirm('¿Estás seguro de registrar esta venta como CORTESÍA? (Ingreso de $0)')) {
        STATE.isCortesia = true;
        DOM.payInputs.forEach(input => input.value = '');
        submitPayment();
        STATE.isCortesia = false; // Reset after submit
      }
    });
  }

  if(DOM.btnCortesiaGym) {
    DOM.btnCortesiaGym.addEventListener('click', submitCortesiaGym);
  }

  // Modales secundarios;
  DOM.btnClosePayment.addEventListener('click', closePaymentModal);
  DOM.btnConfirmPayment.addEventListener('click', submitPayment);
  DOM.btnNewSale.addEventListener('click', resetSale);

  // Crédito Modal
  if (DOM.btnOpenCreditModal) {
    DOM.btnOpenCreditModal.addEventListener('click', () => {
      DOM.creditModal.classList.add('open');
      populateCreditClientSelector();
    });
  }
  
  function populateCreditClientSelector(filter) {
    const sel = document.getElementById('credit-client-selector');
    if (!sel) return;
    const f = (filter || '').trim().toLowerCase();
    let html = '<option value="">-- Seleccione un cliente --</option>';
    STATE.clientes.forEach(c => {
      const nombre = (c.nombre || '').toLowerCase();
      const ident = (c.identificacion || '').toLowerCase();
      if (f && nombre.indexOf(f) === -1 && ident.indexOf(f) === -1) return;
      const saldo = parseFloat(c.saldo_deudor) || 0;
      const saldoTxt = saldo > 0 ? ' (Deuda: $' + saldo.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 }) + ')' : '';
      html += '<option value="' + c.id + '">' + c.nombre + ' — ' + c.identificacion + saldoTxt + '</option>';
    });
    html += '<option value="__new__">\u27A5 Crear Nuevo Cliente</option>';
    sel.innerHTML = html;
    sel.value = '';
    const newFields = document.getElementById('new-client-fields');
    const infoBox = document.getElementById('credit-client-info');
    if (newFields) newFields.style.display = 'none';
    if (infoBox) infoBox.style.display = 'none';
    document.getElementById('new-client-name').value = '';
    document.getElementById('new-client-id').value = '';
    document.getElementById('new-client-phone').value = '';
  }

  // Búsqueda de clientes por nombre o cédula
  document.getElementById('credit-client-search')?.addEventListener('input', function(e) {
    populateCreditClientSelector(e.target.value);
  });
  document.getElementById('btn-credit-search')?.addEventListener('click', function() {
    const q = document.getElementById('credit-client-search')?.value || '';
    populateCreditClientSelector(q);
  });

  document.getElementById('credit-client-selector')?.addEventListener('change', function(e) {
    const val = e.target.value;
    const newFields = document.getElementById('new-client-fields');
    const infoBox = document.getElementById('credit-client-info');
    const infoText = document.getElementById('credit-client-info-text');
    
    if (val === '__new__') {
      newFields.style.display = 'flex';
      infoBox.style.display = 'none';
    } else if (val) {
      newFields.style.display = 'none';
      const cliente = STATE.clientes.find(c => c.id == val);
      if (cliente) {
        const saldo = parseFloat(cliente.saldo_deudor) || 0;
        const limite = parseFloat(cliente.limite_credito) || 0;
        infoBox.style.display = 'flex';
        const av = document.getElementById('credit-info-avatar');
        if (av) av.textContent = getInitials(cliente.nombre);
        const nom = document.getElementById('credit-info-nombre');
        if (nom) nom.textContent = cliente.nombre;
        const det = document.getElementById('credit-info-detalle');
        if (det) det.textContent = 'Saldo: $' + saldo.toLocaleString('es-VE', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + '  •  Límite: $' + limite.toLocaleString('es-VE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
        const bar = document.getElementById('credit-info-bar');
        if (bar) {
          const pct2 = limite > 0 ? Math.min(100, (saldo / limite) * 100) : 0;
          bar.style.width = pct2 + '%';
          bar.className = 'credit-bar-fill' + (pct2 >= 100 ? ' danger' : (pct2 >= 70 ? ' warn' : ''));
        }
      }
    } else {
      newFields.style.display = 'none';
      infoBox.style.display = 'none';
    }
  });

  const closeCreditSubModal = () => {
    DOM.creditModal.classList.remove('open');
  };


  if (DOM.btnCloseCreditModal) DOM.btnCloseCreditModal.addEventListener('click', closeCreditSubModal);
  
  if (DOM.btnCancelCredit) {
    DOM.btnCancelCredit.addEventListener('click', () => {
      document.getElementById('pay-credito').value = '';
      document.getElementById('new-client-name').value = '';
      document.getElementById('new-client-id').value = '';
      document.getElementById('new-client-phone').value = '';
      const sel = document.getElementById('credit-client-selector');
      if (sel) sel.value = '';
      document.getElementById('new-client-fields').style.display = 'none';
      document.getElementById('credit-client-info').style.display = 'none';
      DOM.creditSummaryText.textContent = 'No se ha registrado crédito.';
      DOM.creditSummaryText.style.color = 'var(--color-muted)';
      recalculatePayments();
      closeCreditSubModal();
    });
  }

  if (DOM.btnConfirmCredit) {
    DOM.btnConfirmCredit.addEventListener('click', () => {
      const amt = parseFloat(document.getElementById('pay-credito').value) || 0;
      
      if (STATE.directCredit) {
        closeCreditSubModal();
        submitPayment();
        return;
      }

      if (amt > 0) {
        DOM.creditSummaryText.textContent = `$${amt.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP configurados.`;
        DOM.creditSummaryText.style.color = 'var(--success)';
      } else {
        DOM.creditSummaryText.textContent = 'No se ha registrado crédito.';
        DOM.creditSummaryText.style.color = 'var(--color-muted)';
      }
      recalculatePayments();
      closeCreditSubModal();
    });
  }

  // Tasas de cambio: solo lectura; el administrador las fija con el botón "Fijar tasa del día"
  const btnFijarTasa = document.getElementById('btn-fijar-tasa');
  if (btnFijarTasa) btnFijarTasa.addEventListener('click', mostrarModalFijarTasa);
  // Otro equipo (el admin) puede cambiar la tasa durante el día: refrescar cada 2 minutos
  setInterval(() => { if (STATE.apiOnline) cargarTasas(); }, 2 * 60 * 1000);

  // Pago Rápido (One-click checkout)
  document.querySelectorAll('.quick-pay-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      quickPay(e.target.dataset.method, e.target.dataset.currency);
    });
  });

  // Inputs de pago
  DOM.payInputs.forEach(input => {
    input.addEventListener('input', recalculatePayments);
  });

  // Navegación SPA
  DOM.navItems.forEach(btn => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.view;
      switchView(view);
    });
  });

  // Switch de Cortesía
  const chkCortesia = document.getElementById('chk-cortesia');
  if (chkCortesia) {
    chkCortesia.addEventListener('change', (e) => {
      const isCortesia = e.target.checked;
      const inputsPanel = document.getElementById('modal-payment-inputs');
      if (isCortesia) {
        inputsPanel.style.display = 'none';
        DOM.modalTotalPaid.textContent = '$0 COP (Cortesía)';
        DOM.btnConfirmPayment.disabled = false;
        DOM.paymentStatusBox.className = 'payment-status-box status-sufficient';
        DOM.statusBoxIcon.setAttribute('data-lucide', 'check-circle-2');
        DOM.statusBoxTitle.textContent = 'Cortesía Activa';
        DOM.statusBoxDesc.textContent = 'El cliente no paga nada.';
        DOM.statusBoxValue.textContent = 'Costo registrado en Base de Datos';
      } else {
        inputsPanel.style.display = 'block';
        recalculatePayments();
      }
      lucide.createIcons();
    });
  }

  // Caja tabs
  document.querySelectorAll('[data-caja-tab]').forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.cajaTab;
      document.querySelectorAll('[data-caja-tab]').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      document.querySelectorAll('.caja-panel').forEach(p => p.style.display = 'none');
      document.getElementById(`caja-${target}`).style.display = 'block';
    });
  });

  document.getElementById('btn-add-gasto')?.addEventListener('click', showAddGastoModal);

  // Modal genérico
  DOM.btnCloseGeneric.addEventListener('click', closeGenericModal);
  DOM.btnCancelGeneric.addEventListener('click', closeGenericModal);

  // Inventario tabs
  document.querySelectorAll('[data-inv-tab]').forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.invTab;
      document.querySelectorAll('[data-inv-tab]').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      document.querySelectorAll('.inv-panel').forEach(p => p.classList.remove('active'));
      document.getElementById(`inv-${target}`).classList.add('active');
      
      if (target === 'orden') {
        window.loadOrdenCompra();
      }
      if (target === 'recetas-base') {
        window.loadRecetasBasePanel();
      }
    });
  });

  // Reportes tabs
  document.querySelectorAll('[data-report-tab]').forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.reportTab;
      document.querySelectorAll('[data-report-tab]').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      document.querySelectorAll('.report-panel').forEach(p => p.classList.remove('active'));
      document.getElementById(`report-${target}`).classList.add('active');
      if (target === 'errores') loadErroresCierre();
      if (target === 'sabores') loadSabores();
      if (target === 'mensual' && STATE.apiOnline && !document.getElementById('men-ini-fecha')?.value) {
        prepararLimitesMes(document.getElementById('mensual-mes')?.value);
      }
    });
  });

  // Crédito tabs (Clientes / WhatsApp)
  document.querySelectorAll('[data-cred-tab]').forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.credTab;
      document.querySelectorAll('[data-cred-tab]').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      document.querySelectorAll('.cred-panel').forEach(p => p.classList.remove('active'));
      document.getElementById(`cred-${target}`).classList.add('active');
      if (target === 'antiguedad') loadAntiguedad();
      if (target === 'perdidas') loadPerdidas();
      if (target === 'whatsapp') {
        if (typeof refreshWhatsAppEstado === 'function') refreshWhatsAppEstado();
        if (typeof loadReporteSemanal === 'function') loadReporteSemanal();
      }
    });
  });

  // Botones de módulos
  document.getElementById('btn-add-insumo')?.addEventListener('click', showAddInsumoModal);

  // Búsqueda en tabla de Insumos
  const searchInsumosInput = document.getElementById('search-insumos-input');
  if (searchInsumosInput) {
    searchInsumosInput.addEventListener('input', (e) => {
      const query = e.target.value.toLowerCase();
      const filtered = (STATE._allInsumos || STATE.insumos).filter(ins =>
        ins.nombre.toLowerCase().includes(query)
      );
      renderInsumosTable(filtered);
    });
  }

  // Selector de ordenamiento de Insumos
  const sortInsumosSelect = document.getElementById('sort-insumos-select');
  if (sortInsumosSelect) {
    sortInsumosSelect.addEventListener('change', () => {
      const source = (STATE._allInsumos || STATE.insumos);
      const searchVal = document.getElementById('search-insumos-input')?.value?.toLowerCase() || '';
      const filtered = searchVal ? source.filter(ins => ins.nombre.toLowerCase().includes(searchVal)) : source;
      renderInsumosTable(filtered);
    });
  }
  document.getElementById('btn-exportar-insumos')?.addEventListener('click', exportarInsumosExcel);
  document.getElementById('btn-add-merma')?.addEventListener('click', showAddMermaModal);
  document.getElementById('btn-add-producto')?.addEventListener('click', showAddProductoModal);
  document.getElementById('btn-add-receta-base')?.addEventListener('click', () => showRecetaBaseModal());
  document.getElementById('btn-add-cliente')?.addEventListener('click', showAddClienteModal);
  document.getElementById('btn-close-detail')?.addEventListener('click', () => {
    document.getElementById('client-detail-panel').style.display = 'none';
  });

  // Reportes
  document.getElementById('report-date').value = localDateStr();
  document.getElementById('btn-load-cierre')?.addEventListener('click', loadCierreDiario);
  document.getElementById('btn-load-semanal')?.addEventListener('click', loadCierreSemanal);
  document.getElementById('btn-load-mensual')?.addEventListener('click', loadCierreMensual);
  // Cierre mensual: al cambiar de mes se ponen el día 1 y el último día; cada lado (empieza /
  // termina) tiene día, turno y cajero por separado
  document.getElementById('mensual-mes')?.addEventListener('change', (e) => { if (STATE.apiOnline) prepararLimitesMes(e.target.value); });
  ['ini', 'fin'].forEach(lado => {
    document.getElementById(`men-${lado}-fecha`)?.addEventListener('change', () => { if (STATE.apiOnline) cargarLimiteMes(lado, false); });
    document.getElementById(`men-${lado}-turno`)?.addEventListener('change', () => { pintarCajerosLimite(lado); pintarLimiteMes(lado); });
    document.getElementById(`men-${lado}-cajero`)?.addEventListener('change', () => pintarLimiteMes(lado));
  });
  document.getElementById('btn-load-historial')?.addEventListener('click', loadHistorial);
  document.getElementById('hist-buscar')?.addEventListener('input', () => pintarHistorial());
  document.getElementById('hist-metodo')?.addEventListener('change', () => pintarHistorial());
  document.getElementById('hist-anuladas')?.addEventListener('change', loadHistorial);

  // Cierres (admin)
  document.getElementById('btn-load-cierres')?.addEventListener('click', loadCierresAdmin);
  document.getElementById('btn-export-cierres')?.addEventListener('click', exportarCierresCSV);

  // Establecer fechas predeterminadas
  const today = localDateStr();
  document.getElementById('hist-desde').value = today;
  document.getElementById('hist-hasta').value = today;
  
  const semDesde = new Date();
  semDesde.setDate(semDesde.getDate() - 6);
  const tzOffset = -4; // UTC-4 Venezuela
  const semDesdeLocal = new Date(semDesde.getTime() + tzOffset * 60 * 60 * 1000).toISOString().slice(0, 10);
  
  if (document.getElementById('sem-fecha-desde')) document.getElementById('sem-fecha-desde').value = semDesdeLocal;
  if (document.getElementById('sem-fecha-hasta')) document.getElementById('sem-fecha-hasta').value = today;

  // Llenar meses para el reporte mensual
  const mensualSelect = document.getElementById('mensual-mes');
  if (mensualSelect) {
    const d = new Date(new Date().getTime() + tzOffset * 60 * 60 * 1000);
    const mNames = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    for (let i = 0; i < 12; i++) {
      const year = d.getFullYear();
      const month = d.getMonth();
      const value = `${year}-${String(month + 1).padStart(2, '0')}`;
      const text = `${mNames[month]} ${year}`;
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = text;
      mensualSelect.appendChild(opt);
      d.setMonth(d.getMonth() - 1);
    }
    // Cierre de inventario semanal: las últimas semanas (lunes a domingo)
    const invMes = document.getElementById('inv-mes');
    if (invMes) invMes.innerHTML = opcionesSemanasInventario(12, lunesDe(localDateStr()));
  }

  // Cierres (admin): pestañas Cierres de caja | Conteos de nevera | Inventario semanal
  document.querySelectorAll('[data-cierres-tab]').forEach(tab => {
    tab.addEventListener('click', () => {
      const destino = tab.dataset.cierresTab;
      document.querySelectorAll('[data-cierres-tab]').forEach(t => t.classList.toggle('active', t === tab));
      document.querySelectorAll('.cierres-panel').forEach(p => { p.style.display = p.id === `cierres-panel-${destino}` ? '' : 'none'; });
      if (destino === 'nevera') loadConteosNevera();
      if (destino === 'inventario') loadInventarioMensual();
    });
  });
  document.getElementById('btn-load-nevera')?.addEventListener('click', loadConteosNevera);
  document.getElementById('nevera-solo-diferencias')?.addEventListener('change', () => pintarConteosNevera());
  document.getElementById('btn-load-inv-mes')?.addEventListener('click', loadInventarioMensual);
  document.getElementById('inv-mes')?.addEventListener('change', loadInventarioMensual);
});

// ============================================
// NAVEGACIÓN SPA
// ============================================
function switchView(viewName) {
  // Al salir de "Inventario Semanal" se bloquea: la próxima vez se pide otra vez la clave
  if (STATE.currentView === 'inventario-mes' && viewName !== 'inventario-mes') bloquearInventarioCajero();
  STATE.currentView = viewName;

  // Actualizar nav items
  DOM.navItems.forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  // Mostrar panel correspondiente
  document.querySelectorAll('.view-panel').forEach(panel => {
    panel.classList.remove('active');
  });
  document.getElementById(`view-${viewName}`).classList.add('active');

  // Actualizar título
  const titles = {
    pos: 'Punto de Venta',
    inventario: 'Inventario & Productos',
    credito: 'Cuentas por Cobrar',
    reportes: 'Reportes & Cierres',
    caja: 'Caja y Gastos',
    tesoreria: 'Tesorería',
    flujos: 'Flujo de la Semana',
    cierres: 'Historial de Cierres Diarios',
    usuarios: 'Usuarios y Permisos',
    'inventario-mes': 'Inventario Semanal'
  };
  DOM.viewTitle.textContent = titles[viewName] || viewName;

  // Cargar datos del módulo
  if (viewName === 'inventario') loadInventarioData();
  if (viewName === 'credito') loadClientesData();
  if (viewName === 'reportes') loadCierreDiario();
  if (viewName === 'caja') loadCajaData();
  if (viewName === 'tesoreria') loadTesoreriaData();
  if (viewName === 'flujos') loadBolsillos();
  if (viewName === 'usuarios') { loadUsuariosData(); cargarEstadoRespaldo(); }
  if (viewName === 'cierres') loadCierresAdmin();
  if (viewName === 'inventario-mes') abrirInventarioCajero();

  // Cerrar sidebar en móvil
  DOM.sidebar.classList.remove('open');

  lucide.createIcons();
}

// ============================================
// 4. FUNCIONES DE RENDERIZADO POS
// ============================================

// ==========================================
// TASA DEL DÍA (la fija solo el administrador; se guarda en el servidor)
// ==========================================
function esUsuarioAdmin() {
  try {
    const auth = JSON.parse(sessionStorage.getItem('bf360_auth') || 'null');
    const p = auth && auth.permisos;
    return Array.isArray(p) && (p.includes('all') || p.includes('admin'));
  } catch (e) { return false; }
}

function hayTasaHoy() {
  return parseFloat(STATE.tasas.USD) > 0 && parseFloat(STATE.tasas.VES) > 0;
}

async function cargarTasas() {
  try {
    const res = await fetch('/api/tasas');
    if (!res.ok) return;
    const t = await res.json();
    STATE.tasaInfo = t;
    STATE.tasas = t.hoy ? { USD: t.hoy.USD, VES: t.hoy.VES } : { USD: '', VES: '' };
    const ref = t.hoy || t.ultima;
    STATE.tasasRef = ref ? { USD: ref.USD, VES: ref.VES } : { USD: '', VES: '' };
  } catch (e) {
    return;
  }
  pintarEstadoTasa();
}

function pintarEstadoTasa() {
  if (DOM.rateUsd) DOM.rateUsd.value = STATE.tasas.USD;
  if (DOM.rateVes) DOM.rateVes.value = STATE.tasas.VES;

  const estado = document.getElementById('tasa-estado');
  const t = STATE.tasaInfo;
  if (estado && t) {
    if (t.hoy) {
      const hora = (t.hoy.fijada_en || '').slice(11, 16);
      estado.textContent = `✅ Tasa de hoy${t.hoy.fijada_por ? ` · fijada por ${t.hoy.fijada_por}` : ''}${hora ? ` a las ${hora}` : ''}`;
      estado.style.color = 'var(--color-muted)';
    } else {
      estado.textContent = '⚠️ Sin tasa de hoy: solo se puede cobrar en pesos (COP). El administrador debe fijarla.';
      estado.style.color = 'var(--danger)';
    }
  }
  const btn = document.getElementById('btn-fijar-tasa');
  if (btn) btn.style.display = esUsuarioAdmin() ? 'inline-flex' : 'none';

  // Sin tasa de hoy: deshabilitar cobros en USD/VES (pago rápido y modal de pago)
  const sinTasa = !hayTasaHoy();
  ['pay-usd-cash', 'pay-ves-movil', 'pay-binance'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      if (el.dataset.placeholderOriginal === undefined) el.dataset.placeholderOriginal = el.placeholder || '';
      el.disabled = sinTasa;
      if (sinTasa) el.value = '';
      el.placeholder = sinTasa ? 'Sin tasa del día' : el.dataset.placeholderOriginal;
    }
  });
  if (STATE.products.length) renderCart();
}

function mostrarModalFijarTasa() {
  const ref = STATE.tasaInfo && (STATE.tasaInfo.hoy || STATE.tasaInfo.ultima);
  openGenericModal('Fijar tasa del día', `
    <p class="text-muted" style="margin-bottom: 12px;">Esta tasa se aplicará a todas las ventas y abonos en USD y Bs de hoy, en todos los equipos. Queda registrado quién la fijó.</p>
    <div class="form-group"><label>Tasa USD (COP por 1 USD)</label><input type="number" step="any" min="0" id="inp-tasa-usd" value="${ref ? ref.USD : ''}"></div>
    <div class="form-group"><label>Tasa VES (COP por 1 Bs)</label><input type="number" step="any" min="0" id="inp-tasa-ves" value="${ref ? ref.VES : ''}"></div>
  `, async () => {
    const USD = parseFloat(document.getElementById('inp-tasa-usd').value);
    const VES = parseFloat(document.getElementById('inp-tasa-ves').value);
    if (!(USD > 0) || !(VES > 0)) {
      showToast('Ingresa tasas USD y VES mayores a 0.', 'warning');
      return;
    }
    try {
      const res = await fetch('/api/tasas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ USD, VES }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'No se pudo guardar la tasa');
      closeGenericModal();
      await cargarTasas();
      recalculatePayments();
      showToast(`Tasa del día fijada: USD ${USD} · VES ${VES}`, 'success');
    } catch (e) {
      showToast('Error: ' + e.message, 'danger');
    }
  });
}

async function loadInitialData() {
  await cargarTasas();
  try {
    const [prodRes, rbRes, insRes, cliRes] = await Promise.all([
      fetch('/api/productos').then(r => r.ok ? r.json() : Promise.reject()),
      fetch('/api/recetas-base').then(r => r.ok ? r.json() : Promise.resolve([])),
      fetch('/api/insumos').then(r => r.ok ? r.json() : Promise.resolve([])),
      fetch('/api/clientes').then(r => r.ok ? r.json() : Promise.resolve([]))
    ]);
    STATE.products = (prodRes.productos || []).map(p => ({
      id: p.id,
      nombre: p.nombre,
      precio_venta: parseFloat(p.precio_venta),
      costo_produccion: parseFloat(p.costo_produccion),
      categoria: p.categoria || 'General',
      stock: p.stock_disponible || 0,
      stock_disponible: p.stock_disponible || 0,
      es_batido: p.es_batido ? 1 : 0,
      es_combinado: p.es_combinado ? true : false,
      usa_leche: !!p.usa_leche,
        recargo_combinado: Number(p.recargo_combinado) || 0,
        recargo_doble: Number(p.recargo_doble) || 0,
      receta_base_id: p.receta_base_id || null
    }));
    STATE.recetasBase = rbRes;
    STATE.insumos = insRes;
    cargarLeches();
    STATE.clientes = cliRes || [];
    STATE._productsLoaded = true;
    aplicarCategorias(prodRes);
    renderCategories();
    renderProducts();
  } catch(e) {
    console.warn('No se pudieron cargar los datos iniciales:', e);
  }
  cargarFacturasEspera();
}

function renderCategories() {
  DOM.categoriesContainer.innerHTML = '';
  STATE.categories.forEach(cat => {
    const btn = document.createElement('button');
    btn.className = `category-tab ${STATE.currentCategory === cat.id ? 'active' : ''}`;
    btn.innerHTML = `<i data-lucide="${cat.icon}"></i> ${cat.nombre}`;
    btn.addEventListener('click', () => {
      STATE.currentCategory = cat.id;
      renderCategories();
      renderProducts();
    });
    DOM.categoriesContainer.appendChild(btn);
  });
  lucide.createIcons();
}

function renderProducts() {
  DOM.productsGrid.innerHTML = '';

  const filtered = STATE.products.filter(p => {
    const matchCategory = STATE.currentCategory === 'todos' || p.categoria === STATE.currentCategory;
    const matchSearch = p.nombre.toLowerCase().includes(STATE.searchQuery.toLowerCase());
    return matchCategory && matchSearch;
  });

  if (filtered.length === 0) {
    DOM.productsGrid.innerHTML = `
      <div style="grid-column: 1/-1; text-align: center; padding: 40px; color: var(--color-muted);">
        No se encontraron productos en esta categoría.
      </div>
    `;
    return;
  }

  filtered.forEach(p => {
    const stock = p.stock !== undefined ? p.stock : (p.stock_disponible || 0);
    const card = document.createElement('div');
    const isDisabled = false; // se vende aunque no haya: el inventario queda en negativo y se ajusta después
    card.className = `product-card ${isDisabled ? 'card-disabled' : ''}`;
    
    let stockClass = 'stock-good';
    let stockText = `${stock} disp`;
    if (p.es_batido) {
      stockClass = 'stock-good';
      stockText = 'Preparable';
    } else if (stock <= 0) {
      stockClass = 'stock-out';
      stockText = 'Agotado';
    } else if (stock <= 10) {
      stockClass = 'stock-low';
      stockText = 'Bajo Stock';
    }

    card.innerHTML = `
      <div class="card-header">
        <span class="category-tag">${p.categoria}</span>
        <span class="stock-pill ${stockClass}">${stockText}</span>
      </div>
      <div>
        <h3>${p.nombre}</h3>
      </div>
      <div class="card-footer">
        <div class="price-box">
          <span class="price-label">Precio</span>
          <span class="price-val">$${Number(p.precio_venta).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span>
          <span class="production-cost">Costo: $${Number(p.costo_produccion).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span>
        </div>
        <button class="add-btn" ${isDisabled ? 'disabled' : ''}>
          <i data-lucide="plus"></i>
        </button>
      </div>
    `;

    if (!isDisabled) {
      card.addEventListener('click', () => addToCart(p.id));
    }

    DOM.productsGrid.appendChild(card);
  });
  lucide.createIcons();
}

function renderCart() {
  pintarContadorEspera();
  DOM.cartItemsContainer.innerHTML = '';
  
  if (STATE.cart.length === 0) {
    DOM.emptyCartView.style.display = 'flex';
    DOM.cartItemsContainer.appendChild(DOM.emptyCartView);
    DOM.cartCount.textContent = '0 items';
    DOM.summarySubtotal.textContent = '$0 COP';
    if(DOM.summaryTotalCop) DOM.summaryTotalCop.textContent = '$0 COP';
    if(DOM.summaryTotalUsd) DOM.summaryTotalUsd.textContent = '$0.00';
    if(DOM.summaryTotalVes) DOM.summaryTotalVes.textContent = 'Bs 0.00';
    if(DOM.btnMixto) DOM.btnMixto.disabled = true;
    if(DOM.btnCreditoDirecto) DOM.btnCreditoDirecto.disabled = true;
    if(DOM.btnCortesiaDirecto) DOM.btnCortesiaDirecto.disabled = true;
    if(DOM.btnCortesiaGym) DOM.btnCortesiaGym.disabled = true;
    document.querySelectorAll('.quick-pay-btn').forEach(b => b.disabled = true);
    return;
  }

  DOM.emptyCartView.style.display = 'none';
  let totalItems = 0;
  let totalCop = 0;

  STATE.cart.forEach((item, index) => {
    const prod = STATE.products.find(p => p.id === item.producto_id);
    if (!prod) return;

    totalItems += item.cantidad;
    let extrasSubtotal = 0;
    let extrasHtml = '';
    if (item.extras && item.extras.length > 0) {
      item.extras.forEach((ext, idx) => {
        const extraCosto = parseFloat(ext.precio_adicional) || 0;
        extrasSubtotal += extraCosto * ext.cantidad;
        extrasHtml += `<div class="cart-extra-item" style="font-size:0.8rem; color:var(--text-color); margin-left:10px;">
          + ${ext.nombre} (x${ext.cantidad}) $${extraCosto.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}
          <button style="background:none; border:none; color:var(--danger); cursor:pointer; margin-left:5px;" onclick="event.stopPropagation(); removeExtra(${index}, ${idx})"><i data-lucide="x" style="width:12px;height:12px;"></i></button>
        </div>`;
      });
    }

    const subtotal = (precioLinea(item, prod) * item.cantidad) + extrasSubtotal;
    totalCop += subtotal;

    const div = document.createElement('div');
    div.className = 'cart-item';
    div.style.flexDirection = 'column';
    div.style.alignItems = 'stretch';
    div.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
        <div class="item-details">
          <h4>${prod.nombre}${item.opciones_txt ? `<br><small class="cart-opciones">${escHtml(item.opciones_txt)}</small>` : ''}${item.notas ? `<br><small style="color:var(--color-muted);font-weight:normal;font-size:0.85rem;">${item.notas}</small>` : ''}</h4>
          <span class="price">$${precioLinea(item, prod).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} x ${item.cantidad}</span>
        </div>
        <div class="quantity-controls">
          <button class="qty-btn" onclick="event.stopPropagation(); changeQty(${index}, -1)"><i data-lucide="minus"></i></button>
          <span class="qty-val">${item.cantidad}</span>
          <button class="qty-btn" onclick="event.stopPropagation(); changeQty(${index}, 1)"><i data-lucide="plus"></i></button>
        </div>
        <div class="item-total">$${subtotal.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</div>
        <button class="remove-item-btn" onclick="event.stopPropagation(); removeFromCart(${index})"><i data-lucide="trash-2"></i></button>
      </div>
      ${extrasHtml}
      ${item.costo_produccion_calculado !== undefined && esAdminTes() ? `<div style="font-size:0.75rem; color:var(--cyan-neon); margin-left:10px; margin-top:4px; padding: 4px 8px; background: rgba(0,210,255,0.08); border-radius: 4px; display:inline-block;">💰 Costo: $${item.costo_produccion_calculado.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}</div>` : ''}
    `;

    DOM.cartItemsContainer.appendChild(div);
  });

  const conTasa = hayTasaHoy();
  const totalUsd = conTasa ? totalCop / STATE.tasas.USD : 0;
  const totalVes = conTasa ? totalCop / STATE.tasas.VES : 0;

  DOM.cartCount.textContent = `${totalItems} items`;
  DOM.summarySubtotal.textContent = `$${totalCop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP`;
  if(DOM.summaryTotalCop) DOM.summaryTotalCop.textContent = `$${totalCop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP`;
  if(DOM.summaryTotalUsd) DOM.summaryTotalUsd.textContent = conTasa ? `$${totalUsd.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})}` : '— (sin tasa)';
  if(DOM.summaryTotalVes) DOM.summaryTotalVes.textContent = conTasa ? `Bs ${totalVes.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})}` : '— (sin tasa)';

  if(DOM.btnMixto) DOM.btnMixto.disabled = false;
  if(DOM.btnCreditoDirecto) DOM.btnCreditoDirecto.disabled = false;
  if(DOM.btnCortesiaDirecto) DOM.btnCortesiaDirecto.disabled = false;
  if(DOM.btnCortesiaGym) DOM.btnCortesiaGym.disabled = false;
  // Sin tasa del día solo se habilitan los cobros en pesos
  document.querySelectorAll('.quick-pay-btn').forEach(b => {
    b.disabled = !conTasa && b.dataset.currency !== 'COP';
    b.title = b.disabled ? 'Sin tasa del día: el administrador debe fijarla' : '';
  });
  lucide.createIcons();
}

// Métodos que piden los últimos 4 dígitos de la referencia (para comparar con el banco)
const REF_OBLIGATORIA = ['Pago Móvil', 'Binance'];
const ultimos4 = (ref) => String(ref || '').replace(/\D/g, '').slice(-4);

async function quickPay(method, currency) {
  if (!hayTurnoAbierto()) { avisarSinTurno(); return; }
  if (STATE.cart.length === 0) return;
  const totalCop = calculateCartTotal();
  if (totalCop <= 0) return;

  if (currency !== 'COP') {
    await cargarTasas(); // por si el admin la acaba de fijar o cambiar
    if (!hayTasaHoy()) {
      alert('No hay tasa del día. El administrador debe fijarla; mientras tanto solo se puede cobrar en pesos (COP).');
      return;
    }
  }

  const tasaUsd = STATE.tasas.USD || 0;
  const tasaVes = STATE.tasas.VES || 0;
  
  let montoOriginal = totalCop;
  if (currency === 'USD') montoOriginal = totalCop / tasaUsd;
  if (currency === 'VES') montoOriginal = totalCop / tasaVes;

  // Pago Móvil y Binance piden la referencia: se abre la ventana de cobro ya llena con el monto
  if (REF_OBLIGATORIA.includes(method)) {
    openPaymentModal();
    const campo = { 'Pago Móvil': ['pay-ves-movil', 'ref-ves-movil'], 'Binance': ['pay-binance', 'ref-binance'] }[method];
    document.getElementById(campo[0]).value = Math.round(montoOriginal * 100) / 100;
    recalculatePayments();
    setTimeout(() => document.getElementById(campo[1])?.focus(), 150);
    showToast(`Escribe los últimos 4 dígitos de la referencia del ${method} y confirma.`, 'info');
    return;
  }

  const payload = {
    items: STATE.cart,
    pagos: [{
      metodo_pago: method,
      moneda: currency,
      monto_original: montoOriginal,
      referencia: ''
    }],
    tasas: STATE.tasas,
    cliente_id: null,
    notas: notasConCliente('Pago rápido'),
    uid: nuevoUidVenta(),
    espera_id: STATE.esperaActual ? STATE.esperaActual.id : undefined
  };

  if (estaSinConexion()) { guardarVentaPendiente(payload); return; }

  try {
    let response;
    try {
      response = await fetch('/api/ventas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (errRed) {
      // Se cortó la conexión: queda en la tablet y se sube sola (el uid evita duplicarla)
      STATE.apiOnline = false;
      guardarVentaPendiente(payload);
      return;
    }

    if (!response.ok) {
      const data = await response.json();
      if (response.status === 409 || data.sin_tasa) await cargarTasas(); // la tasa del día cambió o no existe
      throw new Error(data.error || 'Error al procesar el pago rápido');
    }
    
    const resData = await response.json();
    ventaCobradaDesdeEspera();
    STATE.cart = [];
    renderCart();
    await loadProductsFromAPI();
    
    // Mostrar ticket
    document.getElementById('receipt-id').textContent = `#${String(resData.venta_id).padStart(5, '0')}`;
    document.getElementById('receipt-date').textContent = new Date().toLocaleString('es-ES');
    
    let itemsHtml = '';
    payload.items.forEach(item => {
      const p = STATE.products.find(x => x.id === item.producto_id);
      if (p) {
        itemsHtml += `<div class="ticket-row text-sm">
          <span>${item.cantidad}x ${p.nombre}${item.leche_nombre ? ' (' + escHtml(item.leche_nombre) + ')' : ''}</span>
          <span>$${(precioLinea(item, p) * item.cantidad).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span>
        </div>`;
      }
    });
    document.getElementById('receipt-items-list').innerHTML = itemsHtml;
    document.getElementById('receipt-total').textContent = `$${totalCop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP`;
    document.getElementById('receipt-paid').textContent = `$${totalCop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP`;
    document.getElementById('receipt-change-row').style.display = 'none';
    
    document.getElementById('receipt-payments-list').innerHTML = `<div class="ticket-row text-sm">
      <span>${method} (${currency})</span>
      <span>${currency === 'COP' ? '$' : ''}${montoOriginal.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})} ${currency !== 'COP' ? currency : ''}</span>
    </div>`;
    
    DOM.receiptModal.classList.add('open');
    showToast('¡Pago registrado con éxito!', 'success');
  } catch (error) {
    showToast(error.message, 'danger');
  }
}

// ============================================
// OPCIONES DEL BATIDO DE UNA FRUTA: botones grandes con emoji, en tres pasos
// (1. Fruta, elige 1 · 2. Leche, elige 1 · 3. Proteína y extras). El tipo de cada receta base
// sale de sus insumos: con un insumo "sabor/fruta" es fruta; con "base líquida" es leche.
// ============================================
const EMOJIS_BATIDO = [
  ['frutos rojos', '🍒'], ['fresa', '🍓'], ['mango', '🥭'], ['piña', '🍍'], ['pina', '🍍'], ['parchita', '💛'], ['maracuy', '💛'],
  ['cambur', '🍌'], ['banana', '🍌'], ['platano', '🍌'], ['plátano', '🍌'], ['arandan', '🫐'], ['arándan', '🫐'], ['mora', '🫐'],
  ['coco', '🥥'], ['durazno', '🍑'], ['melon', '🍈'], ['melón', '🍈'], ['patilla', '🍉'], ['sandia', '🍉'], ['sandía', '🍉'],
  ['guayaba', '🍐'], ['limon', '🍋'], ['limón', '🍋'], ['naranja', '🍊'], ['manzana', '🍎'], ['tropical', '🌴'],
  ['chocolate', '🍫'], ['cacao', '🍫'], ['vainilla', '🍦'], ['almendra', '🌰'], ['avena', '🌾'], ['yogurt', '🥣'],
  ['leche', '🥛'], ['agua', '💧'], ['colag', '✨'], ['proteina', '💪'], ['proteína', '💪']
];
function emojiBatido(nombre) {
  const n = String(nombre || '').toLowerCase();
  const hit = EMOJIS_BATIDO.find(([k]) => n.includes(k));
  return hit ? hit[1] : '🥤';
}
const nombreBonito = (t) => { const s = String(t || '').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };

function tipoRecetaBatido(rb) {
  const porId = new Map((STATE.insumos || []).map(i => [Number(i.id), i]));
  const ins = (rb.insumos || []).map(x => porId.get(Number(x.insumo_id))).filter(Boolean);
  if (ins.some(i => i.es_sabor_batido)) return 'fruta';
  if (ins.some(i => i.es_base_liquida)) return 'leche';
  return 'extra';
}
function recetaBatidoAgotada(rb) {
  const porId = new Map((STATE.insumos || []).map(i => [Number(i.id), i]));
  return (rb.insumos || []).some(x => {
    const i = porId.get(Number(x.insumo_id));
    return i && (parseFloat(i.stock_actual) || 0) < (parseFloat(x.cantidad) || 0);
  });
}

function htmlOpcionesUnaFruta(bases) {
  const pasos = [
    { tipo: 'fruta', titulo: '1. Fruta', ayuda: 'elige 1' },
    { tipo: 'leche', titulo: '2. Leche', ayuda: 'elige 1 · si no lleva, déjalo así' },
    { tipo: 'extra', titulo: '3. Proteína y extras', ayuda: 'opcional · puedes elegir varios' }
  ];
  const tile = (b, tipo) => {
    const agotado = recetaBatidoAgotada(b);
    return `
      <label class="bat-tile ${agotado ? 'bat-tile-off' : ''}" title="${escHtml(nombreBonito(b.nombre))}">
        <input type="checkbox" class="rb-opcion-cb" data-id="${b.id}" data-costo="${parseFloat(b.costo_total) || 0}" data-tipo="${tipo}"
          data-nombre="${escHtml(nombreBonito(b.nombre))}" onchange="elegirOpcionBatido(this)">
        <span class="bat-tile-emoji">${emojiBatido(b.nombre)}</span>
        <span class="bat-tile-nombre">${escHtml(nombreBonito(b.nombre))}</span>
        ${agotado ? '<span class="bat-tile-agotado">Agotado</span>' : ''}
      </label>`;
  };
  return pasos.map(p => {
    const items = bases.filter(b => tipoRecetaBatido(b) === p.tipo);
    if (!items.length) return '';
    return `
      <div class="bat-paso">${p.titulo} <small>${p.ayuda}</small></div>
      <div class="bat-tiles">${items.map(b => tile(b, p.tipo)).join('')}</div>`;
  }).join('') + '<div class="bat-resumen" id="bat-resumen">Elige qué lleva el batido.</div>';
}

// Fruta y leche: solo una (tocar otra cambia la elección; tocar la misma la quita)
window.elegirOpcionBatido = function(cb) {
  if (cb.checked && (cb.dataset.tipo === 'fruta' || cb.dataset.tipo === 'leche')) {
    document.querySelectorAll(`.rb-opcion-cb[data-tipo="${cb.dataset.tipo}"]`).forEach(o => { if (o !== cb) o.checked = false; });
  }
  if (typeof window.updateBatidoCost === 'function') window.updateBatidoCost();
};

// "🍓 Batido de fresa · 🥛 Leche entera · 🍦 Vainilla"
function resumenOpcionesBatido() {
  return [...document.querySelectorAll('.rb-opcion-cb:checked')]
    .sort((a, b) => ['fruta', 'leche', 'extra'].indexOf(a.dataset.tipo) - ['fruta', 'leche', 'extra'].indexOf(b.dataset.tipo))
    .map(c => `${emojiBatido(c.dataset.nombre)} ${c.dataset.nombre}`).join(' · ');
}

// Batido: porciones de fruta que lleva (se escogen al vender: 2 de una o 1 de cada)
const PORCIONES_FRUTA_BATIDO = 2;
// "Fresas (65GR)" -> "Fresas"
const nombreCortoFruta = (n) => nombreBonito(String(n || '').replace(/\(.*?\)/g, '').trim());

function cardFruta(ins) {
  const stock = parseFloat(ins.stock_actual) || 0;
  const agotado = stock < 1; // se puede escoger igual: el inventario queda en negativo
  return `
    <div class="batido-option porc-card ${agotado ? 'porc-agotado' : ''}" data-id="${ins.id}" data-stock="${stock}"
      onclick="sumarPorcion(${ins.id}, 1)" role="button">
      <span class="batido-option-body">
        <span class="batido-option-name">${emojiBatido(ins.nombre)} ${escHtml(nombreCortoFruta(ins.nombre))}</span>
        <span class="batido-option-sub">${agotado ? 'Agotado' : 'Stock ' + stock.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
      </span>
      <span class="porc-ctl">
        <button type="button" class="porc-menos" onclick="event.stopPropagation(); sumarPorcion(${ins.id}, -1)" aria-label="Quitar una porción">−</button>
        <span class="porc-n" id="porc-n-${ins.id}">0</span>
      </span>
    </div>`;
}

// Costo del batido según lo escogido: receta fija + porciones de fruta + leche/proteína/extras marcados.
// Cada insumo marcado cuenta igual que lo descuenta el servidor (combinada, si no sola, si no 1).
function costoBatidoCombinado(costoFijo) {
  const porId = new Map((STATE.insumos || []).map(i => [Number(i.id), i]));
  const costo = (id) => parseFloat((porId.get(Number(id)) || {}).costo_unitario) || 0;
  let total = Number(costoFijo) || 0;
  for (const [id, n] of Object.entries(window._porcionesFruta || {})) total += (n || 0) * costo(id);
  document.querySelectorAll('.ins-manual-cb:checked').forEach(cb => {
    const ins = porId.get(Number(cb.dataset.id)) || {};
    const comb = parseFloat(ins.cantidad_combinada) || 0, sola = parseFloat(ins.cantidad_sola) || 0;
    const veces = (window._vecesExtra || {})[cb.dataset.id] === 2 ? 2 : 1;
    total += (comb > 0 ? comb : (sola > 0 ? sola : 1)) * veces * costo(cb.dataset.id);
  });
  return Math.round(total * 100) / 100;
}

// Extra ×2 (doble proteína, doble leche…): marca el extra y lo pone doble; tocar otra vez lo deja sencillo
window.marcarDobleExtra = function (id, forzar) {
  const veces = window._vecesExtra || (window._vecesExtra = {});
  const doble = forzar === undefined ? veces[id] !== 2 : !!forzar;
  if (doble) veces[id] = 2; else delete veces[id];
  const cb = document.querySelector(`.ins-manual-cb[data-id="${id}"]`);
  if (cb && doble) cb.checked = true;
  document.getElementById('doble-' + id)?.classList.toggle('activo', doble);
  if (typeof window.updateBatidoCost === 'function') window.updateBatidoCost();
};

window.sumarPorcion = function (id, delta) {
  const porc = window._porcionesFruta || (window._porcionesFruta = {});
  const max = window._maxPorcionesFruta || PORCIONES_FRUTA_BATIDO;
  const total = Object.values(porc).reduce((a, b) => a + b, 0);
  const actual = porc[id] || 0;
  const card = document.querySelector(`.porc-card[data-id="${id}"]`);
  const stock = card ? parseFloat(card.dataset.stock) || 0 : 0;
  if (delta > 0) {
    if (total >= max) {
      // Ya están completas: si es una sola fruta distinta, se cambia por esta
      if (actual === 0 && Object.keys(porc).filter(k => porc[k] > 0).length === 1) {
        for (const k of Object.keys(porc)) porc[k] = 0;
        porc[id] = max;
      } else { showToast(`El batido lleva hasta ${max} porciones de fruta.`, 'warning'); return; }
    } else porc[id] = actual + 1;
  } else {
    porc[id] = Math.max(0, actual - 1);
  }
  let nuevo = 0;
  document.querySelectorAll('.porc-card').forEach(c => {
    const n = porc[c.dataset.id] || 0;
    nuevo += n;
    const el = document.getElementById('porc-n-' + c.dataset.id);
    if (el) el.textContent = n;
    c.classList.toggle('porc-sel', n > 0);
  });
  if (typeof window.updateBatidoCost === 'function') window.updateBatidoCost();
  const cuenta = document.getElementById('porc-cuenta');
  if (cuenta) {
    cuenta.textContent = `${nuevo} / ${max} porciones`;
    cuenta.classList.toggle('porc-ok', nuevo > 0);
  }
};

// 5. CONTROLADORES DEL CARRITO

async function addToCart(productId) {
  const prod = STATE.products.find(p => p.id === productId);
  const stock = prod ? (prod.stock !== undefined ? prod.stock : (prod.stock_disponible || 0)) : 0;
  if (!prod) return;

  if (prod.es_batido) {
    if (typeof openGenericModal === 'function') {
// 1) Opciones: ingredientes de la RECETA BASE y propios del producto (todos descuentan stock)
      let ingredientes = [];
      let baseItems = [];
      let costoReceta = parseFloat(prod.costo_produccion) || 0;
      let costoRecetaFija = 0; // lo que lleva siempre (receta del producto), a costo de hoy
      let baseSel = null;
      try {
        const recetaRes = await fetch(`/api/productos/${productId}/receta`);
        if (recetaRes.ok) {
          const recetaData = await recetaRes.json();
          (recetaData || []).forEach(r => {
            const ins = STATE.insumos.find(i => i.id === r.insumo_id);
            const nombre = (ins && ins.nombre) || r.nombre || 'Ingrediente';
            const cantidad = parseFloat(r.cantidad) || 0;
            costoRecetaFija += cantidad * (parseFloat(r.costo_unitario) || parseFloat(ins && ins.costo_unitario) || 0);
            const item = { nombre, unidad: ins ? ins.unidad_medida : '', cantidad };
            if (parseInt(r.is_base) === 1) baseItems.push(item);
            else ingredientes.push(item);
          });
        }
      } catch(e) { console.warn('No se pudo cargar la receta del producto:', e); }

      const rb = (STATE.recetasBase || []).find(x => x.id === prod.receta_base_id);
      const nombreBase = rb ? rb.nombre : 'Receta base';

      const lista = (arr) => arr.length > 0
        ? `<ul style="list-style:none;margin:0;padding:0;">` + arr.map(r =>
            `<li style="padding:7px 0; border-bottom:1px solid var(--border-color); display:flex; justify-content:space-between; font-size:0.85rem;">
              <span><strong>${r.nombre}</strong> <small style="color:var(--color-muted);">(${r.unidad || ''})</small> × ${r.cantidad}</span>
            </li>`).join('') + `</ul>`
        : '<p style="color:var(--color-muted); font-size:0.9rem;">Sin ingredientes.</p>';

const basesActivas = (STATE.recetasBase || []).filter(r => r.activa_batido);

      const baseHtml = prod.receta_base_id
        ? `<div style="margin-bottom:10px; padding:10px 12px; background:rgba(100, 180, 196, 0.06); border:1px solid rgba(100, 180, 196, 0.25); border-radius:8px;">
            <span style="font-weight:600; font-size:0.85rem; color:var(--color-muted); display:block; margin-bottom:4px;">🧪 Receta base: <strong>${nombreBase}</strong> (descuenta stock)</span>
            ${lista(baseItems)}
          </div>`
        : '';

      const propiosHtml = ingredientes.length > 0
        ? `<div style="margin-bottom:10px; padding:10px 12px; background:rgba(16, 42, 52, 0.03); border:1px solid var(--border-color); border-radius:8px;">
            <span style="font-weight:600; font-size:0.85rem; color:var(--color-muted); display:block; margin-bottom:4px;">🍓 Ingredientes propios del producto</span>
            ${lista(ingredientes)}
          </div>`
        : '';

      // Determinar qué mostrar: recetas base o insumos manuales
      const insumosBatido = (STATE.insumos || []).filter(i => i.es_para_batidos);
      const tieneRecetasBase = basesActivas.length > 0;
      const tieneInsumosBatido = insumosBatido.length > 0;

      // Caso A: Hay recetas base activas → mostrar checkboxes de recetas base
      // Caso B: No hay recetas base pero sí insumos para batido → mostrar checkboxes de insumos (Combinado)
      // Usar el flag explícito es_combinado del producto
      const esCombinado = prod.es_combinado ? true : false;

      // Si es combinado, siempre mostrar insumos manuales
      // Si no, mostrar recetas base si hay activas
      // Si no hay nada, mostrar insumos si hay disponibles
      // --- Selector de batidos: tarjetas agrupadas por categoría + buscador ---
      const cardInsumo = (ins) => {
        const stock = parseFloat(ins.stock_actual) || 0;
        const stockMin = parseFloat(ins.stock_minimo) || 0;
        const agotado = stock <= 0;
        const bajo = !agotado && stockMin > 0 && stock < stockMin;
        const badgeClass = agotado ? 'out' : (bajo ? 'low' : 'ok');
        const badgeText = agotado ? 'Agotado' : ('Stock ' + stock.toLocaleString(undefined, { maximumFractionDigits: 2 }));
        return `
          <label class="batido-option">
            <input type="checkbox" class="ins-manual-cb" data-id="${ins.id}" onchange="if (!this.checked) marcarDobleExtra(${ins.id}, false); updateBatidoCost()">
            <span class="batido-check"><i data-lucide="check"></i></span>
            <span class="batido-option-body">
              <span class="batido-option-name">${emojiBatido(ins.nombre)} ${ins.nombre}</span>
              <span class="batido-option-sub">${ins.unidad_medida || ''}</span>
            </span>
            <span class="batido-badge ${badgeClass}">${badgeText}</span>
            ${esCombinado ? `<button type="button" class="btn-doble" id="doble-${ins.id}" title="Doble porción${Number(prod.recargo_doble) > 0 ? ` (+${fmtMontoMoneda(Number(prod.recargo_doble), 'COP')})` : ''}"
              onclick="event.preventDefault(); event.stopPropagation(); marcarDobleExtra(${ins.id})">×2</button>` : ''}
          </label>`;
      };

      const cardRecetaBase = (b) => {
        const insumosTxt = (b.insumos || []).map(i => i.nombre).join(', ') || 'sin insumos';
        const costo = parseFloat(b.costo_total) || 0;
        return `
          <label class="batido-option">
            <input type="checkbox" class="rb-opcion-cb" data-id="${b.id}" data-costo="${costo}" onchange="updateBatidoCost()">
            <span class="batido-check"><i data-lucide="check"></i></span>
            <span class="batido-option-body">
              <span class="batido-option-name">${b.nombre}</span>
              <span class="batido-option-sub">${insumosTxt}</span>
            </span>
            <span class="batido-badge neutral">$${costo.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
          </label>`;
      };

      const grupoBatido = (titulo, icono, items) => items.length > 0
        ? `
        <div class="batido-group">
          <div class="batido-group-title">${icono} ${titulo} <span class="batido-count">${items.length}</span></div>
          <div class="batido-grid">${items.join('')}</div>
        </div>`
        : '';

      let opcionesHtml = '';
      if (esCombinado || (!prod.receta_base_id && !tieneRecetasBase && tieneInsumosBatido)) {
        const gruposInsumos = [
          { titulo: 'Sabor / Fruta', icono: '🍓', items: insumosBatido.filter(i => i.es_sabor_batido) },
          { titulo: 'Base líquida', icono: '🥛', items: insumosBatido.filter(i => i.es_base_liquida && !i.es_sabor_batido) },
          { titulo: 'Otros insumos', icono: '🧊', items: insumosBatido.filter(i => !i.es_sabor_batido && !i.es_base_liquida) }
        ];
        // Fruta: por porciones (tocar suma 1, hasta completar las del batido)
        window._porcionesFruta = {};
        window._vecesExtra = {}; // extras marcados ×2 (doble proteína, doble leche…)
        window._maxPorcionesFruta = PORCIONES_FRUTA_BATIDO;
        const frutas = gruposInsumos[0].items;
        opcionesHtml = (frutas.length ? `
        <div class="batido-group">
          <div class="batido-group-title">🍓 Fruta <span class="batido-count" id="porc-cuenta">0 / ${PORCIONES_FRUTA_BATIDO} porciones</span></div>
          <p class="porc-ayuda">Toca la fruta para sumar una porción. Opcional: sin fruta, una porción, dos de una fruta o una de cada${Number(prod.recargo_combinado) > 0 ? ` (2 frutas distintas: +${fmtMontoMoneda(Number(prod.recargo_combinado), 'COP')})` : ''}.</p>
          <div class="batido-grid">${frutas.map(cardFruta).join('')}</div>
        </div>` : '') + gruposInsumos.slice(1).map(g => grupoBatido(g.titulo, g.icono, g.items.map(cardInsumo))).join('');
      } else if (!prod.receta_base_id && tieneRecetasBase) {
        opcionesHtml = htmlOpcionesUnaFruta(basesActivas);
      }

      const searchHtml = opcionesHtml && (esCombinado || !tieneRecetasBase)
        ? `
        <div class="batido-toolbar">
          <input type="text" id="batido-search" class="batido-search" placeholder="🔍 Buscar por nombre o ingrediente..." oninput="filtrarBatidoOpciones(this.value)">
        </div>`
        : '';

      window.updateBatidoCost = () => {
        let newCost = 0;
        if (esCombinado) newCost = costoBatidoCombinado(costoRecetaFija);
        else document.querySelectorAll('.rb-opcion-cb:checked').forEach(cb => {
          newCost += parseFloat(cb.dataset.costo) || 0;
        });
        const el = document.getElementById('bati-costo-el');
        if (el) el.textContent = '$' + newCost.toLocaleString(undefined,{minimumFractionDigits:0,maximumFractionDigits:2});
        const res = document.getElementById('bat-resumen');
        if (res) {
          const txt = resumenOpcionesBatido();
          res.innerHTML = txt ? `Tu batido: <strong>${txt}</strong>` : 'Elige qué lleva el batido.';
        }
      };

      window.filtrarBatidoOpciones = (q) => {
        const query = (q || '').toLowerCase().trim();
        document.querySelectorAll('.batido-option').forEach(card => {
          const texto = (card.textContent || '').toLowerCase();
          card.style.display = (!query || texto.includes(query)) ? '' : 'none';
        });
        document.querySelectorAll('.batido-group').forEach(group => {
          const visible = Array.from(group.querySelectorAll('.batido-option')).some(c => c.style.display !== 'none');
          group.style.display = visible ? '' : 'none';
        });
      };

      const esNormalConRecetas = (!prod.receta_base_id && tieneRecetasBase && !esCombinado);
      
      // Calcular costo inicial para batidos normales.
      // Las recetas base NO vienen marcadas: el costo arranca en 0 y sube al elegirlas.
      let initialCost = costoReceta;
      if (esNormalConRecetas) {
        initialCost = 0;
      } else if (esCombinado) {
        initialCost = costoRecetaFija; // sube al escoger fruta, leche, proteína…
      }

      openGenericModal(`${emojiBatido(prod.nombre)} ${prod.nombre}`, `
        ${baseHtml}
        ${propiosHtml}
        ${searchHtml}
        ${opcionesHtml}
        ${esAdminTes() || !esNormalConRecetas ? `<div class="bati-costo-box" style="margin-top:12px; padding:12px 15px; background:linear-gradient(135deg, rgba(34,197,94,0.08), rgba(34,197,94,0.04)); border:1px solid rgba(34,197,94,0.25); border-radius:8px; display:flex; justify-content:space-between; align-items:center;">
          <span style="font-weight:600; font-size:0.9rem; color:var(--color-muted);">💰 ${esNormalConRecetas ? 'Costo calculado (Recetas Base):' : (esCombinado ? 'Costo de lo que lleva:' : 'Costo fijo del producto:')}</span>
          <span id="bati-costo-el" style="font-weight:700; font-size:1.1rem; color:var(--success);">$${initialCost.toLocaleString(undefined,{minimumFractionDigits:0,maximumFractionDigits:2})}</span>
        </div>
        <p style="font-size:0.75rem; color:var(--color-muted); margin-top:6px; text-align:center;">
          ${esNormalConRecetas ? 'El costo de producción se calcula sumando las recetas base seleccionadas.' : (esCombinado ? 'Se calcula con lo que escojas, al costo de hoy de cada ingrediente.' : 'Las selecciones solo descuentan stock — no modifican el costo.')}
        </p>` : ''}`,
        () => {
          let costoFinal = parseFloat(prod.costo_produccion) || 0;
          baseSel = [];
          let insumosManuales = [];

          if (esCombinado) {
            // Batido combinado: recolectar insumos manuales seleccionados
            const porc = window._porcionesFruta || {};
            const totalPorc = Object.values(porc).reduce((a, b) => a + b, 0);
            if (totalPorc > PORCIONES_FRUTA_BATIDO) {
              showToast(`El batido lleva hasta ${PORCIONES_FRUTA_BATIDO} porciones de fruta.`, 'warning');
              return;
            }
            if (!totalPorc && !document.querySelector('.ins-manual-cb:checked') && (document.querySelector('.porc-card') || document.querySelector('.ins-manual-cb'))) {
              showToast('Elige qué lleva el batido (fruta, leche, proteína…).', 'warning');
              return;
            }
            const textos = [];
            for (const [id, n] of Object.entries(porc)) {
              if (!(n > 0)) continue;
              insumosManuales.push({ insumo_id: parseInt(id), cantidad: n, porciones: n });
              const ins = (STATE.insumos || []).find(i => i.id === parseInt(id));
              textos.push(`${emojiBatido(ins ? ins.nombre : '')} ${nombreCortoFruta(ins ? ins.nombre : 'Fruta')} ×${n}`);
            }
            let dobles = 0;
            document.querySelectorAll('.ins-manual-cb:checked').forEach(cb => {
              const doble = (window._vecesExtra || {})[cb.dataset.id] === 2;
              if (doble) dobles++;
              insumosManuales.push({ insumo_id: parseInt(cb.dataset.id), cantidad: 1, ...(doble ? { veces: 2 } : {}) });
              const ins = (STATE.insumos || []).find(i => i.id === parseInt(cb.dataset.id));
              if (ins) textos.push(nombreCortoFruta(ins.nombre) + (doble ? ' ×2' : ''));
            });
            const costoCalc = costoBatidoCombinado(costoRecetaFija);
            // 2 frutas distintas: el batido sube (ej. $16.000 → $20.000); el servidor cobra lo mismo
            const frutasDif = Object.values(porc).filter(n => n > 0).length;
            const recargoFrutas = frutasDif >= 2 ? (Number(prod.recargo_combinado) || 0) : 0;
            if (recargoFrutas > 0) textos.push(`combinado +$${recargoFrutas.toLocaleString('es-CO')}`);
            // Cada extra doble suma su recargo (el servidor cobra lo mismo)
            const recargoDobles = dobles * (Number(prod.recargo_doble) || 0);
            if (recargoDobles > 0) textos.push(`doble +$${recargoDobles.toLocaleString('es-CO')}`);
            const recargoComb = recargoFrutas + recargoDobles;
            STATE.cart.push({ producto_id: productId, cantidad: 1, costo_produccion_calculado: costoCalc > 0 ? costoCalc : costoFinal, insumos_manuales: insumosManuales.length > 0 ? insumosManuales : null, opciones_txt: textos.join(' · ') || undefined, ...(recargoComb > 0 ? { combinado_recargo: recargoComb } : {}) });
          } else if (!prod.receta_base_id && tieneRecetasBase) {
            // Batido normal con recetas base: Costo dinámico basado en las recetas
            if (document.querySelector('.rb-opcion-cb[data-tipo="fruta"]:not(:disabled)') && !document.querySelector('.rb-opcion-cb[data-tipo="fruta"]:checked')) {
              showToast('Elige la fruta del batido.', 'warning');
              return;
            }
            let costoDinamico = 0;
            document.querySelectorAll('.rb-opcion-cb:checked').forEach(cb => {
              baseSel.push(parseInt(cb.dataset.id));
              costoDinamico += parseFloat(cb.dataset.costo) || 0;
            });
            STATE.cart.push({ producto_id: productId, cantidad: 1, costo_produccion_calculado: baseSel.length > 0 ? costoDinamico : costoFinal, receta_base_ids: baseSel.length > 0 ? baseSel : null, opciones_txt: resumenOpcionesBatido() });
          } else {
            // Batido con receta base fija o sin opciones
            STATE.cart.push({ producto_id: productId, cantidad: 1, costo_produccion_calculado: costoFinal, receta_base_ids: null });
          }
          renderCart();
          closeGenericModal();
        }
      );
      DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="plus"></i> Agregar al pedido';
      lucide.createIcons();
      return;
    }
  }

  // Bebidas con leche (matcha, lattes…): escoger la leche antes de agregarla
  if (prod.usa_leche && (STATE.leches || []).length > 1) {
    escogerLeche(prod, stock);
    return;
  }

  const existing = STATE.cart.find(item => item.producto_id === productId && !item.leche_insumo_id && (!item.extras || item.extras.length === 0));
  if (existing) {
    existing.cantidad++;
  } else {
    STATE.cart.push({ producto_id: productId, cantidad: 1 });
  }
  renderCart();
}

﻿window.changeQty = function(index, delta) {
  const item = STATE.cart[index];
  if (!item) return;
  const prod = STATE.products.find(p => p.id === item.producto_id);
  if (!prod) return;
  const stock = prod.stock !== undefined ? prod.stock : (prod.stock_disponible || 999);

  const newQty = item.cantidad + delta;
  if (newQty <= 0) {
    removeFromCart(index);
  } else {
    item.cantidad = newQty; // sin tope: si no hay, el inventario queda en negativo
    renderCart();
  }
};

window.removeFromCart = function(index) {
  STATE.cart.splice(index, 1);
  renderCart();
};

function openPaymentModal() {
  if (!hayTurnoAbierto()) { avisarSinTurno(); return; }
  cargarTasas().then(() => recalculatePayments()); // tasa vigente por si el admin la cambió
  const totalCop = calculateCartTotal();
  DOM.modalTotalSale.textContent = `$${totalCop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP`;
  DOM.payInputs.forEach(i => i.value = '');
  DOM.refInputs.forEach(i => i.value = '');
  DOM.saleNotes.value = '';
  DOM.rateUsd.value = STATE.tasas.USD;
  DOM.rateVes.value = STATE.tasas.VES;
  
  // Cargar clientes en el selector
  const clientSelector = document.getElementById('sale-client');
  if (clientSelector) {
    clientSelector.innerHTML = '<option value="">Seleccione un cliente...</option>' + 
      STATE.clientes.map(c => `<option value="${c.id}">${c.nombre}</option>`).join('');
  }
  
  const chkCortesia = document.getElementById('chk-cortesia');
  if (chkCortesia) {
    chkCortesia.checked = false;
    document.getElementById('modal-payment-inputs').style.display = 'block';
  }
  
  // Bot├│n "Pasar Todo a Cr├®dito"
  const btnTodoCredito = document.getElementById('btn-cobrar-todo-credito');
  if (btnTodoCredito) {
    btnTodoCredito.onclick = () => {
      DOM.payInputs.forEach(i => { if(i.id !== 'pay-credito') i.value = '' });
      document.getElementById('pay-credito').value = totalCop;
      recalculatePayments();
    };
  }
  
  recalculatePayments();
  DOM.paymentModal.classList.add('open');
}

function closePaymentModal() {
  DOM.paymentModal.classList.remove('open');
}

// Precio de 1 unidad de una línea del carrito: el del producto + el adicional de la leche escogida
function precioLinea(item, prod) {
  return (prod ? Number(prod.precio_venta) : 0) + (Number(item && item.leche_recargo) || 0) + (Number(item && item.combinado_recargo) || 0);
}

function calculateCartTotal() {
  return STATE.cart.reduce((sum, item) => {
    const prod = STATE.products.find(p => p.id === item.producto_id);
    return sum + (prod ? precioLinea(item, prod) * item.cantidad : 0);
  }, 0);
}

function recalculatePayments() {
  const chkCortesia = document.getElementById('chk-cortesia');
  if (chkCortesia && chkCortesia.checked) return; // Si es cortes├¡a, omitir c├ílculo

  const totalVentaCop = calculateCartTotal();
  let totalPagadoCop = 0;

  const rateUsd = parseFloat(DOM.rateUsd.value) || 1;
  const rateVes = parseFloat(DOM.rateVes.value) || 1;

  const conversions = [
    { inputId: 'pay-cop-cash', rate: 1.0, calcId: null },
    { inputId: 'pay-cop-bank', rate: 1.0, calcId: null },
    { inputId: 'pay-usd-cash', rate: rateUsd, calcId: 'calc-usd-cash' },
    { inputId: 'pay-ves-movil', rate: rateVes, calcId: 'calc-ves-movil' },
    { inputId: 'pay-binance', rate: rateUsd, calcId: 'calc-binance' },
    { inputId: 'pay-credito', rate: 1.0, calcId: null }
  ];

  conversions.forEach(c => {
    const inputEl = document.getElementById(c.inputId);
    const val = parseFloat(inputEl.value) || 0;
    const baseVal = val * c.rate;
    totalPagadoCop += baseVal;
    if (c.calcId) {
      const calcEl = document.getElementById(c.calcId);
      calcEl.textContent = val > 0 ? `= $${baseVal.toLocaleString(undefined, {maximumFractionDigits: 0})} COP` : '= $0 COP';
    }
  });

  DOM.modalTotalPaid.textContent = `$${totalPagadoCop.toLocaleString(undefined, {maximumFractionDigits: 0})} COP`;

  const diff = totalPagadoCop - totalVentaCop;

  if (totalPagadoCop === 0) {
    DOM.paymentStatusBox.className = 'payment-status-box status-insufficient';
    DOM.statusBoxIcon.setAttribute('data-lucide', 'info');
    DOM.statusBoxTitle.textContent = 'Esperando Pago...';
    DOM.statusBoxDesc.textContent = 'Ingresa los montos por los m├®todos elegidos.';
    DOM.statusBoxValue.textContent = `$${totalVentaCop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP`;
    DOM.btnConfirmPayment.disabled = true;
  } else if (diff < -10.0) {
    DOM.paymentStatusBox.className = 'payment-status-box status-insufficient';
    DOM.statusBoxIcon.setAttribute('data-lucide', 'alert-triangle');
    DOM.statusBoxTitle.textContent = 'Monto Insuficiente';
    DOM.statusBoxDesc.textContent = 'A├║n falta saldo para cubrir la venta.';
    DOM.statusBoxValue.textContent = `Faltan: $${Math.abs(diff).toLocaleString(undefined, {maximumFractionDigits: 0})} COP`;
    DOM.btnConfirmPayment.disabled = true;
  } else {
    DOM.paymentStatusBox.className = 'payment-status-box status-sufficient';
    DOM.statusBoxIcon.setAttribute('data-lucide', 'check-circle-2');
    DOM.statusBoxTitle.textContent = 'Pago Completado';
    if (diff > 0.1) {
      DOM.statusBoxDesc.textContent = 'Entregar vuelto al cliente:';
      const vueltoUsd = hayTasaHoy()
        ? ` <span style="font-size:0.85rem; display:block; opacity:0.8;">(o $${(diff / rateUsd).toFixed(2)} USD)</span>`
        : '';
      DOM.statusBoxValue.innerHTML = `$${diff.toLocaleString(undefined, {maximumFractionDigits: 0})} COP${vueltoUsd}`;
    } else {
      DOM.statusBoxDesc.textContent = 'Monto exacto recibido.';
      DOM.statusBoxValue.textContent = '$0 COP (Cambio)';
    }
    DOM.btnConfirmPayment.disabled = false;
  }
  lucide.createIcons();
}


// 7. ENVÍO DE PAGO
async function submitPayment() {
  DOM.btnConfirmPayment.disabled = true;
  DOM.btnConfirmPayment.innerHTML = `<span class="spinner"></span> Procesando...`;

  // La tasa la fija el admin; sin tasa de hoy los campos en USD/Bs están deshabilitados
  // y el servidor rechaza cualquier pago en divisas.
  const rateUsd = parseFloat(STATE.tasas.USD) || 0;
  const rateVes = parseFloat(STATE.tasas.VES) || 0;

  const pagos = [];
  const inputMappings = [
    { inputId: 'pay-cop-cash', metodo: 'Efectivo COP', moneda: 'COP', refId: null },
    { inputId: 'pay-cop-bank', metodo: 'Bancolombia', moneda: 'COP', refId: 'ref-cop-bank' },
    { inputId: 'pay-usd-cash', metodo: 'Efectivo USD', moneda: 'USD', refId: null },
    { inputId: 'pay-ves-movil', metodo: 'Pago Móvil', moneda: 'VES', refId: 'ref-ves-movil' },
    { inputId: 'pay-binance', metodo: 'Binance', moneda: 'USD', refId: 'ref-binance' },
    { inputId: 'pay-credito', metodo: 'Crédito', moneda: 'COP', refId: null }
  ];

  inputMappings.forEach(m => {
    const inputVal = parseFloat(document.getElementById(m.inputId).value) || 0;
    if (inputVal > 0) {
      const refVal = m.refId ? document.getElementById(m.refId).value : null;
      pagos.push({
        metodo_pago: m.metodo,
        moneda: m.moneda,
        monto_original: inputVal,
        referencia: refVal
      });
    }
  });

  const chkCortesia = document.getElementById('chk-cortesia');
  const isCortesia = STATE.isCortesia || (chkCortesia && chkCortesia.checked);

  // Pago Móvil y Binance: últimos 4 dígitos de la referencia, para comparar con el banco
  if (!isCortesia) {
    const sinRef = inputMappings.find(m => REF_OBLIGATORIA.includes(m.metodo) && pagos.some(p => p.metodo_pago === m.metodo) &&
      String(document.getElementById(m.refId)?.value || '').replace(/\D/g, '').length < 4);
    if (sinRef) {
      const refInput = document.getElementById(sinRef.refId);
      refInput?.classList.add('input-error');
      refInput?.focus();
      showToast(`Escribe los últimos 4 dígitos de la referencia del ${sinRef.metodo}.`, 'warning');
      DOM.btnConfirmPayment.disabled = false;
      DOM.btnConfirmPayment.innerHTML = `<i data-lucide="check-circle-2"></i><span>Confirmar Venta</span>`;
      lucide.createIcons();
      return;
    }
    pagos.forEach(p => { if (REF_OBLIGATORIA.includes(p.metodo_pago)) p.referencia = ultimos4(p.referencia); });
  }
  const isCredito = pagos.some(p => p.metodo_pago === 'Crédito');
  
  let clienteId = null;
  if (isCredito) {
    const selectorVal = document.getElementById('credit-client-selector')?.value;
    
    if (selectorVal && selectorVal !== '__new__') {
      // Cliente existente seleccionado
      clienteId = parseInt(selectorVal);
    } else {
      // Nuevo cliente
      const newName = document.getElementById('new-client-name')?.value.trim();
      const newId = document.getElementById('new-client-id')?.value.trim();
      const newPhone = document.getElementById('new-client-phone')?.value.trim();

      if (!newName || !newId) {
        alert('Debe seleccionar un cliente existente o crear uno nuevo (Nombre y Cédula obligatorios).');
        DOM.btnConfirmPayment.disabled = false;
        DOM.btnConfirmPayment.innerHTML = `<i data-lucide="check-circle-2"></i><span>Confirmar Venta</span>`;
        lucide.createIcons();
        return;
      }

      const existingClient = STATE.clientes.find(c => c.identificacion === newId);
      if (existingClient) {
        clienteId = existingClient.id;
      } else {
        try {
          const resClient = await fetch('/api/clientes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              nombre: newName,
              identificacion: newId,
              telefono: waBuildPhone(newPhone),
              limite_credito: 0
            })
          });
          const dataClient = await resClient.json();
          if (resClient.status === 201) {
            clienteId = dataClient.cliente.id;
            STATE.clientes.push(dataClient.cliente);
          } else {
            alert(`Error al registrar cliente: ${dataClient.error}`);
            DOM.btnConfirmPayment.disabled = false;
            DOM.btnConfirmPayment.innerHTML = `<i data-lucide="check-circle-2"></i><span>Confirmar Venta</span>`;
            lucide.createIcons();
            return;
          }
        } catch (err) {
          console.error(err);
          alert('Error de conexión al registrar cliente.');
          DOM.btnConfirmPayment.disabled = false;
          DOM.btnConfirmPayment.innerHTML = `<i data-lucide="check-circle-2"></i><span>Confirmar Venta</span>`;
          lucide.createIcons();
          return;
        }
      }
    }
  }

  const payload = {
    items: STATE.cart,
    pagos: isCortesia ? [] : pagos,
    tasas: { USD: rateUsd, VES: rateVes },
    tipo_transaccion: isCortesia ? 'Cortesia' : 'Venta',
    notas: notasConCliente(DOM.saleNotes.value || (isCortesia ? 'Cortesía' : 'Venta desde Terminal POS')),
    cliente_id: clienteId,
    espera_id: STATE.esperaActual ? STATE.esperaActual.id : undefined
  };

  // Código único de la venta: si se reenvía (corte de red, cola sin internet) el servidor
  // la registra una sola vez.
  payload.uid = nuevoUidVenta();

  if (!estaSinConexion()) {
    try {
      const res = await fetch('/api/ventas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (res.status === 201) {
        showReceipt(data);
        ventaCobradaDesdeEspera();
        // Recargar productos del servidor
        await loadProductsFromAPI();
      } else if (res.status === 200 && data.duplicada) {
        ventaCobradaDesdeEspera();
        showToast('Esta venta ya estaba registrada.', 'success');
        closePaymentModal();
        resetSale();
      } else {
        if (res.status === 409 || data.sin_tasa) await cargarTasas(); // la tasa del día cambió o no existe
        showToast(`Error: ${data.error}`, 'danger');
        recalculatePayments();
        reactivarBotonCobro();
      }
    } catch (err) {
      // Se cortó la conexión en pleno cobro: la venta queda guardada en la tablet con su
      // código único. Si el servidor alcanzó a guardarla, al reenviarla no se duplica.
      console.error(err);
      STATE.apiOnline = false;
      if (!guardarVentaPendiente(payload)) reactivarBotonCobro();
    }
  } else {
    if (!guardarVentaPendiente(payload)) reactivarBotonCobro();
  }
}

function reactivarBotonCobro() {
  DOM.btnConfirmPayment.disabled = false;
  DOM.btnConfirmPayment.innerHTML = `<i data-lucide="check-circle-2"></i><span>Confirmar Venta</span>`;
  lucide.createIcons();
}

// ==========================================
// VENTAS SIN INTERNET (pendientes en esta tablet)
// Sin conexión, la venta se guarda en la tablet (localStorage) con un código único y la hora
// real, y se sube sola cuando vuelve el internet. El servidor la registra una sola vez aunque
// llegue repetida, con su hora y la tasa que había ese día.
// ==========================================
const CLAVE_PENDIENTES = 'bf360_ventas_pendientes';
const CLAVE_RECHAZADAS = 'bf360_ventas_rechazadas';

function leerLista(clave) {
  try { return JSON.parse(localStorage.getItem(clave) || '[]') || []; } catch (e) { return []; }
}
function guardarLista(clave, lista) {
  localStorage.setItem(clave, JSON.stringify(lista));
}
function ventasPendientes() { return leerLista(CLAVE_PENDIENTES); }
function ventasRechazadas() { return leerLista(CLAVE_RECHAZADAS); }

function nuevoUidVenta() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

function estaSinConexion() {
  return !navigator.onLine || !STATE.apiOnline;
}

// Guarda la venta en la tablet y muestra su recibo marcado como PENDIENTE.
// Devuelve false si no se pudo guardar (p. ej. memoria del navegador llena).
function guardarVentaPendiente(payload) {
  const auth = JSON.parse(sessionStorage.getItem('bf360_auth') || 'null');
  const venta = {
    uid: payload.uid || nuevoUidVenta(),
    fecha: new Date().toISOString(),
    payload: { ...payload },
    total: calculateCartTotal(),
    cajero: auth ? auth.nombre : null,
    resumen: STATE.cart.map(item => {
      const p = STATE.products.find(x => x.id === item.producto_id);
      return `${item.cantidad}x ${p ? p.nombre : 'Producto'}`;
    }).join(', '),
    pagos_resumen: (payload.pagos || []).map(p => p.metodo_pago).filter((m, i, a) => a.indexOf(m) === i).join(', ')
      || payload.tipo_transaccion || ''
  };
  venta.payload.uid = venta.uid;
  try {
    const lista = ventasPendientes();
    if (!lista.some(v => v.uid === venta.uid)) lista.push(venta);
    guardarLista(CLAVE_PENDIENTES, lista);
  } catch (e) {
    alert('⚠️ NO SE PUDO GUARDAR LA VENTA EN ESTA TABLET (memoria llena).\n\nAnótala en papel y regístrala cuando vuelva la conexión.');
    return false;
  }

  // Descontar el stock en pantalla para que el cajero vea lo que queda
  (payload.items || []).forEach(item => {
    const prod = STATE.products.find(p => p.id === item.producto_id);
    if (prod) {
      const stockKey = prod.stock !== undefined ? 'stock' : 'stock_disponible';
      prod[stockKey] = Math.max(0, (prod[stockKey] || 0) - item.cantidad);
    }
  });
  renderProducts();

  ventaCobradaDesdeEspera();
  mostrarReciboPendiente(payload, venta.uid);
  pintarAvisoConexion();
  if (typeof loadHistorial === 'function' && document.getElementById('tbody-historial')) loadHistorial();
  return true;
}

function mostrarReciboPendiente(payload, uid) {
  const totalVentaCop = calculateCartTotal();
  let totalPagadoCop = 0;
  const pagosProcesados = (payload.pagos || []).map(p => {
    let rate = 1.0;
    if (p.moneda === 'USD') rate = parseFloat(payload.tasas?.USD) || 1;
    else if (p.moneda === 'VES') rate = parseFloat(payload.tasas?.VES) || 1;
    const base = p.monto_original * rate;
    totalPagadoCop += base;
    return { ...p, tasa_cambio: rate, monto_base: base };
  });
  const cambioCop = Math.max(0, totalPagadoCop - totalVentaCop);
  const tasaUsd = parseFloat(payload.tasas?.USD) || 0;

  showReceipt({
    venta_id: 'PENDIENTE ' + String(uid).slice(0, 6).toUpperCase(),
    resumen: {
      total_venta_cop: totalVentaCop,
      total_pagado_cop: totalPagadoCop,
      cambio_cop: cambioCop,
      cambio_usd: tasaUsd > 0 ? parseFloat((cambioCop / tasaUsd).toFixed(2)) : 0
    },
    detalles: STATE.cart.map(item => {
      const prod = STATE.products.find(p => p.id === item.producto_id);
      return { producto_id: item.producto_id, nombre: (prod ? prod.nombre : 'Producto') + (item.leche_nombre ? ' (' + item.leche_nombre + ')' : ''), cantidad: item.cantidad, subtotal: precioLinea(item, prod) * item.cantidad };
    }),
    pagos: pagosProcesados,
    advertencias: ['⏳ SIN CONEXIÓN: venta guardada en esta tablet. Se subirá sola cuando vuelva el internet. No borres los datos del navegador.']
  });
  titulosRecibo('⏳ Venta guardada sin internet', 'Se subirá sola al sistema cuando vuelva la conexión');
}

// Sube las ventas pendientes, en orden. Se llama al volver la conexión y cada 30 segundos.
let subiendoPendientes = false;
async function subirVentasPendientes() {
  if (subiendoPendientes || !navigator.onLine || ventasPendientes().length === 0) { pintarAvisoConexion(); return; }
  const auth = JSON.parse(sessionStorage.getItem('bf360_auth') || 'null');
  if (!auth || !auth.token) { pintarAvisoConexion(); return; } // hay que iniciar sesión primero

  subiendoPendientes = true;
  pintarAvisoConexion();
  let subidas = 0, rechazadas = 0;
  try {
    for (const venta of ventasPendientes()) {
      let res, data = {};
      try {
        res = await fetch('/api/ventas', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...venta.payload, uid: venta.uid, fecha_offline: venta.fecha })
        });
        data = await res.json().catch(() => ({}));
      } catch (e) {
        break; // todavía sin conexión: se reintenta luego
      }
      STATE.apiOnline = true;
      if (res.status === 201 || res.status === 200) {
        guardarLista(CLAVE_PENDIENTES, ventasPendientes().filter(v => v.uid !== venta.uid));
        subidas++;
      } else if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
        break; // sesión vencida o servidor con problemas: se reintenta después
      } else {
        // El servidor la rechazó (p. ej. turno ya cerrado, crédito sobre el límite): no se
        // pierde, pasa a la lista de "no se pudieron subir" para revisarla a mano.
        guardarLista(CLAVE_PENDIENTES, ventasPendientes().filter(v => v.uid !== venta.uid));
        const lista = ventasRechazadas();
        lista.push({ ...venta, error: data.error || ('Error ' + res.status), rechazada_en: new Date().toISOString() });
        guardarLista(CLAVE_RECHAZADAS, lista);
        rechazadas++;
      }
    }
  } finally {
    subiendoPendientes = false;
  }
  if (subidas) {
    showToast(`✅ ${subidas} venta(s) hechas sin internet ya se subieron al sistema.`, 'success');
    loadProductsFromAPI();
  }
  if (rechazadas) {
    showToast(`⚠️ ${rechazadas} venta(s) no se pudieron subir. Revísalas en el aviso de arriba.`, 'danger');
  }
  if ((subidas || rechazadas) && document.getElementById('tbody-historial')) loadHistorial();
  pintarAvisoConexion();
}

// Aviso fijo arriba: sin conexión, ventas pendientes y ventas que no se pudieron subir.
function pintarAvisoConexion() {
  const el = document.getElementById('aviso-conexion');
  if (!el) return;
  const pendientes = ventasPendientes().length;
  const rechazadas = ventasRechazadas().length;
  let html = '', clase = '';
  if (estaSinConexion()) {
    clase = 'aviso-rojo';
    html = `🔴 <strong>SIN CONEXIÓN</strong> — Puedes seguir vendiendo: las ventas se guardan en esta tablet y se subirán solas.` +
      (pendientes ? ` <span class="aviso-chip">${pendientes} pendiente(s)</span>` : '');
  } else if (pendientes) {
    clase = 'aviso-amarillo';
    html = subiendoPendientes
      ? `⏳ Subiendo ${pendientes} venta(s) hechas sin internet…`
      : `⏳ ${pendientes} venta(s) pendiente(s) de subir. <button type="button" onclick="subirVentasPendientes()">Subir ahora</button>`;
  }
  if (rechazadas) {
    clase = clase || 'aviso-amarillo';
    html += (html ? ' · ' : '') + `⚠️ ${rechazadas} venta(s) no se pudieron subir <button type="button" onclick="verVentasRechazadas()">Revisar</button>`;
  }
  el.className = clase;
  el.innerHTML = html;
  el.style.display = html ? 'block' : 'none';
}

window.subirVentasPendientes = subirVentasPendientes;

window.verVentasRechazadas = function () {
  const lista = ventasRechazadas();
  const fmt = (v) => Number(v || 0).toLocaleString('de-DE', { maximumFractionDigits: 2 });
  const filas = lista.map(v => `
    <div style="border:1px solid var(--border-glass); border-radius:10px; padding:10px; margin-bottom:8px;">
      <div><strong>${new Date(v.fecha).toLocaleString('es-VE', { timeZone: 'America/Caracas' })}</strong> · $${fmt(v.total)} COP</div>
      <div style="font-size:0.85rem; color:var(--text-muted);">${escHtml(v.resumen || '')}</div>
      <div style="font-size:0.85rem; color:var(--danger); margin:4px 0;">Motivo: ${escHtml(v.error || '')}</div>
      <button type="button" class="action-btn" style="padding:4px 10px; font-size:12px;" onclick="reintentarRechazada('${escHtml(v.uid)}')">Reintentar</button>
      <button type="button" class="action-btn" style="padding:4px 10px; font-size:12px; background:var(--danger); color:#fff; border:none;" onclick="descartarRechazada('${escHtml(v.uid)}')">Descartar</button>
    </div>`).join('');
  openGenericModal('Ventas que no se pudieron subir', `
    <p class="text-muted" style="margin-bottom:10px;">Estas ventas se hicieron sin internet y el sistema no las aceptó. Revisa el motivo: si la venta es válida, regístrala de nuevo a mano y luego descártala aquí.</p>
    ${filas || '<p>No hay ventas rechazadas.</p>'}`, () => closeGenericModal());
  DOM.btnSubmitGeneric.textContent = 'Cerrar';
};
window.reintentarRechazada = function (uid) {
  const lista = ventasRechazadas();
  const v = lista.find(x => x.uid === uid);
  if (!v) return;
  guardarLista(CLAVE_RECHAZADAS, lista.filter(x => x.uid !== uid));
  const { error, rechazada_en, ...venta } = v;
  guardarLista(CLAVE_PENDIENTES, [...ventasPendientes(), venta]);
  closeGenericModal();
  subirVentasPendientes();
};
window.descartarRechazada = function (uid) {
  if (!confirm('¿Descartar esta venta? Solo hazlo si ya la registraste a mano o si no era válida.')) return;
  guardarLista(CLAVE_RECHAZADAS, ventasRechazadas().filter(x => x.uid !== uid));
  closeGenericModal();
  pintarAvisoConexion();
};

// Conexión: el navegador avisa al perderla/recuperarla; además se reintenta cada 30 s.
window.addEventListener('offline', () => { STATE.apiOnline = false; pintarAvisoConexion(); });
window.addEventListener('online', () => { checkApiHealth(); setTimeout(subirVentasPendientes, 1500); });
setInterval(subirVentasPendientes, 30000);
// Pedir al navegador que no borre los datos guardados de la tablet (ventas pendientes)
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// 8. MOSTRAR RECIBO Y REINICIAR
function titulosRecibo(titulo = '¡Venta Procesada!', subtitulo = 'Transacción registrada exitosamente') {
  const t = document.getElementById('receipt-titulo');
  const s = document.getElementById('receipt-subtitulo');
  if (t) t.textContent = titulo;
  if (s) s.textContent = subtitulo;
}

function showReceipt(data) {
  closePaymentModal();
  titulosRecibo();

  DOM.receiptId.textContent = `#${data.venta_id}`;
  DOM.receiptDate.textContent = new Date().toLocaleString('es-ES');
  
  DOM.receiptItemsList.innerHTML = '';
  data.detalles.forEach(item => {
    const row = document.createElement('div');
    row.className = 'ticket-row';
    row.innerHTML = `
      <span>${item.nombre} x ${item.cantidad}</span>
      <span>$${item.subtotal.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span>
    `;
    DOM.receiptItemsList.appendChild(row);
  });

  DOM.receiptTotal.textContent = `$${data.resumen.total_venta_cop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP`;
  DOM.receiptPaid.textContent = `$${data.resumen.total_pagado_cop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP`;
  
  if (data.resumen.cambio_cop > 0.1) {
    DOM.receiptChangeRow.style.display = 'flex';
    DOM.receiptChange.innerHTML = `$${data.resumen.cambio_cop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP <span style="font-size:0.7rem; color:var(--color-muted); font-weight:normal;">(o $${data.resumen.cambio_usd.toFixed(2)} USD)</span>`;
  } else {
    DOM.receiptChangeRow.style.display = 'none';
  }

  DOM.receiptPaymentsList.innerHTML = '';
  data.pagos.forEach(p => {
    const row = document.createElement('div');
    row.className = 'ticket-row text-muted';
    const refText = p.referencia ? ` (Ref: ${p.referencia})` : '';
    row.innerHTML = `
      <span>${p.metodo_pago}${refText}</span>
      <span>${p.moneda} ${p.monto_original.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} (= $${p.monto_base.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP)</span>
    `;
    DOM.receiptPaymentsList.appendChild(row);
  });

  DOM.receiptAlertsContainer.innerHTML = '';
  if (data.advertencias && data.advertencias.length > 0) {
    data.advertencias.forEach(adv => {
      const div = document.createElement('div');
      div.className = 'alert-item alert-warning';
      div.innerHTML = `<i data-lucide="alert-triangle"></i> <span>${adv}</span>`;
      DOM.receiptAlertsContainer.appendChild(div);
    });
  }
  lucide.createIcons();
  DOM.receiptModal.classList.add('open');
}

function resetSale() {
  STATE.cart = [];
  renderCart();
  titulosRecibo();
  DOM.receiptModal.classList.remove('open');
}

// ============================================
// CORTESÍA GYM — el gimnasio paga SOLO el costo de los productos regalados.
// Se registra como venta a crédito al cliente "Gimnasio" por el valor del COSTO.
// ============================================
async function obtenerClienteGym() {
  const GYM_IDENT = 'GYM-0001';

  // 1. Buscar en caché local
  let cliente = (STATE.clientes || []).find(c => c.identificacion === GYM_IDENT || (c.nombre || '').toLowerCase() === 'gimnasio');
  if (cliente) return cliente.id;

  // 2. Buscar en el servidor (por si aún no está cargado)
  try {
    const res = await fetch('/api/clientes');
    if (res.ok) {
      const lista = await res.json();
      cliente = lista.find(c => c.identificacion === GYM_IDENT || (c.nombre || '').toLowerCase() === 'gimnasio');
      if (cliente) {
        STATE.clientes = lista;
        return cliente.id;
      }
    }
  } catch (e) { /* se intenta crear abajo */ }

  // 3. Crear el cliente "Gimnasio" automáticamente
  const res = await fetch('/api/clientes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nombre: 'Gimnasio', identificacion: GYM_IDENT, telefono: '', limite_credito: 0 })
  });
  const data = await res.json();
  if (res.status === 201 && data.cliente) {
    if (!Array.isArray(STATE.clientes)) STATE.clientes = [];
    STATE.clientes.push(data.cliente);
    return data.cliente.id;
  }
  throw new Error(data.error || 'No se pudo crear el cliente Gimnasio.');
}

async function submitCortesiaGym() {
  if (!hayTurnoAbierto()) { avisarSinTurno(); return; }
  if (!STATE.cart || STATE.cart.length === 0) {
    showToast('Agrega productos al carrito primero.', 'warning');
    return;
  }

  // Costo total = lo que el gimnasio debe pagar (costo por unidad × cantidad).
  let costoTotal = 0;
  STATE.cart.forEach(item => {
    const prod = STATE.products.find(p => p.id === item.producto_id);
    const costo = (item.costo_produccion_calculado !== undefined)
      ? parseFloat(item.costo_produccion_calculado)
      : (prod ? parseFloat(prod.costo_produccion) : 0);
    costoTotal += (costo || 0) * (parseFloat(item.cantidad) || 0);
  });

  if (costoTotal <= 0) {
    showToast('El costo total es $0. Revisa los costos de los productos.', 'warning');
    return;
  }

  const msg = `¿Registrar esta venta como CORTESÍA GYM?\n\nEl gimnasio quedará debiendo $${costoTotal.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP (solo el costo).`;
  if (!confirm(msg)) return;

  try {
    const clienteId = await obtenerClienteGym();

    const payload = {
      items: STATE.cart,
      pagos: [{ metodo_pago: 'Crédito', moneda: 'COP', monto_original: costoTotal, referencia: null }],
      tasas: { USD: STATE.tasas.USD, VES: STATE.tasas.VES },
      tipo_transaccion: 'Venta',
      cortesia_gym: true,
      notas: notasConCliente('Cortesía Gym (paga el gimnasio, solo costo)'),
      cliente_id: clienteId,
      uid: nuevoUidVenta(),
      espera_id: STATE.esperaActual ? STATE.esperaActual.id : undefined
    };

    if (estaSinConexion()) { guardarVentaPendiente(payload); return; }
    let res;
    try {
      res = await fetch('/api/ventas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (errRed) {
      STATE.apiOnline = false;
      guardarVentaPendiente(payload);
      return;
    }
    const data = await res.json();
    if (res.status === 201) {
      showReceipt(data);
      ventaCobradaDesdeEspera();
      await loadProductsFromAPI();
      if (typeof loadClientesData === 'function') loadClientesData();
      showToast('Cortesía Gym registrada. Quedó a crédito del gimnasio.', 'success');
    } else {
      alert(data.error || 'Error al registrar la cortesía gym.');
    }
  } catch (e) {
    console.error(e);
    alert('Error: ' + e.message);
  }
}

// ============================================
// 9. MÓDULO INVENTARIO
// ============================================

async function loadInventarioData() {
  try {
    const [insumosRes, mermasRes, productosRes, valRes] = await Promise.all([
      fetch('/api/insumos').then(r => { if (!r.ok) throw new Error(); return r.json() }),
      fetch('/api/mermas').then(r => { if (!r.ok) throw new Error(); return r.json() }),
      fetch('/api/productos').then(r => { if (!r.ok) throw new Error(); return r.json() }),
      fetch('/api/inventario/valorizacion').then(r => { if (!r.ok) return {}; return r.json() })
    ]);
    STATE.insumos = insumosRes;
    STATE.products = productosRes.productos.map(p => ({
        id: p.id,
        nombre: p.nombre,
        precio_venta: parseFloat(p.precio_venta),
        costo_produccion: parseFloat(p.costo_produccion),
        categoria: p.categoria || 'General',
        stock: p.stock_disponible || 0,
        stock_disponible: p.stock_disponible || 0,
        es_batido: p.es_batido ? 1 : 0,
        es_combinado: p.es_combinado ? true : false,
        usa_leche: !!p.usa_leche,
        recargo_combinado: Number(p.recargo_combinado) || 0,
        recargo_doble: Number(p.recargo_doble) || 0,
        receta_base_id: p.receta_base_id || null
    }));
    
    const valActual = document.getElementById('val-actual');
    const valRepos = document.getElementById('val-reposicion');
    const valIdeal = document.getElementById('val-ideal');
    if (valActual && valRes.Actual !== undefined) valActual.textContent = `$${valRes.Actual.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    if (valRepos && valRes.Reposición !== undefined) {
      const reposVal = valRes.Reposición;
      if (reposVal < 0) {
        // Excedente: el stock actual supera al fijo en general
        valRepos.textContent = `-$${Math.abs(reposVal).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
        valRepos.style.color = 'var(--success)';
        const sub = valRepos.closest('.kpi-data')?.querySelector('.kpi-sub');
        if (sub) sub.textContent = 'Excedente a favor (sobra stock)';
      } else {
        valRepos.textContent = `$${reposVal.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
        valRepos.style.color = 'var(--warning)';
        const sub = valRepos.closest('.kpi-data')?.querySelector('.kpi-sub');
        if (sub) sub.textContent = 'Para llegar al stock fijo';
      }
    }
    if (valIdeal && valRes['Stock Fijo'] !== undefined) valIdeal.textContent = `$${valRes['Stock Fijo'].toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;

    STATE._allInsumos = insumosRes;
    renderInsumosTable(insumosRes);
    // Reaplicar filtro de búsqueda si hay texto en el input
    const searchInsInput = document.getElementById('search-insumos-input');
    if (searchInsInput && searchInsInput.value.trim()) {
      const query = searchInsInput.value.toLowerCase();
      const filtered = insumosRes.filter(ins => ins.nombre.toLowerCase().includes(query));
      renderInsumosTable(filtered);
    }
    renderMermasTable(mermasRes);
    renderProductosTable(productosRes.productos || []);
  } catch (err) {
    console.error('Error cargando inventario:', err);
    showOfflineMessage('tbody-insumos', 13);
    showOfflineMessage('tbody-mermas', 5);
    showOfflineMessage('tbody-productos', 8);
  }
}

let ordenCompraItems = [];
let ordenSeleccionState = {}; // Selección del usuario (checkbox + cantidad) que se conserva al filtrar.

// Estado efectivo de un insumo: lo que el usuario eligió, o el sugerido por defecto.
// ============================================
// COMPRA POR PAQUETE: un insumo puede comprarse en paquetes (ej. agua: 1 paquete = 16 und).
// El inventario y el costo siguen en UNIDADES; en la orden de compra se pide y se recibe en
// paquetes y el sistema convierte (paquetes × unidades del paquete).
// ============================================
function uppDe(obj) { return parseFloat(obj && obj.unidades_por_paquete) || 0; }
function nombrePaq(obj, n = 2) {
  const base = (obj && obj.nombre_paquete) || 'paquete';
  if (n === 1) return base;
  return /[aeiouáéíóú]$/i.test(base) ? base + 's' : base + 'es';
}
const fmtNumOrden = (v) => (parseFloat(v) || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
// "2 paquetes (32 und)" o "32 und"
function textoCantidadPaquete(unidades, obj) {
  const upp = uppDe(obj);
  const und = `${fmtNumOrden(unidades)} ${(obj && obj.unidad_medida) || 'und'}`;
  if (!upp) return und;
  const paq = unidades / upp;
  return `${fmtNumOrden(paq)} ${nombrePaq(obj, paq)} (${und})`;
}

// Bloque del formulario de insumo para decir si se compra por paquete
function htmlPaqueteInsumo(prefijo, ins = {}) {
  const upp = uppDe(ins);
  return `
    <div class="form-group" style="margin-top:10px; padding:12px; background:rgba(29, 130, 153, 0.06); border:1px solid rgba(29, 130, 153, 0.25); border-radius:8px;">
      <label style="margin-bottom:6px;"><strong>📦 Se compra por paquete</strong> <span class="text-muted" style="font-weight:normal;">(opcional — ej. agua: 1 paquete = 16 unidades)</span></label>
      <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
        <div><label style="font-size:0.8rem;">Unidades que trae</label><input type="number" step="any" min="0" id="${prefijo}-upp" value="${upp || ''}" placeholder="Vacío = por unidad"></div>
        <div><label style="font-size:0.8rem;">Se llama</label><input type="text" id="${prefijo}-nombre-paq" value="${escHtml(ins.nombre_paquete || '')}" placeholder="paquete, caja, bulto…" maxlength="30"></div>
      </div>
      <small class="text-muted">El inventario sigue en unidades. En la orden de compra pides y recibes en paquetes y el sistema hace la conversión.</small>
    </div>`;
}
function leerPaqueteInsumo(prefijo) {
  return {
    unidades_por_paquete: parseFloat(document.getElementById(`${prefijo}-upp`)?.value) || 0,
    nombre_paquete: (document.getElementById(`${prefijo}-nombre-paq`)?.value || '').trim()
  };
}

// ---------- Orden de compra multimoneda ----------
// Moneda de cada cuenta de pago (la que descuenta tesorería)
const MONEDA_CUENTA_OC = { 'Efectivo COP': 'COP', 'Dueño': 'COP', 'Bancolombia': 'COP', 'Pago Móvil': 'VES', 'Binance': 'USD', 'Efectivo USD': 'USD', 'Zelle': 'USD' };
const monedaCuentaOC = (m) => MONEDA_CUENTA_OC[m] || 'COP';
function fmtMon(v, mon) {
  const n = parseFloat(v) || 0;
  if (mon === 'USD') return 'US$' + n.toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (mon === 'VES') return 'Bs ' + n.toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return '$' + n.toLocaleString('es-CO', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}
const tasaDiaOC = (mon) => mon === 'COP' ? 1 : (parseFloat((STATE.tasasRef || {})[mon]) || 0);
const monedaPreciosOC = () => document.getElementById('oc-moneda-precios')?.value || 'COP';
function tasaPreciosOC() {
  const m = monedaPreciosOC();
  return m === 'COP' ? 1 : (parseFloat(document.getElementById('oc-tasa-precios')?.value) || 0);
}
// Precio unitario del insumo en la moneda de los precios (el escrito, o el costo del inventario convertido)
function precioOC(item) {
  const st = estadoOrdenItem(item);
  if (st.precio !== undefined && st.precio !== '') return parseFloat(st.precio) || 0;
  const t = tasaPreciosOC();
  const costo = parseFloat(item.costo_unitario) || 0;
  if (monedaPreciosOC() === 'COP') return costo;
  return t > 0 ? Math.round(costo / t * 100) / 100 : 0;
}
window.cambiarMonedaPreciosOC = function () {
  const m = monedaPreciosOC();
  const grupo = document.getElementById('oc-tasa-grupo');
  if (grupo) grupo.style.display = m === 'COP' ? 'none' : '';
  const lbl = document.getElementById('oc-tasa-mon');
  if (lbl) lbl.textContent = m;
  const inp = document.getElementById('oc-tasa-precios');
  if (inp && m !== 'COP') inp.value = tasaDiaOC(m) || '';
  const th = document.getElementById('oc-th-precio');
  if (th) th.textContent = `Precio Unit. (${m})`;
  // Cambió la moneda: los precios escritos ya no valen, se vuelven a calcular desde el inventario
  for (const k of Object.keys(ordenSeleccionState)) delete ordenSeleccionState[k].precio;
  document.querySelectorAll('#tbody-orden .orden-precio').forEach(i => { i.value = ''; i.dataset.editado = ''; });
  if (m !== 'COP' && !tasaDiaOC(m)) showToast('No hay tasa del día: escribe la tasa a mano.', 'warning');
  renderOrdenCompraTable();
};

function estadoOrdenItem(item) {
  const st = ordenSeleccionState[String(item.id)];
  return st || { checked: (item.por_comprar > 0), qty: '' };
}

// Guarda en el estado lo que hay actualmente en una fila (checkbox + cantidad).
function guardarEstadoFila(tr) {
  const chk = tr.querySelector('.chk-orden-item');
  const qty = tr.querySelector('.orden-qty');
  const precio = tr.querySelector('.orden-precio');
  if (!chk) return;
  const antes = ordenSeleccionState[chk.dataset.id] || {};
  ordenSeleccionState[chk.dataset.id] = { checked: chk.checked, qty: qty ? qty.value : '',
    precio: precio && precio.dataset.editado ? precio.value : antes.precio };
}

window.loadOrdenCompra = async function() {
  const tbody = document.getElementById('tbody-orden');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="8" class="loading-cell">Calculando orden...</td></tr>';
  try {
    const res = await fetch('/api/inventario/orden-compra');
    if (!res.ok) throw new Error('Error al generar la orden');
    const data = await res.json();
    // Mostrar TODOS los insumos: el usuario decide qué comprar y la cantidad.
    ordenCompraItems = data.items || [];
    ordenSeleccionState = {}; // Reinicia la selección al cargar una orden nueva.
    renderOrdenCompraTable();
    await cargarProveedoresOC();
    loadHistorialCompras();
  } catch (err) {
    console.error('Error cargando orden de compra:', err);
    tbody.innerHTML = '<tr><td colspan="8" class="loading-cell" style="color:var(--danger);">Error al generar la orden. Inténtalo de nuevo.</td></tr>';
  }
};

function renderOrdenCompraTable() {
  const tbody = document.getElementById('tbody-orden');
  const chkTodos = document.getElementById('chk-orden-todos');
  if (!tbody) return;

  // Guarda el estado actual (checkboxes y cantidades) antes de volver a dibujar la tabla,
  // así al buscar/filtrar no se pierde lo que el usuario ya seleccionó.
  tbody.querySelectorAll('tr').forEach(guardarEstadoFila);

  const searchTerm = (document.getElementById('search-orden-input')?.value || '').toLowerCase().trim();
  const soloFaltantes = !!document.getElementById('orden-solo-faltantes')?.checked;
  const soloMarcados = !!document.getElementById('orden-solo-marcados')?.checked;
  const hayFiltro = searchTerm || soloFaltantes || soloMarcados;
  const itemsFiltrados = ordenCompraItems.filter(i =>
    (!searchTerm || (i.nombre || '').toLowerCase().includes(searchTerm)) &&
    (!soloFaltantes || i.por_comprar > 0) &&
    (!soloMarcados || estadoOrdenItem(i).checked));

  if (itemsFiltrados.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="loading-cell">' + (hayFiltro ? 'Ningún insumo cumple el filtro.' : 'No hay insumos registrados.') + '</td></tr>';
    if (chkTodos) chkTodos.checked = false;
    updateOrdenTotal();
    return;
  }

  tbody.innerHTML = itemsFiltrados.map((item) => {
    const sugerido = item.por_comprar;
    const sugeridoTxt = sugerido > 0 ? ('+' + sugerido) : String(sugerido);
    const sugeridoColor = sugerido > 0 ? 'var(--warning)' : (sugerido < 0 ? 'var(--success)' : 'var(--color-muted)');
    // Por paquete: la cantidad se escribe en paquetes (se sugieren los paquetes completos que hacen falta)
    const upp = uppDe(item);
    const ph = sugerido > 0 ? (upp ? Math.ceil(sugerido / upp) : sugerido) : '';
    const sugeridoPaq = upp && sugerido > 0 ? `<div class="text-muted" style="font-size:0.75rem; font-weight:normal;">≈ ${fmtNumOrden(Math.ceil(sugerido / upp))} ${nombrePaq(item, Math.ceil(sugerido / upp))}</div>` : '';
    const sel = estadoOrdenItem(item);
    const checked = sel.checked;
    const qtyVal = sel.qty || '';
    const monP = monedaPreciosOC();
    const precio = precioOC(item);
    return `<tr class="${checked ? 'oc-fila-sel' : ''}">
      <td><input type="checkbox" class="chk-orden-item" data-id="${item.id}" ${checked ? 'checked' : ''}></td>
      <td><strong>${item.nombre}</strong>${upp ? `<div class="text-muted" style="font-size:0.75rem;">📦 ${nombrePaq(item, 1)} de ${fmtNumOrden(upp)} ${item.unidad_medida}</div>` : ''}</td>
      <td>${item.stock_actual} ${item.unidad_medida}</td>
      <td>${item.stock_fijo} ${item.unidad_medida}</td>
      <td style="color:${sugeridoColor}; font-weight:bold;">${sugeridoTxt} ${item.unidad_medida}${sugeridoPaq}</td>
      <td><input type="number" class="orden-qty" data-id="${item.id}" value="${qtyVal}" min="0" step="any" placeholder="${ph}" style="width:100px; background: var(--bg-sunken); border:1px solid var(--border-glass); border-radius:6px; padding:6px 8px; color:var(--color-text); font-family:var(--font-title);">
        ${upp ? `<div class="text-muted orden-qty-und" style="font-size:0.75rem;">${nombrePaq(item)}</div>` : ''}</td>
      <td><input type="number" class="orden-precio" data-id="${item.id}" value="${precio}" min="0" step="any" ${sel.precio !== undefined && sel.precio !== '' ? 'data-editado="1"' : ''} title="Precio por unidad en ${monP}" style="width:110px; background: var(--bg-sunken); border:1px solid var(--border-glass); border-radius:6px; padding:6px 8px; color:var(--color-text); font-family:var(--font-title);">
        <div class="text-muted orden-precio-paq" style="font-size:0.75rem;">${upp ? `${fmtMon(precio * upp, monP)} el ${nombrePaq(item, 1)}` : (monP !== 'COP' ? '≈ ' + fmtMon(precio * tasaPreciosOC(), 'COP') : '')}</div></td>
      <td class="orden-item-total" style="font-weight:bold; color:var(--success);">$0</td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('.chk-orden-item').forEach(chk => chk.addEventListener('change', (e) => {
    const tr = e.target.closest('tr');
    tr.classList.toggle('oc-fila-sel', e.target.checked);
    guardarEstadoFila(tr);
    updateOrdenTotal();
  }));
  tbody.querySelectorAll('.orden-qty').forEach(inp => inp.addEventListener('input', (e) => {
    guardarEstadoFila(e.target.closest('tr'));
    updateOrdenTotal();
  }));
  tbody.querySelectorAll('.orden-precio').forEach(inp => inp.addEventListener('input', (e) => {
    e.target.dataset.editado = '1';
    guardarEstadoFila(e.target.closest('tr'));
    updateOrdenTotal();
  }));

  if (chkTodos) {
    chkTodos.checked = false;
    chkTodos.onchange = () => {
      tbody.querySelectorAll('.chk-orden-item').forEach(c => { c.checked = chkTodos.checked; c.closest('tr').classList.toggle('oc-fila-sel', c.checked); });
      tbody.querySelectorAll('tr').forEach(guardarEstadoFila);
      updateOrdenTotal();
    };
  }

  updateOrdenTotal();
}

function updateOrdenTotal() {
  const tbody = document.getElementById('tbody-orden');
  const valTotal = document.getElementById('val-total-orden');
  let total = 0;
  let numItems = 0;

  // Calcula el total sobre TODA la selección (incluye items ocultos por el filtro).
  ordenCompraItems.forEach(item => {
    const st = estadoOrdenItem(item);
    if (!st.checked) return;
    const cantidad = (parseFloat(st.qty) || 0) * (uppDe(item) || 1);
    if (cantidad <= 0) return;
    numItems++;
    total += cantidad * precioOC(item);
  });
  const monP = monedaPreciosOC();
  const tasaP = tasaPreciosOC();
  const resumenItems = document.getElementById('orden-resumen-items');
  if (resumenItems) resumenItems.textContent = String(numItems);

  // Refresca la celda de subtotal de cada fila visible.
  if (tbody) {
    tbody.querySelectorAll('tr').forEach(tr => {
      const chk = tr.querySelector('.chk-orden-item');
      const qty = tr.querySelector('.orden-qty');
      if (!chk || !qty) return;
      const item = ordenCompraItems.find(o => String(o.id) === chk.dataset.id);
      if (!item) return;
      const upp = uppDe(item);
      const cantidad = (parseFloat(qty.value) || 0) * (upp || 1);
      const precio = precioOC(item);
      const subtotal = cantidad * precio;
      const und = tr.querySelector('.orden-qty-und');
      if (und) und.textContent = cantidad > 0 ? `${nombrePaq(item)} = ${fmtNumOrden(cantidad)} ${item.unidad_medida}` : nombrePaq(item);
      const paq = tr.querySelector('.orden-precio-paq');
      if (paq) paq.textContent = upp ? `${fmtMon(precio * upp, monP)} el ${nombrePaq(item, 1)}` : (monP !== 'COP' ? '≈ ' + fmtMon(precio * tasaP, 'COP') : '');
      const cell = tr.querySelector('.orden-item-total');
      if (cell) cell.textContent = fmtMon(subtotal, monP);
    });
  }

  if (valTotal) valTotal.textContent = fmtMon(total, monP);
  const valCop = document.getElementById('val-total-orden-cop');
  if (valCop) valCop.textContent = monP !== 'COP' ? (tasaP > 0 ? `≈ ${fmtMon(total * tasaP, 'COP')} COP (tasa ${fmtNumOrden(tasaP)})` : 'Falta la tasa') : '';
  return total * (monP === 'COP' ? 1 : tasaP); // en pesos
}

function getOrdenSeleccion() {
  const items = [];
  // Lee la selección COMPLETA (incluye items ocultos por el filtro del buscador).
  ordenCompraItems.forEach(item => {
    const st = estadoOrdenItem(item);
    if (!st.checked) return;
    const upp = uppDe(item);
    // Siempre se manda en UNIDADES (lo que suma al inventario); por_paquete guarda el paquete en la orden
    const cantidad = (parseFloat(st.qty) || 0) * (upp || 1);
    if (cantidad <= 0) return;
    const precio = precioOC(item);
    items.push({ insumo_id: item.id, cantidad, costo_original: precio, costo_unitario: precio * tasaPreciosOC(), por_paquete: upp > 0 });
  });
  return items;
}

window.confirmarOrdenCompra = async function() {
  const items = getOrdenSeleccion();
  if (items.length === 0) {
    showToast('Selecciona al menos un insumo para comprar.', 'warning');
    return;
  }

  const metodo_pago = document.getElementById('orden-metodo').value;
  const moneda = metodo_pago === 'Mixto' ? 'COP' : monedaCuentaOC(metodo_pago);
  const tasa_cambio = tasaDiaOC(moneda) || 1;
  const moneda_precios = monedaPreciosOC();
  const tasa_precios = tasaPreciosOC();
  if (moneda_precios !== 'COP' && !(tasa_precios > 0)) { showToast(`Escribe la tasa: cuántos pesos vale 1 ${moneda_precios}.`, 'warning'); return; }
  const proveedor_id = document.getElementById('orden-proveedor')?.value || '';
  const notas = (document.getElementById('orden-notas')?.value || '').trim();
  const proveedor = proveedoresOC.find(p => String(p.id) === String(proveedor_id));
  const total = updateOrdenTotal();

  const lista = items.map(it => {
    const ins = ordenCompraItems.find(o => o.id === it.insumo_id);
    const nombre = ins ? ins.nombre : ('Insumo #' + it.insumo_id);
    const subtotal = it.cantidad * it.costo_original;
    return `<div style="display:flex; justify-content:space-between; margin-bottom:6px;"><span>${nombre} × ${ins ? textoCantidadPaquete(it.cantidad, ins) : it.cantidad}</span><strong>${fmtMon(subtotal, moneda_precios)}</strong></div>`;
  }).join('');

  openGenericModal('Confirmar Compra', `
    <p class="text-muted" style="margin-bottom:12px;">¿Confirmas esta orden de compra? Se registrará la compra; la plata se descontará y la mercancía se sumará al inventario cuando la recibas.</p>
    <div style="max-height:240px; overflow-y:auto;">${lista}</div>
    <div style="display:flex; justify-content:space-between; border-top:1px solid var(--border-glass); padding-top:10px; margin-top:10px; font-size:1.15em; font-weight:800;">
      <span>Total</span><span style="color:var(--success);">${fmtMon(total / (tasa_precios || 1), moneda_precios)}</span>
    </div>
    ${moneda_precios !== 'COP' ? `<div class="text-muted" style="text-align:right; font-size:0.85rem;">≈ ${fmtMon(total, 'COP')} COP con tasa ${fmtNumOrden(tasa_precios)}</div>` : ''}
    <div class="text-muted" style="margin-top:8px; font-size:0.8rem;">Proveedor: <strong>${proveedor ? escHtml(proveedor.nombre) : 'sin proveedor'}</strong> · Pago: ${metodo_pago === 'Mixto' ? 'varias cuentas (se define al recibir)' : `${metodo_pago} (${moneda})`}</div>
    ${notas ? `<div class="text-muted" style="margin-top:4px; font-size:0.8rem;">Notas: ${escHtml(notas)}</div>` : ''}
  `, async () => {
    const btn = DOM.btnSubmitGeneric;
    btn.disabled = true;
    btn.innerHTML = '<i data-lucide="loader" class="spin"></i> Procesando...';
    lucide.createIcons();
    try {
      const res = await fetch('/api/inventario/orden-compra/confirmar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ metodo_pago, moneda, tasa_cambio, items, proveedor_id: proveedor_id || null, notas, moneda_precios, tasa_precios })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al confirmar la compra');
      closeGenericModal();
      showToast(data.mensaje || 'Orden de compra registrada correctamente.', 'success');
      const notasInp = document.getElementById('orden-notas');
      if (notasInp) notasInp.value = '';
      await loadOrdenCompra();
      await loadInventarioData();
      // Queda lista para imprimir o mandar al proveedor
      if (data.id) verDetalleOrdenCompra(data.id);
    } catch (e) {
      alert('Error: ' + e.message);
      btn.disabled = false;
      btn.innerHTML = '<i data-lucide="check"></i> Guardar';
      lucide.createIcons();
    }
  });
};

window.loadHistorialCompras = async function() {
  const tbody = document.getElementById('tbody-historial-compras');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="8" class="loading-cell">Cargando historial...</td></tr>';
  const resumen = document.getElementById('oc-hist-resumen');
  try {
    // Filtros (las fechas van como inicio/fin del día LOCAL, en ISO)
    const q = new URLSearchParams();
    const estado = document.getElementById('oc-hist-estado')?.value;
    const prov = document.getElementById('oc-hist-proveedor')?.value;
    const desde = document.getElementById('oc-hist-desde')?.value;
    const hasta = document.getElementById('oc-hist-hasta')?.value;
    if (estado) q.set('estado', estado);
    if (prov) q.set('proveedor_id', prov);
    if (desde) q.set('desde', new Date(desde + 'T00:00:00').toISOString());
    if (hasta) { const h = new Date(hasta + 'T00:00:00'); h.setDate(h.getDate() + 1); q.set('hasta', h.toISOString()); }
    const res = await fetch('/api/inventario/ordenes-compra' + (q.toString() ? '?' + q : ''));
    if (!res.ok) throw new Error('Error al cargar el historial');
    const ordenes = await res.json();
    if (ordenes.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="loading-cell">${q.toString() ? 'No hay órdenes con esos filtros.' : 'No hay órdenes de compra registradas.'}</td></tr>`;
      if (resumen) resumen.textContent = '';
      return;
    }
    let totalLista = 0, pendientes = 0;
    tbody.innerHTML = ordenes.map(o => {
      const fecha = o.fecha ? new Date(o.fecha).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
      const hora = o.fecha ? new Date(o.fecha).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '';
      const recibida = ordenRecibida(o);
      if (!recibida) pendientes++;
      totalLista += parseFloat(o.total_cop) || 0;
      const estadoHtml = recibida
        ? '<span class="status-pill status-ok">Recibida</span>'
        : '<span class="status-pill status-warn">Pendiente</span>';
      const btnRecibir = recibida ? '' : `<button class="table-btn btn-restock" onclick="recibirOrdenCompra(${o.id})">Recibir</button>`;
      return `<tr>
        <td><span class="oc-num">${o.numero || numeroOrdenOC(o.id)}</span></td>
        <td>${fecha}<div class="text-muted" style="font-size:0.75rem;">${hora}</div></td>
        <td>${o.proveedor_nombre ? escHtml(o.proveedor_nombre) : '<span class="text-muted">—</span>'}${o.notas ? `<div class="text-muted" style="font-size:0.75rem; max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escHtml(o.notas)}">📝 ${escHtml(o.notas)}</div>` : ''}</td>
        <td>${o.num_items || 0}</td>
        <td>${escHtml(o.metodo_pago === 'Mixto' ? 'Varias cuentas' : o.metodo_pago)}<div class="text-muted" style="font-size:0.75rem;">${o.moneda_precios && o.moneda_precios !== 'COP' ? 'Precios en ' + escHtml(o.moneda_precios) : escHtml(o.moneda)}</div></td>
        <td class="font-outfit" style="color:var(--success); text-align:right; font-weight:700;">$${fmtNumOrden(o.total_cop)}</td>
        <td>${estadoHtml}</td>
        <td style="text-align:right; white-space:nowrap;">
          <button class="table-btn btn-edit" onclick="verDetalleOrdenCompra(${o.id})" title="Ver detalle">Ver</button>
          <button class="table-btn" onclick="imprimirOrdenCompra(${o.id})" title="Imprimir o guardar en PDF">🖨️</button>
          ${btnRecibir}
          <button class="table-btn btn-danger" onclick="borrarOrdenCompra(${o.id})" style="background:var(--danger); color:#fff; border:none;" title="Borrar">🗑️</button>
        </td>
      </tr>`;
    }).join('');
    if (resumen) resumen.textContent = `${ordenes.length} orden${ordenes.length === 1 ? '' : 'es'} · ${pendientes} pendiente${pendientes === 1 ? '' : 's'} por recibir · Total $${fmtNumOrden(totalLista)}${ordenes.length >= 200 ? ' (se muestran las 200 más recientes: usa las fechas para ver más atrás)' : ''}`;
    window.filtrarTabla('search-historial-input', 'tbody-historial-compras');
  } catch (e) {
    tbody.innerHTML = '<tr><td colspan="8" class="loading-cell" style="color:var(--danger);">Error al cargar el historial.</td></tr>';
    if (resumen) resumen.textContent = '';
  }
};

// ============================================
// PROVEEDORES
// ============================================
let proveedoresOC = [];

window.cargarProveedoresOC = async function() {
  try {
    const res = await fetch('/api/inventario/proveedores');
    if (!res.ok) return;
    proveedoresOC = await res.json();
  } catch (e) { return; }
  const opciones = proveedoresOC.map(p => `<option value="${p.id}">${escHtml(p.nombre)}</option>`).join('');
  const selOrden = document.getElementById('orden-proveedor');
  if (selOrden) {
    const actual = selOrden.value;
    selOrden.innerHTML = '<option value="">— Sin proveedor —</option>' + opciones;
    if (proveedoresOC.some(p => String(p.id) === actual)) selOrden.value = actual;
  }
  const selHist = document.getElementById('oc-hist-proveedor');
  if (selHist) {
    const actual = selHist.value;
    selHist.innerHTML = '<option value="">Todos los proveedores</option>' + opciones;
    if (proveedoresOC.some(p => String(p.id) === actual)) selHist.value = actual;
  }
};

window.gestionarProveedores = async function(editarId = null) {
  await cargarProveedoresOC();
  const ed = editarId ? proveedoresOC.find(p => p.id === editarId) : null;
  const lista = proveedoresOC.length
    ? proveedoresOC.map(p => `
        <div class="prov-item">
          <div class="prov-info">
            <strong>${escHtml(p.nombre)}</strong>
            <small>${[p.nit ? 'NIT ' + escHtml(p.nit) : '', p.telefono ? '📞 ' + escHtml(p.telefono) : '', p.contacto ? escHtml(p.contacto) : ''].filter(Boolean).join(' · ') || 'Sin datos de contacto'}${p.num_ordenes ? ` · ${p.num_ordenes} orden${p.num_ordenes === 1 ? '' : 'es'}` : ''}</small>
          </div>
          <button class="table-btn btn-edit" onclick="gestionarProveedores(${p.id})">Editar</button>
          <button class="table-btn" onclick="borrarProveedorOC(${p.id})" style="background:var(--danger); color:#fff; border:none;">Borrar</button>
        </div>`).join('')
    : '<div class="text-muted" style="padding:14px; text-align:center;">Aún no tienes proveedores. Agrega el primero abajo.</div>';
  const v = (k) => ed && ed[k] ? escHtml(ed[k]) : '';
  openGenericModal('Proveedores', `
    <div class="prov-lista">${lista}</div>
    <h4 style="margin:0 0 10px;">${ed ? `Editar: ${escHtml(ed.nombre)}` : '➕ Nuevo proveedor'}</h4>
    <div class="form-group"><label>Nombre *</label><input type="text" id="prov-nombre" maxlength="120" value="${v('nombre')}" placeholder="Ej: Frutas Don José"></div>
    <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
      <div class="form-group"><label>Teléfono / WhatsApp</label><input type="tel" id="prov-telefono" maxlength="40" value="${v('telefono')}" placeholder="Ej: 3001234567"></div>
      <div class="form-group"><label>NIT / Cédula</label><input type="text" id="prov-nit" maxlength="40" value="${v('nit')}"></div>
    </div>
    <div class="form-group"><label>Persona de contacto</label><input type="text" id="prov-contacto" maxlength="120" value="${v('contacto')}"></div>
    <div class="form-group"><label>Notas</label><input type="text" id="prov-notas" maxlength="500" value="${v('notas')}" placeholder="Ej: entrega martes y viernes"></div>
    ${ed ? '<button class="action-btn secondary" type="button" onclick="gestionarProveedores()" style="margin-top:4px;">Cancelar edición</button>' : ''}
  `, async () => {
    const payload = {
      nombre: document.getElementById('prov-nombre').value,
      telefono: document.getElementById('prov-telefono').value,
      nit: document.getElementById('prov-nit').value,
      contacto: document.getElementById('prov-contacto').value,
      notas: document.getElementById('prov-notas').value
    };
    if (!payload.nombre.trim()) { showToast('Escribe el nombre del proveedor.', 'warning'); return; }
    try {
      const res = await fetch(ed ? `/api/inventario/proveedores/${ed.id}` : '/api/inventario/proveedores', {
        method: ed ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo guardar');
      showToast(data.mensaje || 'Proveedor guardado.', 'success');
      // Si se creó uno nuevo, queda elegido en la orden
      if (!ed && data.proveedor) {
        await cargarProveedoresOC();
        const sel = document.getElementById('orden-proveedor');
        if (sel) sel.value = String(data.proveedor.id);
      }
      gestionarProveedores();
    } catch (e) {
      showToast(e.message, 'danger');
    }
  });
  DOM.btnSubmitGeneric.innerHTML = `<i data-lucide="save"></i> ${ed ? 'Guardar cambios' : 'Agregar proveedor'}`;
  lucide.createIcons();
};

window.borrarProveedorOC = async function(id) {
  const p = proveedoresOC.find(x => x.id === id);
  if (!p || !confirm(`¿Borrar el proveedor "${p.nombre}"?${p.num_ordenes ? ' Sus órdenes anteriores conservan el nombre.' : ''}`)) return;
  try {
    const res = await fetch(`/api/inventario/proveedores/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'No se pudo borrar');
    showToast('Proveedor borrado.', 'success');
    gestionarProveedores();
  } catch (e) {
    showToast(e.message, 'danger');
  }
};

// ============================================
// DOCUMENTO DE LA ORDEN: ver, imprimir / PDF y WhatsApp
// ============================================
const NEGOCIO_OC = 'Barra Fit 360';
const numeroOrdenOC = (id) => 'OC-' + String(id).padStart(6, '0');
function ordenRecibida(o) {
  const r = o && o.recibida;
  return r === true || r === 1 || r === '1' || r === 't' || r === 'true' || r === 'TRUE';
}
// Cada renglón de la orden ya calculado (recibida: lo que llegó y lo que se pagó; si no, lo pedido)
// Moneda y tasa en que se muestran los precios de una orden guardada
const monDocOC = (o) => (o && o.moneda_precios && o.moneda_precios !== 'COP') ? o.moneda_precios : 'COP';
const tasaDocOC = (o) => monDocOC(o) === 'COP' ? 1 : (parseFloat(o.tasa_precios) || 1);
function pagosDeOC(o) {
  try { const p = typeof o.pagos === 'string' ? JSON.parse(o.pagos) : o.pagos; return Array.isArray(p) ? p : []; } catch (e) { return []; }
}
function textoPagosOC(o) {
  const p = pagosDeOC(o);
  if (p.length) return p.map(x => `${escHtml(x.metodo_pago)}: ${fmtMon(x.monto_original, x.moneda)}`).join('<br>');
  return o.metodo_pago === 'Mixto' ? 'Varias cuentas (se define al recibir)' : `${escHtml(o.metodo_pago)} (${escHtml(o.moneda)})`;
}

function lineasOrdenOC(items) {
  return (items || []).map(it => {
    const recibido = it.cantidad_recibida !== null && it.cantidad_recibida !== undefined && it.costo_real !== null && it.costo_real !== undefined;
    const cant = recibido ? parseFloat(it.cantidad_recibida) : parseFloat(it.cantidad);
    const costo = recibido ? parseFloat(it.costo_real) : parseFloat(it.costo_unitario);
    return {
      ...it, recibido, cant, costo, monto: recibido ? cant * costo : parseFloat(it.monto_cop) || cant * costo,
      cantTxt: textoCantidadPaquete(cant, it),
      cambioCosto: recibido && Math.abs(parseFloat(it.costo_real) - parseFloat(it.costo_unitario)) > 0.0001,
      difCant: recibido && Math.abs(parseFloat(it.cantidad_recibida) - parseFloat(it.cantidad)) > 0.0001
    };
  });
}
async function traerOrdenOC(id) {
  const res = await fetch('/api/inventario/ordenes-compra/' + id);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Error al obtener la orden');
  data.orden.numero = data.orden.numero || numeroOrdenOC(data.orden.id);
  return data;
}

window.verDetalleOrdenCompra = async function(id) {
  try {
    const { orden: o, items } = await traerOrdenOC(id);
    const lineas = lineasOrdenOC(items);
    const recibida = ordenRecibida(o);
    const filas = lineas.map((l, i) => `
      <tr>
        <td class="text-muted">${i + 1}</td>
        <td><strong>${escHtml(l.nombre)}</strong>
          ${l.difCant ? `<div class="text-muted" style="font-size:0.75rem;">Pedido: ${textoCantidadPaquete(l.cantidad, l)}</div>` : ''}
          ${l.cambioCosto ? `<div class="text-muted" style="font-size:0.75rem;">Costo c/u: pedido $${fmtNumOrden(l.costo_unitario)} → pagado <span style="color:${l.costo_real > l.costo_unitario ? 'var(--danger)' : 'var(--success)'};">$${fmtNumOrden(l.costo_real)}</span></div>` : ''}</td>
        <td>${l.cantTxt}</td>
        <td class="num">${fmtMon(l.costo / tasaDocOC(o), monDocOC(o))}</td>
        <td class="num"><strong>${fmtMon(l.monto / tasaDocOC(o), monDocOC(o))}</strong></td>
      </tr>`).join('');
    openGenericModal(`Orden de Compra ${o.numero}`, `
      <div class="oc-doc-cab">
        <div><div class="k">Fecha</div>${o.fecha ? new Date(o.fecha).toLocaleString() : '—'}</div>
        <div><div class="k">Estado</div>${recibida ? '<span class="status-pill status-ok">Recibida</span>' : '<span class="status-pill status-warn">Pendiente por recibir</span>'}</div>
        <div><div class="k">Proveedor</div>${o.proveedor_nombre ? `<strong>${escHtml(o.proveedor_nombre)}</strong>${o.proveedor_telefono ? `<div class="text-muted">📞 ${escHtml(o.proveedor_telefono)}</div>` : ''}` : '<span class="text-muted">Sin proveedor</span>'}</div>
        <div><div class="k">Pago</div>${textoPagosOC(o)}</div>
      </div>
      <div style="max-height:280px; overflow-y:auto;">
        <table class="oc-doc-tabla">
          <thead><tr><th>#</th><th>Insumo</th><th>Cantidad</th><th class="num">Valor unit.</th><th class="num">Subtotal</th></tr></thead>
          <tbody>${filas}</tbody>
        </table>
      </div>
      <div style="display:flex; justify-content:space-between; border-top:1px solid var(--border-glass); padding-top:10px; margin-top:10px; font-size:1.15em; font-weight:800;">
        <span>Total${recibida ? ' pagado' : ''}</span><span style="color:var(--success);">${fmtMon(o.total_cop / tasaDocOC(o), monDocOC(o))}</span>
      </div>
      ${monDocOC(o) !== 'COP' ? `<div class="text-muted" style="text-align:right; font-size:0.85rem;">≈ ${fmtMon(o.total_cop, 'COP')} COP con tasa ${fmtNumOrden(tasaDocOC(o))}</div>` : ''}
      ${o.notas ? `<div style="margin-top:10px; padding:8px 10px; border-radius:8px; background:rgba(16, 42, 52, 0.04); font-size:0.85rem;">📝 ${escHtml(o.notas)}</div>` : ''}
      <div class="oc-acciones">
        <button class="action-btn secondary" type="button" onclick="enviarOrdenWhatsApp(${o.id})"><i data-lucide="message-circle"></i> Enviar por WhatsApp</button>
        ${recibida ? '' : `<button class="action-btn secondary" type="button" onclick="closeGenericModal(); recibirOrdenCompra(${o.id})"><i data-lucide="package-check"></i> Recibir mercancía</button>`}
      </div>
    `, () => imprimirOrdenCompra(o.id));
    DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="printer"></i> Imprimir / PDF';
    lucide.createIcons();
  } catch (e) {
    alert('Error: ' + e.message);
  }
};

// Documento formal (fondo blanco) para imprimir o guardar como PDF desde el diálogo de impresión
function htmlDocumentoOrden(o, items) {
  const lineas = lineasOrdenOC(items);
  const recibida = ordenRecibida(o);
  const dinero = (v) => '$ ' + (parseFloat(v) || 0).toLocaleString('es-CO', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const fecha = o.fecha ? new Date(o.fecha) : new Date();
  const filas = lineas.map((l, i) => `
    <tr>
      <td class="c">${i + 1}</td>
      <td>${escHtml(l.nombre)}${l.difCant ? `<div class="sub">Pedido: ${textoCantidadPaquete(l.cantidad, l)}</div>` : ''}</td>
      <td>${l.cantTxt}</td>
      <td class="r">${monDocOC(o) === 'COP' ? dinero(l.costo) : fmtMon(l.costo / tasaDocOC(o), monDocOC(o))}</td>
      <td class="r">${monDocOC(o) === 'COP' ? dinero(l.monto) : fmtMon(l.monto / tasaDocOC(o), monDocOC(o))}</td>
    </tr>`).join('');
  const dato = (k, v) => v ? `<div><span class="k">${k}</span> ${escHtml(v)}</div>` : '';
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>${o.numero} — ${NEGOCIO_OC}</title>
<style>
  @page { size: letter; margin: 14mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Segoe UI', Arial, sans-serif; color: #1f2937; margin: 0; font-size: 12.5px; }
  .cab { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #1d8299; padding-bottom: 14px; margin-bottom: 18px; }
  .marca { display: flex; align-items: center; gap: 12px; }
  .marca img { width: 60px; height: 60px; border-radius: 0; }
  .marca h1 { margin: 0; font-size: 22px; letter-spacing: 0.5px; }
  .marca .lema { color: #6b7280; font-size: 11px; }
  .marca h1 { color: #111827; }
  .doc { text-align: right; }
  .doc h2 { margin: 0; font-size: 18px; color: #1d8299; letter-spacing: 1px; }
  .doc .n { font-size: 16px; font-weight: 700; margin-top: 2px; }
  .doc .f { color: #6b7280; margin-top: 2px; }
  .estado { display: inline-block; margin-top: 6px; padding: 2px 10px; border-radius: 99px; font-size: 11px; font-weight: 700; ${recibida ? 'background:#dcfce7; color:#166534;' : 'background:#fef3c7; color:#92400e;'} }
  .cajas { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 18px; }
  .caja { border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; line-height: 1.6; }
  .caja h3 { margin: 0 0 4px; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.08em; color: #6b7280; }
  .caja .nom { font-size: 14px; font-weight: 700; }
  .k { color: #6b7280; }
  table { width: 100%; border-collapse: collapse; }
  thead th { background: #f3f4f6; text-align: left; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.05em; color: #4b5563; padding: 8px; border-bottom: 2px solid #e5e7eb; }
  tbody td { padding: 8px; border-bottom: 1px solid #eef0f3; vertical-align: top; }
  tbody tr:nth-child(even) td { background: #fafafa; }
  .c { text-align: center; width: 32px; color: #9ca3af; }
  .r { text-align: right; white-space: nowrap; }
  th.r { text-align: right; }
  .sub { color: #9ca3af; font-size: 10.5px; }
  .totales { display: flex; justify-content: flex-end; margin-top: 12px; }
  .totales table { width: 260px; }
  .totales td { border: none; padding: 5px 8px; background: none !important; }
  .totales .t td { font-size: 16px; font-weight: 800; border-top: 2px solid #1f2937; color: #111827; }
  .notas { margin-top: 18px; border-left: 3px solid #1d8299; background: #f5f5ff; padding: 8px 12px; border-radius: 4px; }
  .firmas { display: grid; grid-template-columns: 1fr 1fr; gap: 50px; margin-top: 60px; }
  .firmas div { border-top: 1px solid #9ca3af; padding-top: 6px; text-align: center; color: #6b7280; font-size: 11px; }
  .pie { margin-top: 30px; text-align: center; color: #9ca3af; font-size: 10px; }
</style></head><body>
  <div class="cab">
    <div class="marca">
      <img src="${location.origin}/icons/icon-192.png" alt="">
      <div><h1>${NEGOCIO_OC}</h1><div class="lema">Orden de compra a proveedor</div></div>
    </div>
    <div class="doc">
      <h2>ORDEN DE COMPRA</h2>
      <div class="n">${o.numero}</div>
      <div class="f">${fecha.toLocaleDateString('es-CO', { day: '2-digit', month: 'long', year: 'numeric' })} · ${fecha.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}</div>
      <span class="estado">${recibida ? 'RECIBIDA' : 'PENDIENTE POR RECIBIR'}</span>
    </div>
  </div>
  <div class="cajas">
    <div class="caja">
      <h3>Proveedor</h3>
      ${o.proveedor_nombre ? `<div class="nom">${escHtml(o.proveedor_nombre)}</div>${dato('NIT/C.C.:', o.proveedor_nit)}${dato('Teléfono:', o.proveedor_telefono)}${dato('Contacto:', o.proveedor_contacto)}` : '<div class="k">Sin proveedor asignado</div>'}
    </div>
    <div class="caja">
      <h3>Condiciones</h3>
      ${pagosDeOC(o).length ? pagosDeOC(o).map(p => dato(p.metodo_pago + ':', fmtMon(p.monto_original, p.moneda))).join('') : dato('Forma de pago:', o.metodo_pago === 'Mixto' ? 'Varias cuentas' : o.metodo_pago)}
      ${dato('Precios en:', monDocOC(o))}
      ${monDocOC(o) !== 'COP' ? dato('Tasa:', fmtNumOrden(tasaDocOC(o)) + ' COP por 1 ' + monDocOC(o)) : ''}
      ${dato('Insumos:', String(lineas.length))}
    </div>
  </div>
  <table>
    <thead><tr><th class="c">#</th><th>Descripción</th><th>Cantidad</th><th class="r">Valor unit.</th><th class="r">Subtotal</th></tr></thead>
    <tbody>${filas}</tbody>
  </table>
  <div class="totales"><table>
    <tr class="t"><td>TOTAL${recibida ? ' PAGADO' : ''}</td><td class="r">${monDocOC(o) === 'COP' ? dinero(o.total_cop) + ' COP' : fmtMon(o.total_cop / tasaDocOC(o), monDocOC(o))}</td></tr>
    ${monDocOC(o) !== 'COP' ? `<tr><td>Equivale a</td><td class="r">${dinero(o.total_cop)} COP</td></tr>` : ''}
  </table></div>
  ${o.notas ? `<div class="notas"><strong>Notas:</strong> ${escHtml(o.notas)}</div>` : ''}
  <div class="firmas"><div>Elaborado por</div><div>Recibido / Proveedor</div></div>
  <div class="pie">Documento generado por ${NEGOCIO_OC} el ${new Date().toLocaleString('es-CO')}</div>
</body></html>`;
}

// Imprime en un iframe oculto: en el diálogo se puede elegir la impresora o "Guardar como PDF"
window.imprimirOrdenCompra = async function(id) {
  try {
    const { orden, items } = await traerOrdenOC(id);
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed; right:0; bottom:0; width:0; height:0; border:0;';
    document.body.appendChild(f);
    const d = f.contentDocument;
    d.open(); d.write(htmlDocumentoOrden(orden, items)); d.close();
    let hecho = false;
    const imprimir = () => {
      if (hecho) return; hecho = true;
      f.contentWindow.focus();
      f.contentWindow.print();
      setTimeout(() => f.remove(), 60000);
    };
    const img = d.querySelector('img');
    if (img && !img.complete) { img.onload = img.onerror = imprimir; setTimeout(imprimir, 1500); }
    else setTimeout(imprimir, 50);
  } catch (e) {
    showToast('No se pudo imprimir: ' + e.message, 'danger');
  }
};

// Abre WhatsApp con el pedido escrito, al número del proveedor si lo tiene
window.enviarOrdenWhatsApp = async function(id) {
  try {
    const { orden: o, items } = await traerOrdenOC(id);
    const lineas = lineasOrdenOC(items);
    const texto = [
      `*${NEGOCIO_OC} — Orden de compra ${o.numero}*`,
      o.fecha ? `Fecha: ${new Date(o.fecha).toLocaleDateString('es-CO')}` : '',
      o.proveedor_nombre ? `Proveedor: ${o.proveedor_nombre}` : '',
      '',
      ...lineas.map((l, i) => `${i + 1}. ${l.nombre} — ${l.cantTxt}`),
      '',
      monDocOC(o) === 'COP' ? `*Total: $${fmtNumOrden(o.total_cop)} COP*` : `*Total: ${fmtMon(o.total_cop / tasaDocOC(o), monDocOC(o))}*`,
      o.notas ? `Notas: ${o.notas}` : '',
      '',
      '¡Gracias!'
    ].filter((x, i, a) => x !== '' || (a[i - 1] !== '' && i > 0)).join('\n');
    let tel = String(o.proveedor_telefono || '').replace(/\D/g, '');
    if (tel.length === 10 && tel.startsWith('3')) tel = '57' + tel; // celular colombiano sin indicativo
    window.open(`https://wa.me/${tel}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
    if (!tel) showToast('El proveedor no tiene teléfono: elige el contacto en WhatsApp.', 'info');
  } catch (e) {
    showToast('No se pudo preparar el mensaje: ' + e.message, 'danger');
  }
};

// ---------- Pagos de la orden al recibir (una o varias cuentas/monedas) ----------
function opcionesCuentasOC(sel) {
  const metodos = [...document.querySelectorAll('#orden-metodo option')].map(o => o.value).filter(v => v && v !== 'Mixto');
  return metodos.map(m => `<option value="${escHtml(m)}"${m === sel ? ' selected' : ''}>${escHtml(m)} (${monedaCuentaOC(m)})</option>`).join('');
}
window.agregarPagoOC = function (metodo) {
  const cont = document.getElementById('oc-pagos-filas');
  if (!cont) return;
  const primera = cont.children.length === 0;
  if (!primera) window._ocPagoAuto = false;
  const div = document.createElement('div');
  div.className = 'oc-pago-fila';
  div.innerHTML = `<select class="oc-pago-metodo">${opcionesCuentasOC(metodo || 'Efectivo COP')}</select>
    <input type="number" class="oc-pago-monto" min="0" step="any" placeholder="Monto">
    <span class="oc-pago-eq text-muted"></span>
    <button type="button" class="oc-pago-quitar" title="Quitar" onclick="this.closest('.oc-pago-fila').remove(); window._ocPagoAuto=false; pintarPagosOC();">✕</button>`;
  cont.appendChild(div);
  div.querySelector('.oc-pago-metodo').addEventListener('change', () => pintarPagosOC(true));
  div.querySelector('.oc-pago-monto').addEventListener('input', () => { window._ocPagoAuto = false; pintarPagosOC(); });
  if (!primera) {
    // La nueva fila propone lo que falta, en la moneda de su cuenta
    const falta = (window._ocTotalCop || 0) - estadoPagosOC().pagadoCop;
    const t = tasaDiaOC(monedaCuentaOC(div.querySelector('.oc-pago-metodo').value));
    if (falta > 0 && t > 0) div.querySelector('.oc-pago-monto').value = Math.round(falta / t * 100) / 100;
  }
  pintarPagosOC(true);
};
function leerPagosOC() {
  return [...document.querySelectorAll('.oc-pago-fila')].map(f => ({
    metodo_pago: f.querySelector('.oc-pago-metodo').value,
    monto_original: parseFloat(f.querySelector('.oc-pago-monto').value) || 0
  })).filter(p => p.monto_original > 0);
}
function estadoPagosOC() {
  let pagadoCop = 0, sinTasa = false;
  for (const p of leerPagosOC()) {
    const t = tasaDiaOC(monedaCuentaOC(p.metodo_pago));
    if (!(t > 0)) { sinTasa = true; continue; }
    pagadoCop += p.monto_original * t;
  }
  const total = window._ocTotalCop || 0;
  const dif = pagadoCop - total;
  const tol = Math.max(100, total * 0.005);
  if (sinTasa) return { ok: false, pagadoCop, dif, msg: 'No hay tasa del día para pagar en divisas.' };
  if (Math.abs(dif) > tol) return { ok: false, pagadoCop, dif, msg: dif < 0 ? `Falta pagar $${Math.round(-dif).toLocaleString('es-CO')}.` : `Los pagos pasan el total por $${Math.round(dif).toLocaleString('es-CO')}.` };
  return { ok: true, pagadoCop, dif, msg: '' };
}
window.pintarPagosOC = function (recalcularAuto) {
  const filas = [...document.querySelectorAll('.oc-pago-fila')];
  // Con una sola fila sin tocar, el monto sigue al total (en la moneda de esa cuenta)
  if (window._ocPagoAuto && filas.length === 1) {
    const t = tasaDiaOC(monedaCuentaOC(filas[0].querySelector('.oc-pago-metodo').value));
    filas[0].querySelector('.oc-pago-monto').value = t > 0 ? Math.round((window._ocTotalCop || 0) / t * 100) / 100 : '';
  }
  filas.forEach(f => {
    const mon = monedaCuentaOC(f.querySelector('.oc-pago-metodo').value);
    const monto = parseFloat(f.querySelector('.oc-pago-monto').value) || 0;
    const t = tasaDiaOC(mon);
    f.querySelector('.oc-pago-eq').textContent = mon === 'COP' ? 'COP' : (t > 0 ? `${mon} ≈ $${Math.round(monto * t).toLocaleString('es-CO')}` : `${mon} · sin tasa`);
  });
  const est = estadoPagosOC();
  const el = document.getElementById('oc-pagos-estado');
  if (el) {
    el.className = 'oc-pagos-estado ' + (est.ok ? 'ok' : 'mal');
    el.textContent = est.ok ? `✔ Pagado $${Math.round(est.pagadoCop).toLocaleString('es-CO')} — cuadra con la mercancía` : est.msg;
  }
};

window.recibirOrdenCompra = async function(id) {
  try {
    const res = await fetch('/api/inventario/ordenes-compra/' + id);
    if (!res.ok) throw new Error('Error al obtener la orden');
    const data = await res.json();
    const items = data.items || [];

    const fmt = (v) => (parseFloat(v) || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    const estiloInput = 'background: var(--bg-sunken); border:1px solid var(--border-glass); border-radius:6px; padding:6px 8px; color:var(--color-text); font-family:var(--font-title);';
    const ord = data.orden;
    const monP = monDocOC(ord);
    const tasaOrden = tasaDocOC(ord);
    // Precio pedido de cada insumo en la moneda del proveedor
    const precioPedido = (it) => it.costo_original !== null && it.costo_original !== undefined && monP !== 'COP'
      ? parseFloat(it.costo_original) || 0 : (parseFloat(it.costo_unitario) || 0) / tasaOrden;
    const filas = items.map(it => `
      <div class="recibir-fila" data-item-id="${it.item_id}" data-upp="${uppDe(it) || 1}" data-costo-orden="${precioPedido(it)}" data-costo-inventario="${parseFloat(it.costo_inventario) || 0}" style="padding:10px 0; border-bottom:1px solid var(--border-glass);">
        <div style="margin-bottom:6px;"><strong>${it.nombre}</strong> <span class="text-muted">(pedido: ${textoCantidadPaquete(it.cantidad, it)} a ${fmtMon(precioPedido(it), monP)} c/u = ${fmtMon(it.cantidad * precioPedido(it), monP)})</span></div>
        <div style="display:flex; align-items:flex-end; gap:10px; flex-wrap:wrap;">
          <label style="display:flex; flex-direction:column; font-size:0.8em; gap:3px;" class="text-muted">Llegó (${uppDe(it) ? `${nombrePaq(it)} de ${fmtNumOrden(uppDe(it))}` : (it.unidad_medida || 'und')})
            <input type="number" class="recibir-qty" value="${Math.round(it.cantidad / (uppDe(it) || 1) * 1000) / 1000}" min="0" step="any" style="width:110px; ${estiloInput}">
          </label>
          <label style="display:flex; flex-direction:column; font-size:0.8em; gap:3px;" class="text-muted">Pagaste en total (${monP === 'COP' ? 'pesos' : monP})
            <input type="number" class="recibir-pagado" value="${Math.round(it.cantidad * precioPedido(it) * 100) / 100}" min="0" step="any" style="width:140px; ${estiloInput}">
          </label>
          <div class="recibir-costo" style="font-size:0.85em; padding-bottom:6px;"></div>
        </div>
      </div>`).join('');

    openGenericModal(`Recibir Mercancía — ${data.orden.numero || numeroOrdenOC(id)}${data.orden.proveedor_nombre ? ' (' + data.orden.proveedor_nombre + ')' : ''}`, `
      <p class="text-muted" style="margin-bottom:12px;">Coloca lo que <strong>en verdad llegó</strong> y lo que <strong>en verdad pagaste</strong> por cada insumo.
      Si te costó más (o menos), el sistema saca el <strong>costo nuevo</strong> por unidad y se lo pone al inventario. Se suma lo que llegó y se descuenta lo pagado.</p>
      ${monP !== 'COP' ? `<div class="form-group" style="max-width:260px;"><label>Tasa de hoy: pesos por 1 ${monP}</label>
        <input type="number" id="recibir-tasa" value="${tasaDiaOC(monP) || tasaOrden}" min="0.000001" step="any" style="${estiloInput}"></div>` : ''}
      <div style="max-height:300px; overflow-y:auto;">${filas}</div>
      <div id="recibir-total" style="display:flex; justify-content:space-between; padding-top:10px; font-weight:800;"></div>
      <div class="oc-pagos">
        <div class="oc-pagos-tit">💳 ¿Cómo se pagó? <small>puedes usar varias cuentas y monedas</small></div>
        <div id="oc-pagos-filas"></div>
        <button type="button" class="action-btn secondary" style="margin-top:6px;" onclick="agregarPagoOC()">+ Otro pago</button>
        <div id="oc-pagos-estado" class="oc-pagos-estado"></div>
      </div>
    `, async () => {
      const btn = DOM.btnSubmitGeneric;
      btn.disabled = true;
      btn.innerHTML = '<i data-lucide="loader" class="spin"></i> Guardando...';
      lucide.createIcons();
      try {
        const recibidos = [];
        for (const fila of document.querySelectorAll('.recibir-fila')) {
          const qty = parseFloat(fila.querySelector('.recibir-qty').value) * (parseFloat(fila.dataset.upp) || 1);
          if (isNaN(qty) || qty <= 0) continue;
          const txt = fila.querySelector('.recibir-pagado').value.trim();
          const pagado = parseFloat(txt);
          if (txt === '' || isNaN(pagado) || pagado < 0) throw new Error('Coloca cuánto pagaste por cada insumo que llegó.');
          recibidos.push(monP === 'COP'
            ? { item_id: fila.dataset.itemId, cantidad_recibida: qty, monto_pagado_cop: pagado }
            : { item_id: fila.dataset.itemId, cantidad_recibida: qty, monto_pagado: pagado });
        }
        if (recibidos.length === 0) throw new Error('Coloca al menos una cantidad recibida.');
        const tasaRec = monP === 'COP' ? 1 : parseFloat(document.getElementById('recibir-tasa')?.value);
        if (!(tasaRec > 0)) throw new Error(`Escribe la tasa: cuántos pesos vale 1 ${monP}.`);

        // Pagos: con una sola cuenta igual a la de la orden se registra como siempre (un gasto por insumo)
        const pagos = leerPagosOC();
        if (pagos.length === 0) throw new Error('Indica cómo se pagó.');
        const est = estadoPagosOC();
        if (!est.ok) throw new Error(est.msg);
        const comoSiempre = pagos.length === 1 && pagos[0].metodo_pago === ord.metodo_pago && monP === 'COP' && monedaCuentaOC(ord.metodo_pago) === 'COP';

        const r = await fetch('/api/inventario/ordenes-compra/' + id + '/recibir', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: recibidos, tasa_precios: tasaRec, ...(comoSiempre ? {} : { pagos }) })
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Error al recibir la orden');
        closeGenericModal();
        // Un solo aviso (los avisos se encimarían): lo guardado y los costos que cambiaron
        const cambios = (d.cambios_costo || []).map(c => `${c.nombre} $${fmt(c.costo_anterior)} → $${fmt(c.costo_nuevo)}`);
        showToast(cambios.length ? `Recepción guardada. Costo nuevo en el inventario: ${cambios.join(' · ')}` : (d.mensaje || 'Recepción guardada.'), 'success');
        await loadHistorialCompras();
        await loadInventarioData();
      } catch (e) {
        alert('Error: ' + e.message);
        btn.disabled = false;
        btn.innerHTML = '<i data-lucide="check"></i> Guardar';
        lucide.createIcons();
      }
    });

    // Cálculo en vivo: costo unitario nuevo = lo pagado ÷ lo que llegó.
    // Mientras no se toque "Pagaste", sigue a la cantidad (llegó × costo de la orden).
    const pintarCostos = () => {
      let total = 0;
      const tasaR = monP === 'COP' ? 1 : (parseFloat(document.getElementById('recibir-tasa')?.value) || 0);
      document.querySelectorAll('.recibir-fila').forEach(fila => {
        const upp = parseFloat(fila.dataset.upp) || 1;
        const qty = parseFloat(fila.querySelector('.recibir-qty').value) * upp; // en unidades
        const pagado = parseFloat(fila.querySelector('.recibir-pagado').value) * tasaR; // en pesos
        const antes = parseFloat(fila.dataset.costoInventario) || 0;
        const el = fila.querySelector('.recibir-costo');
        if (!(qty > 0) || isNaN(pagado)) { el.innerHTML = '<span class="text-muted">No llegó: no se suma ni se paga.</span>'; return; }
        total += pagado;
        const nuevo = pagado / qty;
        const dif = nuevo - antes;
        const unidadesTxt = upp > 1 ? `<div class="text-muted">= ${fmtNumOrden(qty)} unidades al inventario</div>` : '';
        el.innerHTML = unidadesTxt + (Math.abs(dif) < 0.005
          ? `<span class="text-muted">Costo c/u: $${fmt(nuevo)} (igual)</span>`
          : `Costo c/u: <span class="text-muted">$${fmt(antes)}</span> → <strong style="color:${dif > 0 ? 'var(--danger)' : 'var(--success)'};">$${fmt(nuevo)}</strong> <span style="color:${dif > 0 ? 'var(--danger)' : 'var(--success)'};">(${dif > 0 ? '+' : '-'}$${fmt(Math.abs(dif))})</span>`);
      });
      const t = document.getElementById('recibir-total');
      if (t) t.innerHTML = `<span>Total de la mercancía</span><span style="color:var(--success);">${monP !== 'COP' && tasaR > 0 ? fmtMon(total / tasaR, monP) + ' = ' : ''}$${fmt(total)}</span>`;
      window._ocTotalCop = total;
      pintarPagosOC();
    };
    // Pago inicial: la cuenta de la orden por el total (si la orden era "varias cuentas", una fila vacía)
    window._ocPagoAuto = true;
    document.getElementById('oc-pagos-filas').innerHTML = '';
    agregarPagoOC(ord.metodo_pago === 'Mixto' ? 'Efectivo COP' : ord.metodo_pago);
    document.getElementById('recibir-tasa')?.addEventListener('input', pintarCostos);
    document.querySelectorAll('.recibir-fila').forEach(fila => {
      const inpQty = fila.querySelector('.recibir-qty');
      const inpPagado = fila.querySelector('.recibir-pagado');
      inpPagado.addEventListener('input', () => { inpPagado.dataset.editado = '1'; pintarCostos(); });
      inpQty.addEventListener('input', () => {
        const qty = parseFloat(inpQty.value) * (parseFloat(fila.dataset.upp) || 1);
        if (!inpPagado.dataset.editado && qty >= 0) inpPagado.value = Math.round(qty * (parseFloat(fila.dataset.costoOrden) || 0) * 100) / 100;
        pintarCostos();
      });
    });
    pintarCostos();
  } catch (e) {
    alert('Error: ' + e.message);
  }
};

window.borrarOrdenCompra = async function(id) {
  if (!confirm('¿Seguro que deseas eliminar esta orden de compra? Se revertirá el stock que sumó al inventario y se devolverá la plata (gasto) registrada.')) return;
  try {
    const res = await fetch('/api/inventario/ordenes-compra/' + id, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error al eliminar la orden');
    showToast(data.mensaje || 'Orden de compra eliminada.', 'success');
    await loadHistorialCompras();
    await loadInventarioData();
  } catch (e) {
    alert('Error: ' + e.message);
  }
};

// Buscador genérico para tablas: oculta las filas que no coinciden con el texto.
window.filtrarTabla = function(inputId, tbodyId) {
  const input = document.getElementById(inputId);
  const tbody = document.getElementById(tbodyId);
  if (!tbody) return;
  const query = (input && input.value ? input.value : '').toLowerCase().trim();
  tbody.querySelectorAll('tr').forEach(tr => {
    const texto = (tr.textContent || '').toLowerCase();
    tr.style.display = (!query || texto.includes(query)) ? '' : 'none';
  });
};

function renderInsumosTable(insumos) {
  const tbody = document.getElementById('tbody-insumos');
  if (!insumos || insumos.length === 0) {
    tbody.innerHTML = '<tr><td colspan="13" class="loading-cell">No hay insumos registrados.</td></tr>';
    return;
  }
  // Mismo cálculo que el total "Costo Reposición" (/api/inventario/valorizacion):
  // costo × (stock fijo − stock actual); si sobra stock, el excedente resta.
  const reposicionDe = (i) => ((parseFloat(i.stock_fijo) || 0) - (parseFloat(i.stock_actual) || 0)) * (parseFloat(i.costo_unitario) || 0);
  // Ordenar según el selector
  const sortVal = document.getElementById('sort-insumos-select')?.value || 'nombre-asc';
  const sortFn = (a, b) => {
    switch (sortVal) {
      case 'nombre-asc': return a.nombre.localeCompare(b.nombre);
      case 'nombre-desc': return b.nombre.localeCompare(a.nombre);
      case 'stock-asc': return (parseFloat(a.stock_actual)||0) - (parseFloat(b.stock_actual)||0);
      case 'stock-desc': return (parseFloat(b.stock_actual)||0) - (parseFloat(a.stock_actual)||0);
      case 'costo-asc': return (parseFloat(a.costo_unitario)||0) - (parseFloat(b.costo_unitario)||0);
      case 'costo-desc': return (parseFloat(b.costo_unitario)||0) - (parseFloat(a.costo_unitario)||0);
      case 'valor-fijo-asc': return ((parseFloat(a.stock_fijo)||0)*(parseFloat(a.costo_unitario)||0)) - ((parseFloat(b.stock_fijo)||0)*(parseFloat(b.costo_unitario)||0));
      case 'valor-fijo-desc': return ((parseFloat(b.stock_fijo)||0)*(parseFloat(b.costo_unitario)||0)) - ((parseFloat(a.stock_fijo)||0)*(parseFloat(a.costo_unitario)||0));
      case 'reposicion-asc': return reposicionDe(a) - reposicionDe(b);
      case 'reposicion-desc': return reposicionDe(b) - reposicionDe(a);
      default: return a.nombre.localeCompare(b.nombre);
    }
  };
  // Los de valor fijo 0 van de últimos
  const conValor = insumos.filter(i => ((parseFloat(i.stock_fijo)||0) * (parseFloat(i.costo_unitario)||0)) > 0);
  const sinValor = insumos.filter(i => ((parseFloat(i.stock_fijo)||0) * (parseFloat(i.costo_unitario)||0)) === 0);
  const sorted = [...conValor].sort(sortFn).concat([...sinValor].sort(sortFn));
  tbody.innerHTML = sorted.map(ins => {
    const stock = parseFloat(ins.stock_actual);
    const min = parseFloat(ins.stock_minimo);
    const stockFijo = parseFloat(ins.stock_fijo) || 0;
    const costoUnit = parseFloat(ins.costo_unitario) || 0;
    const valorFijo = stockFijo * costoUnit;
    // Como el total "Capital Actual": el stock negativo no suma
    const valorActual = Math.max(0, stock || 0) * costoUnit;
    const porComprar = stockFijo - (stock || 0);
    const reposicion = reposicionDe(ins);
    const fmtNum = (v) => v.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 });
    const reposicionTxt = reposicion < 0 ? `-$${fmtNum(Math.abs(reposicion))}` : `$${fmtNum(reposicion)}`;
    const reposicionColor = reposicion > 0 ? 'var(--warning)' : (reposicion < 0 ? 'var(--success)' : 'var(--text-muted)');
    let statusClass = 'status-ok', statusText = 'OK';
    if (Number(ins.sin_inventario)) { statusClass = 'status-ok'; statusText = 'No se cuenta'; }
    else if (stock <= 0) { statusClass = 'status-critical'; statusText = 'Agotado'; }
    else if (stock <= min) { statusClass = 'status-warn'; statusText = 'Bajo'; }

    return `
      <tr>
        <td>${ins.id}</td>
        <td><strong>${ins.nombre}</strong></td>
        <td>${ins.unidad_medida}</td>
        <td class="font-outfit">${stock.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        <td>${min.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        <td>${stockFijo.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        <td class="font-outfit">${fmtNum(porComprar)}</td>
        <td>$${costoUnit.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        <td class="font-outfit">$${fmtNum(valorActual)}</td>
        <td style="color:var(--accent-cyan); font-weight:bold;">$${valorFijo.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        <td class="font-outfit" style="color:${reposicionColor}; font-weight:bold;">${reposicionTxt}</td>
        <td><span class="status-pill ${statusClass}">${statusText}</span></td>
        <td>
          <div class="table-actions">
            <button class="table-btn btn-edit" onclick="showEditInsumoModal(${ins.id})">Editar</button>
            <button class="table-btn btn-restock" onclick="showRestockModal(${ins.id}, '${ins.nombre}')">+ Stock</button>
            <button class="table-btn btn-danger" onclick="deleteInsumo(${ins.id})" style="background:var(--danger); color:white; border:none;">Eliminar</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

// Exportar a Excel TODO el inventario (no solo lo filtrado), con el orden elegido en la tabla
function exportarInsumosExcel() {
  const insumos = STATE._allInsumos || STATE.insumos || [];
  if (!insumos.length) { showToast('No hay insumos para exportar.', 'warning'); return; }
  const n = (v) => parseFloat(v) || 0;
  const ordenados = [...insumos].sort((a, b) => a.nombre.trim().localeCompare(b.nombre.trim()));
  const filas = ordenados.map(i => {
    const stock = n(i.stock_actual), fijo = n(i.stock_fijo), costo = n(i.costo_unitario);
    const estado = Number(i.sin_inventario) ? 'No se cuenta' : stock <= 0 ? 'Agotado' : stock <= n(i.stock_minimo) ? 'Bajo' : 'OK';
    return [Number(i.id), i.nombre.trim(), i.unidad_medida || '', stock, n(i.stock_minimo), fijo, fijo - stock, costo,
      Math.max(0, stock) * costo, fijo * costo, (fijo - stock) * costo, estado];
  });
  const total = (col) => filas.reduce((s, f) => s + f[col], 0);
  filas.push(['', 'TOTAL', '', '', '', '', '', '', total(8), total(9), total(10), '']);
  descargarExcel(`inventario_${localDateStr()}.xlsx`, [{
    nombre: 'Inventario',
    columnas: [
      { titulo: 'ID', ancho: 6 }, { titulo: 'Nombre', ancho: 40 }, { titulo: 'Unidad', ancho: 10 },
      { titulo: 'Stock Actual', ancho: 13 }, { titulo: 'Stock Mínimo', ancho: 13 }, { titulo: 'Stock Fijo', ancho: 12 },
      { titulo: 'Por Comprar', ancho: 13 }, { titulo: 'Costo Unit.', ancho: 13 }, { titulo: 'Valor Actual', ancho: 15 },
      { titulo: 'Valor Fijo', ancho: 15 }, { titulo: 'Costo Reposición', ancho: 17 }, { titulo: 'Estado', ancho: 10 }
    ],
    filas
  }]);
  showToast('Inventario exportado a Excel.', 'success');
}

function renderMermasTable(mermas) {
  const tbody = document.getElementById('tbody-mermas');
  if (!mermas || mermas.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="loading-cell">No hay mermas registradas.</td></tr>';
    updateMermasTotales([]);
    return;
  }
  tbody.innerHTML = mermas.map(m => {
    const costo = parseFloat(m.costo) || 0;
    const descontado = !!m.descontar_ganancia;
    const btn = descontado
      ? `<button class="table-btn btn-edit" onclick="toggleMermaGanancia(${m.id})" style="background:var(--success); color:white; border:none; white-space:nowrap;" title="Quitar descuento de la ganancia">✓ Descontado</button>`
      : `<button class="table-btn btn-danger" onclick="toggleMermaGanancia(${m.id})" style="background:var(--warning); color:#1a1a2e; border:none; white-space:nowrap;" title="Descontar de la ganancia">Descontar</button>`;
    return `
      <tr>
        <td>${new Date(m.fecha).toLocaleString('es-ES')}</td>
        <td><strong>${m.insumo_nombre}</strong></td>
        <td>${parseFloat(m.cantidad).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        <td>${m.unidad_medida}</td>
        <td class="font-outfit" style="color:var(--danger);">$${costo.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        <td>${m.motivo}</td>
        <td>${btn}</td>
      </tr>
    `;
  }).join('');
  updateMermasTotales(mermas);
  window.filtrarTabla('search-mermas-input', 'tbody-mermas');
}

function updateMermasTotales(mermas) {
  const totalCostoEl = document.getElementById('mermas-total-costo');
  const totalDescEl = document.getElementById('mermas-total-descontado');
  if (!totalCostoEl || !totalDescEl) return;
  let total = 0;
  let descontado = 0;
  (mermas || []).forEach(m => {
    const c = parseFloat(m.costo) || 0;
    total += c;
    if (m.descontar_ganancia) descontado += c;
  });
  totalCostoEl.textContent = `$${total.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
  totalDescEl.textContent = `$${descontado.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
}

window.toggleMermaGanancia = async function(id) {
  try {
    const res = await fetch(`/api/mermas/${id}/descontar-ganancia`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast(data.mensaje, 'success');
      await loadInventarioData();
    } else {
      showToast(data.error || 'No se pudo actualizar la merma.', 'danger');
    }
  } catch (err) {
    showToast('Error de conexión', 'danger');
  }
};

function renderProductosTable(productos) {
  const tbody = document.getElementById('tbody-productos');
  if (!productos || productos.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="loading-cell">No hay productos registrados.</td></tr>';
    return;
  }
  tbody.innerHTML = productos.map(p => {
    const costo = parseFloat(p.costo_produccion);
    const precio = parseFloat(p.precio_venta);
    const margen = precio > 0 ? (((precio - costo) / precio) * 100).toFixed(0) : 0;
    const stock = p.stock_disponible || 0;
    let stockClass = 'status-ok';
    if (stock <= 0) stockClass = 'status-critical';
    else if (stock <= 10) stockClass = 'status-warn';

    return `
      <tr>
        <td>${p.id}</td>
        <td><strong>${p.nombre}</strong></td>
        <td>${p.categoria}</td>
        <td>$${costo.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        <td>$${precio.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        <td><span class="text-success">${margen}%</span></td>
        <td><span class="status-pill ${stockClass}">${stock}</span></td>
        <td>
          <div class="table-actions">
            <button class="table-btn btn-edit" onclick="showEditProductoModal(${p.id})">Editar</button>
            <button class="table-btn btn-danger" onclick="deleteProducto(${p.id})" style="background:var(--danger); color:white; border:none;">Eliminar</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
  window.filtrarTabla('search-productos-input', 'tbody-productos');
}

window.viewProductRecipe = function(productName) {
  showToast('La vista de recetas ya no está disponible en el panel.', 'warning');
}

// ============================================
// RECETAS BASE (Plantillas)
// ============================================

async function ensureRecetasBase() {
  if (STATE.recetasBase && STATE.recetasBase.length > 0) return STATE.recetasBase;
  const res = await fetch('/api/recetas-base').then(r => { if (!r.ok) throw new Error(); return r.json(); });
  STATE.recetasBase = res || [];
  return STATE.recetasBase;
}

function recetaBaseCosto(recetaBase) {
  // Usa el COSTO TOTAL que el usuario ingresó/edió en la receta base.
  const manual = parseFloat(recetaBase.costo_total);
  if (!isNaN(manual)) return manual;
  // Solo si no hay costo ingresado, lo calcula desde los ingredientes.
  return (recetaBase.insumos || []).reduce((sum, it) =>
    sum + (parseFloat(it.cantidad) || 0) * (parseFloat(it.costo_unitario) || 0), 0);
}

window.loadRecetasBasePanel = async function() {
  const tbody = document.getElementById('tbody-recetas-base');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="6" class="loading-cell">Cargando recetas base...</td></tr>';

  try {
    const [recetasBase, productosRes] = await Promise.all([
      fetch('/api/recetas-base').then(r => { if (!r.ok) throw new Error(); return r.json(); }),
      fetch('/api/productos').then(r => { if (!r.ok) throw new Error(); return r.json(); })
    ]);
    STATE.recetasBase = recetasBase || [];

    const productos = (productosRes.productos || []);
    // Mapa: receta_base_id -> [productos]
    const porBase = {};
    productos.forEach(p => {
      if (p.receta_base_id) {
        (porBase[p.receta_base_id] = porBase[p.receta_base_id] || []).push(p.nombre);
      }
    });

    // KPIs
    const elTotal = document.getElementById('kpi-total-recetas-base');
    const elVinc = document.getElementById('kpi-productos-vinculados');
    const elCosto = document.getElementById('kpi-costo-promedio');
    if (elTotal) elTotal.textContent = STATE.recetasBase.length;
    if (elVinc) elVinc.textContent = Object.values(porBase).reduce((s, arr) => s + arr.length, 0);
    if (elCosto && STATE.recetasBase.length > 0) {
      const prom = STATE.recetasBase.reduce((s, rb) => s + recetaBaseCosto(rb), 0) / STATE.recetasBase.length;
      elCosto.textContent = `$${prom.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    } else if (elCosto) {
      elCosto.textContent = '$0';
    }

    if (!STATE.recetasBase || STATE.recetasBase.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="loading-cell">No hay recetas base creadas. Crea una con "Nueva Receta Base".</td></tr>';
      return;
    }

    tbody.innerHTML = STATE.recetasBase.map(rb => {
      const nIng = (rb.insumos || []).length;
      const costo = recetaBaseCosto(rb);
      const productosNombres = porBase[rb.id] || [];
      const listaProductos = productosNombres.length > 0
        ? productosNombres.slice(0, 3).join(', ') + (productosNombres.length > 3 ? ` (+${productosNombres.length - 3})` : '')
        : '<span style="color:var(--color-muted);">Sin asignar</span>';
return `
        <tr>
          <td>${rb.id}</td>
          <td><strong>${rb.nombre}</strong></td>
          <td>${nIng} ingrediente${nIng !== 1 ? 's' : ''}</td>
          <td>$${costo.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
          <td>${listaProductos}</td>
          <td>
            <div class="table-actions">
              <button class="table-btn btn-edit" onclick="showRecetaBaseModal(${rb.id})">Editar</button>
               <button class="table-btn ${rb.activa_batido ? 'btn-batido-active' : 'btn-batido'}" onclick="toggleRecetaBaseBatido(${rb.id}, ${rb.activa_batido ? 0 : 1})">${rb.activa_batido ? '🧃 En batido' : '🧃 Mostrar en batido'}</button>
               <button class="table-btn btn-danger" onclick="eliminarRecetaBase(${rb.id}, '${rb.nombre.replace(/'/g, "\\'")}')">Eliminar</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
    window.filtrarTabla('search-recetas-input', 'tbody-recetas-base');
  } catch (err) {
    console.error('Error cargando recetas base:', err);
    tbody.innerHTML = '<tr><td colspan="6" class="loading-cell">Error al cargar recetas base.</td></tr>';
  }
};

window.eliminarRecetaBase = async function(id, nombre) {
  if (!confirm(`¿Eliminar la receta base "${nombre}"?\n\nLos productos que la usan quedarán sin receta base (conservan sus ingredientes propios).`)) return;
  try {
    const res = await fetch(`/api/recetas-base/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const d = await res.json();
      throw new Error(d.error || 'Error al eliminar');
    }
    STATE.recetasBase = STATE.recetasBase.filter(rb => rb.id !== id);
    window.loadRecetasBasePanel();
    showToast(`Receta base "${nombre}" eliminada.`, 'success');
  } catch (err) {
    showToast(err.message, 'danger');
  }
};

window.toggleRecetaBaseBatido = async function(id, activa) {
  try {
    const res = await fetch(`/api/recetas-base/${id}/incluir-batido`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activa_batido: !!activa })
    });
    if (!res.ok) {
      const d = await res.json();
      throw new Error(d.error || 'Error al actualizar');
    }
    const rb = STATE.recetasBase.find(x => x.id === id);
    if (rb) rb.activa_batido = !!activa;
    window.loadRecetasBasePanel();
    showToast(activa ? 'Receta base incluida en los batidos.' : 'Receta base retirada de los batidos.', 'success');
  } catch (err) {
    showToast(err.message, 'danger');
  }
};

window.showRecetaBaseModal = async function(id) {
  try {
    await ensureRecetasBase();
  } catch (e) {
    showToast('Error cargando recetas base', 'danger');
    return;
  }

  let editando = null;
  if (id) {
    editando = (STATE.recetasBase || []).find(rb => rb.id === id) || null;
  }

  const insumosOptions = `<option value="" disabled selected>-- Seleccione un insumo --</option>` + STATE.insumos.map(i => `<option value="${i.id}">${i.nombre} (${i.unidad_medida})</option>`).join('');

  openGenericModal(
    editando
      ? `<i data-lucide="edit"></i> Editar Receta Base`
      : `<i data-lucide="layers"></i> Nueva Receta Base`,
    `
    <div class="form-group">
      <label>Nombre de la Receta Base</label>
      <input type="text" id="rb-nombre" value="${editando ? (editando.nombre || '') : ''}" placeholder="Ej: Masa Base, Batido de Vainilla Estándar">
    </div>
    <div class="receta-section" style="margin-top: 20px; padding-top: 20px; border-top: 1px solid var(--border-color);">
      <h4>Ingredientes de la Plantilla</h4>
      <div id="rb-items" style="margin-bottom: 10px;"></div>
      <button type="button" class="action-btn secondary" id="btn-rb-add-row" style="font-size: 12px; padding: 5px 10px;">
        <i data-lucide="plus"></i> Añadir Insumo
      </button>
      <small style="color:var(--text-muted); font-size:12px; display:block; margin-top:8px;">
        Estos insumos se descuentan en TODOS los productos que usen esta plantilla.
      </small>
    </div>
<div class="form-group" style="margin-top: 12px;">
      <label>Costo de la Plantilla (total editable)</label>
      <input type="number" step="any" id="rb-costo-total" value="${editando && editando.costo_total ? editando.costo_total : ''}" min="0" placeholder="0" style="width:100%; padding:10px; border-radius:6px; border:1px solid var(--border-color); background:var(--bg-app); color:var(--color-text);">
      <div id="rb-costo-preview" style="font-size: 0.9rem; color: var(--color-muted); margin-top:6px;">Costo calculado: $0</div>
    </div>
    `,
    async () => {
      const nombre = document.getElementById('rb-nombre').value.trim();
      if (!nombre) { showToast('El nombre es obligatorio.', 'warning'); return; }
      const insumos = [];
      document.querySelectorAll('#rb-items .receta-row').forEach(row => {
        const ins_id = row.querySelector('.receta-insumo').value;
        const cant = parseFloat(row.querySelector('.receta-cantidad').value) || 0;
        if (ins_id && cant > 0) {
          const costoInput = row.querySelector('.receta-costo');
          let costo = costoInput ? parseFloat(costoInput.value) : NaN;
          if (isNaN(costo)) {
            const insObj = STATE.insumos.find(i => i.id == ins_id);
            costo = insObj ? parseFloat(insObj.costo_unitario) : 0;
          }
          insumos.push({ insumo_id: parseInt(ins_id), cantidad: cant, costo });
        }
      });
      if (insumos.length === 0) { showToast('Agrega al menos un ingrediente.', 'warning'); return; }

try {
        const method = editando ? 'PUT' : 'POST';
        const url = editando ? `/api/recetas-base/${editando.id}` : '/api/recetas-base';
        const totalInputVal = document.getElementById('rb-costo-total').value;
        const costo_total = parseFloat(totalInputVal);
        const res = await fetch(url, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nombre, insumos, costo_total: isNaN(costo_total) ? 0 : costo_total })
        });
        if (!res.ok) {
          const d = await res.json();
          throw new Error(d.error || 'Error al guardar');
        }
        closeGenericModal();
        STATE.recetasBase = [];
        await ensureRecetasBase();
        window.loadRecetasBasePanel();
        showToast(editando ? 'Receta base actualizada.' : 'Receta base creada.', 'success');
      } catch (err) {
        showToast(err.message, 'danger');
      }
    }
  );

const items = document.getElementById('rb-items');
  const addRowBtn = document.getElementById('btn-rb-add-row');
  const costoPreview = document.getElementById('rb-costo-preview');
  const totalInput = document.getElementById('rb-costo-total');
  let rbManualTotal = !!totalInput && totalInput.value.trim() !== '';

  const crearFila = (insumo_id, cantidad, costo) => {
    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.gap = '10px';
    row.style.marginBottom = '10px';
    row.className = 'receta-row';
    row.innerHTML = `
      <select class="receta-insumo" style="flex: 2; min-width: 0;">${insumosOptions.replace('selected', '')}</select>
      <input type="number" step="any" class="receta-cantidad" value="${cantidad || ''}" placeholder="Cant." style="flex: 1; min-width: 0;" min="0.1" step="0.1">
      <input type="number" step="any" class="receta-costo" value="${costo != null ? costo : ''}" placeholder="Costo" style="flex: 1; min-width: 0;" min="0" step="0.01">
      <button type="button" class="action-btn" onclick="this.parentElement.remove(); recalcRbCosto();" style="background:var(--danger); border:none; padding:5px 10px;"><i data-lucide="trash-2"></i></button>
    `;
    const sel = row.querySelector('.receta-insumo');
    sel.value = insumo_id || '';
    items.appendChild(row);
    lucide.createIcons();
  };

  window.recalcRbCosto = function() {
    let total = 0;
    document.querySelectorAll('#rb-items .receta-row').forEach(row => {
      const ins_id = row.querySelector('.receta-insumo').value;
      const cant = parseFloat(row.querySelector('.receta-cantidad').value) || 0;
      const costoInput = row.querySelector('.receta-costo');
      let costo = costoInput ? parseFloat(costoInput.value) : NaN;
      if (isNaN(costo)) {
        const insObj = STATE.insumos.find(i => i.id == ins_id);
        costo = insObj ? parseFloat(insObj.costo_unitario) : 0;
      }
      total += cant * (costo || 0);
    });
costoPreview.textContent = `Costo calculado: $${total.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    if (totalInput && !rbManualTotal) totalInput.value = total;
  };
  if (totalInput) totalInput.addEventListener('input', () => { rbManualTotal = true; });

  if (editando && editando.insumos) {
    editando.insumos.forEach(ing => crearFila(ing.insumo_id, ing.cantidad, ing.costo_unitario));
  }

  addRowBtn.addEventListener('click', () => {
    crearFila(null, null);
    recalcRbCosto();
  });

  items.addEventListener('input', (e) => {
    if (e.target.classList.contains('receta-cantidad') || e.target.classList.contains('receta-insumo') || e.target.classList.contains('receta-costo')) recalcRbCosto();
  });

  recalcRbCosto();
};

// Funciones para Modal de Productos y Recetas
window.showAddProductoModal = async function() {
  try { await ensureRecetasBase(); } catch (e) {}
  DOM.genericModalTitle.innerHTML = '<i data-lucide="tag"></i> Nuevo Producto (con Receta)';
  
  let insumosOptions = STATE.insumos.map(i => `<option value="${i.id}">${i.nombre} (${i.unidad_medida})</option>`).join('');
  let recetasBaseOptions = `<option value="">-- Sin receta base --</option>` + STATE.recetasBase.map(rb => `<option value="${rb.id}">${rb.nombre}</option>`).join('');
  
  DOM.genericModalBody.innerHTML = `
    <div class="form-group">
      <label>Nombre del Producto</label>
      <input type="text" id="prod-nombre" placeholder="Ej: Batido de Proteína">
    </div>
    <div class="form-group">
      <label>Categoría</label>
      <select id="prod-categoria">
        ${opcionesCategoria()}
      </select>
    </div>
    <div class="form-group">
      <label>Receta Base (Plantilla)</label>
      <select id="prod-receta-base">${recetasBaseOptions}</select>
      <small style="color:var(--text-muted); font-size:12px;">Al asignar una plantilla, su costo y sus insumos se suman automáticamente.</small>
    </div>
    <div class="form-group">
      <label>Precio de Venta (COP)</label>
      <input type="number" step="any" id="prod-precio" value="0" min="0">
    </div>
    <div class="form-group" style="margin-top: 10px;">
      <label>Costo de Producción (Manual)</label>
      <input type="number" step="any" id="prod-costo" value="0" min="0">
      <small style="color:var(--text-muted); font-size:12px;">Para calcular desde la receta, déjalo en 0.</small>
    </div>
    <div class="form-group" style="margin-top: 10px;">
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="prod-es-batido" style="width:18px;height:18px;"> 
        <strong>Pedir Ingredientes al Vender (Opciones de Batido)</strong>
      </label>
    </div>
    <div class="form-group" style="margin-top: 10px;">
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="prod-es-combinado" style="width:18px;height:18px;"> 
        <strong>🍓 ¿Es Batido Combinado? (Selección manual de frutas al vender)</strong>
      </label>
      <small style="color:var(--text-muted); font-size:12px;">Márcalo si el cajero elegirá las frutas/insumos manualmente. Precio y costo fijos.</small>
    </div>
    
    <div class="receta-section" style="margin-top: 20px; padding-top: 20px; border-top: 1px solid var(--border-color);">
      <h4>Ingredientes (Receta)</h4>
      <div id="receta-items" style="margin-bottom: 10px;"></div>
      <button type="button" class="action-btn secondary" id="btn-add-receta-row" style="font-size: 12px; padding: 5px 10px;">
        <i data-lucide="plus"></i> Añadir Insumo
      </button>
    </div>
  `;
  
  lucide.createIcons();
  
  const addRowBtn = document.getElementById('btn-add-receta-row');
  const recetaItems = document.getElementById('receta-items');
  
  addRowBtn.addEventListener('click', () => {
    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.gap = '10px';
    row.style.marginBottom = '10px';
    row.className = 'receta-row';
    row.innerHTML = `
      <select class="receta-insumo" style="flex: 2; min-width: 0;">${insumosOptions}</select>
      <input type="number" step="any" class="receta-cantidad" placeholder="Cant." style="flex: 1; min-width: 0;" min="0.1" step="0.1">
      <button type="button" class="action-btn" onclick="this.parentElement.remove()" style="background:var(--danger); border:none; padding:5px 10px;"><i data-lucide="trash-2"></i></button>
    `;
    recetaItems.appendChild(row);
    lucide.createIcons();
  });
  
  DOM.btnSubmitGeneric.onclick = async () => {
    const nombre = document.getElementById('prod-nombre').value;
    const categoria = document.getElementById('prod-categoria').value;
    const precio_venta = document.getElementById('prod-precio').value;
    const es_batido = document.getElementById('prod-es-batido').checked;
    const receta_base_id = parseInt(document.getElementById('prod-receta-base').value) || null;
    
    const rows = document.querySelectorAll('.receta-row');
    const receta = [];
    let costo_produccion_calc = 0;
    
    rows.forEach(row => {
      const ins_id = row.querySelector('.receta-insumo').value;
      const cant = parseFloat(row.querySelector('.receta-cantidad').value) || 0;
      if (cant > 0) {
        receta.push({ insumo_id: parseInt(ins_id), cantidad: cant });
        const insObj = STATE.insumos.find(i => i.id == ins_id);
        if (insObj) {
          costo_produccion_calc += cant * parseFloat(insObj.costo_unitario);
        }
      }
    });

// El costo: si hay receta base, toma su COSTO TOTAL editable; si no, suma la receta propia
    if (receta_base_id) {
      const rbBase = STATE.recetasBase.find(r => r.id === receta_base_id);
      if (rbBase) costo_produccion_calc = parseFloat(rbBase.costo_total) || 0;
    }

    let costo_manual = parseFloat(document.getElementById('prod-costo').value) || 0;
    let costo_produccion = costo_manual > 0 ? costo_manual : costo_produccion_calc;

    try {
      const res = await fetch('/api/productos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre, categoria, precio_venta, costo_produccion, receta, es_batido, es_combinado: document.getElementById('prod-es-combinado').checked, receta_base_id })
      });
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.error || 'Error desconocido');
      }
      closeGenericModal();
      await loadInventarioData();
      renderProducts();
    } catch (err) {
      alert('Error: ' + err.message);
    }
  };
  
  DOM.genericModal.classList.add('open');
};

window.showEditProductoModal = async function(prod_id) {
  const prod = STATE.products.find(p => p.id === prod_id);
  if (!prod) return;

  try { await ensureRecetasBase(); } catch (e) {}

  DOM.genericModalTitle.innerHTML = `<i data-lucide="edit"></i> Editar Producto: ${prod.nombre}`;
  
  let insumosOptions = `<option value="" disabled selected>-- Seleccione un insumo --</option>` + STATE.insumos.map(i => `<option value="${i.id}">${i.nombre} (${i.unidad_medida})</option>`).join('');
  let recetasBaseOptions = `<option value="">-- Sin receta base --</option>` + STATE.recetasBase.map(rb => `<option value="${rb.id}">${rb.nombre}</option>`).join('');
  
  DOM.genericModalBody.innerHTML = `
    <div class="form-group">
      <label>Nombre del Producto</label>
      <input type="text" id="edit-prod-nombre" value="${prod.nombre}">
    </div>
    <div class="form-group">
      <label>Categoría</label>
      <select id="edit-prod-categoria">
        ${opcionesCategoria(prod.categoria)}
      </select>
    </div>
    <div class="form-group">
      <label>Receta Base (Plantilla)</label>
      <select id="edit-prod-receta-base">${recetasBaseOptions}</select>
      <small style="color:var(--text-muted); font-size:12px;">Los ingredientes de la plantilla se muestran abajo (no editables aquí).</small>
    </div>
    <div class="form-group">
      <label>Precio de Venta (COP)</label>
      <input type="number" step="any" id="edit-prod-precio" value="${prod.precio_venta}">
    </div>
    <div class="form-group" style="margin-top: 10px;">
      <label>Costo de Producción (Manual)</label>
      <input type="number" step="any" id="edit-prod-costo" value="" placeholder="${prod.costo_produccion}" data-original="${prod.costo_produccion}">
      <small style="color:var(--text-muted); font-size:12px;">Déjalo vacío para calcular el costo desde la receta.</small>
    </div>
    <div class="form-group" style="margin-top: 10px;">
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="edit-prod-es-batido" style="width:18px;height:18px;" ${prod.es_batido ? 'checked' : ''}> 
        <strong>Pedir Ingredientes al Vender (Opciones de Batido)</strong>
      </label>
    </div>
    <div class="form-group" style="margin-top: 10px;">
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="edit-prod-es-combinado" style="width:18px;height:18px;" ${prod.es_combinado ? 'checked' : ''}> 
        <strong>🍓 ¿Es Batido Combinado? (Selección manual de frutas al vender)</strong>
      </label>
      <small style="color:var(--text-muted); font-size:12px;">Márcalo si el cajero elegirá las frutas/insumos manualmente. Precio y costo fijos.</small>
    </div>
    
    <div class="receta-section" style="margin-top: 20px; padding-top: 20px; border-top: 1px solid var(--border-color);">
      <h4>Ingredientes (Receta)</h4>
      <div id="edit-receta-items" style="margin-bottom: 10px;">
        <div class="loading-cell">Cargando receta...</div>
      </div>
      <button type="button" class="action-btn secondary" id="btn-edit-add-receta-row" style="font-size: 12px; padding: 5px 10px;">
        <i data-lucide="plus"></i> Añadir Insumo
      </button>
    </div>
  `;
  lucide.createIcons();
  
  DOM.genericModal.classList.add('open');

  const selectBase = document.getElementById('edit-prod-receta-base');
  if (selectBase) selectBase.value = prod.receta_base_id || '';

  const recetaItems = document.getElementById('edit-receta-items');
  const addRowBtn = document.getElementById('btn-edit-add-receta-row');

  // Cargar receta actual
  try {
    const recetaRes = await fetch(`/api/productos/${prod_id}/receta`);
    const recetaActual = await recetaRes.json();
    recetaItems.innerHTML = '';
    
    const baseItems = (recetaActual || []).filter(item => parseInt(item.is_base) === 1);
    const specificItems = (recetaActual || []).filter(item => parseInt(item.is_base) !== 1);

    // Bloque de ingredientes de la receta base (solo lectura)
    if (baseItems.length > 0) {
      const baseBlock = document.createElement('div');
      baseBlock.style.marginBottom = '12px';
      baseBlock.style.padding = '10px 12px';
      baseBlock.style.background = 'rgba(100, 180, 196, 0.05)';
      baseBlock.style.border = '1px solid rgba(100, 180, 196, 0.2)';
      baseBlock.style.borderRadius = '8px';
      baseBlock.innerHTML = `
        <div style="font-weight:700; font-size:0.85rem; color:var(--accent-cyan); margin-bottom:6px;">
          🧬 Ingredientes de la Receta Base (no editables aquí)
        </div>
        ${baseItems.map(item => `
          <div style="display:flex; justify-content:space-between; font-size:0.8rem; padding:2px 0;">
            <span>${item.nombre} <span style="color:var(--color-muted);">(${item.unidad_medida})</span></span>
            <span>${parseFloat(item.cantidad).toLocaleString(undefined,{maximumFractionDigits:6})} × $${(parseFloat(item.costo_unitario)||0).toLocaleString(undefined,{maximumFractionDigits:6})}</span>
          </div>`).join('')}
      `;
      recetaItems.appendChild(baseBlock);
    }

    if (specificItems.length === 0 && baseItems.length > 0) {
      const p = document.createElement('p');
      p.className = 'text-muted';
      p.style.fontSize = '12px';
      p.innerHTML = 'Sin ingredientes adicionales. Puedes añadir extras específicos de este producto.';
      recetaItems.appendChild(p);
    } else if (specificItems.length === 0 && baseItems.length === 0) {
      recetaItems.innerHTML = '<p class="text-muted" style="font-size:12px;">Sin receta configurada. (Stock no vinculado a inventario)</p>';
    }

    specificItems.forEach(item => {
      const row = document.createElement('div');
      row.style.display = 'flex';
      row.style.gap = '10px';
      row.style.marginBottom = '10px';
      row.className = 'receta-row';
      row.innerHTML = `
        <select class="receta-insumo" style="flex: 2; min-width: 0;">
          ${STATE.insumos.map(i => `<option value="${i.id}" ${i.id == item.insumo_id ? 'selected' : ''}>${i.nombre} (${i.unidad_medida})</option>`).join('')}
        </select>
        <input type="number" step="any" class="receta-cantidad" value="${item.cantidad}" placeholder="Cant." style="flex: 1; min-width: 0;" min="0.1" step="0.1">
        <button type="button" class="action-btn" onclick="this.parentElement.remove()" style="background:var(--danger); border:none; padding:5px 10px;"><i data-lucide="trash-2"></i></button>
      `;
      recetaItems.appendChild(row);
    });
    lucide.createIcons();
  } catch (err) {
    recetaItems.innerHTML = '<p class="text-danger">Error cargando receta</p>';
  }

  addRowBtn.addEventListener('click', () => {
    const p = recetaItems.querySelector('.text-muted');
    if (p) p.remove();
    
    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.gap = '10px';
    row.style.marginBottom = '10px';
    row.className = 'receta-row';
    row.innerHTML = `
      <select class="receta-insumo" style="flex: 2; min-width: 0;">${insumosOptions}</select>
      <input type="number" step="any" class="receta-cantidad" placeholder="Cant." style="flex: 1; min-width: 0;" min="0.1" step="0.1">
      <button type="button" class="action-btn" onclick="this.parentElement.remove()" style="background:var(--danger); border:none; padding:5px 10px;"><i data-lucide="trash-2"></i></button>
    `;
    recetaItems.appendChild(row);
    lucide.createIcons();
  });

  DOM.btnSubmitGeneric.onclick = async () => {
    const nombre = document.getElementById('edit-prod-nombre').value;
    const categoria = document.getElementById('edit-prod-categoria').value;
    const precio_venta = document.getElementById('edit-prod-precio').value;
    const es_batido = document.getElementById('edit-prod-es-batido').checked;
    const es_combinado = document.getElementById('edit-prod-es-combinado').checked;
    const receta_base_id = parseInt(document.getElementById('edit-prod-receta-base').value) || null;
    
    const rows = document.querySelectorAll('#edit-receta-items .receta-row');
    const receta = [];
    let costo_produccion_calc = 0;
    
    rows.forEach(row => {
      const ins_id = row.querySelector('.receta-insumo').value;
      const cant = parseFloat(row.querySelector('.receta-cantidad').value) || 0;
      if (ins_id && cant > 0) {
        receta.push({ insumo_id: parseInt(ins_id), cantidad: cant });
        const insObj = STATE.insumos.find(i => i.id == ins_id);
        if (insObj) {
          costo_produccion_calc += cant * parseFloat(insObj.costo_unitario);
        }
      }
    });

// El costo: si hay receta base, toma su COSTO TOTAL editable; si no, suma la receta propia
    if (receta_base_id) {
      const rbBase = STATE.recetasBase.find(r => r.id === receta_base_id);
      if (rbBase) costo_produccion_calc = parseFloat(rbBase.costo_total) || 0;
    }

    const costoInput = document.getElementById('edit-prod-costo');
    const costoManualStr = costoInput.value.trim();

    // Si el usuario escribió un costo manual, se usa ese valor.
    // Si lo dejó vacío, se recalcula desde la receta.
    // Si no hay receta y el campo está vacío, se conserva el costo anterior.
    let costo_produccion;
    if (costoManualStr !== '') {
      costo_produccion = parseFloat(costoManualStr) || 0;
    } else if (costo_produccion_calc > 0) {
      costo_produccion = costo_produccion_calc;
    } else {
      costo_produccion = parseFloat(costoInput.dataset.original) || 0;
    }

    try {
      const bodyData = { nombre, categoria, precio_venta, costo_produccion, receta, es_batido, es_combinado, activo: true, receta_base_id };
      const res = await fetch(`/api/productos/${prod_id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyData)
      });
      
      if (!res.ok) {
        const responseData = await res.json();
        throw new Error(responseData.detalle || responseData.error || 'Error al actualizar');
      }
      
      closeGenericModal();
      await loadInventarioData();
      renderProducts();
    } catch (err) {
      alert('Error: ' + err.message);
    }
  };
};

// ============================================
// 10. MÓDULO CRÉDITO
// ============================================

function getInitials(nombre) {
  const p = String(nombre || '?').trim().split(/\s+/).slice(0, 2);
  return p.map(w => (w[0] || '').toUpperCase()).join('') || '?';
}

function renderCreditoKPIs(clientes) {
  const list = clientes || [];
  const total = list.reduce((s, c) => s + (parseFloat(c.saldo_deudor) || 0), 0);
  const conDeuda = list.filter(c => (parseFloat(c.saldo_deudor) || 0) > 0).length;
  const alDia = list.length - conDeuda;
  const limiteTotal = list.reduce((s, c) => s + (parseFloat(c.limite_credito) || 0), 0);
  const disponibleTotal = Math.max(0, limiteTotal - total);

  const elTotal = document.getElementById('cred-kpi-total');
  const elTotalSub = document.getElementById('cred-kpi-total-sub');
  const elClientes = document.getElementById('cred-kpi-clientes');
  const elAlDia = document.getElementById('cred-kpi-al-dia');
  const elLimite = document.getElementById('cred-kpi-limite');
  const elDisp = document.getElementById('cred-kpi-disponible');

  if (elTotal) elTotal.textContent = '$' + total.toLocaleString('es-VE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  if (elTotalSub) elTotalSub.textContent = conDeuda + ' clientes con deuda';
  if (elClientes) elClientes.textContent = list.length;
  if (elAlDia) elAlDia.textContent = alDia + ' al día';
  if (elLimite) elLimite.textContent = '$' + limiteTotal.toLocaleString('es-VE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  if (elDisp) elDisp.textContent = '$' + disponibleTotal.toLocaleString('es-VE', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' disponible';
}

async function loadClientesData() {
  try {
    const clientes = await fetch('/api/clientes').then(r => { if (!r.ok) throw new Error(); return r.json() });
    STATE.clientes = clientes;
    renderClientesTable(clientes);
    renderCreditoKPIs(clientes);
  } catch (err) {
    console.error('Error cargando clientes:', err);
    showOfflineMessage('tbody-clientes', 8);
  }
}

function renderClientesTable(clientes) {
  const tbody = document.getElementById('tbody-clientes');
  if (!clientes || clientes.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="loading-cell">No hay clientes registrados. Usa el botón "Nuevo Cliente" para crear uno.</td></tr>';
    return;
  }
  tbody.innerHTML = clientes.map(c => {
    const saldo = parseFloat(c.saldo_deudor);
    const limite = parseFloat(c.limite_credito);
    let statusClass = 'status-ok', statusText = 'Al día';
    
    if (saldo < 0) { 
      statusClass = 'status-ok'; 
      statusText = 'Saldo a Favor'; 
    } else if (saldo > 0 && saldo >= limite) { 
      statusClass = 'status-critical'; 
      statusText = 'Límite'; 
    } else if (saldo > 0) { 
      statusClass = 'status-warn'; 
      statusText = 'Con deuda'; 
    }

    const saldoDisplay = saldo < 0 
      ? `<span style="color:var(--success)">$${Math.abs(saldo).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} (A favor)</span>` 
      : `$${saldo.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;

    const pct = limite > 0 ? Math.min(100, (saldo / limite) * 100) : (saldo > 0 ? 100 : 0);
    const barClass = pct >= 100 ? 'danger' : (pct >= 70 ? 'warn' : '');

    return `
      <tr>
        <td>${c.id}</td>
        <td><div class="client-name-cell"><div class="client-avatar">${getInitials(c.nombre)}</div><strong>${c.nombre}</strong> ${c.permite_saldo_favor ? '<i data-lucide="award" style="width:12px; height:12px; color:var(--cyan-neon);" title="Permite Saldo a Favor"></i>' : ''}${parseFloat(c.perdida_cop) > 0 ? `<span class="status-pill status-critical pill-perdida" title="Deuda que no pagó, pasada a pérdidas">Pérdida ${fmtMontoMoneda(parseFloat(c.perdida_cop), 'COP')}</span>` : ''}</div></td>
        <td>${c.identificacion}</td>
        <td>${c.telefono || '-'}</td>
        <td><div>$${limite.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}</div><div class="credit-bar"><div class="credit-bar-fill ${barClass}" style="width:${pct}%"></div></div></td>
        <td class="font-outfit">${saldoDisplay}</td>
        <td><span class="status-pill ${statusClass}">${statusText}</span></td>
        <td>
          <div class="table-actions">
            <button class="table-btn btn-detail" onclick="loadClientDetail(${c.id})"><i data-lucide="eye" style="width:12px; height:12px;"></i> Ver</button>
            <button class="table-btn" style="background:var(--success); color:#000;" onclick="showAbonoModal(${c.id}, '${c.nombre.replace(/'/g, "\\'")}', ${saldo})">Abonar</button>
            <button class="table-btn" style="background:var(--warning); color:#000;" onclick="showRegistrarDeudaModal(${c.id}, '${c.nombre.replace(/'/g, "\\'")}', ${parseFloat(c.saldo_deudor)}, ${parseFloat(c.limite_credito)})">+ Deuda</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
  window.filtrarTabla('search-clientes-input', 'tbody-clientes');
  mostrarTabPerdidas();
  if (typeof lucide !== 'undefined') lucide.createIcons();
}

window.loadClientDetail = async function(clientId) {
  if (!STATE.apiOnline) return;
  try {
    const data = await fetch(`/api/clientes/${clientId}`).then(r => r.json());
    STATE.selectedClientId = clientId;
    
    const panel = document.getElementById('client-detail-panel');
    panel.style.display = 'flex';
    
    document.getElementById('detail-client-name').textContent = data.cliente.nombre;
    document.getElementById('dc-avatar').textContent = getInitials(data.cliente.nombre);
    const dcSub = document.getElementById('dc-sub');
    if (dcSub) {
      let subHtml = '<span><i data-lucide="id-card"></i> ' + data.cliente.identificacion + '</span>';
      if (data.cliente.telefono) subHtml += '<span><i data-lucide="phone"></i> ' + data.cliente.telefono + '</span>';
      dcSub.innerHTML = subHtml;
    }
    
    const saldo = parseFloat(data.cliente.saldo_deudor);
    const limite = parseFloat(data.cliente.limite_credito);
    
    const saldoLabel = saldo < 0 ? 'Saldo a Favor' : 'Saldo Deudor';
    const saldoDisplay = saldo < 0 ? `+ $${Math.abs(saldo).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}` : `$${saldo.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    const disponible = saldo < 0 ? limite + Math.abs(saldo) : Math.max(0, limite - saldo);

    document.getElementById('client-stats').innerHTML = `
      <div class="stat-card">
        <div class="stat-icon" style="background:rgba(220, 38, 38, 0.1);color:var(--danger);"><i data-lucide="wallet"></i></div>
        <span class="stat-label">${saldoLabel}</span>
        <span class="stat-value" style="color: ${saldo < 0 ? 'var(--cyan-neon)' : (saldo > 0 ? 'var(--danger)' : 'var(--success)')}">${saldoDisplay}</span>
      </div>
      <div class="stat-card">
        <div class="stat-icon" style="background:rgba(139,92,246,0.12);color:#1d8299;"><i data-lucide="credit-card"></i></div>
        <span class="stat-label">Límite Crédito</span>
        <span class="stat-value">$${limite.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span>
      </div>
      <div class="stat-card">
        <div class="stat-icon" style="background:rgba(100, 180, 196, 0.1);color:var(--cyan-neon);"><i data-lucide="piggy-bank"></i></div>
        <span class="stat-label">Disponible</span>
        <span class="stat-value" style="color: var(--cyan-neon)">$${disponible.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span>
      </div>
      <div class="stat-card">
        <div class="stat-icon" style="background:rgba(21, 128, 61, 0.1);color:var(--success);"><i data-lucide="receipt"></i></div>
        <span class="stat-label">Compras Registradas</span>
        <span class="stat-value">${data.compras ? data.compras.length : 0}</span>
      </div>
    `;

    // Historial
    const tbody = document.getElementById('tbody-client-history');
    // Compras con sus productos; abonos con lo que pagaron (método y moneda) y qué compras cancelaron
    const movements = [];
    const nota = (t) => t && t !== '-' && t !== 'Venta desde Terminal POS' ? `<div class="mov-nota">${escHtml(t)}</div>` : '';
    if (data.compras) {
      data.compras.forEach(v => {
        const anulada = v.tipo_transaccion === 'Anulada';
        const credito = parseFloat(v.monto_credito) || 0;
        const total = parseFloat(v.total) || 0;
        movements.push({
          fecha: v.fecha, fecha_txt: v.fecha_txt, tipo: anulada ? 'Anulada' : 'Compra', clase: anulada ? 'status-critical' : 'status-warn', signo: '', monto: total,
          detalle: `${v.productos ? `<div class="mov-productos">${escHtml(v.productos)}</div>` : ''}${!anulada && credito > 0 && credito < total - 0.5 ? `<div class="mov-nota">A crédito: ${fmtMontoMoneda(credito, 'COP')}</div>` : ''}${nota(v.notas)}`
        });
      });
    }
    if (data.abonos) {
      data.abonos.forEach(a => {
        const monto = parseFloat(a.monto_total_cop) || 0;
        if (a.es_deuda) {
          // Deuda anotada a mano (se guarda en la tabla de abonos con monto negativo, pero NO es un abono)
          movements.push({ fecha: a.fecha, fecha_txt: a.fecha_txt, tipo: 'Deuda', clase: 'status-warn', signo: '+', monto: -monto,
            detalle: `<div class="mov-productos">Deuda anotada a mano</div>${nota(a.notas && a.notas !== 'Deuda anotada a mano' ? a.notas : '')}
              <div class="mov-acciones"><button class="action-btn btn-danger" style="padding: 2px 5px; font-size: 12px;" onclick="eliminarAbono(${a.id}, true)">Borrar deuda</button></div>` });
          return;
        }
        const pago = (a.pagos || []).map(p => `${escHtml(p.metodo_pago)} <strong>${fmtMontoMoneda(p.monto_original, p.moneda)}</strong>${p.moneda !== 'COP' ? ` <small>(${fmtMontoMoneda(p.monto_cop, 'COP')})</small>` : ''}${p.referencia ? ` <small>· Ref. ${escHtml(p.referencia)}</small>` : ''}`).join(' + ');
        const cancelo = (a.cancelo || []).map(c => `<li>${escHtml(c.descripcion)}: ${fmtMontoMoneda(c.monto_cop, 'COP')}</li>`).join('');
        movements.push({
          fecha: a.fecha, fecha_txt: a.fecha_txt, tipo: 'Abono', clase: 'status-ok', signo: '-', monto,
          detalle: `${pago ? `<div class="mov-pago">Pagó con: ${pago}</div>` : ''}${cancelo ? `<ul class="mov-cancelo">${cancelo}</ul>` : ''}${nota(a.notas)}
            <div class="mov-acciones"><button class="action-btn btn-mini" onclick="verReciboAbono(${a.id})"><i data-lucide="receipt"></i> Recibo</button>
            <button class="action-btn btn-danger" style="padding: 2px 5px; font-size: 12px;" onclick="eliminarAbono(${a.id})">Borrar</button></div>`
        });
      });
    }
    (data.perdidas || []).forEach(p => {
      const monto = parseFloat(p.monto_cop) || 0;
      movements.push({ fecha: p.fecha, fecha_txt: p.fecha_txt, tipo: 'Pérdida', clase: 'status-critical', signo: '-', monto,
        detalle: `<div class="mov-productos">Pasó a pérdidas: no lo va a pagar${p.usuario_nombre ? ` <small>(${escHtml(p.usuario_nombre)})</small>` : ''}</div>${nota(p.motivo)}` });
      if (p.recuperada_en) movements.push({ fecha: p.recuperada_en, fecha_txt: p.recuperada_txt, tipo: 'Recuperada', clase: 'status-warn', signo: '+', monto,
        detalle: `<div class="mov-productos">Volvió a deberlo (se recuperó de pérdidas)${p.recuperada_por ? ` <small>(${escHtml(p.recuperada_por)})</small>` : ''}</div>` });
    });
    movements.sort((a, b) => new Date(b.fecha) - new Date(a.fecha));

    if (movements.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="loading-cell">Sin movimientos registrados.</td></tr>';
    } else {
      tbody.innerHTML = movements.map(m => `
        <tr>
          <td>${escHtml(m.fecha_txt || new Date(m.fecha).toLocaleDateString('es-ES'))}</td>
          <td><span class="status-pill ${m.clase}">${m.tipo}</span></td>
          <td class="font-outfit">${m.signo}${fmtMontoMoneda(m.monto, 'COP')}</td>
          <td class="mov-detalle">${m.detalle || '-'}</td>
        </tr>
      `).join('');
    }

    // Botón registrar abono
    document.getElementById('btn-registrar-abono').onclick = () => showAbonoModal(clientId, data.cliente.nombre, saldo);
    document.getElementById('btn-registrar-deuda').onclick = () => showRegistrarDeudaModal(clientId, data.cliente.nombre, saldo, limite);
    const btnPerdida = document.getElementById('btn-pasar-perdidas');
    if (btnPerdida) {
      btnPerdida.style.display = esAdminPerdidas() && saldo > 0.005 ? '' : 'none';
      btnPerdida.onclick = () => showPasarAPerdidasModal(clientId, data.cliente.nombre, saldo);
    }
    if (typeof lucide !== 'undefined') lucide.createIcons();

  } catch (err) {
    console.error('Error cargando detalle:', err);
  }
};

document.getElementById('btn-close-detail')?.addEventListener('click', () => {
  document.getElementById('client-detail-panel').style.display = 'none';
  STATE.selectedClientId = null;
});

// ============================================
// 11. MÓDULO REPORTES
// ============================================

async function loadCierreDiario() {
  if (!STATE.apiOnline) return;
  const fecha = document.getElementById('report-date').value;
  try {
    const data = await fetch(`/api/reportes/cierre-diario?fecha=${fecha}`).then(r => r.json());
    
    document.getElementById('kpi-ventas').textContent = `${data.resumen.ingresos_totales_cop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    document.getElementById('kpi-transacciones').textContent = `${data.resumen.total_transacciones} transacciones`;
    pintarCreditosReporte('creditos-diario', data.creditos, true);
    if (document.getElementById('kpi-credito')) {
      document.getElementById('kpi-credito').textContent = `${(data.resumen.ventas_credito_cop || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    }
    if (document.getElementById('kpi-cobranza')) {
      document.getElementById('kpi-cobranza').textContent = `${data.resumen.cobranza_deudas_cop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    }
    
    document.getElementById('kpi-costo').textContent = `$${data.resumen.costo_produccion.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    document.getElementById('kpi-costo-cortesias').textContent = `+ Cortesías: $${data.resumen.costo_cortesias.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} | Mermas: -$${(data.resumen.mermas_descontadas || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    
    document.getElementById('kpi-gastos').textContent = `$${data.resumen.gastos_operacionales.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    document.getElementById('kpi-diferencial').textContent = `Dif. Cambiario: ${data.resumen.diferencial_cambiario > 0 ? '+' : ''}$${data.resumen.diferencial_cambiario.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    
    const kpiReposicion = document.getElementById('kpi-reposicion');
    if (kpiReposicion) {
      kpiReposicion.textContent = `$${(data.resumen.reposicion_stock_cop || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    }

    document.getElementById('kpi-utilidad').textContent = `$${data.resumen.utilidad_neta.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    
    const isProfit = data.resumen.utilidad_neta >= 0;
    document.getElementById('kpi-utilidad').style.color = isProfit ? 'var(--success)' : 'var(--danger)';
    document.getElementById('kpi-margen').textContent = isProfit ? 'Ganancia' : 'Pérdida';

    // Desglose de pagos, separando Ventas (contado) de Cobranza (abonos)
    const tbodyPagos = document.getElementById('tbody-pagos-diario');
    const tbodyCobranza = document.getElementById('tbody-cobranza-diario');
    const ventasRows = (data.desglose_pagos || []).filter(p => (p.origen || 'Venta') === 'Venta');
    const cobranzaRows = (data.desglose_pagos || []).filter(p => p.origen === 'Cobranza');

    const renderPagoRow = (p) => `
        <tr>
          <td><strong>${p.metodo_pago}</strong></td>
          <td>${p.moneda}</td>
          <td>${p.cantidad_pagos}</td>
          <td>${parseFloat(p.total_original).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
          <td class="font-outfit">$${parseFloat(p.total_cop).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        </tr>
      `;

    tbodyPagos.innerHTML = ventasRows.length === 0
      ? '<tr><td colspan="5" class="loading-cell">Sin ventas de contado para esta fecha.</td></tr>'
      : ventasRows.map(renderPagoRow).join('');

    if (tbodyCobranza) {
      tbodyCobranza.innerHTML = cobranzaRows.length === 0
        ? '<tr><td colspan="5" class="loading-cell">Sin cobranza de deudas para esta fecha.</td></tr>'
        : cobranzaRows.map(renderPagoRow).join('');
    }

    // Desglose de Gastos Operativos
    const gastosSection = document.getElementById('section-gastos-desglose');
    const tbodyGastos = document.getElementById('tbody-gastos-diario');
    if (data.desglose_gastos && data.desglose_gastos.length > 0) {
      // Render the table rows
      tbodyGastos.innerHTML = data.desglose_gastos.map(g => {
        const hora = new Date(g.fecha).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
        const catLabel = g.categoria === 'REPOSICION' ? '📦 Reposición (Stock)' 
                       : g.categoria === 'NOMINA' ? '👤 Nómina' 
                       : '💸 Gasto General';
        const catClass = g.categoria === 'REPOSICION' ? 'color:var(--warning)' 
                       : g.categoria === 'NOMINA' ? 'color:var(--info)' 
                       : 'color:var(--danger)';
        return `
          <tr>
            <td>${hora}</td>
            <td><span style="${catClass}; font-weight:600;">${catLabel}</span></td>
            <td>${g.descripcion || '—'}</td>
            <td>${g.moneda} ${parseFloat(g.monto).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
            <td>${g.metodo_pago || '—'}</td>
            <td class="font-outfit" style="color:var(--danger)">-$${parseFloat(g.monto_cop).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
          </tr>
        `;
      }).join('');
      
      // Update KPI sub-text to show count
      document.getElementById('kpi-diferencial').textContent = `${data.desglose_gastos.length} gasto(s) | Dif. Cambiario: ${data.resumen.diferencial_cambiario > 0 ? '+' : ''}$${data.resumen.diferencial_cambiario.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
    } else {
      tbodyGastos.innerHTML = '<tr><td colspan="6" class="loading-cell">Sin gastos registrados para esta fecha.</td></tr>';
      gastosSection.style.display = 'none';
    }

    // Click handler for KPI card to toggle gastos desglose
    const kpiCardGastos = document.getElementById('kpi-card-gastos');
    // Remove old handler to avoid stacking
    const newKpiCard = kpiCardGastos.cloneNode(true);
    kpiCardGastos.parentNode.replaceChild(newKpiCard, kpiCardGastos);
    newKpiCard.addEventListener('click', () => {
      const section = document.getElementById('section-gastos-desglose');
      const isVisible = section.style.display !== 'none';
      section.style.display = isVisible ? 'none' : 'flex';
      // Animate the chevron icon
      const chevron = newKpiCard.querySelector('[data-lucide="chevron-down"], [data-lucide="chevron-up"]');
      if (chevron) {
        chevron.style.transform = isVisible ? 'rotate(0deg)' : 'rotate(180deg)';
        chevron.style.transition = 'transform 0.3s ease';
      }
    });

    // Productos vendidos
    const tbodyProd = document.getElementById('tbody-productos-diario');
    if (data.productos_vendidos.length === 0) {
      tbodyProd.innerHTML = '<tr><td colspan="6" class="loading-cell">Sin productos vendidos.</td></tr>';
    } else {
      tbodyProd.innerHTML = data.productos_vendidos.map(p => {
        const ingreso = parseFloat(p.ingreso_total);
        const costo = parseFloat(p.costo_total);
        return `
          <tr>
            <td><strong>${p.nombre}</strong></td>
            <td>${p.categoria}</td>
            <td>${parseFloat(p.unidades_vendidas)}</td>
            <td class="font-outfit">$${ingreso.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
            <td>$${costo.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
            <td class="text-success font-outfit">$${(ingreso - costo).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
          </tr>
        `;
      }).join('');
    }

    // Alertas inventario
    const alertSection = document.getElementById('section-alertas-inv');
    const alertList = document.getElementById('alertas-inv-list');
    if (data.alertas_inventario.length > 0) {
      alertSection.style.display = 'flex';
      alertList.innerHTML = data.alertas_inventario.map(a => `
        <div class="alert-item alert-danger">
          <i data-lucide="alert-triangle"></i>
          <span><strong>${a.nombre}</strong>: Stock ${parseFloat(a.stock_actual)} ${a.unidad_medida} (mínimo: ${parseFloat(a.stock_minimo)})</span>
        </div>
      `).join('');
    } else {
      alertSection.style.display = 'none';
    }

    lucide.createIcons();
  } catch (err) {
    console.error('Error cargando cierre diario:', err);
  }
}

async function loadCierreSemanal() {
  if (!STATE.apiOnline) return;
  try {
    const desde = document.getElementById('sem-fecha-desde').value;
    const hasta = document.getElementById('sem-fecha-hasta').value;
    const turnoDesde = document.getElementById('sem-turno-desde').value;
    const turnoHasta = document.getElementById('sem-turno-hasta').value;

    let url = `/api/reportes/cierre-rango?desde=${desde}&hasta=${hasta}`;
    if (turnoDesde) url += `&turno_desde=${encodeURIComponent(turnoDesde)}`;
    if (turnoHasta) url += `&turno_hasta=${encodeURIComponent(turnoHasta)}`;

    const data = await fetch(url).then(r => r.json());
    pintarCreditosReporte('creditos-semanal', data.creditos, true);

    // Ventas del período = todo lo facturado (contado + crédito), igual que el costo y la ganancia
    const r = data.resumen;
    const costo = r.costo_produccion || 0;
    const utilidad = r.utilidad_neta || 0;
    const mermas = r.mermas_descontadas || 0;

    document.getElementById('kpi-ventas-sem').textContent = pesosReporte(r.total_ventas_cop);
    document.getElementById('kpi-trans-sem').textContent = `Contado ${pesosReporte(r.ingresos_totales_cop)} · Crédito ${pesosReporte(r.ventas_credito_cop)} · ${r.total_transacciones} ventas`;
    document.getElementById('kpi-costo-sem').textContent = pesosReporte(costo);
    document.getElementById('kpi-gastos-sem-sub').textContent = `De todo lo vendido, incluye crédito${r.costo_cortesias ? ` · Cortesías aparte ${pesosReporte(r.costo_cortesias)}` : ''}`;
    document.getElementById('kpi-utilidad-sem').textContent = pesosReporte(utilidad);
    document.getElementById('kpi-margen-sem').textContent = `Ventas − costo ${pesosReporte(r.ganancia_ventas_cop ?? (r.total_ventas_cop - costo))}${mermas ? ` · Mermas −${pesosReporte(mermas)}` : ''} · Margen ${r.margen_utilidad_pct || 0}%`;
    document.getElementById('kpi-utilidad-sem').style.color = utilidad >= 0 ? 'var(--success)' : 'var(--danger)';
    pintarCuadreTurnos('cuadre-semanal', data);

    // Chart de barras
    const chartContainer = document.getElementById('chart-ventas-semana');
    if (data.ventas_por_dia.length > 0) {
      const maxVal = Math.max(...data.ventas_por_dia.map(d => parseFloat(d.total_cop) || 0));
      chartContainer.innerHTML = data.ventas_por_dia.map(d => {
        const val = parseFloat(d.total_cop) || 0;
        const height = maxVal > 0 ? Math.max(4, (val / maxVal) * 100) : 4;
        const diaStr = typeof d.dia === 'string' ? d.dia : (d.dia instanceof Date ? d.dia.toISOString().slice(0, 10) : String(d.dia).slice(0, 10));
        const dateObj = new Date(diaStr + 'T12:00:00');
        const dayName = dateObj.toLocaleDateString('es-ES', { weekday: 'short' });
        const dayDate = dateObj.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' });
        return `
          <div class="chart-bar-item">
            <span class="chart-bar-value">$${(val / 1000).toFixed(0)}k</span>
            <div class="chart-bar" style="height: ${height}%"></div>
            <span class="chart-bar-label">${dayName}<br>${dayDate}</span>
          </div>
        `;
      }).join('');
    } else {
      chartContainer.innerHTML = '<div style="text-align:center; color:var(--color-muted); padding:40px; width:100%;">Sin datos para este período.</div>';
    }

    // Desglose pagos
    const tbodyPagos = document.getElementById('tbody-pagos-semanal');
    if (data.desglose_pagos && data.desglose_pagos.length > 0) {
      tbodyPagos.innerHTML = data.desglose_pagos.map(p => `
        <tr>
          <td><strong>${p.metodo_pago}</strong></td>
          <td>${p.moneda}</td>
          <td>${p.cantidad_pagos}</td>
          <td>${parseFloat(p.total_original).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
          <td class="font-outfit">$${parseFloat(p.total_cop).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        </tr>
      `).join('');
    } else {
      tbodyPagos.innerHTML = '<tr><td colspan="5" class="loading-cell">Sin pagos registrados en este período.</td></tr>';
    }

    // Top productos
    const tbody = document.getElementById('tbody-productos-semanal');
    if (data.productos_vendidos.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="loading-cell">Sin ventas en este período.</td></tr>';
    } else {
      tbody.innerHTML = data.productos_vendidos.map(p => {
        const ingreso = parseFloat(p.ingreso_total);
        const costoP = parseFloat(p.costo_total);
        return `
        <tr>
          <td><strong>${p.nombre}</strong></td>
          <td>${p.categoria}</td>
          <td>${parseFloat(p.unidades_vendidas)}</td>
          <td class="font-outfit">$${ingreso.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
          <td>$${costoP.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
          <td class="text-success font-outfit">$${(ingreso - costoP).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        </tr>
      `;
      }).join('');
    }
  } catch (err) {
    console.error('Error cargando cierre semanal:', err);
  }
}

// ============== CIERRE MENSUAL ==============
// Primer y último día del mes (AAAA-MM)
function limitesMes(mesValue) {
  const [year, month] = mesValue.split('-').map(Number);
  const mm = String(month).padStart(2, '0');
  const lastDay = new Date(year, month, 0).getDate();
  return { desde: `${year}-${mm}-01`, hasta: `${year}-${mm}-${String(lastDay).padStart(2, '0')}` };
}
function sumarDias(fecha, dias) {
  const d = new Date(fecha + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}
const ddmm = (f) => f ? `${String(f).slice(8, 10)}/${String(f).slice(5, 7)}` : '';
const ddmmaaaa = (f) => f ? `${ddmm(f)}/${String(f).slice(0, 4)}` : '';

// Dónde empieza ("ini") y termina ("fin") el cierre: día, turno y cajero por separado.
// Con turno o cajero, el periodo se corta a la hora exacta en que abrió (inicio) o cerró (fin)
// ese turno; sin ellos, va de las 00:00 del día de inicio a las 23:59 del día final.
const TURNOS_CAJA = ['Mañana', 'Tarde', 'Completo'];
const limitesMen = { ini: { fecha: null, turnos: [] }, fin: { fecha: null, turnos: [] } };

async function turnosEntre(desde, hasta) {
  try {
    const r = await fetch(`/api/reportes/turnos?desde=${desde}&hasta=${hasta}`);
    if (r.ok) return (await r.json()).turnos || [];
  } catch (e) {
    console.error('Error cargando los turnos:', e);
  }
  return [];
}

// Cajeros que tuvieron turno ese día (solo los del turno elegido, si hay uno)
function pintarCajerosLimite(lado) {
  const selT = document.getElementById(`men-${lado}-turno`);
  const selC = document.getElementById(`men-${lado}-cajero`);
  const previo = selC.value;
  const cajeros = [...new Set(limitesMen[lado].turnos.filter(t => !selT.value || t.turno === selT.value).map(t => t.cajero))];
  selC.innerHTML = '<option value="">Cualquier cajero</option>' + cajeros.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('');
  selC.value = cajeros.includes(previo) ? previo : '';
}

// Lee los turnos del día elegido y llena turno y cajero. Con "porDefecto" deja elegido el
// primer turno del día (inicio) o el último (fin); si no, mantiene lo que había si ese día existe.
async function cargarLimiteMes(lado, porDefecto) {
  const fecha = document.getElementById(`men-${lado}-fecha`).value;
  const selT = document.getElementById(`men-${lado}-turno`);
  const turnos = fecha ? await turnosEntre(fecha, fecha) : [];
  if (document.getElementById(`men-${lado}-fecha`).value !== fecha) return; // cambiaron el día mientras cargaba
  limitesMen[lado] = { fecha, turnos };
  const previo = selT.value;
  const nombres = [...new Set([...TURNOS_CAJA, ...turnos.map(t => t.turno)])];
  const hubo = (n) => turnos.some(t => t.turno === n);
  const todoElDia = lado === 'ini' ? 'Todo el día (desde las 00:00)' : 'Todo el día (hasta las 23:59)';
  selT.innerHTML = `<option value="">${todoElDia}</option>` +
    nombres.map(n => `<option value="${escHtml(n)}"${hubo(n) ? '' : ' disabled'}>${escHtml(n)}${hubo(n) ? '' : ' (no hubo)'}</option>`).join('');
  if (porDefecto) {
    const t = lado === 'ini' ? turnos[0] : turnos[turnos.length - 1];
    selT.value = t ? t.turno : '';
  } else {
    selT.value = hubo(previo) ? previo : '';
  }
  pintarCajerosLimite(lado);
  pintarLimiteMes(lado);
}

// El turno exacto que queda con día + turno + cajero ({ sesion: null } = todo el día)
function turnoDelLimite(lado) {
  const { fecha, turnos } = limitesMen[lado];
  const turno = document.getElementById(`men-${lado}-turno`).value;
  const cajero = document.getElementById(`men-${lado}-cajero`).value;
  if (!turno && !cajero) return { sesion: null };
  const m = turnos.filter(t => (!turno || t.turno === turno) && (!cajero || t.cajero === cajero));
  if (!m.length) return { error: `El ${ddmmaaaa(fecha)} no hubo turno${turno ? ' ' + turno : ''}${cajero ? ' de ' + cajero : ''}.` };
  return { sesion: lado === 'ini' ? m[0] : m[m.length - 1] };
}

// Debajo de cada lado: desde/hasta qué hora exacta queda el cierre
function pintarLimiteMes(lado) {
  const info = document.getElementById(`men-${lado}-info`);
  if (!info) return;
  const fecha = limitesMen[lado].fecha;
  const r = turnoDelLimite(lado);
  info.classList.toggle('men-error', !!r.error);
  if (!fecha) { info.textContent = 'Elige el día.'; return; }
  if (r.error) { info.textContent = '⚠️ ' + r.error; return; }
  const t = r.sesion;
  if (!t) {
    info.textContent = lado === 'ini' ? `Desde el ${ddmmaaaa(fecha)} a las 00:00.` : `Hasta el ${ddmmaaaa(fecha)} a las 23:59.`;
  } else if (lado === 'ini') {
    info.textContent = `Desde que abrió el turno ${t.turno} de ${t.cajero}: ${ddmmaaaa(t.fecha_apertura)} a las ${t.hora_apertura || '—'}.`;
  } else {
    info.textContent = t.abierta
      ? `Hasta ahora: el turno ${t.turno} de ${t.cajero} sigue abierto.`
      : `Hasta que cerró el turno ${t.turno} de ${t.cajero}: ${ddmmaaaa(t.fecha_cierre)} a las ${t.hora_cierre || '—'}.`;
  }
}

// Al elegir otro mes: del día 1 al último día, con el primer turno del día 1 y el último del último día
async function prepararLimitesMes(mesValue) {
  if (!mesValue || !document.getElementById('men-ini-fecha')) return;
  const { desde, hasta } = limitesMes(mesValue);
  document.getElementById('men-ini-fecha').value = desde;
  document.getElementById('men-fin-fecha').value = hasta;
  document.getElementById('men-periodo').innerHTML = '';
  await Promise.all([cargarLimiteMes('ini', true), cargarLimiteMes('fin', true)]);
}

// Turnos que abrieron un día y cerraron otro justo en el borde del periodo (inicio o fin)
async function crucesDelPeriodo(desde, hasta) {
  const [alInicio, alFinal] = await Promise.all([turnosEntre(sumarDias(desde, -5), desde), turnosEntre(sumarDias(hasta, -5), hasta)]);
  const porId = new Map([...alInicio, ...alFinal].map(t => [t.id, t]));
  return [...porId.values()].filter(t => {
    const ap = t.fecha_apertura, ci = t.fecha_cierre || localDateStr();
    return (ap < desde && ci >= desde) || (ap <= hasta && ci > hasta);
  });
}

// Línea "Este cierre va del ... al ..." y, por cada cruce, si ese turno entra completo, en parte o no entra
function pintarPeriodoMes(p, cruces) {
  const el = document.getElementById('men-periodo');
  if (!el || !p) return;
  const quien = (t) => `Turno ${escHtml(t.turno)} · ${escHtml(t.cajero)}`;
  const ini = p.inicio
    ? `<strong>${ddmmaaaa(p.inicio.fecha_apertura)} ${escHtml(p.inicio.hora_apertura || '')}</strong> (${quien(p.inicio)})`
    : `<strong>${ddmmaaaa(p.desde)} 00:00</strong>`;
  const fin = p.fin
    ? (p.fin.abierta
      ? `<strong>ahora</strong> (${quien(p.fin)}, todavía abierto)`
      : `<strong>${ddmmaaaa(p.fin.fecha_cierre)} ${escHtml(p.fin.hora_cierre || '')}</strong> (${quien(p.fin)})`)
    : `<strong>${ddmmaaaa(p.hasta)} 23:59</strong>`;
  let html = `📅 Este cierre va del ${ini} al ${fin}${p.total_turnos ? ` · ${p.total_turnos} turno(s)` : ''}.`;

  // Momentos como "AAAA-MM-DD HH:MM" para comparar
  const momento = (f, h) => `${f} ${h || '00:00'}`;
  const desde = p.inicio ? momento(p.inicio.fecha_apertura, p.inicio.hora_apertura) : `${p.desde} 00:00`;
  const hasta = p.fin ? (p.fin.abierta ? '9999' : momento(p.fin.fecha_cierre, p.fin.hora_cierre)) : `${p.hasta} 23:59`;
  html += (cruces || []).map(t => {
    const a = momento(t.fecha_apertura, t.hora_apertura);
    const c = t.abierta ? '9999' : momento(t.fecha_cierre, t.hora_cierre);
    let estado;
    if (a >= desde && c <= hasta) estado = 'cuenta completo en este cierre.';
    else if (c < desde || a > hasta) estado = 'no entra en este cierre.';
    else estado = `solo entra una parte. Para contarlo completo, ponlo como ${a < desde ? 'inicio' : 'fin'}: día ${ddmm(t.fecha_apertura)}, turno ${escHtml(t.turno)}.`;
    const cerro = t.abierta ? 'sigue abierto' : `cerró el ${ddmmaaaa(t.fecha_cierre)} ${escHtml(t.hora_cierre || '')}`;
    return `<div class="men-cruce">⚠️ Cruce: el ${quien(t)} abrió el ${ddmmaaaa(t.fecha_apertura)} ${escHtml(t.hora_apertura || '')} y ${cerro}. ${estado}</div>`;
  }).join('');
  el.innerHTML = html;
}

// Pesos de los reportes con punto de miles, como en los tickets ($25.000)
function pesosReporte(v) {
  const n = Number(v) || 0;
  return `${n < 0 ? '-' : ''}$${numTicket(Math.abs(n), 0)}`;
}

// Cuadre del reporte con la suma de lo que guardó cada ticket de turno del periodo
// (ventas, crédito, costo y ganancia). Si no cuadra, dice por qué suele pasar.
function pintarCuadreTurnos(elId, data, consejo = '') {
  const el = document.getElementById(elId);
  if (!el) return;
  const c = data.cuadre_turnos, r = data.resumen;
  if (!c) { el.style.display = 'none'; el.innerHTML = ''; return; }
  const filas = [
    ['Ventas facturadas (contado + crédito)', r.total_ventas_cop, c.ventas_cop],
    ['Vendido a crédito', r.ventas_credito_cop, c.credito_cop],
    ['Costo de producción', r.costo_produccion, c.costo_cop],
    ['Ganancia de ventas (antes de mermas)', r.ganancia_ventas_cop ?? (r.total_ventas_cop - r.costo_produccion), c.ganancia_cop]
  ];
  const cuadra = filas.every(([, a, b]) => Math.abs((a || 0) - (b || 0)) < 1);
  const filasHtml = filas.map(([nombre, a, b]) => {
    const d = (a || 0) - (b || 0);
    const ok = Math.abs(d) < 1;
    return `<tr><td>${nombre}</td><td class="font-outfit">${pesosReporte(a)}</td><td class="font-outfit">${pesosReporte(b)}</td>
      <td class="font-outfit" style="color:${ok ? 'var(--success)' : 'var(--danger)'}; font-weight:bold;">${ok ? '✓' : (d > 0 ? '+' : '') + pesosReporte(d)}</td></tr>`;
  }).join('');
  const avisos = [];
  if (c.turnos_abiertos) avisos.push(`Hay ${c.turnos_abiertos} turno(s) abierto(s): sus ventas ya están en el reporte pero todavía no tienen ticket de cierre.`);
  if (!cuadra && !c.turnos_abiertos) avisos.push(`La diferencia suele ser un turno que abrió un día y cerró otro, o una venta anulada después de cerrar el turno. ${consejo}`.trim());
  if (r.mermas_descontadas) avisos.push(`La Ganancia Neta además resta ${pesosReporte(r.mermas_descontadas)} de mermas; los tickets de turno no las restan.`);
  el.innerHTML = `
    <h4><i data-lucide="scale"></i> Cuadre con los tickets de turno ${cuadra ? '<span style="color:var(--success);">✓ cuadra</span>' : '<span style="color:var(--danger);">⚠️ no cuadra</span>'}</h4>
    <div class="data-table-wrapper"><table class="data-table">
      <thead><tr><th></th><th>Este reporte</th><th>Suma de ${c.turnos_cerrados} ticket(s)</th><th>Diferencia</th></tr></thead>
      <tbody>${filasHtml}</tbody></table></div>
    ${avisos.map(a => `<div class="men-limite-info" style="margin-top:6px;">${escHtml(a)}</div>`).join('')}`;
  el.style.display = '';
  lucide.createIcons();
}

async function loadCierreMensual() {
  if (!STATE.apiOnline) return;
  try {
    const mesValue = document.getElementById('mensual-mes').value; // formato YYYY-MM
    if (!mesValue) return;

    // Releer los turnos de los días elegidos (manteniendo lo elegido) para que estén al día
    if (!document.getElementById('men-ini-fecha').value) await prepararLimitesMes(mesValue);
    else await Promise.all([cargarLimiteMes('ini', false), cargarLimiteMes('fin', false)]);
    const desde = limitesMen.ini.fecha, hasta = limitesMen.fin.fecha;
    if (!desde || !hasta) { showToast('Elige el día en que empieza y el día en que termina.', 'warning'); return; }
    if (desde > hasta) { showToast('El día en que empieza es después del día en que termina.', 'warning'); return; }
    const ini = turnoDelLimite('ini'), fin = turnoDelLimite('fin');
    if (ini.error || fin.error) { showToast(ini.error || fin.error, 'warning'); return; }

    let url = `/api/reportes/cierre-rango?desde=${desde}&hasta=${hasta}`;
    if (ini.sesion) url += `&sesion_desde=${ini.sesion.id}`;
    if (fin.sesion) url += `&sesion_hasta=${fin.sesion.id}`;

    const [resp, cruces] = await Promise.all([fetch(url), crucesDelPeriodo(desde, hasta)]);
    const data = await resp.json();
    if (!resp.ok) {
      showToast(data.error || 'Error al cargar el cierre mensual', 'danger');
      return;
    }
    pintarPeriodoMes(data.periodo, cruces);
    pintarCreditosReporte('creditos-mensual', data.creditos, false);

    // Ventas del mes = todo lo facturado (contado + crédito). El costo y la ganancia también
    // cuentan lo vendido a crédito, así que todo sale del mismo total.
    const r = data.resumen;
    const setText = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
    const total = r.total_ventas_cop || 0;
    const credito = r.ventas_credito_cop || 0;
    const costo = r.costo_produccion || 0;
    const reposicion = r.reposicion_stock_cop || 0;
    const mermas = r.mermas_descontadas || 0;
    const gananciaVentas = r.ganancia_ventas_cop ?? (total - costo);
    const utilidad = r.utilidad_neta || 0;
    const clientesCredito = (data.creditos?.por_cliente || []).length;
    const difRepos = reposicion - costo;

    setText('kpi-ventas-men', pesosReporte(total));
    setText('kpi-trans-men', `Contado ${pesosReporte(r.ingresos_totales_cop)} · Crédito ${pesosReporte(credito)} · ${r.total_transacciones} ventas`);
    setText('kpi-credito-men', pesosReporte(credito));
    setText('kpi-credito-men-sub', clientesCredito ? `${clientesCredito} cliente(s) quedaron debiendo` : 'Sin ventas a crédito');
    setText('kpi-cobranza-men', pesosReporte(r.cobranza_deudas_cop));
    setText('kpi-costo-men', pesosReporte(costo));
    setText('kpi-gastos-men-sub', `De todo lo vendido, incluye crédito${r.costo_cortesias ? ` · Cortesías aparte ${pesosReporte(r.costo_cortesias)}` : ''}`);
    setText('kpi-reposicion-men', pesosReporte(reposicion));
    setText('kpi-reposicion-men-sub', `Costo de lo vendido ${pesosReporte(costo)} · ${Math.abs(difRepos) < 1 ? 'compraste lo mismo' : difRepos > 0 ? `compraste ${pesosReporte(difRepos)} más` : `compraste ${pesosReporte(-difRepos)} menos`}`);
    setText('kpi-utilidad-men', pesosReporte(utilidad));
    setText('kpi-margen-men', `Ventas − costo ${pesosReporte(gananciaVentas)}${mermas ? ` · Mermas −${pesosReporte(mermas)}` : ''} · Margen ${r.margen_utilidad_pct || 0}%`);
    document.getElementById('kpi-utilidad-men').style.color = utilidad >= 0 ? 'var(--success)' : 'var(--danger)';
    pintarCuadreTurnos('cuadre-mensual', data, 'Elige arriba el día y el turno en que empieza y termina para que entre completo.');

    // Chart de barras
    const chartContainer = document.getElementById('chart-ventas-mes');
    if (data.ventas_por_dia.length > 0) {
      const maxVal = Math.max(...data.ventas_por_dia.map(d => parseFloat(d.total_cop) || 0));
      chartContainer.innerHTML = data.ventas_por_dia.map(d => {
        const val = parseFloat(d.total_cop) || 0;
        const height = maxVal > 0 ? Math.max(4, (val / maxVal) * 100) : 4;
        const diaStr = typeof d.dia === 'string' ? d.dia : (d.dia instanceof Date ? d.dia.toISOString().slice(0, 10) : String(d.dia).slice(0, 10));
        const dateObj = new Date(diaStr + 'T12:00:00');
        const dayDate = dateObj.toLocaleDateString('es-ES', { day: '2-digit' });
        return `
          <div class="chart-bar-item">
            <span class="chart-bar-value">$${(val / 1000).toFixed(0)}k</span>
            <div class="chart-bar" style="height: ${height}%"></div>
            <span class="chart-bar-label">${dayDate}</span>
          </div>
        `;
      }).join('');
    } else {
      chartContainer.innerHTML = '<div style="text-align:center; color:var(--color-muted); padding:40px; width:100%;">Sin datos para este mes.</div>';
    }

    // Desglose de pagos, separando Ventas (contado) de Cobranza (abonos)
    const tbodyPagos = document.getElementById('tbody-pagos-mensual');
    const tbodyCobranza = document.getElementById('tbody-cobranza-mensual');
    const ventasRowsMen = (data.desglose_pagos || []).filter(p => (p.origen || 'Venta') === 'Venta');
    const cobranzaRowsMen = (data.desglose_pagos || []).filter(p => p.origen === 'Cobranza');

    const renderPagoRowMen = (p) => `
        <tr>
          <td><strong>${p.metodo_pago}</strong></td>
          <td>${p.moneda}</td>
          <td>${p.cantidad_pagos}</td>
          <td>${parseFloat(p.total_original).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
          <td class="font-outfit">$${parseFloat(p.total_cop).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        </tr>
      `;

    tbodyPagos.innerHTML = ventasRowsMen.length === 0
      ? '<tr><td colspan="5" class="loading-cell">Sin ventas de contado en este mes.</td></tr>'
      : ventasRowsMen.map(renderPagoRowMen).join('');

    if (tbodyCobranza) {
      tbodyCobranza.innerHTML = cobranzaRowsMen.length === 0
        ? '<tr><td colspan="5" class="loading-cell">Sin cobranza de deudas en este mes.</td></tr>'
        : cobranzaRowsMen.map(renderPagoRowMen).join('');
    }

    // Top productos
    const tbody = document.getElementById('tbody-productos-mensual');
    if (data.productos_vendidos.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="loading-cell">Sin ventas este mes.</td></tr>';
    } else {
      tbody.innerHTML = data.productos_vendidos.map(p => {
        const ingreso = parseFloat(p.ingreso_total);
        const costoP = parseFloat(p.costo_total);
        return `
        <tr>
          <td><strong>${p.nombre}</strong></td>
          <td>${p.categoria}</td>
          <td>${parseFloat(p.unidades_vendidas)}</td>
          <td class="font-outfit">$${ingreso.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
          <td>$${costoP.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
          <td class="text-success font-outfit">$${(ingreso - costoP).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        </tr>
      `;
      }).join('');
    }

    // Inventario del mes: conteo físico vs sistema y nevera de los cierres de caja
    pintarInventarioEnCierreMensual(mesValue, utilidad);
  } catch (err) {
    console.error('Error cargando cierre mensual:', err);
  }
}

// ============================================
// HISTORIAL DE VENTAS: cada venta con quién la cobró, el cliente, los productos con su precio
// y cada pago con su monto y moneda. Filtros por texto, método de pago y anuladas.
// ============================================
let historialDatos = null;

function montoMoneda(monto, moneda) {
  const m = String(moneda || 'COP').toUpperCase();
  const v = (Number(monto) || 0).toLocaleString('de-DE', { minimumFractionDigits: m === 'COP' ? 0 : 2, maximumFractionDigits: 2 });
  if (m === 'COP') return '$' + v;
  if (m === 'VES') return 'Bs ' + v;
  if (m === 'USD') return 'US$' + v;
  return v + ' ' + m;
}

// Cliente de la venta: el de crédito, o el de la factura en espera (va en las notas)
function clienteDeVenta(v) {
  if (v.cliente_nombre) return v.cliente_nombre;
  const m = /Cliente:\s*([^·\n]+)/.exec(v.notas || '');
  return m ? m[1].trim() : '';
}

// Filas de las ventas hechas sin internet que todavía no llegan al servidor
function filasVentasPendientes() {
  return ventasPendientes().slice().reverse().map(v => `
        <tr style="background-color:rgba(255,193,7,0.10);">
          <td><span style="font-size:0.8rem; font-weight:bold; color:#b58100;">⏳ Pendiente de subir</span></td>
          <td style="white-space:nowrap;">${new Date(v.fecha).toLocaleString('es-VE', { timeZone: 'America/Caracas', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}</td>
          <td>${escHtml(v.cajero || '—')}</td>
          <td>—</td>
          <td>${escHtml(v.resumen || '-')}</td>
          <td>${escHtml(v.pagos_resumen || '-')}</td>
          <td class="font-outfit">$${numTicket(v.total)}</td>
          <td><span class="text-muted" style="font-size:0.8rem;">Sin internet</span></td>
        </tr>`).join('');
}

async function loadHistorial() {
  const tbody = document.getElementById('tbody-historial');
  const pendientesHtml = filasVentasPendientes();
  if (estaSinConexion()) {
    if (tbody) tbody.innerHTML = pendientesHtml ||
      '<tr><td colspan="8" class="loading-cell">Sin conexión: solo se ven las ventas pendientes de esta tablet.</td></tr>';
    return;
  }
  const desde = document.getElementById('hist-desde').value;
  const hasta = document.getElementById('hist-hasta').value;
  const anuladas = document.getElementById('hist-anuladas')?.checked ? '&anuladas=1' : '';
  tbody.innerHTML = '<tr><td colspan="8" class="loading-cell">Cargando…</td></tr>';
  try {
    const res = await fetch(`/api/reportes/ventas?desde=${desde}&hasta=${hasta}${anuladas}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error');
    historialDatos = data;
    pintarHistorial();
  } catch (err) {
    console.error('Error cargando historial:', err);
    tbody.innerHTML = `<tr><td colspan="8" class="loading-cell">Error: ${escHtml(err.message)}</td></tr>`;
  }
}

function pintarHistorial() {
  const tbody = document.getElementById('tbody-historial');
  const data = historialDatos;
  if (!tbody || !data) return;
  const q = (document.getElementById('hist-buscar')?.value || '').trim().toLowerCase();
  const metodo = document.getElementById('hist-metodo')?.value || '';

  const ventas = data.ventas.filter(v => {
    if (metodo && !v.pagos.some(p => p.metodo_pago === metodo)) return false;
    if (!q) return true;
    const texto = [`#${v.id}`, v.cajero, clienteDeVenta(v), v.notas, ...v.detalles.map(d => d.producto + ' ' + (d.opciones || '')), ...v.pagos.map(p => p.metodo_pago + ' ' + (p.referencia || ''))].join(' ').toLowerCase();
    return texto.includes(q);
  });

  // Resumen (de lo que se ve con los filtros)
  const activas = ventas.filter(v => v.tipo_transaccion !== 'Anulada');
  const total = activas.reduce((s, v) => s + (parseFloat(v.total) || 0), 0);
  const porMetodo = {};
  let credito = 0;
  activas.forEach(v => v.pagos.forEach(p => {
    porMetodo[p.metodo_pago] = porMetodo[p.metodo_pago] || { moneda: p.moneda, monto: 0, cop: 0 };
    porMetodo[p.metodo_pago].monto += p.monto_original;
    porMetodo[p.metodo_pago].cop += p.monto_base;
    if (p.metodo_pago === 'Crédito') credito += p.monto_base;
  }));
  const anuladasN = ventas.length - activas.length;
  document.getElementById('hist-resumen').innerHTML = `
    <div class="hist-kpis">
      <div class="hist-kpi"><span>Ventas</span><strong>${activas.length}</strong></div>
      <div class="hist-kpi"><span>Total vendido</span><strong>$${numTicket(total)}</strong></div>
      <div class="hist-kpi"><span>Cobrado (contado)</span><strong style="color:var(--success);">$${numTicket(total - credito)}</strong></div>
      <div class="hist-kpi"><span>A crédito</span><strong style="color:var(--warning);">$${numTicket(credito)}</strong></div>
      ${anuladasN ? `<div class="hist-kpi"><span>Anuladas</span><strong style="color:var(--danger);">${anuladasN}</strong></div>` : ''}
    </div>
    <div class="hist-metodos"><span class="text-muted" style="font-size:0.8rem; align-self:center;">Recibido por método:</span>${Object.entries(porMetodo).sort((a, b) => b[1].cop - a[1].cop).map(([m, x]) =>
      `<span class="hist-chip ${m === 'Crédito' ? 'hist-chip-credito' : ''}">${escHtml(m)}: <strong>${montoMoneda(x.monto, x.moneda)}</strong>${x.moneda !== 'COP' ? ` <small>(=$${numTicket(x.cop)})</small>` : ''}</span>`).join('')}</div>
    ${data.limite_alcanzado ? '<div class="text-muted" style="font-size:0.8rem;">Se muestran las ventas más recientes del rango (hay más): acorta las fechas para verlas todas.</div>' : ''}`;

  const filas = ventas.map(v => {
    const anulada = v.tipo_transaccion === 'Anulada';
    const cliente = clienteDeVenta(v);
    const tipo = anulada ? '<span class="hist-tag hist-tag-anulada">ANULADA</span>'
      : v.tipo_transaccion === 'Cortesia' ? '<span class="hist-tag">Cortesía</span>'
      : /Cortesía Gym/i.test(v.notas || '') ? '<span class="hist-tag">Cortesía Gym</span>' : '';
    const productos = v.detalles.map(d => `<div>${d.cantidad}x ${escHtml(d.producto)}${d.opciones ? ` <small class="cart-opciones">(${escHtml(d.opciones)})</small>` : ''} <span class="text-muted">$${numTicket(d.subtotal)}</span></div>`).join('') || '—';
    const pagos = v.pagos.map(p => p.metodo_pago === 'Crédito'
      ? `<div class="hist-pago-credito">Crédito${cliente ? ': ' + escHtml(cliente) : ''} <strong>$${numTicket(p.monto_base)}</strong></div>`
      : `<div>${escHtml(p.metodo_pago)} <strong>${montoMoneda(p.monto_original, p.moneda)}</strong>${p.moneda !== 'COP' ? ` <span class="text-muted">(=$${numTicket(p.monto_base)})</span>` : ''}${p.referencia ? ` <span class="text-muted">Ref ${escHtml(p.referencia)}</span>` : ''}</div>`).join('') || '—';
    const notas = (v.notas || '').replace(/\s*\[ANULADA\]\s*/g, '').replace(/^(Venta desde Terminal POS|Pago rápido)( · )?/, '').replace(/Cliente:[^·]*(·)?/, '').trim();
    const accion = anulada ? ''
      : `<button class="action-btn btn-mini hist-anular" onclick="window.showAnularVentaModal(${v.id})" title="Anular venta"><i data-lucide="x-circle" style="width:14px; height:14px;"></i> Anular</button>`;
    return `
      <tr class="${anulada ? 'hist-anulada' : ''}">
        <td><strong>#${v.id}</strong>${tipo ? '<br>' + tipo : ''}</td>
        <td style="white-space:nowrap;">${escHtml(v.fecha_txt || '')}</td>
        <td>${escHtml(v.cajero || '—')}${v.turno ? `<br><span class="text-muted" style="font-size:0.75rem;">${escHtml(v.turno)}</span>` : ''}</td>
        <td>${cliente ? `<strong>${escHtml(cliente)}</strong>` : '<span class="text-muted">—</span>'}</td>
        <td class="hist-lista">${productos}${notas ? `<div class="text-muted" style="font-size:0.75rem; margin-top:2px;">📝 ${escHtml(notas)}</div>` : ''}</td>
        <td class="hist-lista">${pagos}</td>
        <td class="font-outfit" style="font-weight:700; white-space:nowrap;">$${numTicket(parseFloat(v.total) || 0)}</td>
        <td>${accion}</td>
      </tr>`;
  }).join('');

  tbody.innerHTML = filasVentasPendientes() + (filas ||
    `<tr><td colspan="8" class="loading-cell">${data.ventas.length ? 'Ninguna venta coincide con el filtro.' : 'Sin ventas en el rango seleccionado.'}</td></tr>`);
  lucide.createIcons();
}

window.showAnularVentaModal = function(ventaId) {
  const formHtml = `
    <div style="text-align:center; margin-bottom: 20px;">
      <i data-lucide="alert-triangle" style="width:48px; height:48px; color:var(--danger); margin-bottom:10px;"></i>
      <h3 style="color:var(--danger); margin-bottom:10px;">¡Atención! Acción Irreversible</h3>
      <p style="font-size:0.9rem; color:var(--text-muted);">
        Estás a punto de anular la venta <strong>#${ventaId}</strong>.<br>
        Esto devolverá el inventario y revertirá los pagos en caja y crédito.
      </p>
    </div>
    <div class="form-group">
      <label>Contraseña de Administrador</label>
      <input type="password" id="admin-anular-pass" class="form-control" placeholder="Ingrese su contraseña" autocomplete="new-password">
    </div>
  `;
  
  openGenericModal('Anular Venta', formHtml, () => window.confirmarAnulacion(ventaId));
};

window.confirmarAnulacion = async function(ventaId) {
  const passInput = document.getElementById('admin-anular-pass');
  const password = passInput.value;
  
  if (!password) {
    showToast('Debe ingresar la contraseña de administrador.', 'warning');
    return;
  }
  
  DOM.btnSubmitGeneric.disabled = true;
  DOM.btnSubmitGeneric.innerHTML = '<i class="lucide-loader"></i> Anulando...';
  
  try {
    const res = await fetch(`/api/ventas/${ventaId}/anular`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ admin_password: password })
    });
    
    const data = await res.json();
    
    if (res.ok) {
      showToast(data.mensaje, 'success');
      closeGenericModal();
      loadHistorial(); // Recargar la tabla
    } else {
      showToast(data.error || 'Error al anular la venta', 'danger');
    }
  } catch (err) {
    console.error(err);
    showToast('Error de conexión con el servidor', 'danger');
  } finally {
    DOM.btnSubmitGeneric.disabled = false;
    DOM.btnSubmitGeneric.innerHTML = 'Guardar'; // Restaura el texto original del botón
  }
}

// ============================================
// 12. MODALES CRUD (Genérico)
// ============================================

function openGenericModal(title, formHtml, onSubmit) {
  DOM.genericModalTitle.textContent = title;
  DOM.genericModalBody.innerHTML = formHtml;
  DOM.btnSubmitGeneric.onclick = onSubmit;
  // Resetear el botón de envío para que no quede pegado ("Guardando...") del modal anterior.
  DOM.btnSubmitGeneric.disabled = false;
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="check"></i> Guardar';
  DOM.genericModal.classList.add('open');
  lucide.createIcons();
}

function closeGenericModal() {
  DOM.genericModal.classList.remove('open');
}

function showAddInsumoModal() {
  openGenericModal('Agregar Insumo', `
    <div class="form-group"><label>Nombre</label><input type="text" id="inp-ins-nombre" placeholder="Ej: Proteína Whey Vainilla"></div>
    <div class="form-group"><label>Unidad de Medida</label><input type="text" id="inp-ins-unidad" placeholder="Ej: scoop, gr, ml, unidad"></div>
    <div class="rates-grid" style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
      <div class="form-group"><label>Stock Inicial</label><input type="number" step="any" id="inp-ins-stock" placeholder="0" min="0"></div>
      <div class="form-group"><label>Stock Mínimo</label><input type="number" step="any" id="inp-ins-minimo" placeholder="0" min="0"></div>
    </div>
    <div class="rates-grid" style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
      <div class="form-group"><label>Stock Fijo (Meta)</label><input type="number" step="any" id="inp-ins-fijo" placeholder="0" min="0"></div>
      <div class="form-group"><label>Costo Unitario (COP)</label><input type="number" step="any" id="inp-ins-costo" placeholder="0" min="0"></div>
    </div>
      <div class="form-group" style="margin-bottom:10px;">
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" id="inp-ins-sin-inv" style="width:18px;height:18px;">
          <strong>💧 No se cuenta en inventario (agua, hielo)</strong>
        </label>
        <small style="color:var(--text-muted);">Sigue en la receta y en el costo, pero no se descuenta ni sale agotado.</small>
      </div>

    <div class="form-group" style="margin-top: 10px;">
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="inp-ins-batido" style="width:18px;height:18px;" onchange="document.getElementById('base-liquida-section-add').style.display = this.checked ? 'block' : 'none'"> 
        <strong>Disponible como opción para Batidos</strong>
      </label>
    </div>
    <div id="base-liquida-section-add" style="display:none; margin-top:10px; padding:12px; background:rgba(100, 180, 196, 0.05); border:1px solid rgba(100, 180, 196, 0.2); border-radius:8px;">
      <div class="form-group" style="margin-bottom:10px;">
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" id="inp-ins-base-liquida" style="width:18px;height:18px;" onchange="document.getElementById('cantidades-base-add').style.display = (this.checked || document.getElementById('inp-ins-sabor-batido').checked) ? 'grid' : 'none'"> 
          <strong>🥛 Es Líquido/Base (Leche, Yogurt, Agua)</strong>
        </label>
      </div>
      <div class="form-group" style="margin-bottom:10px;">
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" id="inp-ins-sabor-batido" style="width:18px;height:18px;" onchange="document.getElementById('cantidades-base-add').style.display = (this.checked || document.getElementById('inp-ins-base-liquida').checked) ? 'grid' : 'none'"> 
          <strong>🍓 Es Sabor/Fruta (Fresa, Cambur, etc.)</strong>
        </label>
      </div>

      <div id="cantidades-base-add" style="display:none; grid-template-columns: 1fr 1fr; gap:10px;">
        <div class="form-group">
          <label>Cantidad Sola</label>
          <input type="number" step="any" id="inp-ins-cant-sola" placeholder="Ej: 1 o 150" min="0" step="any">
        </div>
        <div class="form-group">
          <label>Cantidad Combinada</label>
          <input type="number" step="any" id="inp-ins-cant-comb" placeholder="Ej: 0.5 o 75" min="0" step="any">
        </div>
      </div>
    </div>
    ${htmlPaqueteInsumo('inp-ins')}
  `, async () => {
    const payload = {
      nombre: document.getElementById('inp-ins-nombre').value,
      unidad_medida: document.getElementById('inp-ins-unidad').value,
      stock_actual: document.getElementById('inp-ins-stock').value,
      stock_minimo: document.getElementById('inp-ins-minimo').value,
      stock_fijo: document.getElementById('inp-ins-fijo').value,
      costo_unitario: document.getElementById('inp-ins-costo').value,
      es_para_batidos: document.getElementById('inp-ins-batido').checked,
      es_base_liquida: document.getElementById('inp-ins-base-liquida').checked,
      es_sabor_batido: document.getElementById('inp-ins-sabor-batido').checked,
      sin_inventario: document.getElementById('inp-ins-sin-inv').checked,
      cantidad_sola: document.getElementById('inp-ins-cant-sola').value,
      cantidad_combinada: document.getElementById('inp-ins-cant-comb').value,
      ...leerPaqueteInsumo('inp-ins')
    };
    try {
      const res = await fetch('/api/insumos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (res.status === 201) {
        showToast(data.mensaje, 'success');
        closeGenericModal();
        await loadInventarioData();
        renderProducts();
      } else {
        showToast(data.error, 'danger');
      }
    } catch (err) {
      showToast('Error de conexión', 'danger');
    }
  });
}

function showAddMermaModal() {
  const insOptions = STATE.insumos.map(i => `<option value="${i.id}" data-costo="${i.costo_unitario || 0}">${i.nombre} (${i.stock_actual} ${i.unidad_medida})</option>`).join('');
  openGenericModal('Registrar Merma', `
    <div class="form-group"><label>Insumo</label><select id="inp-merma-insumo">${insOptions}</select></div>
    <div class="form-group"><label>Cantidad Perdida</label><input type="number" step="any" id="inp-merma-cantidad" placeholder="0" min="0.01" step="0.01"></div>
    <div class="form-group" style="margin-top: 12px; padding: 12px; border-radius: 8px; background: var(--bg-sunken); border: 1px solid var(--border-glass);">
      <span style="font-size:0.85rem; color:var(--color-muted);">Costo estimado de la merma (cantidad × costo unitario):</span>
      <div style="font-size:1.4rem; font-weight:bold; color:var(--danger);" id="merma-costo-preview">$0</div>
    </div>
    <div class="form-group"><label>Motivo</label><input type="text" id="inp-merma-motivo" placeholder="Ej: Vencimiento, derrame, rotura"></div>
  `, async () => {
    const payload = {
      insumo_id: parseInt(document.getElementById('inp-merma-insumo').value),
      cantidad: document.getElementById('inp-merma-cantidad').value,
      motivo: document.getElementById('inp-merma-motivo').value
    };
    try {
      const res = await fetch('/api/mermas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (res.status === 201) {
        showToast(data.mensaje, 'success');
        closeGenericModal();
        await loadInventarioData();
        renderProducts();
      } else {
        showToast(data.error, 'danger');
      }
    } catch (err) {
      showToast('Error de conexión', 'danger');
    }
  });

  // Vista previa del costo en vivo según el insumo seleccionado y la cantidad escrita
  const selMerma = document.getElementById('inp-merma-insumo');
  const qtyMerma = document.getElementById('inp-merma-cantidad');
  const previewMerma = document.getElementById('merma-costo-preview');
  const updateMermaPreview = () => {
    const opt = selMerma && selMerma.selectedOptions ? selMerma.selectedOptions[0] : null;
    const costoUnit = parseFloat(opt?.dataset?.costo) || 0;
    const cant = parseFloat(qtyMerma?.value) || 0;
    const total = cant * costoUnit;
    if (previewMerma) previewMerma.textContent = `$${total.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`;
  };
  if (selMerma) selMerma.addEventListener('change', updateMermaPreview);
  if (qtyMerma) qtyMerma.addEventListener('input', updateMermaPreview);
  updateMermaPreview();
}

window.showRestockModal = function(insumoId, nombre) {
  openGenericModal(`Reabastecer: ${nombre}`, `
    <div class="form-group"><label>Cantidad a Agregar</label><input type="number" step="any" id="inp-restock-qty" placeholder="0" min="0.01" step="0.01"></div>
    <div class="form-group"><label>Nuevo Costo Unitario (opcional)</label><input type="number" step="any" id="inp-restock-costo" placeholder="Dejar vacío para mantener el actual" min="0"></div>
    <div class="form-group" style="margin-top: 15px; border-top: 1px solid var(--border-color); padding-top: 15px;">
      <label>Método de Pago (Opcional - Para Flujo de Caja)</label>
      <select id="inp-restock-metodo">
        <option value="">-- No Registrar Gasto --</option>
        <option value="Dueño">Pagado por el dueño (no sale de ninguna cuenta)</option>
        <option value="Efectivo COP">Efectivo COP</option>
        <option value="Efectivo USD">Efectivo USD</option>
        <option value="Bancolombia">Bancolombia</option>
        <option value="Pago Móvil">Pago Móvil</option>
        <option value="Binance">Binance</option>
      </select>
    </div>
    <div class="rates-grid" id="restock-currency-group" style="display:none; grid-template-columns: 1fr 1fr; gap:10px;">
      <div class="form-group"><label>Moneda</label><select id="inp-restock-moneda"><option value="COP">COP</option><option value="USD">USD</option><option value="VES">VES</option></select></div>
      <div class="form-group"><label>Tasa de Cambio</label><input type="number" step="any" id="inp-restock-tasa" value="1" step="0.1" min="0.1"></div>
    </div>
  `, async () => {
    const payload = {
      cantidad: document.getElementById('inp-restock-qty').value,
      costo_unitario: document.getElementById('inp-restock-costo').value || undefined,
      metodo_pago: document.getElementById('inp-restock-metodo').value,
      moneda: document.getElementById('inp-restock-moneda').value,
      tasa_cambio: document.getElementById('inp-restock-tasa').value
    };
    try {
      const res = await fetch(`/api/insumos/${insumoId}/restock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (res.ok) {
        showToast(data.mensaje, 'success');
        closeGenericModal();
        await loadInventarioData();
        renderProducts();
      } else {
        showToast(data.error, 'danger');
      }
    } catch (err) {
      showToast('Error de conexión', 'danger');
    }
  });

  setTimeout(() => {
    const selMetodo = document.getElementById('inp-restock-metodo');
    if (selMetodo) {
      selMetodo.addEventListener('change', (e) => {
        const grp = document.getElementById('restock-currency-group');
        grp.style.display = e.target.value !== "" ? 'grid' : 'none';
      });
    }
    const selMoneda = document.getElementById('inp-restock-moneda');
    if (selMoneda) {
      selMoneda.addEventListener('change', (e) => {
        const t = document.getElementById('inp-restock-tasa');
        if (e.target.value === 'COP') t.value = 1;
        else if (e.target.value === 'USD') t.value = STATE.tasas.USD;
        else if (e.target.value === 'VES') t.value = STATE.tasas.VES;
      });
    }
  }, 100);
};

// ============================================
// 11. MÓDULO TESORERÍA
// ============================================

// ============================================
// TESORERÍA: cuánto dinero hay en total, en cada cuenta, y todo lo que entró y salió.
// Los cuadres, aportes y retiros los hace solo el administrador.
// ============================================
let tesResumen = null;

function fmtCuenta(monto, moneda) {
  const m = String(moneda || '').toUpperCase();
  const v = Math.abs(Number(monto) || 0).toLocaleString('de-DE', { minimumFractionDigits: m === 'COP' ? 0 : 2, maximumFractionDigits: 2 });
  const signo = Number(monto) < -0.004 ? '-' : '';
  if (m === 'COP') return `${signo}$${v}`;
  if (m === 'VES') return `${signo}Bs ${v}`;
  if (m === 'USD') return `${signo}US$${v}`;
  return `${signo}${v} ${m}`;
}
const esAdminTes = () => { try { const a = JSON.parse(sessionStorage.getItem('bf360_auth') || '{}'); return (a.permisos || []).includes('all') || (a.permisos || []).includes('admin'); } catch (e) { return false; } };

function periodoTesoreria() {
  const d = document.getElementById('tes-desde'), h = document.getElementById('tes-hasta');
  if (d && !d.value) d.value = localDateStr().slice(0, 8) + '01';
  if (h && !h.value) h.value = localDateStr();
  return { desde: d ? d.value : '', hasta: h ? h.value : '' };
}

async function loadTesoreriaData() {
  if (!STATE.apiOnline) return;
  const { desde, hasta } = periodoTesoreria();
  try {
    const res = await fetch(`/api/tesoreria/resumen?desde=${desde}&hasta=${hasta}`);
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Error');
    tesResumen = d;
    STATE.bancos = d.cuentas; // para la transferencia interna
    pintarTesoreria();
    loadMovimientosTesoreria();
  } catch (err) {
    console.error('Error cargando tesorería:', err);
    document.getElementById('tesoreria-saldos-grid').innerHTML = '<div class="loading-cell">No se pudo cargar la tesorería.</div>';
  }
}

function pintarTesoreria() {
  const d = tesResumen;
  const admin = esAdminTes();
  document.querySelectorAll('.tes-solo-admin').forEach(el => { el.style.display = admin ? '' : 'none'; });

  const t = d.tasas;
  document.getElementById('tes-total').innerHTML = `
    <div class="tes-total-label">Dinero total en todas las cuentas</div>
    <div class="tes-total-valor ${d.total_cop < 0 ? 'tes-neg' : ''}">${fmtCuenta(d.total_cop, 'COP')} <small>COP</small></div>
    <div class="tes-total-sub">${d.total_usd !== null ? `≈ ${fmtCuenta(d.total_usd, 'USD')}` : ''}
      ${t ? ` · tasa USD ${numTicket(t.USD)} · Bs ${numTicket(t.VES)}${t.fecha ? ' (' + escHtml(String(t.fecha).split('-').reverse().join('/')) + ')' : ''}` : ' · sin tasa: los USD y Bs no se pueden sumar'}
      ${d.total_incompleto ? ' · <span style="color:var(--warning);">falta la tasa de alguna moneda</span>' : ''}</div>`;

  const negativas = d.cuentas.filter(c => c.negativo);
  document.getElementById('tes-avisos').innerHTML = negativas.map(c => `
    <div class="inv-aviso" style="border-color:var(--danger);">
      ⚠️ <strong>${escHtml(c.nombre)} está en negativo (${fmtCuenta(c.saldo, c.moneda)}).</strong>
      Casi siempre es porque se registraron compras pagadas con dinero que no estaba en esa cuenta.
      ${admin ? `Déjala en lo que hay de verdad con <a href="#" onclick="showCuadrarCuentaModal('${escHtml(c.nombre)}'); return false;">Cuadrar con la realidad</a>, o registra un <a href="#" onclick="showAporteRetiroModal('${escHtml(c.nombre)}'); return false;">Aporte</a>.` : 'Avísale al administrador.'}
    </div>`).join('');

  const iconos = { zelle: 'banknote', binance: 'bitcoin', 'pago': 'smartphone', bancolombia: 'landmark', efectivo: 'wallet' };
  document.getElementById('tesoreria-saldos-grid').innerHTML = d.cuentas.map(c => {
    const clave = Object.keys(iconos).find(k => c.nombre.toLowerCase().includes(k));
    return `
      <button type="button" class="tes-cuenta ${c.negativo ? 'tes-cuenta-neg' : ''}" onclick="filtrarMovimientosCuenta('${escHtml(c.nombre)}')" title="Ver los movimientos de ${escHtml(c.nombre)}">
        <div class="tes-cuenta-head"><i data-lucide="${clave ? iconos[clave] : 'dollar-sign'}"></i> ${escHtml(c.nombre)} <span class="tes-moneda">${escHtml(c.moneda)}</span></div>
        <div class="tes-cuenta-saldo">${fmtCuenta(c.saldo, c.moneda)}</div>
        <div class="tes-cuenta-sub">${c.moneda !== 'COP' && c.saldo_cop !== null ? '≈ ' + fmtCuenta(c.saldo_cop, 'COP') : '&nbsp;'}</div>
      </button>`;
  }).join('');

  // Entradas y salidas del período por cuenta
  const filas = d.por_cuenta.filter(p => p.entradas || p.salidas).map(p => `
    <tr><td>${escHtml(p.cuenta)}</td>
      <td class="font-outfit" style="color:var(--success);">${p.entradas > 0.004 ? '+' + fmtCuenta(p.entradas, p.moneda) : '—'}</td>
      <td class="font-outfit" style="color:var(--danger);">${p.salidas > 0.004 ? '-' + fmtCuenta(p.salidas, p.moneda) : '—'}</td>
      <td class="font-outfit" style="font-weight:700;">${fmtCuenta(p.entradas - p.salidas, p.moneda)}</td></tr>`).join('');
  document.getElementById('tes-resumen-periodo').innerHTML = `
    <div class="data-table-container"><table class="data-table">
      <thead><tr><th>Cuenta</th><th>Entró</th><th>Salió</th><th>Neto</th></tr></thead>
      <tbody>${filas || '<tr><td colspan="4" class="loading-cell">Sin movimientos en estas fechas.</td></tr>'}</tbody>
    </table></div>
    ${d.pagado_por_dueno.compras ? `<div class="text-muted" style="font-size:0.85rem; margin-top:6px;">🧾 Compras pagadas por el dueño (fuera de las cuentas) en estas fechas: <strong>${fmtCuenta(d.pagado_por_dueno.total_cop, 'COP')}</strong> (${d.pagado_por_dueno.compras})</div>` : ''}`;

  const sel = document.getElementById('tes-cuenta');
  const actual = sel.value;
  sel.innerHTML = '<option value="">Todas las cuentas</option>' + d.cuentas.map(c => `<option value="${escHtml(c.nombre)}">${escHtml(c.nombre)} (${escHtml(c.moneda)})</option>`).join('');
  sel.value = actual;
  lucide.createIcons();
}

window.filtrarMovimientosCuenta = function (cuenta) {
  document.getElementById('tes-cuenta').value = cuenta;
  loadMovimientosTesoreria();
  document.getElementById('tes-movimientos')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

async function loadMovimientosTesoreria() {
  const { desde, hasta } = periodoTesoreria();
  const cuenta = document.getElementById('tes-cuenta').value;
  const body = document.getElementById('tes-mov-body');
  body.innerHTML = '<tr><td colspan="6" class="loading-cell">Cargando…</td></tr>';
  try {
    const res = await fetch(`/api/tesoreria/movimientos?desde=${desde}&hasta=${hasta}${cuenta ? '&cuenta=' + encodeURIComponent(cuenta) : ''}`);
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Error');
    const una = !!d.cuenta;
    const monedaDe = (nombre) => (tesResumen?.cuentas.find(c => c.nombre === nombre) || {}).moneda || 'COP';
    document.getElementById('tes-mov-head').innerHTML = `<tr><th>Fecha</th>${una ? '' : '<th>Cuenta</th>'}<th>Concepto</th><th>Entra</th><th>Sale</th>${una ? '<th>Saldo</th>' : ''}</tr>`;
    const filas = d.movimientos.slice().reverse().map(m => {
      const mon = una ? d.moneda : monedaDe(m.cuenta);
      return `<tr class="tes-mov-${m.tipo}">
        <td style="white-space:nowrap;">${escHtml(m.fecha)}</td>
        ${una ? '' : `<td>${escHtml(m.cuenta)}</td>`}
        <td>${escHtml(m.concepto)}</td>
        <td class="font-outfit" style="color:var(--success);">${m.monto > 0 ? '+' + fmtCuenta(m.monto, mon) : ''}</td>
        <td class="font-outfit" style="color:var(--danger);">${m.monto < 0 ? fmtCuenta(m.monto, mon) : ''}</td>
        ${una ? `<td class="font-outfit" style="font-weight:700; ${m.saldo < -0.004 ? 'color:var(--danger);' : ''}">${fmtCuenta(m.saldo, mon)}</td>` : ''}
      </tr>`;
    }).join('');
    const cols = una ? 5 : 5;
    body.innerHTML = (una ? `<tr class="tes-saldo-fila"><td colspan="${cols - 1}">Saldo al final del período</td><td class="font-outfit">${fmtCuenta(d.saldo_final, d.moneda)}</td></tr>` : '') +
      (filas || `<tr><td colspan="${cols}" class="loading-cell">Sin movimientos en estas fechas.</td></tr>`) +
      (una ? `<tr class="tes-saldo-fila"><td colspan="${cols - 1}">Saldo al empezar el período</td><td class="font-outfit">${fmtCuenta(d.saldo_inicial, d.moneda)}</td></tr>` : '');
  } catch (e) {
    body.innerHTML = `<tr><td colspan="6" class="loading-cell">Error: ${escHtml(e.message)}</td></tr>`;
  }
}

// ============================================
// BOLSILLOS: Reposición y Ganancia (reemplazan los Excel "Flujo de ingresos"). Se reparten solos:
// cada día Reposición recibe el costo de lo vendido (primero del efectivo, después de las cuentas
// virtuales y, si no alcanza, del crédito); el resto va a Ganancia. Ver bolsillosController.js.
// ============================================
let bolDatos = null;
let bolVista = 'reposicion'; // bolsillo que se ve en el flujo diario
const NOMBRE_BOL = { reposicion: 'Reposición', ganancia: 'Ganancia' };

// Período del módulo Flujos (por defecto, el mes en curso)
function periodoFlujos() {
  const d = document.getElementById('flu-desde'), h = document.getElementById('flu-hasta');
  if (d && !d.value) d.value = localDateStr().slice(0, 8) + '01';
  if (h && !h.value) h.value = localDateStr();
  return { desde: d ? d.value : '', hasta: h ? h.value : '' };
}

// Cuentas para los formularios del módulo (salen del cálculo de los bolsillos: este módulo no
// necesita el permiso de Tesorería)
function opcionesCuentasFlujo(seleccion) {
  return (bolDatos?.saldos || []).map(s =>
    `<option value="${escHtml(s.cuenta)}" ${s.cuenta === seleccion ? 'selected' : ''}>${escHtml(s.cuenta)} (${escHtml(s.moneda)})</option>`).join('');
}

async function loadBolsillos() {
  if (fluTab === 'semana') return loadSemana(semDatos?.semana); // cierre de la semana: semana.js
  const cont = document.getElementById('bol-contenido');
  if (!cont || !STATE.apiOnline) return;
  const { desde, hasta } = periodoFlujos();
  try {
    const res = await fetch(`/api/flujos?desde=${desde}&hasta=${hasta}`);
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Error');
    if (fluTab !== 'diario') return;
    bolDatos = d;
    pintarBolsillos();
  } catch (e) {
    cont.innerHTML = `<div class="loading-cell">No se pudieron calcular los bolsillos: ${escHtml(e.message)}</div>`;
  }
}

window.verBolsillo = function (b) { bolVista = b; pintarBolsillos(); };

function pintarBolsillos() {
  const d = bolDatos;
  const cont = document.getElementById('bol-contenido');
  if (!d || !cont) return;
  if (!d.configurado) {
    cont.innerHTML = `<div class="inv-aviso">Los bolsillos todavía no están configurados.
      Toca <strong>Configurar</strong>: elige desde qué día los lleva el sistema y cuánto había en Reposición en cada cuenta ese día.</div>`;
    return;
  }
  const cop = (v) => fmtCuenta(v, 'COP');
  const vacio = (v) => Math.abs(Number(v) || 0) < 0.005;
  const celda = (v, moneda) => vacio(v) ? '' : fmtCuenta(v, moneda);
  const t = d.totales, pc = d.por_cobrar;
  const ganCobrar = Math.max(0, pc.total_hoy - pc.reposicion_fin);

  const tarjetas = `
    <div class="bol-tarjetas">
      <div class="bol-tarjeta bol-rep">
        <div class="bol-tarjeta-titulo">📦 Reposición <small>para volver a comprar</small></div>
        <div class="bol-tarjeta-valor">${cop(t.rep_cop)}</div>
        <div class="bol-tarjeta-sub">${t.rep_usd !== null ? '≈ ' + fmtCuenta(t.rep_usd, 'USD') + ' · ' : ''}por cobrar ${cop(pc.reposicion_fin)}</div>
      </div>
      <div class="bol-tarjeta bol-gan">
        <div class="bol-tarjeta-titulo">💰 Ganancia</div>
        <div class="bol-tarjeta-valor">${cop(t.gan_cop)}</div>
        <div class="bol-tarjeta-sub">${t.gan_usd !== null ? '≈ ' + fmtCuenta(t.gan_usd, 'USD') + ' · ' : ''}por cobrar ${cop(ganCobrar)}</div>
      </div>
    </div>
    ${t.incompleto ? '<div class="text-muted" style="font-size:0.8rem;">Falta la tasa de alguna moneda: ese saldo no se sumó al total.</div>' : ''}`;

  // Saldo de cada bolsillo en cada cuenta
  const filasSaldo = d.saldos.map(s => `
    <tr><td>${escHtml(s.cuenta)}</td>
      <td class="font-outfit ${s.fin.rep < -0.004 ? 'text-danger' : ''}">${fmtCuenta(s.fin.rep, s.moneda)}</td>
      <td class="font-outfit ${s.fin.gan < -0.004 ? 'text-danger' : ''}">${fmtCuenta(s.fin.gan, s.moneda)}</td>
      <td class="font-outfit" style="font-weight:700;">${fmtCuenta(s.fin.rep + s.fin.gan, s.moneda)}</td></tr>`).join('');
  const tablaSaldos = `
    <h4 class="bol-subtitulo">Saldo al ${escHtml(ddmmaaaa(d.periodo.hasta))}</h4>
    <div class="data-table-container"><table class="data-table">
      <thead><tr><th>Cuenta</th><th>Reposición</th><th>Ganancia</th><th>Total cuenta</th></tr></thead>
      <tbody>${filasSaldo}
        <tr class="bol-fila-cobrar"><td>Por cobrar (clientes)</td><td class="font-outfit">${cop(pc.reposicion_fin)}</td><td class="font-outfit">${cop(ganCobrar)}</td><td class="font-outfit" style="font-weight:700;">${cop(pc.total_hoy)}</td></tr>
      </tbody></table></div>`;

  // Flujo diario del bolsillo elegido (como la hoja "INGRESOS DIARIOS" del Excel)
  const k = bolVista === 'reposicion' ? 'rep' : 'gan';
  const dias = d.diario;
  const cuentasConMov = d.cuentas.filter(c => dias.some(x => x.entradas[c.nombre]));
  const fila = (nombre, valores, moneda, clase = '') => {
    const total = valores.reduce((s, v) => s + (Number(v) || 0), 0);
    return `<tr class="${clase}"><td>${nombre}</td>${valores.map(v => `<td class="font-outfit">${celda(v, moneda)}</td>`).join('')}<td class="font-outfit" style="font-weight:700;">${celda(total, moneda)}</td></tr>`;
  };
  const filasFlujo = [
    fila('Venta del día', dias.map(x => x.venta), 'COP', 'bol-fila-info'),
    bolVista === 'reposicion'
      ? fila('Costo del día (le toca a Reposición)', dias.map(x => x.costo), 'COP', 'bol-fila-info')
      : fila('Ganancia del día (venta − costo)', dias.map(x => x.ganancia), 'COP', 'bol-fila-info'),
    ...cuentasConMov.map(c => fila(escHtml(c.nombre), dias.map(x => x.entradas[c.nombre]?.[k] || 0), c.moneda)),
    fila('Crédito (por cobrar)', dias.map(x => x.credito[k]), 'COP', 'bol-fila-cobrar'),
    fila('De eso, abonos de clientes (COP)', dias.map(x => x.abonos[k]), 'COP', 'bol-fila-info'),
    ...(bolVista === 'reposicion' && dias.some(x => x.faltante_reposicion > 0.5)
      ? [fila('⚠️ Faltó para cubrir el costo', dias.map(x => x.faltante_reposicion), 'COP', 'bol-fila-alerta')] : [])
  ].join('');
  const tablaFlujo = `
    <div class="bol-flujo-head bol-bloque-head">
      <div class="bol-tabs">
        ${['reposicion', 'ganancia'].map(b => `<button type="button" class="bol-tab ${bolVista === b ? 'activo' : ''}" onclick="verBolsillo('${b}')">${b === 'reposicion' ? '📦' : '💰'} ${NOMBRE_BOL[b]}</button>`).join('')}
      </div>
      <button type="button" class="action-btn btn-primary" onclick="showGastoBolsilloModal('${bolVista}')"><i data-lucide="minus-circle"></i> Registrar gasto de ${NOMBRE_BOL[bolVista]}</button>
    </div>
    <h4 class="bol-subtitulo">Lo que entró cada día a ${NOMBRE_BOL[bolVista]}</h4>
    <div class="data-table-container"><table class="data-table bol-flujo">
      <thead><tr><th>${NOMBRE_BOL[bolVista]}</th>${dias.map(x => `<th>${ddmm(x.dia)}</th>`).join('')}<th>Total</th></tr></thead>
      <tbody>${filasFlujo}</tbody></table></div>`;

  // Gastos y salidas del bolsillo elegido (como la tabla de pagos de cada Excel), con el total por cuenta
  const movsBol = d.movimientos.filter(m => !vacio(m[k]));
  const pagadoPorCuenta = {};
  for (const m of movsBol) if (m[k] < 0) pagadoPorCuenta[m.cuenta] = (pagadoPorCuenta[m.cuenta] || 0) + m[k];
  const monedaCuenta = (n) => (d.saldos.find(s => s.cuenta === n) || {}).moneda || 'COP';
  const tablaGastos = `
    <h4 class="bol-subtitulo">Gastos y salidas de ${NOMBRE_BOL[bolVista]}</h4>
    <div class="data-table-container"><table class="data-table">
      <thead><tr><th>Fecha</th><th>Concepto</th><th>Cuenta</th><th>Monto</th></tr></thead>
      <tbody>${movsBol.length ? movsBol.slice().reverse().map(m => `
        <tr><td style="white-space:nowrap;">${escHtml(m.fecha)}</td><td>${escHtml(m.concepto)}</td><td>${escHtml(m.cuenta)}</td>
          <td class="font-outfit" style="color:${m[k] < 0 ? 'var(--danger)' : 'var(--success)'}; font-weight:600;">${m[k] > 0 ? '+' : ''}${fmtCuenta(m[k], m.moneda)}</td></tr>`).join('')
        : `<tr><td colspan="4" class="loading-cell">Sin gastos de ${NOMBRE_BOL[bolVista]} en estas fechas. Anótalos con "Registrar gasto de ${NOMBRE_BOL[bolVista]}".</td></tr>`}
        ${Object.keys(pagadoPorCuenta).length ? `<tr class="tes-saldo-fila"><td colspan="3">Total que salió</td><td class="font-outfit">${Object.entries(pagadoPorCuenta).map(([c, v]) => `${escHtml(c)}: ${fmtCuenta(v, monedaCuenta(c))}`).join('<br>')}</td></tr>` : ''}
      </tbody></table></div>`;

  // Semanas
  const tablaSemanas = `
    <h4 class="bol-subtitulo">Por semana</h4>
    <div class="data-table-container"><table class="data-table">
      <thead><tr><th>Semana</th><th>Venta</th><th>Costo (Reposición)</th><th>Ganancia</th></tr></thead>
      <tbody>${d.semanas.map(s => `<tr><td>${ddmm(s.desde)} al ${ddmm(s.hasta)}</td><td class="font-outfit">${cop(s.venta)}</td><td class="font-outfit">${cop(s.costo)}</td><td class="font-outfit" style="font-weight:700;">${cop(s.ganancia)}</td></tr>`).join('')}
        <tr class="tes-saldo-fila"><td>Total</td><td class="font-outfit">${cop(d.semanas.reduce((s, x) => s + x.venta, 0))}</td><td class="font-outfit">${cop(d.semanas.reduce((s, x) => s + x.costo, 0))}</td><td class="font-outfit">${cop(d.semanas.reduce((s, x) => s + x.ganancia, 0))}</td></tr>
      </tbody></table></div>`;

  // Cambios de moneda (Bs -> Binance, etc.) y su diferencial cambiario
  const tablaCambios = d.cambios.length ? `
    <h4 class="bol-subtitulo">Cambios de moneda</h4>
    <div class="data-table-container"><table class="data-table">
      <thead><tr><th>Fecha</th><th>Cambio</th><th>Diferencia por la tasa del día</th></tr></thead>
      <tbody>${d.cambios.map(c => `<tr><td>${escHtml(c.fecha)}</td>
        <td>${fmtCuenta(c.monto_origen, c.moneda_origen)} de ${escHtml(c.origen)} → ${fmtCuenta(c.monto_destino, c.moneda_destino)} a ${escHtml(c.destino)}</td>
        <td class="font-outfit" style="color:${(c.diferencia_cop || 0) < 0 ? 'var(--danger)' : 'var(--success)'};">${c.diferencia_cop === null ? 'sin tasa' : (c.diferencia_cop > 0 ? '+' : '') + cop(c.diferencia_cop)}</td></tr>`).join('')}
      </tbody></table></div>` : '';

  const reglas = `
    <details class="bol-reglas"><summary>¿Cómo se reparte?</summary>
      <ul>
        <li>Cada día, <strong>Reposición</strong> recibe el costo de lo vendido. Lo toma de la plata de las ventas del día en este orden: ${d.config.orden_reposicion.map(escHtml).join(' → ')}.</li>
        <li>Las ventas a crédito van a <strong>Ganancia</strong>. Solo si la plata del día no alcanza para el costo, Reposición completa con crédito (queda "por cobrar" de Reposición).</li>
        <li>Los abonos de clientes primero le devuelven a Reposición lo que tenga por cobrar; el resto va a Ganancia.</li>
        <li>Compras de inventario salen de Reposición; nómina, fijos y extras de Ganancia (se puede elegir otro al registrarlos).</li>
        <li>Transferencias y cambios de moneda se reparten en la proporción que tenga la cuenta. Para mover plata de un bolsillo al otro usa <strong>Pasar entre bolsillos</strong>.</li>
        <li>Lo lleva el sistema desde el <strong>${escHtml(ddmmaaaa(d.config.fecha_inicio))}</strong>.</li>
      </ul>
    </details>`;

  cont.innerHTML = tarjetas + tablaSaldos + `<div class="bol-bloque bol-bloque-${bolVista}">${tablaFlujo}${tablaGastos}</div>` + tablaSemanas + tablaCambios + reglas;
  lucide.createIcons();
}

// Registrar un gasto o compra de un bolsillo (sale de la cuenta elegida y de ese bolsillo).
// Es el mismo registro de gastos de "Caja y Gastos", con el bolsillo ya puesto.
const CATEGORIAS_GASTO_BOLSILLO = {
  reposicion: [['REPOSICION', 'Compra de inventario (productos, insumos, bebidas)']], // de Reposición solo sale mercancía
  ganancia: [['FIJO', 'Fijo'], ['EXTRA', 'Extra'], ['NOMINA', 'Nómina'], ['GASTOS', 'Otro gasto'], ['REPOSICION', 'Compra de inventario']]
};
window.showGastoBolsilloModal = function (bolsillo) {
  if (estaSinConexion()) { showToast('Sin conexión. Los gastos necesitan internet.', 'warning'); return; }
  if (!bolDatos || !bolDatos.configurado) { showToast('Primero configura los bolsillos.', 'warning'); return; }
  const nombre = fluTab === 'semana' && bolsillo === 'ganancia' ? 'la semana' : NOMBRE_BOL[bolsillo];
  openGenericModal(`Registrar gasto de ${nombre}`, `
    <p class="text-muted" style="margin-bottom:12px;">Sale del bolsillo <strong>${nombre}</strong> de la cuenta que elijas.</p>
    <div class="form-group"><label>Fecha</label><input type="date" id="gb-fecha" class="date-picker" value="${localDateStr()}" max="${localDateStr()}"></div>
    <div class="form-group"><label>Categoría</label><select id="gb-categoria">${CATEGORIAS_GASTO_BOLSILLO[bolsillo].map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></div>
    <div class="form-group"><label>Descripción</label><input type="text" id="gb-descripcion" maxlength="200" placeholder="Ej: 50 unid barritas, leche, bebidas"></div>
    <div class="form-group"><label>¿De qué cuenta sale?</label><select id="gb-cuenta">${opcionesCuentasFlujo('Efectivo COP')}<option value="Dueño">Pagado por el dueño (no sale de ninguna cuenta)</option></select></div>
    <div class="form-group"><label id="gb-monto-label">Monto</label><input type="number" step="any" min="0" id="gb-monto" placeholder="0"></div>
    <div class="inv-aviso" id="gb-info"></div>`, async () => {
    const cuenta = document.getElementById('gb-cuenta').value;
    const s = bolDatos.saldos.find(x => x.cuenta === cuenta);
    const monedaCuenta = s ? s.moneda : 'COP';
    const moneda = monedaCuenta === 'USDT' ? 'USD' : monedaCuenta;
    const tasas = STATE.tasasRef || STATE.tasas || {};
    const tasa = moneda === 'COP' ? 1 : (parseFloat(tasas[moneda]) || 0);
    const monto = parseFloat(document.getElementById('gb-monto').value) || 0;
    const descripcion = document.getElementById('gb-descripcion').value.trim();
    if (!descripcion) { showToast('Escribe qué se compró o pagó.', 'warning'); return; }
    if (!(monto > 0)) { showToast('Escribe el monto.', 'warning'); return; }
    if (!(tasa > 0)) { showToast(`Falta la tasa del día de ${moneda}.`, 'warning'); return; }
    DOM.btnSubmitGeneric.disabled = true;
    try {
      const res = await fetch('/api/flujos/gasto', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoria: document.getElementById('gb-categoria').value, descripcion, monto, moneda, tasa_cambio: tasa, metodo_pago: cuenta, bolsillo, fecha: document.getElementById('gb-fecha').value || undefined })
      });
      const r = await res.json();
      if (!res.ok) throw new Error(r.error || 'No se pudo guardar.');
      showToast(`Gasto de ${nombre} registrado.`, 'success');
      closeGenericModal();
      loadBolsillos();
    } catch (e) {
      showToast(e.message, 'danger');
      DOM.btnSubmitGeneric.disabled = false;
    }
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="save"></i> Registrar';
  const info = () => {
    const cuenta = document.getElementById('gb-cuenta').value;
    const s = bolDatos.saldos.find(x => x.cuenta === cuenta);
    document.getElementById('gb-monto-label').textContent = `Monto${s ? ` (en ${s.moneda})` : ' (en COP)'}`;
    const k = bolsillo === 'reposicion' ? 'rep' : 'gan';
    document.getElementById('gb-info').innerHTML = s
      ? `En <strong>${escHtml(s.cuenta)}</strong> hay ${fmtCuenta(s.fin[k], s.moneda)} de ${nombre}.${fluTab === 'semana' && k === 'rep' ? ' Si no alcanza, lo pone la semana y Reposición se lo devuelve solo: primero de Binance, luego Bancolombia, dólares y pesos.' : ''}`
      : 'Lo paga el dueño de su bolsillo: no sale de ninguna cuenta.';
  };
  document.getElementById('gb-cuenta').addEventListener('change', info);
  info();
  lucide.createIcons();
};

// Configurar: desde qué día, cuánto había en Reposición en cada cuenta y en qué orden toma la plata
window.showConfigBolsillosModal = async function () {
  let c;
  try {
    const res = await fetch('/api/flujos/config');
    c = await res.json();
    if (!res.ok) throw new Error(c.error || 'Error');
  } catch (e) { showToast(e.message || 'No se pudo leer la configuración', 'danger'); return; }
  const cfg = c.config || {};
  let orden = (c.orden_reposicion || []).slice();
  openGenericModal('Configurar bolsillos', `
    <p class="text-muted" style="margin-bottom:12px;">Desde ese día el sistema reparte solo cada venta: el costo va a Reposición y el resto a Ganancia. Escribe cuánto de lo que había en cada cuenta ese día era de <strong>Reposición</strong> (la fila "SALDO" del Excel de reposición); el resto queda en Ganancia.</p>
    <div class="form-group"><label>Desde qué día lo lleva el sistema</label><input type="date" id="bolcfg-fecha" value="${escHtml(cfg.fecha_inicio || c.fecha)}"></div>
    <div id="bolcfg-cuentas"><div class="loading-cell">Cargando…</div></div>
    <div class="form-group"><label>Por cobrar que era de Reposición ese día (COP)</label><input type="number" step="any" min="0" id="bolcfg-cobrar" value="${num0(cfg.reposicion_por_cobrar_inicial)}"></div>
    <div class="form-group"><label>Orden en que Reposición toma la plata de cada día</label><div id="bolcfg-orden" class="bol-orden"></div></div>`, async () => {
    const rep = {};
    document.querySelectorAll('#bolcfg-cuentas input[data-cuenta]').forEach(i => { if (i.value !== '') rep[i.dataset.cuenta] = parseFloat(i.value) || 0; });
    DOM.btnSubmitGeneric.disabled = true;
    try {
      const res = await fetch('/api/flujos/config', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fecha_inicio: document.getElementById('bolcfg-fecha').value, reposicion_inicial: rep, reposicion_por_cobrar_inicial: parseFloat(document.getElementById('bolcfg-cobrar').value) || 0, orden_reposicion: orden })
      });
      const r = await res.json();
      if (!res.ok) throw new Error(r.error || 'No se pudo guardar.');
      showToast('Bolsillos configurados.', 'success');
      closeGenericModal();
      loadBolsillos();
    } catch (e) {
      showToast(e.message, 'danger');
      DOM.btnSubmitGeneric.disabled = false;
    }
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="save"></i> Guardar';

  const pintarCuentas = async () => {
    const fecha = document.getElementById('bolcfg-fecha').value;
    const box = document.getElementById('bolcfg-cuentas');
    try {
      const r = await fetch(`/api/flujos/config?fecha=${encodeURIComponent(fecha)}`).then(x => x.json());
      box.innerHTML = `<div class="data-table-container"><table class="data-table">
        <thead><tr><th>Cuenta</th><th>Había ese día</th><th>De Reposición</th><th>Queda en Ganancia</th></tr></thead>
        <tbody>${r.cuentas.map(cu => {
          const v = cfg.reposicion_inicial?.[cu.nombre];
          return `<tr><td>${escHtml(cu.nombre)}</td><td class="font-outfit">${fmtCuenta(cu.saldo_al_empezar, cu.moneda)}</td>
            <td><input type="number" step="any" class="bol-input" data-cuenta="${escHtml(cu.nombre)}" data-saldo="${cu.saldo_al_empezar}" data-moneda="${escHtml(cu.moneda)}" value="${v ?? ''}" placeholder="0"></td>
            <td class="font-outfit" data-gan="${escHtml(cu.nombre)}"></td></tr>`;
        }).join('')}</tbody></table></div>`;
      const recalcular = () => box.querySelectorAll('input[data-cuenta]').forEach(i => {
        const gan = (parseFloat(i.dataset.saldo) || 0) - (parseFloat(i.value) || 0);
        const td = box.querySelector(`[data-gan="${CSS.escape(i.dataset.cuenta)}"]`);
        if (td) { td.textContent = fmtCuenta(gan, i.dataset.moneda); td.style.color = gan < -0.004 ? 'var(--danger)' : ''; }
      });
      box.querySelectorAll('input[data-cuenta]').forEach(i => i.addEventListener('input', recalcular));
      recalcular();
    } catch (e) { box.innerHTML = '<div class="loading-cell">No se pudieron leer los saldos.</div>'; }
  };
  const pintarOrden = () => {
    document.getElementById('bolcfg-orden').innerHTML = orden.map((n, i) => `
      <div class="bol-orden-item"><span>${i + 1}. ${escHtml(n)}</span>
        <button type="button" class="action-btn btn-mini" ${i === 0 ? 'disabled' : ''} onclick="moverOrdenBolsillo(${i}, -1)">▲</button>
        <button type="button" class="action-btn btn-mini" ${i === orden.length - 1 ? 'disabled' : ''} onclick="moverOrdenBolsillo(${i}, 1)">▼</button></div>`).join('');
  };
  window.moverOrdenBolsillo = (i, dir) => {
    const j = i + dir;
    if (j < 0 || j >= orden.length) return;
    [orden[i], orden[j]] = [orden[j], orden[i]];
    pintarOrden();
  };
  document.getElementById('bolcfg-fecha').addEventListener('change', pintarCuentas);
  pintarCuentas();
  pintarOrden();
  lucide.createIcons();
};
const num0 = (v) => Number(v) || 0;

// Pasar plata de un bolsillo al otro (la plata no sale de la cuenta)
window.showPasoBolsilloModal = function () {
  if (!bolDatos || !bolDatos.configurado) { showToast('Primero configura los bolsillos.', 'warning'); return; }
  openGenericModal('Pasar entre bolsillos', `
    <p class="text-muted" style="margin-bottom:12px;">La plata no sale de la cuenta: solo cambia de bolsillo (como "cambio a ganancia" o "para reposición" en el Excel).</p>
    <div class="form-group"><label>Fecha</label><input type="date" id="paso-fecha" class="date-picker" value="${localDateStr()}" max="${localDateStr()}"></div>
    <div class="form-group"><label>Cuenta</label><select id="paso-cuenta">${opcionesCuentasFlujo()}</select></div>
    <div class="usr-roles" style="margin-bottom:12px;">
      <label class="usr-rol-opcion"><input type="radio" name="paso-desde" value="reposicion" checked><span><strong>De Reposición a Ganancia</strong></span></label>
      <label class="usr-rol-opcion"><input type="radio" name="paso-desde" value="ganancia"><span><strong>De Ganancia a Reposición</strong></span></label>
    </div>
    <div class="inv-aviso" id="paso-info" style="margin-bottom:12px;"></div>
    <div class="form-group"><label>Monto (en la moneda de la cuenta)</label><input type="number" step="any" min="0" id="paso-monto" placeholder="0"></div>
    <div class="form-group"><label>Motivo</label><input type="text" id="paso-motivo" maxlength="300" placeholder="Ej: cambio a ganancia"></div>`, async () => {
    const payload = {
      cuenta: document.getElementById('paso-cuenta').value,
      desde: document.querySelector('input[name="paso-desde"]:checked').value,
      monto: parseFloat(document.getElementById('paso-monto').value) || 0,
      motivo: document.getElementById('paso-motivo').value,
      fecha: document.getElementById('paso-fecha').value || undefined
    };
    DOM.btnSubmitGeneric.disabled = true;
    try {
      const res = await fetch('/api/flujos/mover', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const r = await res.json();
      if (!res.ok) throw new Error(r.error || 'No se pudo guardar.');
      showToast('Listo: la plata cambió de bolsillo.', 'success');
      closeGenericModal();
      loadBolsillos();
    } catch (e) {
      showToast(e.message, 'danger');
      DOM.btnSubmitGeneric.disabled = false;
    }
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="arrow-left-right"></i> Pasar';
  const info = () => {
    const s = bolDatos.saldos.find(x => x.cuenta === document.getElementById('paso-cuenta').value);
    document.getElementById('paso-info').innerHTML = s
      ? `En <strong>${escHtml(s.cuenta)}</strong> hay ${fmtCuenta(s.fin.rep, s.moneda)} de Reposición y ${fmtCuenta(s.fin.gan, s.moneda)} de Ganancia.` : '';
  };
  document.getElementById('paso-cuenta').addEventListener('change', info);
  info();
  lucide.createIcons();
};

function opcionesCuentas(seleccion) {
  return (tesResumen?.cuentas || STATE.bancos || []).map(c =>
    `<option value="${escHtml(c.nombre)}" ${c.nombre === seleccion ? 'selected' : ''}>${escHtml(c.nombre)} (${escHtml(c.moneda)})</option>`).join('');
}
const cuentaTes = (nombre) => (tesResumen?.cuentas || []).find(c => c.nombre === nombre);

async function enviarAjusteTesoreria(payload, ok) {
  DOM.btnSubmitGeneric.disabled = true;
  try {
    const res = await fetch('/api/tesoreria/ajuste', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo guardar.');
    showToast(ok(d), 'success');
    closeGenericModal();
    loadTesoreriaData();
  } catch (e) {
    showToast(e.message, 'danger');
    DOM.btnSubmitGeneric.disabled = false;
  }
}

// "En la cuenta hay de verdad X": registra la diferencia y deja el saldo en X
window.showCuadrarCuentaModal = function (cuentaInicial) {
  const primera = cuentaInicial || (tesResumen?.cuentas.find(c => c.negativo) || tesResumen?.cuentas[0] || {}).nombre;
  openGenericModal('Cuadrar con la realidad', `
    <p class="text-muted" style="margin-bottom:12px;">Cuenta la plata (o mira el estado de cuenta del banco) y escribe cuánto hay de verdad. El sistema registra la diferencia como un ajuste, con su motivo, y la cuenta queda en ese valor.</p>
    <div class="form-group"><label>Cuenta</label><select id="cuadre-cuenta">${opcionesCuentas(primera)}</select></div>
    <div class="inv-aviso" id="cuadre-sistema" style="margin-bottom:12px;"></div>
    <div class="form-group"><label>¿Cuánto hay de verdad?</label><input type="number" step="any" id="cuadre-real" placeholder="0"></div>
    <div class="form-group"><label>Motivo</label><input type="text" id="cuadre-motivo" maxlength="300" placeholder="Ej: conteo de la caja / estado de cuenta"></div>
    <div id="cuadre-diferencia" style="font-weight:600;"></div>`, () => {
    const cuenta = document.getElementById('cuadre-cuenta').value;
    const real = document.getElementById('cuadre-real').value;
    if (real === '') { showToast('Escribe cuánto hay de verdad.', 'warning'); return; }
    enviarAjusteTesoreria({ cuenta, tipo: 'ajuste', saldo_real: parseFloat(real), motivo: document.getElementById('cuadre-motivo').value },
      (d) => `${cuenta} quedó en ${fmtCuenta(d.saldo_nuevo, d.moneda)}.`);
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="scale"></i> Cuadrar';
  const actualizar = () => {
    const c = cuentaTes(document.getElementById('cuadre-cuenta').value);
    if (!c) return;
    document.getElementById('cuadre-sistema').innerHTML = `El sistema dice que en <strong>${escHtml(c.nombre)}</strong> hay <strong>${fmtCuenta(c.saldo, c.moneda)}</strong>.`;
    const real = document.getElementById('cuadre-real').value;
    const dif = real === '' ? null : parseFloat(real) - c.saldo;
    document.getElementById('cuadre-diferencia').innerHTML = dif === null ? ''
      : Math.abs(dif) < 0.005 ? '<span style="color:var(--success);">✅ Ya cuadra: no hay nada que ajustar.</span>'
      : `Se registrará un ajuste de <span style="color:${dif < 0 ? 'var(--danger)' : 'var(--success)'};">${dif > 0 ? '+' : ''}${fmtCuenta(dif, c.moneda)}</span>.`;
  };
  document.getElementById('cuadre-cuenta').addEventListener('change', actualizar);
  document.getElementById('cuadre-real').addEventListener('input', actualizar);
  actualizar();
  lucide.createIcons();
};

// Aporte (el dueño mete dinero) o retiro (el dueño saca dinero): no son ventas ni gastos
window.showAporteRetiroModal = function (cuentaInicial) {
  openGenericModal('Aporte o retiro del dueño', `
    <div class="usr-roles" style="margin-bottom:12px;">
      <label class="usr-rol-opcion"><input type="radio" name="ar-tipo" value="aporte" checked>
        <span><strong>Aporte</strong><small>Meto dinero a la cuenta (p. ej. para pagar compras).</small></span></label>
      <label class="usr-rol-opcion"><input type="radio" name="ar-tipo" value="retiro">
        <span><strong>Retiro</strong><small>Saco dinero de la cuenta (p. ej. ganancias).</small></span></label>
    </div>
    <div class="form-group"><label>Cuenta</label><select id="ar-cuenta">${opcionesCuentas(cuentaInicial)}</select></div>
    <div class="form-group"><label>Monto (en la moneda de la cuenta)</label><input type="number" step="any" min="0" id="ar-monto" placeholder="0"></div>
    <div class="form-group"><label>Motivo</label><input type="text" id="ar-motivo" maxlength="300" placeholder="Ej: retiro de ganancias de octubre"></div>
    <small class="text-muted">No cuenta como venta ni como gasto: no cambia la utilidad, solo el dinero de la cuenta.</small>`, () => {
    const tipo = document.querySelector('input[name="ar-tipo"]:checked').value;
    const cuenta = document.getElementById('ar-cuenta').value;
    enviarAjusteTesoreria({ cuenta, tipo, monto: parseFloat(document.getElementById('ar-monto').value), motivo: document.getElementById('ar-motivo').value },
      (d) => `${tipo === 'aporte' ? 'Aporte' : 'Retiro'} registrado. ${cuenta}: ${fmtCuenta(d.saldo_nuevo, d.moneda)}.`);
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="check"></i> Registrar';
  lucide.createIcons();
};

window.showTransferenciaModal = function() {
  const options = STATE.bancos ? STATE.bancos.map(b => `<option value="${b.nombre}">${b.nombre} (${b.moneda})</option>`).join('') : '';
  openGenericModal('Transferencia Interna', `
    <div class="form-group">
      <label>Cuenta de Origen (Sale el dinero)</label>
      <select id="trans-origen">${options}</select>
    </div>
    <div class="form-group">
      <label>Cuenta de Destino (Entra el dinero)</label>
      <select id="trans-destino">${options}</select>
    </div>
    <div class="rates-grid" style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
      <div class="form-group">
        <label>Monto a transferir (Moneda Origen)</label>
        <input type="number" step="any" id="trans-monto" min="0" step="0.01">
      </div>
      <div class="form-group">
        <label>Tasa de Cambio Aplicada</label>
        <input type="number" step="any" id="trans-tasa" value="1" min="0" step="0.01">
      </div>
    </div>
    <div class="form-group">
      <label>Motivo / Descripción</label>
      <input type="text" id="trans-motivo" placeholder="Ej. Compra de divisas">
    </div>
    <div class="form-group">
      <label>¿De qué bolsillo es esta plata?</label>
      <select id="trans-bolsillo">
        <option value="">De los dos, en la proporción que tenga la cuenta</option>
        <option value="reposicion">Solo de Reposición</option>
        <option value="ganancia">Solo de Ganancia</option>
      </select>
    </div>
  `, async () => {
    const payload = {
      cuenta_origen: document.getElementById('trans-origen').value,
      cuenta_destino: document.getElementById('trans-destino').value,
      monto_origen: parseFloat(document.getElementById('trans-monto').value) || 0,
      tasa_cambio: parseFloat(document.getElementById('trans-tasa').value) || 1,
      motivo: document.getElementById('trans-motivo').value,
      bolsillo: document.getElementById('trans-bolsillo').value || null
    };
    try {
      const res = await fetch('/api/tesoreria/transferir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (res.ok) {
        showToast(data.mensaje, 'success');
        closeGenericModal();
        loadTesoreriaData();
      } else {
        showToast(data.error, 'danger');
      }
    } catch (e) {
      showToast('Error de conexión', 'danger');
    }
  });
};

// ============================================
// RESET TOTAL DEL SISTEMA
// ============================================
window.resetSistemaCompleto = async function() {
  // Primera confirmación
  const confirmar1 = confirm(
    '⚠️ ATENCIÓN: Vas a RESETEAR TODO el sistema.\n\n' +
    '• Stock de insumos → 0\n' +
    '• Todas las ventas serán ELIMINADAS\n' +
    '• Todas las cuentas por cobrar serán ELIMINADAS\n' +
    '• Gastos, mermas y sesiones de caja serán ELIMINADOS\n' +
    '• Saldos bancarios → 0\n\n' +
    '¿Estás seguro de continuar?'
  );
  if (!confirmar1) return;

  // Segunda confirmación: escribir "RESET TOTAL"
  const texto = prompt(
    '🔴 CONFIRMACIÓN FINAL\n\n' +
    'Para proceder, escribe exactamente:\n\nRESET TOTAL'
  );
  if (texto !== 'RESET TOTAL') {
    showToast('Reset cancelado. No escribiste "RESET TOTAL".', 'warning');
    return;
  }

  // Deshabilitar el botón mientras se procesa
  const btn = document.getElementById('btn-reset-sistema');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i data-lucide="loader" style="width:18px;height:18px;"></i> Procesando Reset...';
    lucide.createIcons();
  }

  try {
    const res = await fetch('/api/reset-sistema', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmacion: 'RESET TOTAL' })
    });
    const data = await res.json();

    if (res.ok) {
      showToast('✅ ' + data.mensaje, 'success');
      // Recargar datos de todas las vistas
      if (typeof loadTesoreriaData === 'function') loadTesoreriaData();
      if (typeof loadCajaData === 'function') loadCajaData();
      if (typeof loadInventarioData === 'function') loadInventarioData();
      if (typeof loadClientesData === 'function') loadClientesData();
      if (typeof fetchProducts === 'function') fetchProducts();
    } else {
      showToast('❌ ' + (data.error || 'Error al resetear'), 'danger');
    }
  } catch (err) {
    showToast('❌ Error de conexión: ' + err.message, 'danger');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i data-lucide="trash-2" style="width:18px;height:18px;"></i> Resetear Todo el Sistema';
      lucide.createIcons();
    }
  }
};

// ============================================
// MODIFICADORES (EXTRAS) EN POS
// ============================================
window.showAddExtraModal = function(index) {
  const item = STATE.cart[index];
  if (!item) return;
  const prod = STATE.products.find(p => p.id === item.producto_id);
  if (!prod) return;
  
  const options = STATE.insumos.map(ins => `<option value="${ins.id}" data-nombre="${ins.nombre}">${ins.nombre} (${ins.unidad_medida})</option>`).join('');
  
  openGenericModal(`Añadir Extra a ${prod.nombre}`, `
    <div class="form-group">
      <label>Insumo Adicional</label>
      <select id="extra-insumo">${options}</select>
    </div>
    <div class="rates-grid" style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
      <div class="form-group">
        <label>Cantidad (Ej: 1 scoop, 0.5 lt)</label>
        <input type="number" step="any" id="extra-cantidad" value="1" min="0.01" step="0.01">
      </div>
      <div class="form-group">
        <label>Precio Adicional (a cobrar) COP</label>
        <input type="number" step="any" id="extra-precio" value="0" min="0" step="100">
      </div>
    </div>
  `, async () => {
    const sel = document.getElementById('extra-insumo');
    const insumo_id = parseInt(sel.value);
    const nombre = sel.options[sel.selectedIndex].dataset.nombre;
    const cantidad = parseFloat(document.getElementById('extra-cantidad').value) || 1;
    const precio_adicional = parseFloat(document.getElementById('extra-precio').value) || 0;

    const cartItem = STATE.cart[index];
    if (cartItem) {
      if (!cartItem.extras) cartItem.extras = [];
      cartItem.extras.push({ insumo_id, nombre, cantidad, precio_adicional });
      renderCart();
      closeGenericModal();
    }
  });
};

window.removeExtra = function(index, extraIndex) {
  const cartItem = STATE.cart[index];
  if (cartItem && cartItem.extras) {
    cartItem.extras.splice(extraIndex, 1);
    renderCart();
  }
};

function showAddClienteModal() {
  let adminCheckbox = '';
  const auth = JSON.parse(sessionStorage.getItem('bf360_auth') || '{}');
  if (auth.permisos && auth.permisos.includes('all')) {
    adminCheckbox = `
      <div class="form-group" style="margin-top: 15px;">
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" id="inp-cli-saldo-favor" style="width:18px;height:18px;"> 
          <strong>Permitir Saldo a Favor (Cliente Prepago)</strong>
        </label>
        <small style="color:var(--text-muted); font-size:12px; display:block; margin-left: 26px;">Permite que el saldo baje de $0 si abona más de lo que debe.</small>
      </div>
    `;
  }

  openGenericModal('Nuevo Cliente', `
    <div class="form-group"><label>Nombre Completo</label><input type="text" id="inp-cli-nombre" placeholder="Ej: Juan Pérez"></div>
    <div class="form-group"><label>Identificación</label><input type="text" id="inp-cli-id" placeholder="Ej: V-12345678"></div>
    <div class="form-group"><label>Teléfono (WhatsApp)</label><div style="display:flex; align-items:stretch;"><span style="display:flex; align-items:center; padding:0 12px; background:var(--bg-surface); border:1px solid var(--border-glass); border-right:none; border-radius:8px 0 0 8px; color:var(--color-muted); font-weight:600;">+58</span><input type="tel" id="inp-cli-tel" placeholder="4141234567" maxlength="10" inputmode="numeric" style="flex:1; border-radius:0 8px 8px 0;" oninput="this.value = this.value.replace(/[^0-9]/g,'').slice(0,10)"></div></div>
    <div class="form-group"><label>Límite de Crédito (COP)</label><input type="number" step="any" id="inp-cli-limite" placeholder="0" min="0"></div>
    ${adminCheckbox}
  `, async () => {
    const payload = {
      nombre: document.getElementById('inp-cli-nombre').value,
      identificacion: document.getElementById('inp-cli-id').value,
      telefono: waBuildPhone(document.getElementById('inp-cli-tel').value),
      limite_credito: document.getElementById('inp-cli-limite').value,
      permite_saldo_favor: document.getElementById('inp-cli-saldo-favor') ? document.getElementById('inp-cli-saldo-favor').checked : false
    };
    try {
      const res = await fetch('/api/clientes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (res.status === 201) {
        showToast(data.mensaje, 'success');
        closeGenericModal();
        loadClientesData();
      } else {
        showToast(data.error, 'danger');
      }
    } catch (err) {
      showToast('Error de conexión', 'danger');
    }
  });
}

window.showEditClienteModal = function() {
  const client = STATE.clientes.find(c => c.id === STATE.selectedClientId);
  if (!client) return;

  let adminCheckbox = '';
  const auth = JSON.parse(sessionStorage.getItem('bf360_auth') || '{}');
  if (auth.permisos && auth.permisos.includes('all')) {
    adminCheckbox = `
      <div class="form-group" style="margin-top: 15px;">
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" id="edit-cli-saldo-favor" style="width:18px;height:18px;" ${client.permite_saldo_favor ? 'checked' : ''}> 
          <strong>Permitir Saldo a Favor (Cliente Prepago)</strong>
        </label>
        <small style="color:var(--text-muted); font-size:12px; display:block; margin-left: 26px;">Permite que el saldo baje de $0 si abona más de lo que debe.</small>
      </div>
    `;
  }

  openGenericModal('Editar Cliente', `
    <div class="form-group"><label>Nombre Completo</label><input type="text" id="edit-cli-nombre" value="${client.nombre}"></div>
    <div class="form-group"><label>Identificación</label><input type="text" id="edit-cli-id" value="${client.identificacion}"></div>
    <div class="form-group"><label>Teléfono (WhatsApp)</label><div style="display:flex; align-items:stretch;"><span style="display:flex; align-items:center; padding:0 12px; background:var(--bg-surface); border:1px solid var(--border-glass); border-right:none; border-radius:8px 0 0 8px; color:var(--color-muted); font-weight:600;">+58</span><input type="tel" id="edit-cli-tel" value="${waLocalPhone(client.telefono)}" placeholder="4141234567" maxlength="10" inputmode="numeric" style="flex:1; border-radius:0 8px 8px 0;" oninput="this.value = this.value.replace(/[^0-9]/g,'').slice(0,10)"></div></div>
    <div class="form-group"><label>Límite de Crédito (COP)</label><input type="number" step="any" id="edit-cli-limite" value="${parseFloat(client.limite_credito)}" min="0"></div>
    ${adminCheckbox}
  `, async () => {
    const payload = {
      nombre: document.getElementById('edit-cli-nombre').value,
      identificacion: document.getElementById('edit-cli-id').value,
      telefono: waBuildPhone(document.getElementById('edit-cli-tel').value),
      limite_credito: document.getElementById('edit-cli-limite').value,
      permite_saldo_favor: document.getElementById('edit-cli-saldo-favor') ? document.getElementById('edit-cli-saldo-favor').checked : !!client.permite_saldo_favor
    };
    try {
      const res = await fetch(`/api/clientes/${client.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (res.ok) {
        showToast(data.mensaje, 'success');
        closeGenericModal();
        loadClientesData();
        // Update detail panel if it is still open
        document.getElementById('detail-client-name').textContent = `${payload.nombre} - Detalle de Cuenta`;
        // Refresh detail panel data
        loadClientDetail(client.id);
      } else {
        showToast(data.error, 'danger');
      }
    } catch (err) {
      showToast('Error de conexión', 'danger');
    }
  });
}

// ============================================
// COBRAR ABONO: el cajero marca qué compras paga el cliente (o escribe otro monto en pesos) y
// con qué paga. El sistema le dice cuánto cobrar en Bs o US$ con la tasa del día. La deuda baja
// exactamente los pesos del abono; si paga de más, le queda saldo a favor.
// ============================================
const METODOS_ABONO = [
  { metodo: 'Efectivo COP', moneda: 'COP', nombre: 'Efectivo pesos' },
  { metodo: 'Bancolombia', moneda: 'COP', nombre: 'Bancolombia' },
  { metodo: 'Pago Móvil', moneda: 'VES', nombre: 'Pago Móvil (Bs)' },
  { metodo: 'Binance', moneda: 'USD', nombre: 'Binance (US$)' },
  { metodo: 'Efectivo USD', moneda: 'USD', nombre: 'Efectivo dólares' }
];

// Cuánto cobrar en la moneda del método por un monto en pesos
function cobrarEnMoneda(cop, moneda) {
  if (moneda === 'COP') return { monto: Math.round(cop * 100) / 100, texto: fmtMontoMoneda(cop, 'COP') };
  const tasa = parseFloat(STATE.tasas?.[moneda]) || 0;
  if (!tasa) return { monto: 0, texto: 'Sin tasa del día', sinTasa: true };
  const monto = Math.round((cop / tasa) * 100) / 100;
  return { monto, texto: fmtMontoMoneda(monto, moneda) };
}

async function showAbonoModal(clientId, clientName) {
  if (!hayTurnoAbierto()) { avisarSinTurno(); return; }
  if (estaSinConexion()) { alert('Sin conexión. Los abonos necesitan internet; sin conexión solo se pueden hacer ventas.'); return; }
  let datos;
  try {
    await cargarTasas();
    const res = await fetch(`/api/clientes/${clientId}/pendientes`);
    datos = await res.json();
    if (!res.ok) throw new Error(datos.error || 'No se pudo cargar lo que debe el cliente.');
  } catch (e) {
    showToast(e.message, 'danger');
    return;
  }
  const debe = datos.total || 0;
  const telValido = String(datos.telefono || '').replace(/\D/g, '').length >= 10;
  const opciones = METODOS_ABONO.map(m => `<option value="${m.metodo}">${m.nombre}</option>`).join('');
  const filasDeuda = datos.pendientes.map((p, i) => `
    <label class="abono-deuda">
      <input type="checkbox" data-i="${i}">
      <span class="abono-deuda-info">
        <span class="abono-deuda-fecha">${escHtml(p.fecha_txt || 'Antes')}</span>
        <span class="abono-deuda-desc">${escHtml(p.descripcion)}</span>
        ${p.falta < p.monto - 0.005 ? `<small class="abono-deuda-parcial">Falta de ${fmtMontoMoneda(p.monto, 'COP')}</small>` : ''}
      </span>
      <strong class="abono-deuda-monto">${fmtMontoMoneda(p.falta, 'COP')}</strong>
    </label>`).join('');

  openGenericModal(`Cobrar abono — ${clientName}`, `
    <div class="abono-resumen">
      <span>${datos.saldo < 0 ? 'Saldo a favor:' : 'Debe en total:'}</span>
      <strong>${fmtMontoMoneda(Math.abs(datos.saldo), 'COP')}</strong>
    </div>

    <div class="abono-paso">1. ¿Qué va a pagar?</div>
    ${datos.pendientes.length ? `<div class="abono-deudas">${filasDeuda}</div>` : '<p class="abono-nada">No tiene compras pendientes. Si deja plata, quedará como saldo a favor.</p>'}
    <div class="abono-atajos">
      ${datos.pendientes.length ? '<button type="button" class="action-btn btn-mini" id="abono-todo"><i data-lucide="check-check"></i> Pagar todo</button>' : ''}
      <button type="button" class="action-btn btn-mini secondary" id="abono-otro"><i data-lucide="pencil"></i> Otro monto en pesos</button>
    </div>
    <div id="abono-otro-wrap" class="abono-otro" style="display:${datos.pendientes.length ? 'none' : ''};">
      <label for="abono-otro-monto">¿Cuántos pesos abona?</label>
      <input type="text" inputmode="decimal" id="abono-otro-monto" placeholder="Ej: 20.000" autocomplete="off">
      <div class="monto-ayuda" id="abono-otro-ayuda"></div>
      <small>Se aplica primero a lo más viejo. Si paga más de lo que debe, le queda saldo a favor.</small>
    </div>

    <div class="abono-total"><span>Total del abono:</span><strong id="abono-total">$0</strong></div>
    <div id="abono-favor" class="monto-aviso" style="display:none;"></div>

    <div class="abono-paso">2. ¿Con qué paga?</div>
    <div id="abono-metodos"></div>
    <button type="button" class="btn-abono-add" id="abono-mas-metodo"><i data-lucide="plus"></i> Pagar con otro método (mixto)</button>
    <div id="abono-aviso" class="monto-aviso" style="display:none;"></div>

    <label class="abono-recibo"><input type="checkbox" id="abono-enviar-recibo" ${telValido ? 'checked' : 'disabled'}>
      ${telValido ? `Enviar recibo por WhatsApp al <strong>${escHtml(datos.telefono)}</strong>` : 'Enviar recibo por WhatsApp <small>(el cliente no tiene teléfono: agrégalo con Editar)</small>'}</label>

    <div class="form-group" style="margin-top:12px;"><label>Notas</label><input type="text" id="inp-abono-notas" placeholder="Ej: Abono parcial"></div>
  `, async () => {
    const total = totalAbono();
    const pagos = leerPagos();
    if (total <= 0) { showToast('Marca lo que va a pagar o escribe otro monto en pesos.', 'warning'); return; }
    if (pagos.some(p => p.cop < 0) || Math.abs(pagos.reduce((s, p) => s + p.cop, 0) - total) > 0.5) {
      showToast('Los pagos no suman el total del abono. Revisa los montos de cada método.', 'warning'); return;
    }
    const sinRef = pagos.findIndex(p => p.cop > 0 && REF_OBLIGATORIA.includes(p.metodo) && ultimos4(p.ref).length < 4);
    if (sinRef >= 0) {
      const campo = filas()[sinRef]?.querySelector('.abono-ref');
      campo?.classList.add('input-error');
      campo?.focus();
      showToast(`Escribe los últimos 4 dígitos de la referencia del ${pagos[sinRef].metodo}.`, 'warning');
      return;
    }
    if (pagos.some(p => p.cop > 0 && cobrarEnMoneda(p.cop, p.moneda).sinTasa)) {
      showToast('No hay tasa del día: por ahora solo se puede cobrar en pesos.', 'warning'); return;
    }
    // Paga más de lo que debe: se confirma en la misma pantalla (sin ventanitas del navegador,
    // que algunas pantallas bloquean) tocando el botón una segunda vez.
    if (modoOtro && total > debe + 0.5 && confirmadoFavor !== total) {
      confirmadoFavor = total;
      const favor = document.getElementById('abono-favor');
      favor.innerHTML = `⚠️ Abona <strong>${fmtMontoMoneda(total, 'COP')}</strong> pero debe <strong>${fmtMontoMoneda(debe, 'COP')}</strong>.
        Le quedarán <strong>${fmtMontoMoneda(total - debe, 'COP')}</strong> a favor. Si está bien, toca <strong>Sí, registrar con saldo a favor</strong>.`;
      favor.style.display = '';
      favor.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="check"></i> Sí, registrar con saldo a favor';
      lucide.createIcons();
      return;
    }

    const payload = {
      cliente_id: clientId,
      pagos: pagos.filter(p => p.cop > 0).map(p => ({ metodo_pago: p.metodo, monto_cop: Math.round(p.cop * 100) / 100, referencia: REF_OBLIGATORIA.includes(p.metodo) ? ultimos4(p.ref) : '' })),
      enviar_recibo: !!document.getElementById('abono-enviar-recibo')?.checked,
      aplicar: modoOtro ? [] : marcados().map(p => ({ tipo: p.tipo, id: p.id })),
      tasas: STATE.tasas,
      notas: document.getElementById('inp-abono-notas').value
    };
    DOM.btnSubmitGeneric.disabled = true;
    try {
      const res = await fetch('/api/abonos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (res.status === 201) {
        const cobrado = (data.pagos || []).map(p => `${p.metodo_pago}: ${fmtMontoMoneda(p.monto_original, p.moneda)}`).join(' + ');
        const recibo = { enviando: ' Recibo enviado por WhatsApp.', sin_telefono: ' (El cliente no tiene teléfono: no se envió el recibo.)', sin_whatsapp: ' (WhatsApp no está conectado: no se envió el recibo.)' }[data.recibo] || '';
        showToast(`${data.mensaje} ${cobrado}.${recibo}`, 'success');
        closeGenericModal();
        loadClientesData();
        loadClientDetail(clientId);
      } else {
        if (res.status === 409 || data.sin_tasa) { await cargarTasas(); pintar(); } // la tasa del día cambió o no existe
        showToast(data.error, 'danger');
        DOM.btnSubmitGeneric.disabled = false;
      }
    } catch (err) {
      showToast('Error de conexión', 'danger');
      DOM.btnSubmitGeneric.disabled = false;
    }
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="check"></i> Registrar abono';

  // ---- Estado del formulario ----
  let modoOtro = datos.pendientes.length === 0;
  let confirmadoFavor = 0; // total que el cajero confirmó aunque deje saldo a favor
  const checks = () => [...document.querySelectorAll('.abono-deuda input[type="checkbox"]')];
  const marcados = () => checks().filter(c => c.checked).map(c => datos.pendientes[Number(c.dataset.i)]);
  const totalAbono = () => modoOtro
    ? leerMonto(document.getElementById('abono-otro-monto').value)
    : Math.round(marcados().reduce((s, p) => s + p.falta, 0) * 100) / 100;
  const filas = () => [...document.querySelectorAll('#abono-metodos .abono-metodo-fila')];
  const leerPagos = () => {
    const total = totalAbono();
    const otras = filas().slice(1).map(f => ({ metodo: f.querySelector('select').value, cop: leerMonto(f.querySelector('.abono-pesos-input').value), ref: f.querySelector('.abono-ref').value }));
    const primera = filas()[0];
    if (!primera) return [];
    const resto = Math.round((total - otras.reduce((s, p) => s + p.cop, 0)) * 100) / 100;
    return [{ metodo: primera.querySelector('select').value, cop: resto, ref: primera.querySelector('.abono-ref').value }, ...otras]
      .map(p => ({ ...p, moneda: (METODOS_ABONO.find(m => m.metodo === p.metodo) || {}).moneda || 'COP' }));
  };

  function agregarFilaMetodo(primera) {
    const fila = document.createElement('div');
    fila.className = 'abono-metodo-fila';
    fila.innerHTML = `
      <select>${opciones}</select>
      ${primera
        ? '<span class="abono-metodo-pesos" title="El resto del total"></span>'
        : '<input type="text" class="abono-pesos-input" inputmode="decimal" placeholder="Pesos de este pago" autocomplete="off">'}
      <span class="abono-cobra"></span>
      ${primera ? '' : '<button type="button" class="arqueo-quitar" title="Quitar este método"><i data-lucide="x"></i></button>'}
      <input type="text" class="abono-ref" inputmode="numeric" placeholder="Últimos 4 dígitos de la referencia (obligatorio)" autocomplete="off" style="display:none;">
      ${primera ? '' : '<div class="monto-ayuda"></div>'}`;
    document.getElementById('abono-metodos').appendChild(fila);
    fila.querySelector('select').onchange = pintar;
    fila.querySelector('.abono-ref').oninput = (e) => e.target.classList.remove('input-error');
    if (!primera) {
      conAyudaMonto(fila.querySelector('.abono-pesos-input'), 'COP', fila.querySelector('.monto-ayuda'), pintar);
      fila.querySelector('.arqueo-quitar').onclick = () => { fila.remove(); pintar(); };
      fila.querySelector('.abono-pesos-input').focus();
    }
    lucide.createIcons();
    pintar();
  }

  function pintar() {
    const total = totalAbono();
    document.getElementById('abono-total').textContent = fmtMontoMoneda(total, 'COP');
    if (confirmadoFavor && confirmadoFavor !== total) { // cambió el monto: hay que confirmar otra vez
      confirmadoFavor = 0;
      document.getElementById('abono-favor').style.display = 'none';
      DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="check"></i> Registrar abono';
      lucide.createIcons();
    }
    const pagos = leerPagos();
    filas().forEach((f, i) => {
      const p = pagos[i];
      if (i === 0) f.querySelector('.abono-metodo-pesos').textContent = fmtMontoMoneda(Math.max(0, p.cop), 'COP');
      const cobra = p.cop > 0 ? cobrarEnMoneda(p.cop, p.moneda) : null;
      f.querySelector('.abono-cobra').innerHTML = cobra ? `→ Cobra <strong>${cobra.texto}</strong>` : '';
      f.querySelector('.abono-ref').style.display = REF_OBLIGATORIA.includes(p.metodo) ? '' : 'none';
    });
    const aviso = document.getElementById('abono-aviso');
    if (pagos.length && pagos[0].cop < -0.5) {
      aviso.textContent = '⚠️ Los otros métodos suman más que el total del abono.';
      aviso.style.display = '';
    } else aviso.style.display = 'none';
  }

  checks().forEach(c => { c.onchange = () => { modoOtro = false; document.getElementById('abono-otro-wrap').style.display = 'none'; pintar(); }; });
  document.getElementById('abono-todo')?.addEventListener('click', () => {
    modoOtro = false;
    document.getElementById('abono-otro-wrap').style.display = 'none';
    checks().forEach(c => { c.checked = true; });
    pintar();
  });
  document.getElementById('abono-otro').onclick = () => {
    modoOtro = true;
    checks().forEach(c => { c.checked = false; });
    document.getElementById('abono-otro-wrap').style.display = '';
    document.getElementById('abono-otro-monto').focus();
    pintar();
  };
  agregarFilaMetodo(true); // primero la fila del método: la ayuda de montos ya recalcula al montarse
  conAyudaMonto(document.getElementById('abono-otro-monto'), 'COP', document.getElementById('abono-otro-ayuda'), pintar);
  document.getElementById('abono-mas-metodo').onclick = () => agregarFilaMetodo(false);
  lucide.createIcons();
}
window.showAbonoModal = showAbonoModal;

// Ver el recibo de un abono (lo mismo que le llegó al cliente por WhatsApp) y reenviarlo
window.verReciboAbono = async function(abonoId) {
  try {
    const res = await fetch(`/api/abonos/${abonoId}/recibo`);
    const r = await res.json();
    if (!res.ok) throw new Error(r.error || 'No se pudo cargar el recibo.');
    const tel = String(r.telefono || '').replace(/\D/g, '');
    openGenericModal('Recibo del abono', `
      <pre class="recibo-texto">${escHtml(r.texto)}</pre>
      <p class="text-muted" style="font-size:0.8rem; margin-top:8px;">${tel.length >= 10 ? `Se envía por WhatsApp al ${escHtml(r.telefono)}.` : 'El cliente no tiene teléfono: agrégalo con Editar para poder enviarle el recibo.'}</p>`,
      async () => {
        if (tel.length < 10) { showToast('El cliente no tiene teléfono.', 'warning'); return; }
        DOM.btnSubmitGeneric.disabled = true;
        try {
          const env = await fetch(`/api/abonos/${abonoId}/recibo`, { method: 'POST' }).then(x => x.json());
          const txt = { enviando: 'Recibo enviado por WhatsApp.', sin_telefono: 'El cliente no tiene teléfono.', sin_whatsapp: 'WhatsApp no está conectado: no se pudo enviar.' }[env.estado] || (env.error || 'No se pudo enviar.');
          showToast(txt, env.estado === 'enviando' ? 'success' : 'warning');
          if (env.estado === 'enviando') closeGenericModal();
        } finally { DOM.btnSubmitGeneric.disabled = false; }
      });
    DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="send"></i> Reenviar por WhatsApp';
    lucide.createIcons();
  } catch (e) {
    showToast(e.message, 'danger');
  }
};

// ============================================
// 13. FUNCIONES AUXILIARES
// ============================================

async function loadProductsFromAPI() {
  try {
    const [data, insumosRes] = await Promise.all([
      fetch('/api/productos').then(r => r.json()),
      fetch('/api/insumos').then(r => r.ok ? r.json() : [])
    ]);
    
    if (insumosRes && insumosRes.length > 0) {
      STATE.insumos = insumosRes;
      STATE._allInsumos = insumosRes;
    }
    
    if (data.productos) {
      STATE.products = data.productos.map(p => ({
        id: p.id,
        nombre: p.nombre,
        precio_venta: parseFloat(p.precio_venta),
        costo_produccion: parseFloat(p.costo_produccion),
        categoria: p.categoria || 'General',
        stock: p.stock_disponible || 0,
        stock_disponible: p.stock_disponible || 0,
        es_batido: p.es_batido ? 1 : 0,
        es_combinado: p.es_combinado ? true : false,
        usa_leche: !!p.usa_leche,
        recargo_combinado: Number(p.recargo_combinado) || 0,
        recargo_doble: Number(p.recargo_doble) || 0,
        receta_base_id: p.receta_base_id || null
      }));

      // Categorías editables (nombre, ícono y orden vienen de la base)
      aplicarCategorias(data);
      cargarLeches();

      renderCategories();
      renderProducts();
    }
  } catch (err) {
    console.error('Error al cargar productos desde API:', err);
  }
}


window.showRegistrarDeudaModal = function(clientId, clientName, saldoActual, limiteCredito) {
  const disponible = Math.max(0, limiteCredito - saldoActual);
  openGenericModal(`Registrar Deuda — ${clientName}`, `
    <div class="alert-item alert-warning" style="margin-bottom:8px;">
      <i data-lucide="info"></i>
      <span>Saldo deudor actual: <strong>$${saldoActual.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} COP</strong> | Límite: <strong>$${limiteCredito.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</strong> | Disponible: <strong>$${disponible.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</strong></span>
    </div>
    <div class="form-group"><label>Monto de la Deuda (COP)</label><input type="number" step="any" id="inp-deuda-monto" placeholder="0" min="0.01" step="0.01"></div>
    <div class="form-group"><label>Notas / Concepto</label><input type="text" id="inp-deuda-notas" placeholder="Ej: Consumo pendiente, préstamo, etc."></div>
  `, async () => {
    const monto = parseFloat(document.getElementById('inp-deuda-monto').value);
    const notas = document.getElementById('inp-deuda-notas').value;
    if (!monto || monto <= 0) { showToast('Ingresa un monto válido', 'danger'); return; }
    try {
      const res = await fetch(`/api/clientes/${clientId}/deuda`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monto, notas })
      });
      const data = await res.json();
      if (res.status === 201) {
        showToast(data.mensaje + ` Nuevo saldo: $${data.nuevo_saldo.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}`, 'success');
        closeGenericModal();
        loadClientesData();
        if (STATE.selectedClientId === clientId) loadClientDetail(clientId);
      } else {
        showToast(data.error, 'danger');
      }
    } catch (err) {
      showToast('Error de conexión', 'danger');
    }
  });
};

// ============================================
// CATEGORÍAS EDITABLES (Cafés, Sodas, Matcha…)
// STATE.categoriasTodas: todas (para los formularios); STATE.categories: las del POS (solo las
// que tienen productos), con "Todos" primero.
// ============================================
const ICONOS_CATEGORIA = ['cup-soda', 'coffee', 'milk', 'glass-water', 'citrus', 'leaf', 'beer', 'wine',
  'ice-cream-cone', 'cake-slice', 'cookie', 'croissant', 'sandwich', 'salad', 'soup', 'pizza',
  'apple', 'banana', 'cherry', 'grape', 'egg', 'candy', 'refrigerator', 'snowflake', 'flame',
  'dumbbell', 'plus-circle', 'tag'];

function aplicarCategorias(data) {
  const usadas = new Set((STATE.products || []).map(p => p.categoria));
  const info = Array.isArray(data && data.categorias_info) && data.categorias_info.length ? data.categorias_info : null;
  const todas = info
    ? info.map(c => ({ id: c.nombre, nombre: c.nombre, icon: c.icono || 'tag', dbId: c.id }))
    : [...usadas].map(c => ({ id: c, nombre: c, icon: getCategoryIcon(c) }));
  // Productos con una categoría que no está en la lista (no debería pasar, pero que no se pierdan)
  usadas.forEach(c => { if (c && !todas.some(t => t.id === c)) todas.push({ id: c, nombre: c, icon: getCategoryIcon(c) }); });
  STATE.categoriasTodas = todas;
  STATE.categories = [{ id: 'todos', nombre: 'Todos', icon: 'layout-grid' }, ...todas.filter(c => usadas.has(c.id))];
  if (STATE.currentCategory !== 'todos' && !STATE.categories.some(c => c.id === STATE.currentCategory)) STATE.currentCategory = 'todos';
}
function opcionesCategoria(seleccionada) {
  const lista = (STATE.categoriasTodas && STATE.categoriasTodas.length) ? STATE.categoriasTodas : STATE.categories.filter(c => c.id !== 'todos');
  return lista.map(c => `<option value="${escHtml(c.id)}" ${c.id === seleccionada ? 'selected' : ''}>${escHtml(c.nombre)}</option>`).join('');
}

let categoriasAdmin = [];
let iconoCategoriaSel = 'tag';

window.gestionarCategorias = async function(editarId = null) {
  try {
    const res = await fetch('/api/categorias-productos');
    if (!res.ok) throw new Error((await res.json()).error || 'No se pudieron cargar las categorías');
    categoriasAdmin = await res.json();
  } catch (e) { showToast(e.message, 'danger'); return; }
  const ed = editarId ? categoriasAdmin.find(c => c.id === editarId) : null;
  iconoCategoriaSel = ed ? (ed.icono || 'tag') : 'coffee';
  const filas = categoriasAdmin.map((c, i) => `
    <div class="cat-fila">
      <div class="cat-mover">
        <button type="button" title="Subir" ${i === 0 ? 'disabled' : ''} onclick="moverCategoria(${c.id}, -1)">▲</button>
        <button type="button" title="Bajar" ${i === categoriasAdmin.length - 1 ? 'disabled' : ''} onclick="moverCategoria(${c.id}, 1)">▼</button>
      </div>
      <div class="cat-ico"><i data-lucide="${escHtml(c.icono || 'tag')}"></i></div>
      <div class="cat-info"><strong>${escHtml(c.nombre)}</strong>
        <small>${c.num_productos} producto${c.num_productos === 1 ? '' : 's'}${c.protegida ? ' · la usa el conteo de nevera' : ''}${c.num_productos === 0 ? ' · no sale en el POS hasta que tenga productos' : ''}</small></div>
      <button class="table-btn btn-edit" type="button" onclick="gestionarCategorias(${c.id})">Editar</button>
      ${c.protegida ? '' : `<button class="table-btn" type="button" onclick="borrarCategoriaProd(${c.id})" style="background:var(--danger); color:#fff; border:none;">Borrar</button>`}
    </div>`).join('') || '<div class="text-muted" style="padding:14px; text-align:center;">Aún no hay categorías.</div>';
  const iconos = ICONOS_CATEGORIA.map(ic => `<button type="button" data-icono="${ic}" class="${ic === iconoCategoriaSel ? 'sel' : ''}" title="${ic}" onclick="elegirIconoCategoria('${ic}')"><i data-lucide="${ic}"></i></button>`).join('');
  openGenericModal('Categorías de Productos', `
    <p class="text-muted" style="margin:0 0 10px; font-size:0.85rem;">Así se agrupan los productos en el Punto de Venta. Usa ▲▼ para ordenar los botones.</p>
    <div class="cat-lista">${filas}</div>
    <h4 style="margin:0 0 10px;">${ed ? `Editar: ${escHtml(ed.nombre)}` : '➕ Nueva categoría'}</h4>
    <div class="form-group"><label>Nombre</label><input type="text" id="cat-nombre" maxlength="40" value="${ed ? escHtml(ed.nombre) : ''}" placeholder="Ej: Cafés, Sodas, Matcha" ${ed && ed.protegida ? 'disabled' : ''}></div>
    <div class="form-group"><label>Ícono</label><div class="cat-iconos" id="cat-iconos">${iconos}</div></div>
    ${ed ? `<small class="text-muted">Si cambias el nombre, sus ${ed.num_productos} producto${ed.num_productos === 1 ? '' : 's'} pasan al nombre nuevo.</small>
      <div><button class="action-btn secondary" type="button" onclick="gestionarCategorias()" style="margin-top:8px;">Cancelar edición</button></div>` : ''}
  `, async () => {
    const nombre = (document.getElementById('cat-nombre').value || '').trim();
    if (!ed && !nombre) { showToast('Escribe el nombre de la categoría.', 'warning'); return; }
    try {
      const r = await fetch(ed ? `/api/categorias-productos/${ed.id}` : '/api/categorias-productos', {
        method: ed ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre: nombre || (ed && ed.nombre), icono: iconoCategoriaSel })
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'No se pudo guardar');
      showToast(d.mensaje || 'Categoría guardada.', 'success');
      await refrescarCatalogoCategorias();
      gestionarCategorias();
    } catch (e) { showToast(e.message, 'danger'); }
  });
  DOM.btnSubmitGeneric.innerHTML = `<i data-lucide="save"></i> ${ed ? 'Guardar cambios' : 'Agregar categoría'}`;
  lucide.createIcons();
};

window.elegirIconoCategoria = function(ic) {
  iconoCategoriaSel = ic;
  document.querySelectorAll('#cat-iconos button').forEach(b => b.classList.toggle('sel', b.dataset.icono === ic));
};

window.moverCategoria = async function(id, dir) {
  const ids = categoriasAdmin.map(c => c.id);
  const i = ids.indexOf(id), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  try {
    const r = await fetch('/api/categorias-productos-orden', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
    if (!r.ok) throw new Error((await r.json()).error || 'No se pudo ordenar');
    await refrescarCatalogoCategorias();
    gestionarCategorias();
  } catch (e) { showToast(e.message, 'danger'); }
};

window.borrarCategoriaProd = async function(id) {
  const c = categoriasAdmin.find(x => x.id === id);
  if (!c || !confirm(`¿Borrar la categoría "${c.nombre}"?`)) return;
  try {
    const r = await fetch(`/api/categorias-productos/${id}`, { method: 'DELETE' });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'No se pudo borrar');
    showToast(d.mensaje || 'Categoría borrada.', 'success');
    await refrescarCatalogoCategorias();
    gestionarCategorias();
  } catch (e) { showToast(e.message, 'danger'); }
};

// Vuelve a leer el catálogo para que el POS y las tablas muestren los cambios
async function refrescarCatalogoCategorias() {
  try { await loadProductsFromAPI(); } catch (e) { /* sin red: se verá al recargar */ }
  if (typeof loadInventarioData === 'function') { try { await loadInventarioData(); } catch (e) {} }
}

function getCategoryIcon(category) {
  const icons = {
    'Batidos': 'cup-soda',
    'Nevera': 'refrigerator',
    'Extras': 'plus-circle',
    'Meriendas': 'cookie',
    'General': 'tag'
  };
  const c = (STATE.categoriasTodas || []).find(x => x.id === category);
  return (c && c.icon) || icons[category] || 'tag';
}

async function checkApiHealth() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    if (data.status === 'ok') {
      STATE.apiOnline = true;
      DOM.apiStatusBadge.className = 'badge badge-online';
      DOM.apiStatusBadge.innerHTML = '<i data-lucide="wifi"></i><span class="status-text">Conectado</span>';
      
      DOM.sidebarApiStatus.className = 'sidebar-status online';
      DOM.sidebarApiStatus.innerHTML = '<i data-lucide="wifi"></i><span>Servidor Online</span>';

// Cargar productos del servidor al conectar (solo si ya hay sesión activa)
      if (!STATE._productsLoaded) {
        const auth = JSON.parse(sessionStorage.getItem('bf360_auth') || 'null');
        if (auth && auth.token) {
          STATE._productsLoaded = true;
          await loadProductsFromAPI();
        }
      }
      if (ventasPendientes().length) subirVentasPendientes();
    }
  } catch (err) {
    STATE.apiOnline = false;
    DOM.apiStatusBadge.className = 'badge badge-offline';
    DOM.apiStatusBadge.innerHTML = '<i data-lucide="wifi-off"></i><span class="status-text">Modo Local</span>';
    
    DOM.sidebarApiStatus.className = 'sidebar-status offline';
    DOM.sidebarApiStatus.innerHTML = '<i data-lucide="wifi-off"></i><span>Modo Local</span>';
  }
  pintarAvisoConexion();
  lucide.createIcons();
}

function updateTime() {
  const options = { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' };
  const timeStr = new Date().toLocaleDateString('es-ES', options);
  DOM.liveTime.textContent = timeStr;
  DOM.sidebarTime.textContent = timeStr;
}

function showOfflineMessage(tbodyId, cols) {
  document.getElementById(tbodyId).innerHTML = `<tr><td colspan="${cols}" class="loading-cell">⚠️ Servidor desconectado. Inicia el servidor con <code>node server.js</code> para ver datos.</td></tr>`;
}

// Toast notification sencilla
function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.style.cssText = `
    position: fixed; bottom: 20px; right: 20px; z-index: 9999;
    padding: 12px 20px; border-radius: 10px; font-size: 0.82rem; font-weight: 600;
    max-width: 360px; animation: slideIn 0.3s ease; font-family: var(--font-sans);
    box-shadow: 0 8px 24px rgba(16, 42, 52, 0.14);
  `;
  
  const colors = {
    success: 'background: #ecfdf3; border: 1px solid #86efac; color: #166534;',
    warning: 'background: #fff7ed; border: 1px solid #fdba74; color: #9a3412;',
    danger: 'background: #fef2f2; border: 1px solid #fca5a5; color: #991b1b;',
    info: 'background: #ecf7fa; border: 1px solid #9fd3de; color: #155e6f;'
  };
  
  toast.style.cssText += colors[type] || colors.info;
  toast.textContent = message;
  document.body.appendChild(toast);
  
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.3s';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

// ============================================
// 12. MÓDULO CAJA Y GASTOS
// ============================================

async function loadCajaData() {
  document.body.classList.toggle('vista-cajero', !esAdminTes());
  if (!STATE.apiOnline) {
    document.getElementById('arqueo-estado-container').innerHTML = '<div class="loading-cell">Modo Local. Conecta al servidor para usar la Caja.</div>';
    return;
  }
  try {
    const res = await fetch('/api/caja/estado');
    const data = await res.json();
    const container = document.getElementById('arqueo-estado-container');

    if (data.abierta) {
      currentSessionId = data.sesion.id;
      const turno = data.sesion.turno || 'Mañana';
      const cajero = data.sesion.nombre_cajero || data.sesion.usuario_nombre || 'Cajero';
      const emoji = turno === 'Tarde' ? '🌆' : '🌅';
      
      const fondoBase = parseFloat(data.sesion.fondo_inicial_cop) || 0;
      const arqueo = data.arqueo || { ingresos_moneda: {}, ingresos_detalle: {}, total_gastos_cop: 0 };
      
      const ventasDetalle = arqueo.ventas_detalle || arqueo.ingresos_detalle || {};
      const abonosDetalle = arqueo.abonos_detalle || {};
      const ventasMoneda = arqueo.ventas_moneda || arqueo.ingresos_moneda || {};
      const abonosMoneda = arqueo.abonos_moneda || {};

      const copTotal = (arqueo.ingresos_moneda.COP || 0);
      const copEfectivoVenta = (ventasDetalle.COP?.['Efectivo COP'] || 0) + (ventasDetalle.COP?.['Efectivo'] || 0);
      const copEfectivoAbono = (abonosDetalle.COP?.['Efectivo COP'] || 0) + (abonosDetalle.COP?.['Efectivo'] || 0);
      const copCredito = (ventasDetalle.COP?.['Crédito'] || 0) + (ventasDetalle.COP?.['Credito'] || 0);
      const copBancos = copTotal - copEfectivoVenta - copEfectivoAbono - copCredito;
      const gastosCop = arqueo.total_gastos_cop || 0;
      // Los gastos de tesorería NO restan del efectivo físico de la caja.
      const copCajaNeto = fondoBase + copEfectivoVenta + copEfectivoAbono; 

      const usdTotal = (arqueo.ingresos_moneda.USD || 0);
      const usdEfectivoVenta = (ventasDetalle.USD?.['Efectivo USD'] || 0) + (ventasDetalle.USD?.['Efectivo'] || 0);
      const usdEfectivoAbono = (abonosDetalle.USD?.['Efectivo USD'] || 0) + (abonosDetalle.USD?.['Efectivo'] || 0);
      const usdZelleVenta = (ventasDetalle.USD?.['Zelle'] || 0);
      const usdZelleAbono = (abonosDetalle.USD?.['Zelle'] || 0);
      const usdBinanceVenta = (ventasDetalle.USD?.['Binance'] || 0);
      const usdBinanceAbono = (abonosDetalle.USD?.['Binance'] || 0);
      
      const usdZelleTotal = (arqueo.ingresos_detalle.USD?.['Zelle'] || 0);
      const usdBinanceTotal = (arqueo.ingresos_detalle.USD?.['Binance'] || 0);
      
      const fondoBaseUsd = parseFloat(data.sesion.fondo_inicial_usd) || 0;
      const usdCajaNeto = fondoBaseUsd + usdEfectivoVenta + usdEfectivoAbono;

      const vesTotal = (arqueo.ingresos_moneda.VES || 0);
      const vesVenta = (ventasMoneda.VES || 0);
      const vesAbono = (abonosMoneda.VES || 0);

      container.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; background: rgba(21, 128, 61, 0.05); border: 1px solid var(--accent-green); padding:15px; border-radius:12px; margin-bottom:20px;">
          <div>
            <span style="font-size:14px; color:var(--text-dim)">Estado: <strong>Caja Abierta</strong></span><br>
            <span style="font-size:18px; font-weight:bold;">${emoji} Turno ${turno} — ${cajero}</span>
          </div>
          <button class="action-btn btn-danger" onclick="cerrarTurnoActual()">
            <i data-lucide="square"></i> Cerrar Caja
          </button>
        </div>

        <div class="caja-nota-cajero">🔒 Los montos del turno solo los ve el administrador. Al cerrar la caja, escribe lo que recibiste y el sistema lo compara.</div>
        <div class="caja-montos-turno" style="display:grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 15px; margin-bottom:20px;">
          
          <!-- Tarjeta COP -->
          <div class="kpi-card" style="background: linear-gradient(135deg, rgba(16, 42, 52, 0.02) 0%, rgba(0,255,200,0.05) 100%); border-top: 3px solid var(--success); display:block; padding: 20px; transition: transform 0.2s ease;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:15px;">
              <h3 style="margin:0; color:var(--success);">🇨🇴 COP (Pesos)</h3>
              <i data-lucide="coins" style="color:var(--success)"></i>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px;"><span>Base Inicial (Efvo):</span> <span style="color:var(--success)">+$${fondoBase.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>
            <div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px;"><span>Ventas Efectivo:</span> <span style="color:var(--success)">+${copEfectivoVenta.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>
            ${copEfectivoAbono > 0 ? `<div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px;"><span>Deudas Cobradas (Efvo):</span> <span style="color:var(--success)">+${copEfectivoAbono.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>` : ''}
            <div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px; color:var(--text-dim);"><span>Gastos (Tesorería):</span> <span>${gastosCop.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })} (no resta de caja)</span></div>
            <hr style="border-color:rgba(16, 42, 52, 0.1); margin: 10px 0;">
            <div style="display:flex; justify-content:space-between; font-weight:bold; font-size:18px; color:var(--text-bright);"><span>Físico a entregar (con fondo):</span> <span>$${copCajaNeto.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>
            <div style="display:flex; justify-content:space-between; font-size:12px; margin-top:10px; color:var(--text-dim);"><span>Bancos/Nequi (Digital):</span> <span>$${copBancos.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>
          </div>

          <!-- Tarjeta USD -->
          <div class="kpi-card" style="background: linear-gradient(135deg, rgba(16, 42, 52, 0.02) 0%, rgba(50,200,255,0.05) 100%); border-top: 3px solid #1d8299; display:block; padding: 20px; transition: transform 0.2s ease;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:15px;">
              <h3 style="margin:0; color:#1d8299;">🇺🇸 USD (Dólares)</h3>
              <i data-lucide="dollar-sign" style="color:#1d8299"></i>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px;"><span>Base Inicial (Efvo):</span> <span style="color:#1d8299">+$${fondoBaseUsd.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>
            <div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px;"><span>Ventas Efectivo:</span> <span style="color:#1d8299">+${usdEfectivoVenta.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>
            ${usdEfectivoAbono > 0 ? `<div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px;"><span>Deudas Cobradas (Efvo):</span> <span style="color:#1d8299">+${usdEfectivoAbono.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>` : ''}
            <div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px; color:var(--text-dim);"><span>(No restan gastos)</span></div>
            <hr style="border-color:rgba(16, 42, 52, 0.1); margin: 10px 0;">
            <div style="display:flex; justify-content:space-between; font-weight:bold; font-size:18px; color:var(--text-bright);"><span>Físico a entregar:</span> <span>${usdCajaNeto.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>
            <div style="display:flex; justify-content:space-between; font-size:12px; margin-top:10px; color:var(--text-dim);"><span>Zelle (Digital):</span> <span>${usdZelleTotal.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>
            <div style="display:flex; justify-content:space-between; font-size:12px; margin-top:5px; color:var(--text-dim);"><span>Binance (Digital):</span> <span>${usdBinanceTotal.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>
          </div>

          <!-- Tarjeta VES -->
          <div class="kpi-card" style="background: linear-gradient(135deg, rgba(16, 42, 52, 0.02) 0%, rgba(255,150,50,0.05) 100%); border-top: 3px solid #c2410c; display:block; padding: 20px; transition: transform 0.2s ease;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:15px;">
              <h3 style="margin:0; color:#c2410c;">🇻🇪 VES (Bolívares)</h3>
              <i data-lucide="smartphone" style="color:#c2410c"></i>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px;"><span>Ventas Pago Móvil:</span> <span style="color:#c2410c">+Bs.${vesVenta.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>
            ${vesAbono > 0 ? `<div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px;"><span>Deudas Cobradas:</span> <span style="color:#c2410c">+Bs.${vesAbono.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>` : ''}
            <div style="display:flex; justify-content:space-between; font-size:14px; margin-bottom:5px; color:var(--text-dim);"><span>(100% Digital)</span></div>
            <hr style="border-color:rgba(16, 42, 52, 0.1); margin: 10px 0;">
            <div style="display:flex; justify-content:space-between; font-weight:bold; font-size:18px; color:var(--text-bright);"><span>Total Pago Móvil:</span> <span>Bs.${vesTotal.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</span></div>
          </div>

        </div>
      `;
    } else {
      currentSessionId = null;
      container.innerHTML = `
        <div class="kpi-card" style="background: rgba(255, 68, 68, 0.05); border: 1px solid var(--danger); margin-bottom:15px;">
          <div class="kpi-icon"><i data-lucide="lock"></i></div>
          <div class="kpi-data">
            <span class="kpi-label">Estado</span>
            <span class="kpi-value text-danger">Caja Cerrada</span>
            <span class="kpi-sub">No hay un turno activo en este momento.</span>
          </div>
        </div>
        <button class="action-btn btn-success" style="width:100%; margin-top:10px;" onclick="showTurnoScreen()">
          <i data-lucide="play"></i> Abrir Nuevo Turno
        </button>
        <button class="action-btn btn-primary" style="width:100%; margin-top:10px;" onclick="loadCierreDia()">
          <i data-lucide="calendar-check"></i> Cierre Diario Consolidado
        </button>
      `;
    }
    
    lucide.createIcons();
    // Cargar también los gastos
    loadGastos();
  } catch (err) {
    console.error('Error cargando estado de caja', err);
  }
}

async function cerrarTurnoActual() {
  if (estaSinConexion()) {
    showToast('Sin conexión. Conecta al servidor para cerrar la caja.', 'warning');
    return;
  }
  if (ventasPendientes().length) {
    // El cierre debe incluir todas las ventas del turno: primero se suben las pendientes
    await subirVentasPendientes();
    if (ventasPendientes().length) {
      alert(`⚠️ Todavía hay ${ventasPendientes().length} venta(s) hechas sin internet sin subir.\n\nNo se puede cerrar la caja hasta que se suban, para que el cierre cuadre.`);
      return;
    }
  }

  // Facturas en espera sin cobrar: no entran en el cierre (no se han cobrado)
  await cargarFacturasEspera();
  if (facturasEspera.length && !confirm(`⚠️ Hay ${facturasEspera.length} factura(s) en espera sin cobrar: ${facturasEspera.map(f => f.nombre).join(', ')}.\n\n` +
    'No entran en este cierre porque no se han cobrado; quedan guardadas para el próximo turno.\n\n¿Cerrar la caja de todos modos?')) return;

  // 0. Conteo de la nevera: obligatorio en cada cierre, antes del arqueo
  const pasoNevera = await pasoConteoNevera();
  if (!pasoNevera.ok) return;

  // 1. Mostrar loading y cargar estado actual de la caja
  const overlay = document.getElementById('cierre-caja-overlay');
  const viewArqueo = document.getElementById('cierre-caja-view-arqueo');
  const viewSuccess = document.getElementById('cierre-caja-view-success');
  
  viewArqueo.style.display = 'block';
  viewSuccess.style.display = 'none';
  overlay.classList.add('open');
  lucide.createIcons();

  let totalEsperado = 0;
  let ventasCop = 0;
  let abonosCop = 0;
  let gastosCop = 0;
  let currentSessionData = null;

  try {
    const res = await fetch('/api/caja/estado');
    const data = await res.json();
    
    if (!data.abierta) {
      overlay.classList.remove('open');
      showToast('No hay caja abierta', 'warning');
      return;
    }
    
    currentSessionData = data;
    const arqueo = data.arqueo || { ventas_moneda: {}, ventas_detalle: {}, abonos_moneda: {}, total_gastos_cop: 0 };
    const fondoBaseCop = parseFloat(data.sesion.fondo_inicial_cop) || 0;
    const fondoBaseUsd = parseFloat(data.sesion.fondo_inicial_usd) || 0;
    gastosCop = parseFloat(arqueo.total_gastos_cop) || 0;
    
    // Calcular totales convirtiendo a COP usando tasas actuales
    const rateUsd = parseFloat(STATE.tasasRef.USD) || 1;
    const rateVes = parseFloat(STATE.tasasRef.VES) || 1;
    
    // El crédito (cuenta por cobrar) NO es dinero físico en caja: se excluye del
    // efectivo esperado, igual que hace el backend en POST /api/caja/cerrar.
    const ventasDetalleCierre = arqueo.ventas_detalle || {};
    const creditoVentaCop = parseFloat(ventasDetalleCierre.COP?.['Crédito']) || 0;
    
    ventasCop = 0;
    Object.entries(arqueo.ventas_moneda || {}).forEach(([moneda, monto]) => {
      if (moneda === 'COP') ventasCop += (monto - creditoVentaCop);
      else if (moneda === 'USD') ventasCop += monto * rateUsd;
      else if (moneda === 'VES') ventasCop += monto * rateVes;
    });

    abonosCop = 0;
    Object.entries(arqueo.abonos_moneda || {}).forEach(([moneda, monto]) => {
      if (moneda === 'COP') abonosCop += monto;
      else if (moneda === 'USD') abonosCop += monto * rateUsd;
      else if (moneda === 'VES') abonosCop += monto * rateVes;
    });

    // Total esperado = ventas + abonos (SIN fondo y SIN gastos de tesorería,
    // que se gestionan aparte y no afectan el arqueo de caja)
    totalEsperado = ventasCop + abonosCop;

    // Cierre a ciegas: no se muestran los montos esperados, solo el fondo de caja
    document.getElementById('cc-fondo-base').textContent = `$${numTicket(fondoBaseCop)} COP + US$${numTicket(fondoBaseUsd)}`;

  } catch (err) {
    console.error('Error al cargar estado para cierre', err);
    showToast('Error cargando estado de la caja', 'danger');
    overlay.classList.remove('open');
    return;
  }

  // 2. Fondo de caja (Sí / No) y formulario a ciegas (pagos digitales uno por uno, efectivo en total)
  const fondoCompletoChk = document.getElementById('cc-fondo-completo');
  const fondoCompletoTxt = document.getElementById('cc-fondo-completo-txt');
  const updateFondoCompleto = () => {
    if (fondoCompletoChk && fondoCompletoTxt) {
      fondoCompletoTxt.textContent = fondoCompletoChk.checked ? 'Sí' : 'No';
      fondoCompletoTxt.style.color = fondoCompletoChk.checked ? 'var(--success)' : 'var(--danger)';
    }
  };
  if (fondoCompletoChk) { fondoCompletoChk.onchange = updateFondoCompleto; updateFondoCompleto(); }
  montarArqueoCiego();

  // 3. Botones del Modal
  const btnClose = document.getElementById('btn-close-cierre');
  const btnCancel = document.getElementById('btn-cancel-cierre');
  const btnConfirm = document.getElementById('btn-confirm-cierre');
  
  const closeCierre = () => {
    overlay.classList.remove('open');
  };
  
  btnClose.onclick = closeCierre;
  btnCancel.onclick = closeCierre;

  btnConfirm.onclick = async () => {
    // Revisión a ciegas (una sola vez): si algo no cuadra se avisa QUÉ método, sin decir cuánto
    let revisar = [];
    if (!btnConfirm.dataset.revisado) {
      btnConfirm.disabled = true;
      revisar = await verificarArqueoCiego();
      btnConfirm.disabled = false;
      if (revisar === null) return;
      if (revisar.length) {
        btnConfirm.dataset.revisado = JSON.stringify(revisar);
        mostrarRevisionArqueo(revisar);
        btnConfirm.innerHTML = '<i data-lucide="check-square"></i> Cerrar de todos modos';
        lucide.createIcons();
        return;
      }
    } else {
      try { revisar = JSON.parse(btnConfirm.dataset.revisado); } catch (e) { revisar = []; }
    }
    ultimoDetalleArqueo = detalleArqueoCiego(revisar);
    btnConfirm.disabled = true;
    btnConfirm.innerHTML = '<i data-lucide="loader"></i> Procesando...';
    lucide.createIcons();
    
    try {
      const get = (id) => parseFloat(document.getElementById(id).value) || 0;
      const rateUsd = parseFloat(STATE.tasasRef.USD) || 1;
      const rateVes = parseFloat(STATE.tasasRef.VES) || 1;

      const vPagoMovil = get('cc-dec-pago-movil');
      const vZelle = get('cc-dec-zelle');
      const vBinance = get('cc-dec-binance');
      const vUsd = get('cc-dec-usd');
      const vPesos = get('cc-dec-pesos');
      const vBanco = get('cc-dec-bancolombia');

      const aPagoMovil = get('cc-dec-abono-pago-movil');
      const aZelle = get('cc-dec-abono-zelle');
      const aBinance = get('cc-dec-abono-binance');
      const aUsd = get('cc-dec-abono-usd');
      const aPesos = get('cc-dec-abono-pesos');
      const aBanco = get('cc-dec-abono-bancolombia');

      const decPagoMovil = vPagoMovil + aPagoMovil;
      const decZelle = vZelle + aZelle;
      const decBinance = vBinance + aBinance;
      const decUsd = vUsd + aUsd;
      const decPesos = vPesos + aPesos;
      const decBanco = vBanco + aBanco;

      const declaradoVentasCop = vPesos + vBanco + ((vZelle + vBinance + vUsd) * rateUsd) + (vPagoMovil * rateVes);
      const declaradoAbonosCop = aPesos + aBanco + ((aZelle + aBinance + aUsd) * rateUsd) + (aPagoMovil * rateVes);
      const monto_declarado_cop = declaradoVentasCop + declaradoAbonosCop;
      const fondoCompleto = document.getElementById('cc-fondo-completo')?.checked ? true : false;

      const res = await fetch('/api/caja/cerrar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          monto_declarado_cop,
          fondo_completo: fondoCompleto,
          declarado_pago_movil: decPagoMovil,
          declarado_zelle: decZelle,
          declarado_binance: decBinance,
          declarado_efectivo_pesos: decPesos,
          declarado_bancolombia: decBanco,
          declarado_efectivo_usd: decUsd,
          declarado_ventas_cop: declaradoVentasCop,
          declarado_abonos_cop: declaradoAbonosCop,
          detalle_declarado: ultimoDetalleArqueo,
          tasas: { USD: rateUsd, VES: rateVes }
        })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error);

      // Caja cerrada: limpiar la sesión activa para detener los avisos de cierre
      TURNO_STATE.sesionActiva = null;
      currentSessionId = null;
      
      // Mostrar Ticket de Éxito
      viewArqueo.style.display = 'none';
      viewSuccess.style.display = 'block';
      
      const fmtMoney = (v) => numTicket(v);
      const setMonto = (id, texto) => { const el = document.getElementById(id); if (el) el.textContent = texto; };
      const fmtTasa = (t) => numTicket(t);

      const tasas = d.resumen.tasas || { USD: rateUsd, VES: rateVes };
      const rateUsdTicket = parseFloat(tasas.USD) || 1;
      const rateVesTicket = parseFloat(tasas.VES) || 1;
      const vDet = d.resumen.ventas_detalle || {};
      const aDet = d.resumen.abonos_detalle || {};

      const pickDet = (detalle, moneda, claves) => {
        let total = 0;
        (claves || []).forEach(k => { total += parseFloat(detalle?.[moneda]?.[k] || 0); });
        return total;
      };
      const ventaMet = (moneda, claves) => pickDet(vDet, moneda, claves);
      const abonoMet = (moneda, claves) => pickDet(aDet, moneda, claves);

      // Métodos de pago por moneda (Ventas y Abonos)
      const metodos = [
        { key: 'pago-movil', moneda: 'VES', claves: ['Pago Móvil', 'Pago Movil'], rate: rateVesTicket, simbolo: 'Bs ' },
        { key: 'zelle', moneda: 'USD', claves: ['Zelle'], rate: rateUsdTicket, simbolo: '$' },
        { key: 'binance', moneda: 'USD', claves: ['Binance'], rate: rateUsdTicket, simbolo: '$' },
        { key: 'usd', moneda: 'USD', claves: ['Efectivo USD', 'Efectivo'], rate: rateUsdTicket, simbolo: '$' },
        { key: 'pesos', moneda: 'COP', claves: ['Efectivo COP', 'Efectivo'], rate: 1, simbolo: '$' },
        { key: 'bancolombia', moneda: 'COP', claves: ['Bancolombia'], rate: 1, simbolo: '$' }
      ];

      metodos.forEach(m => {
        const vMonto = ventaMet(m.moneda, m.claves);
        const aMonto = abonoMet(m.moneda, m.claves);
        setMonto(`v-m-${m.key}`, `${m.simbolo}${fmtMoney(vMonto)}`);
        setMonto(`v-t-${m.key}`, m.rate === 1 ? '1' : fmtTasa(m.rate));
        setMonto(`v-c-${m.key}`, `$${fmtMoney(vMonto * m.rate)}`);
        setMonto(`a-m-${m.key}`, `${m.simbolo}${fmtMoney(aMonto)}`);
        setMonto(`a-t-${m.key}`, m.rate === 1 ? '1' : fmtTasa(m.rate));
        setMonto(`a-c-${m.key}`, `$${fmtMoney(aMonto * m.rate)}`);
      });

      const ventasContado = d.resumen.total_ventas_contado_cop ?? 0;
      const abonosTotal = d.resumen.total_abonos_cop ?? 0;
      const credito = d.resumen.total_ventas_credito_cop ?? 0;
      const facturado = d.resumen.total_ventas_real_cop ?? (ventasContado + credito);

      setMonto('ticket-ventas-total', `$${fmtMoney(ventasContado)}`);
      setMonto('ticket-abonos-total', `$${fmtMoney(abonosTotal)}`);
      setMonto('ticket-credito', `$${fmtMoney(credito)}`);
      const creditoClientes = document.getElementById('ticket-credito-clientes');
      if (creditoClientes) creditoClientes.innerHTML = htmlCreditosTicket(d.resumen.creditos);
      setMonto('ticket-facturado', `$${fmtMoney(facturado)}`);

      // Rendimiento (solo costo de producción y utilidad neta)
      setMonto('ticket-costo', `-$${fmtMoney(d.resumen.costo_produccion || 0)}`);
      const utilidad = d.resumen.utilidad_neta || 0;
      setMonto('ticket-utilidad', `${utilidad < 0 ? '-' : ''}$${fmtMoney(Math.abs(utilidad))}`);
      const utilEl = document.getElementById('ticket-utilidad');
      if (utilEl) utilEl.style.color = utilidad >= 0 ? 'var(--success)' : 'var(--danger)';

      // Fondo de caja
      setMonto('ticket-fondo-base', `$${fmtMoney(d.resumen.fondo_inicial || 0)} COP + $${fmtMoney(d.resumen.fondo_inicial_usd || 0)} USD`);
      const fondoBadge = document.getElementById('ticket-fondo-completo');
      if (fondoBadge) {
        const completo = !!d.resumen.fondo_completo;
        fondoBadge.textContent = completo ? 'Completo' : 'Incompleto';
        fondoBadge.className = `ctd-badge ${completo ? 'ctd-badge-ok' : 'ctd-badge-no'}`;
      }

      // Declaración y diferencias (libre de gastos de tesorería)
      const declaradoVentas = declaradoVentasCop || 0;
      const declaradoAbonos = declaradoAbonosCop || 0;
      const diferenciaVentas = declaradoVentas - ventasContado;
      const diferenciaAbonos = declaradoAbonos - abonosTotal;
      const diferenciaTotal = d.resumen.diferencia ?? (diferenciaVentas + diferenciaAbonos);

      setMonto('ticket-declarado-ventas', `$${fmtMoney(declaradoVentas)}`);
      setMonto('ticket-declarado-abonos', `$${fmtMoney(declaradoAbonos)}`);

      const fmtDiff = (v) => {
        if (Math.abs(v) < 100) return '$0';
        return (v < 0 ? '-$' : '+$') + fmtMoney(Math.abs(v));
      };
      const colorDiff = (v) => (v < 0 && Math.abs(v) >= 100 ? 'var(--danger)' : 'var(--success)');
      const setDiff = (id, v) => {
        const el = document.getElementById(id);
        if (el) { el.textContent = fmtDiff(v); el.style.color = colorDiff(v); }
      };
      setDiff('ticket-diferencia-ventas', diferenciaVentas);
      setDiff('ticket-diferencia-abonos', diferenciaAbonos);
      setDiff('ticket-diferencia-total', diferenciaTotal);

      // Arqueo por método (declarado vs esperado)
      const arqueoTurno = document.getElementById('ticket-arqueo-metodos');
      if (arqueoTurno) { arqueoTurno.innerHTML = htmlArqueoMetodos(vDet, aDet, d.resumen); lucide.createIcons(); }
      const conteoTicket = document.getElementById('ticket-conteo-nevera');
      if (conteoTicket) { conteoTicket.innerHTML = htmlConteoNevera(d.resumen.conteo_nevera); lucide.createIcons(); }
      const detalleTicket = document.getElementById('ticket-detalle-declarado');
      if (detalleTicket) { detalleTicket.innerHTML = htmlDetalleDeclarado(ultimoDetalleArqueo); lucide.createIcons(); }
      


    } catch (e) {
      alert('Error: ' + e.message);
      btnConfirm.disabled = false;
      btnConfirm.innerHTML = '<i data-lucide="check-square"></i> Confirmar Cierre';
      lucide.createIcons();
    }
  };

  // Botones finales
  document.getElementById('btn-cierre-salir').onclick = () => {
    overlay.classList.remove('open');
    showTurnoScreen();
  };
  
  document.getElementById('btn-cierre-imprimir').onclick = () => {
    imprimirTicket(document.querySelector('#cierre-caja-view-success .cierre-ticket-dashboard'));
  };

  document.getElementById('btn-cierre-consolidado').onclick = () => {
    overlay.classList.remove('open');
    if (typeof loadCierreDia === 'function') {
      loadCierreDia();
    }
  };
}

window.loadCierreDia = async function(fechaReq) {
  if (!STATE.apiOnline) {
    showToast('Modo Local. Conecta al servidor para ver el cierre diario.', 'warning');
    return;
  }
  try {
    const fecha = fechaReq || localDateStr();
    const res = await fetch(`/api/caja/cierre-dia?fecha=${encodeURIComponent(fecha)}`);
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Error al cargar el cierre diario');

    const r = d.resumen || {};
    const fmt = (v) => numTicket(v);
    const setMonto = (id, texto) => { const el = document.getElementById(id); if (el) el.textContent = texto; };

    setMonto('dia-subtitle', `${d.fecha || fecha} · ${r.total_turnos || 0} turnos`);

    const credito = (r.total_ventas_credito_cop || 0);

    const vDet = r.ventas_detalle || {};
    const aDet = r.abonos_detalle || {};
    const pickDet = (detalle, moneda, claves) => {
      let monto = 0, cop = 0, tasa = null;
      (claves || []).forEach(k => {
        const d = detalle?.[moneda]?.[k];
        monto += parseFloat(d?.monto || 0);
        cop += parseFloat(d?.total_cop || 0);
        if (d && d.tasa) tasa = d.tasa; // tasa real guardada en los pagos
      });
      return { monto, cop, tasa };
    };
    const metodos = [
      { key: 'pago-movil', moneda: 'VES', claves: ['Pago Móvil', 'Pago Movil'], simbolo: 'Bs ' },
      { key: 'zelle', moneda: 'USD', claves: ['Zelle'], simbolo: '$' },
      { key: 'binance', moneda: 'USD', claves: ['Binance'], simbolo: '$' },
      { key: 'usd', moneda: 'USD', claves: ['Efectivo USD', 'Efectivo'], simbolo: '$' },
      { key: 'pesos', moneda: 'COP', claves: ['Efectivo COP', 'Efectivo'], simbolo: '$' },
      { key: 'bancolombia', moneda: 'COP', claves: ['Bancolombia'], simbolo: '$' }
    ];
    const fmtTasa = (t, moneda) => moneda === 'COP' ? '1' : (t > 0 ? numTicket(t) : '—');

    // Igual que en el ticket del turno: el total de cada tabla es la suma de sus filas.
    let ventasContado = 0;
    let abonosTotal = 0;
    metodos.forEach(m => {
      const v = pickDet(vDet, m.moneda, m.claves);
      const a = pickDet(aDet, m.moneda, m.claves);
      ventasContado += v.cop;
      abonosTotal += a.cop;
      const tasaV = v.tasa || (v.monto > 0 ? (v.cop / v.monto) : 0);
      const tasaA = a.tasa || (a.monto > 0 ? (a.cop / a.monto) : 0);
      setMonto(`dv-m-${m.key}`, `${m.simbolo}${fmt(v.monto)}`);
      setMonto(`dv-t-${m.key}`, fmtTasa(tasaV, m.moneda));
      setMonto(`dv-c-${m.key}`, `$${fmt(v.cop)}`);
      setMonto(`da-m-${m.key}`, `${m.simbolo}${fmt(a.monto)}`);
      setMonto(`da-t-${m.key}`, fmtTasa(tasaA, m.moneda));
      setMonto(`da-c-${m.key}`, `$${fmt(a.cop)}`);
    });

    setMonto('dia-ventas-total', `$${fmt(ventasContado)}`);
    setMonto('dia-abonos-total', `$${fmt(abonosTotal)}`);
    setMonto('dia-credito', `$${fmt(credito)}`);
    // Venta total facturada = suma del total real de ventas de los turnos (como en el ticket del turno)
    setMonto('dia-facturado', `$${fmt(r.total_ventas_cop || (ventasContado + credito))}`);

    setMonto('dia-costo', `-$${fmt(r.costo_produccion || 0)}`);
    const utilidad = r.utilidad_neta || 0;
    setMonto('dia-utilidad', `${utilidad < 0 ? '-' : ''}$${fmt(Math.abs(utilidad))}`);
    const utilEl = document.getElementById('dia-utilidad');
    if (utilEl) utilEl.style.color = utilidad >= 0 ? 'var(--success)' : 'var(--danger)';

    // Fondo de caja (suma de los fondos de todos los turnos del día)
    setMonto('dia-fondo-base', `$${fmt(r.fondo_inicial_cop || 0)} COP + $${fmt(r.fondo_inicial_usd || 0)} USD`);
    const fondoBadge = document.getElementById('dia-fondo-completo');
    if (fondoBadge) {
      const turnos = r.total_turnos || 0;
      const completos = r.turnos_fondo_completo || 0;
      const completo = turnos > 0 && completos === turnos;
      fondoBadge.textContent = turnos === 0 ? '—' : (completo ? 'Completo' : `Incompleto (${completos}/${turnos} turnos)`);
      fondoBadge.className = `ctd-badge ${completo ? 'ctd-badge-ok' : 'ctd-badge-no'}`;
    }

    // Declarado y diferencias separados por ventas y abonos (mismo arqueo que el ticket del turno).
    // Los turnos cerrados antes de guardar este desglose solo cuentan en los totales.
    const fmtDiff = (v) => (Math.abs(v) < 100 ? '$0' : (v < 0 ? '-$' : '+$') + fmt(Math.abs(v)));
    const setDiff = (id, v) => {
      const el = document.getElementById(id);
      if (el) {
        el.textContent = fmtDiff(v);
        el.style.color = (v < 0 && Math.abs(v) >= 100) ? 'var(--danger)' : 'var(--success)';
      }
    };
    const conDesglose = r.turnos_con_desglose || 0;
    if (conDesglose > 0) {
      setMonto('dia-declarado-ventas', `$${fmt(r.declarado_ventas_cop || 0)}`);
      setMonto('dia-declarado-abonos', `$${fmt(r.declarado_abonos_cop || 0)}`);
      setDiff('dia-diferencia-ventas', r.diferencia_ventas_cop || 0);
      setDiff('dia-diferencia-abonos', r.diferencia_abonos_cop || 0);
    } else {
      ['dia-declarado-ventas', 'dia-declarado-abonos', 'dia-diferencia-ventas', 'dia-diferencia-abonos'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.textContent = '—'; el.style.color = ''; }
      });
    }
    const nota = document.getElementById('dia-desglose-nota');
    if (nota) nota.style.display = (conDesglose < (r.total_turnos || 0)) ? 'flex' : 'none';

    setMonto('dia-declarado', `$${fmt(r.declarado_cop || 0)}`);

    // Arqueo por método del día (suma de lo declarado en todos los turnos)
    const arqueoDia = document.getElementById('dia-arqueo-metodos');
    if (arqueoDia) { arqueoDia.innerHTML = htmlArqueoMetodos(vDet, aDet, r); lucide.createIcons(); }

    const diff = r.diferencia_caja || 0;
    const diffEl = document.getElementById('dia-diferencia');
    const diffRow = document.getElementById('dia-diff-row');
    if (Math.abs(diff) < 100) {
      diffEl.textContent = '$0';
      diffRow.style.color = 'var(--success)';
    } else if (diff < 0) {
      diffEl.textContent = `-$${fmt(Math.abs(diff))}`;
      diffRow.style.color = 'var(--danger)';
    } else {
      diffEl.textContent = `+$${fmt(Math.abs(diff))}`;
      diffRow.style.color = 'var(--success)';
    }

    document.getElementById('cierre-dia-overlay').classList.add('open');

    document.getElementById('btn-dia-cerrar').onclick = () => {
      document.getElementById('cierre-dia-overlay').classList.remove('open');
      loadCajaData();
    };
    document.getElementById('btn-dia-imprimir').onclick = () => {
      imprimirTicket(document.querySelector('#cierre-dia-overlay .cierre-ticket-dashboard'));
    };

    lucide.createIcons();
  } catch (e) {
    console.error('Error cargando cierre diario:', e);
    showToast(e.message || 'Error al cargar el cierre diario', 'danger');
  }
};

// ============================================
// MÓDULO CIERRES (ADMIN)
// ============================================
let cierresCache = [];

async function loadCierresAdmin() {
  if (!STATE.apiOnline) {
    showToast('Modo Local. Conecta al servidor para ver el historial de cierres.', 'warning');
    return;
  }
  // Por defecto, los últimos 30 días (para que cargue rápido con meses de historial)
  const inpDesde = document.getElementById('cierres-desde');
  if (inpDesde && !inpDesde.value && !loadCierresAdmin._iniciado) {
    const d = new Date(localDateStr() + 'T12:00:00');
    d.setDate(d.getDate() - 30);
    inpDesde.value = d.toISOString().slice(0, 10);
  }
  loadCierresAdmin._iniciado = true;
  mostrarTurnoEnCurso();

  const desde = inpDesde?.value || '';
  const hasta = document.getElementById('cierres-hasta')?.value || '';
  let url = '/api/admin/cierres';
  const qs = [];
  if (desde) qs.push(`desde=${encodeURIComponent(desde)}`);
  if (hasta) qs.push(`hasta=${encodeURIComponent(hasta)}`);
  if (qs.length) url += '?' + qs.join('&');

  try {
    const res = await fetch(url);
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Error al cargar los cierres');

    cierresCache = d.cierres || [];
    const tbody = document.getElementById('tabla-cierres');
    if (cierresCache.length === 0) {
      tbody.innerHTML = '<tr><td colspan="11" class="loading-cell">No hay cierres registrados en el rango seleccionado.</td></tr>';
      return;
    }

    const fmt = (v) => numTicket(v, 0);

    tbody.innerHTML = cierresCache.map((c, idx) => {
      const diffColor = Math.abs(c.diferencia_caja) < 100 ? 'var(--success)' : 'var(--danger)';
      const utilColor = c.utilidad_neta >= 0 ? 'var(--success)' : 'var(--danger)';
      return `<tr>
        <td>${c.fecha}</td>
        <td>${c.total_turnos}</td>
        <td class="font-outfit">$${fmt(c.total_ventas_contado_cop ?? c.total_ventas_cop)}</td>
        <td class="font-outfit" style="color:var(--warning)">$${fmt(c.total_ventas_credito_cop)}</td>
        <td class="font-outfit" style="color:var(--danger)">-$${fmt(c.costo_produccion)}</td>
        <td class="font-outfit" style="color:var(--danger)">-$${fmt(c.total_gastos_cop)}</td>
        <td class="font-outfit" style="color:var(--warning)">-$${fmt(c.reposicion)}</td>
        <td class="font-outfit" style="color:${utilColor}">$${fmt(c.utilidad_neta)}</td>
        <td class="font-outfit">$${fmt(c.declarado_cop)}</td>
        <td class="font-outfit" style="color:${diffColor}">${c.diferencia_caja < 0 ? '-' : ''}$${fmt(Math.abs(c.diferencia_caja))}</td>
        <td style="text-align:right;">
          <div style="display:flex; gap:6px; justify-content:flex-end; flex-wrap:wrap;">
            ${(c.turnos || []).map(t => `
              <button class="action-btn" style="padding:5px 10px; font-size:12px;" onclick="verTicketTurno(${t.id}, '${c.fecha}')" title="Ticket del turno ${escHtml(t.turno)} de ${escHtml(t.cajero)} (${escHtml(t.hora_apertura || '—')} a ${escHtml(t.hora_cierre || '—')})">
                <i data-lucide="receipt"></i> ${escHtml(t.turno)} · ${escHtml(t.cajero)}${t.revisado ? ' <span title="Revisado">✓</span>' : ''}
              </button>`).join('')}
            <button class="action-btn" style="padding:5px 10px; font-size:12px; background: linear-gradient(135deg, #1d8299, #1d8299); color:white; border:none;" onclick="verTicketCierre(${idx})" title="Ticket consolidado del día">
              <i data-lucide="calendar-check"></i> Día
            </button>
          </div>
        </td>
      </tr>`;
    }).join('');
    lucide.createIcons();
  } catch (e) {
    console.error('Error cargando cierres:', e);
    showToast(e.message || 'Error al cargar el historial de cierres', 'danger');
  }
}

// Aviso del turno que está abierto ahora (el historial solo lista turnos cerrados)
async function mostrarTurnoEnCurso() {
  const cont = document.getElementById('cierres-turno-en-curso');
  if (!cont) return;
  try {
    const est = await fetch('/api/caja/estado').then(r => r.json());
    if (!est || !est.abierta || !est.sesion) { cont.style.display = 'none'; return; }
    const s = est.sesion;
    // PostgreSQL envía la fecha en ISO con zona; SQLite, "AAAA-MM-DD HH:MM:SS" en UTC sin zona.
    let raw = String(s.fecha_apertura || '');
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw)) raw = raw.replace(' ', 'T') + 'Z';
    const fecha = new Date(raw);
    const desde = isNaN(fecha) ? '' : fecha.toLocaleTimeString('es-VE', { timeZone: 'America/Caracas', hour: '2-digit', minute: '2-digit', hour12: false });
    cont.innerHTML = `🟢 <strong>Turno en curso:</strong> ${escHtml(s.turno || '')} · ${escHtml(s.nombre_cajero || s.usuario_nombre || 'Cajero')}${desde ? ` · desde las ${escHtml(desde)}` : ''}. Aparecerá aquí con su ticket cuando se cierre.`;
    cont.style.display = 'block';
  } catch (e) {
    cont.style.display = 'none';
  }
}

window.verTicketCierre = function(idx) {
  const c = cierresCache[idx];
  if (!c) return;
  loadCierreDia(c.fecha);
};

// Números de los tickets de cierre: punto de miles siempre (5.000, no 5000) y coma decimal.
// El formato "es" del navegador no agrupa los números de 4 cifras; "de-DE" sí, con el mismo estilo.
function numTicket(v, maxDecimales = 2) {
  return Number(v || 0).toLocaleString("de-DE", { minimumFractionDigits: 0, maximumFractionDigits: maxDecimales });
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// Métodos de pago del arqueo, con el campo donde se guarda lo que declaró el cajero.
const METODOS_ARQUEO = [
  { nombre: 'Pago Móvil (Bs)', moneda: 'VES', claves: ['Pago Móvil', 'Pago Movil'], simbolo: 'Bs ', declarado: 'declarado_pago_movil' },
  { nombre: 'Zelle (USD)', moneda: 'USD', claves: ['Zelle'], simbolo: '$', declarado: 'declarado_zelle' },
  { nombre: 'Binance (USD)', moneda: 'USD', claves: ['Binance'], simbolo: '$', declarado: 'declarado_binance' },
  { nombre: 'Efectivo (USD)', moneda: 'USD', claves: ['Efectivo USD', 'Efectivo'], simbolo: '$', declarado: 'declarado_efectivo_usd' },
  { nombre: 'Pesos Efectivo (COP)', moneda: 'COP', claves: ['Efectivo COP', 'Efectivo'], simbolo: '$', declarado: 'declarado_efectivo_pesos' },
  { nombre: 'Bancolombia (COP)', moneda: 'COP', claves: ['Bancolombia'], simbolo: '$', declarado: 'declarado_bancolombia' }
];

// Sección "Arqueo por Método": lo esperado (ventas de contado + abonos) contra lo que contó
// el cajero, en la moneda de cada método. Así se ve DÓNDE está una diferencia, no solo cuánto.
// Los detalles pueden venir como { MONEDA: { método: número } } o { MONEDA: { método: { monto } } }.
function htmlArqueoMetodos(ventasDet, abonosDet, declarados) {
  const monto = (det, m) => m.claves.reduce((s, k) => {
    const x = det?.[m.moneda]?.[k];
    return s + (typeof x === 'number' ? x : parseFloat(x?.monto || 0));
  }, 0);
  const fmt = (v) => numTicket(v);
  const filas = METODOS_ARQUEO.map(m => {
    const esperado = monto(ventasDet, m) + monto(abonosDet, m);
    const declarado = parseFloat(declarados?.[m.declarado] || 0);
    const dif = declarado - esperado;
    // Tolerancia: 100 pesos en COP; 0,01 en USD/Bs
    if (!esperado && !declarado) return '';
    // Tolerancia: $100 en pesos; unos bolívares por el redondeo de la tasa; 5 centavos en dólares
    const tolerancia = m.moneda === 'COP' ? 100 : m.moneda === 'VES' ? Math.max(2, esperado * 0.003) : 0.05;
    const color = Math.abs(dif) < tolerancia ? 'var(--success)' : (dif < 0 ? 'var(--danger)' : 'var(--warning)');
    const difTxt = Math.abs(dif) < tolerancia ? `${m.simbolo}0` : `${dif < 0 ? '-' : '+'}${m.simbolo}${fmt(Math.abs(dif))}`;
    return `<tr><td>${m.nombre}</td><td class="ctd-mono">${m.simbolo}${fmt(esperado)}</td><td class="ctd-mono">${m.simbolo}${fmt(declarado)}</td><td class="ctd-mono" style="color:${color}; font-weight:bold;">${difTxt}</td></tr>`;
  }).join('');
  return `
    <section class="ctd-card">
      <div class="ctd-card-head">
        <span class="ctd-card-icon ctd-icon-cyan"><i data-lucide="list-checks"></i></span>
        <span class="ctd-card-title">Arqueo por Método</span>
      </div>
      <table class="ctd-table"><thead><tr><th>Método</th><th>Esperado</th><th>Declarado</th><th>Diferencia</th></tr></thead>
        <tbody>${filas}</tbody></table>
      <div class="ctd-row" style="font-size:12px;"><span class="text-muted">Esperado = ventas de contado + abonos de cada método, en su moneda.</span></div>
    </section>`;
}

// Imprime solo el ticket indicado (ver @media print en index.css), no la página entera.
function imprimirTicket(el) {
  if (!el) { window.print(); return; }
  el.classList.add('ticket-imprimible');
  const quitar = () => { el.classList.remove('ticket-imprimible'); window.removeEventListener('afterprint', quitar); };
  window.addEventListener('afterprint', quitar);
  window.print();
}

// Ticket de un turno ya cerrado (historial de cierres), con el mismo diseño del ticket de cierre.
window.verTicketTurno = async function(turnoId, fecha) {
  try {
    const res = await fetch(`/api/admin/cierres/turno/${turnoId}`);
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo cargar el ticket del turno');

    const fmt = (v) => numTicket(v);
    const fmtTasa = (t) => t > 0 ? numTicket(t) : '—';
    const fmtDiff = (v) => (v === null || v === undefined) ? '—' : (Math.abs(v) < 100 ? '$0' : (v < 0 ? '-$' : '+$') + fmt(Math.abs(v)));
    const colorDiff = (v) => (v !== null && v !== undefined && v < 0 && Math.abs(v) >= 100) ? 'var(--danger)' : 'var(--success)';
    const metodos = [
      { nombre: 'Pago Móvil (Bs)', moneda: 'VES', claves: ['Pago Móvil', 'Pago Movil'], simbolo: 'Bs ' },
      { nombre: 'Zelle (USD)', moneda: 'USD', claves: ['Zelle'], simbolo: '$' },
      { nombre: 'Binance (USD)', moneda: 'USD', claves: ['Binance'], simbolo: '$' },
      { nombre: 'Efectivo (USD)', moneda: 'USD', claves: ['Efectivo USD', 'Efectivo'], simbolo: '$' },
      { nombre: 'Pesos Efectivo (COP)', moneda: 'COP', claves: ['Efectivo COP', 'Efectivo'], simbolo: '$' },
      { nombre: 'Bancolombia (COP)', moneda: 'COP', claves: ['Bancolombia'], simbolo: '$' }
    ];
    const tabla = (detalle) => metodos.map(m => {
      let monto = 0, cop = 0, tasaPago = null;
      m.claves.forEach(k => { const x = detalle?.[m.moneda]?.[k]; monto += parseFloat(x?.monto || 0); cop += parseFloat(x?.total_cop || 0); if (x && x.tasa) tasaPago = x.tasa; });
      if (!monto && m.claves.includes('Zelle')) return ''; // Zelle ya no se usa
      // Tasa real guardada en los pagos (no total ÷ monto, que con redondeos da cosas como 3144,6541)
      const tasa = m.moneda === 'COP' ? '1' : fmtTasa(tasaPago || (monto > 0 ? cop / monto : 0));
      return `<tr><td>${m.nombre}</td><td class="ctd-mono">${m.simbolo}${fmt(monto)}</td><td class="ctd-mono">${tasa}</td><td class="ctd-mono">$${fmt(cop)}</td></tr>`;
    }).join('');
    const t = d.turno;
    const utilidad = d.utilidad_neta || 0;
    const hayDesglose = d.declarado_ventas_cop !== null && d.declarado_ventas_cop !== undefined;

    document.getElementById('turno-ticket-contenido').innerHTML = `
      <div class="ctd-header">
        <div class="ctd-header-icon"><i data-lucide="receipt"></i></div>
        <div>
          <div class="ctd-title">TICKET DE CIERRE · TURNO ${escHtml(t.turno).toUpperCase()}</div>
          <div class="ctd-subtitle">${escHtml(fecha || '')} · ${escHtml(t.cajero)} · ${escHtml(t.hora_apertura || '—')} a ${escHtml(t.hora_cierre || '—')}</div>
          <div class="ctd-subtitle">${d.cantidad_ventas || 0} venta(s)${d.cantidad_anuladas ? ` · <span style="color:var(--danger)">${d.cantidad_anuladas} anulada(s)</span>` : ''}${d.tasas ? ` · Tasa al cierre: USD ${fmt(d.tasas.USD)} · Bs ${fmt(d.tasas.VES)}` : ''}</div>
        </div>
      </div>
      <section class="ctd-card">
        <div class="ctd-card-head">
          <span class="ctd-card-icon ctd-icon-green"><i data-lucide="shopping-cart"></i></span>
          <span class="ctd-card-title">Ventas del Turno (Contado)</span>
          <span class="ctd-card-total ctd-mono">$${fmt(d.total_ventas_contado_cop)}</span>
        </div>
        <table class="ctd-table"><thead><tr><th>Método</th><th>Monto</th><th>Tasa</th><th>Total</th></tr></thead>
          <tbody>${tabla(d.ventas_detalle)}</tbody></table>
        <div class="ctd-foot-row ctd-foot-danger"><span><i data-lucide="credit-card"></i> Cuentas por Cobrar (Crédito)</span><strong class="ctd-mono">$${fmt(d.total_ventas_credito_cop)}</strong></div>
        ${htmlCreditosTicket(d.creditos)}
        <div class="ctd-foot-row ctd-foot-total"><span><i data-lucide="receipt"></i> Venta Total Facturada</span><strong class="ctd-mono">$${fmt(d.total_ventas_real_cop)}</strong></div>
      </section>
      <section class="ctd-card">
        <div class="ctd-card-head"><span class="ctd-card-icon ctd-icon-gold"><i data-lucide="trending-up"></i></span><span class="ctd-card-title">Rendimiento</span></div>
        <div class="ctd-kpi">
          <div class="ctd-kpi-item ctd-kpi-cost"><span>Costo de Producción</span><strong class="ctd-mono">-$${fmt(d.costo_produccion)}</strong></div>
          <div class="ctd-kpi-item ctd-kpi-profit"><span>Utilidad Neta</span><strong class="ctd-mono" style="color:${utilidad >= 0 ? 'var(--success)' : 'var(--danger)'}">${utilidad < 0 ? '-' : ''}$${fmt(Math.abs(utilidad))}</strong></div>
        </div>
      </section>
      <section class="ctd-card">
        <div class="ctd-card-head">
          <span class="ctd-card-icon ctd-icon-cyan"><i data-lucide="hand-coins"></i></span>
          <span class="ctd-card-title">Cobranzas / Abonos</span>
          <span class="ctd-card-total ctd-mono">$${fmt(d.total_abonos_cop)}</span>
        </div>
        <table class="ctd-table"><thead><tr><th>Método</th><th>Monto</th><th>Tasa</th><th>Total</th></tr></thead>
          <tbody>${tabla(d.abonos_detalle)}</tbody></table>
      </section>
      ${htmlArqueoMetodos(d.ventas_detalle, d.abonos_detalle, d)}
      ${htmlConteoNevera(d.conteo_nevera)}
      ${htmlDetalleDeclarado(d.detalle_declarado)}
      <section class="ctd-card">
        <div class="ctd-card-head"><span class="ctd-card-icon ctd-icon-gold"><i data-lucide="wallet"></i></span><span class="ctd-card-title">Fondo de Caja y Arqueo Final</span></div>
        <div class="ctd-row"><span>Fondo de Caja Base</span><strong class="ctd-mono">$${fmt(t.fondo_inicial_cop)} COP + $${fmt(t.fondo_inicial_usd)} USD</strong></div>
        <div class="ctd-row"><span>Estado del Fondo</span><span class="ctd-badge ${t.fondo_completo ? 'ctd-badge-ok' : 'ctd-badge-no'}">${t.fondo_completo ? 'Completo' : 'Incompleto'}</span></div>
        <div class="ctd-divider"></div>
        <div class="ctd-declare-grid">
          <div class="ctd-declare-cell"><span class="ctd-declare-label">Declarado Ventas</span><strong class="ctd-mono">${hayDesglose ? '$' + fmt(d.declarado_ventas_cop) : '—'}</strong></div>
          <div class="ctd-declare-cell"><span class="ctd-declare-label">Diferencia Ventas</span><strong class="ctd-mono" style="color:${colorDiff(d.diferencia_ventas_cop)}">${fmtDiff(d.diferencia_ventas_cop)}</strong></div>
          <div class="ctd-declare-cell"><span class="ctd-declare-label">Declarado Abonos</span><strong class="ctd-mono">${hayDesglose ? '$' + fmt(d.declarado_abonos_cop) : '—'}</strong></div>
          <div class="ctd-declare-cell"><span class="ctd-declare-label">Diferencia Abonos</span><strong class="ctd-mono" style="color:${colorDiff(d.diferencia_abonos_cop)}">${fmtDiff(d.diferencia_abonos_cop)}</strong></div>
        </div>
        ${hayDesglose ? '' : '<div class="ctd-row" style="font-size:12px;"><span class="text-muted">Turno cerrado antes de guardar el desglose ventas/abonos: solo hay total.</span></div>'}        <div class="ctd-foot-row ctd-foot-total"><span><i data-lucide="wallet"></i> Declarado Total (COP)</span><strong class="ctd-mono">$${fmt(d.declarado_cop)}</strong></div>
        <div class="ctd-foot-row ctd-arqueo-final"><span><i data-lucide="scale"></i> Diferencia Total de Caja</span><strong class="ctd-mono" style="color:${colorDiff(d.diferencia_caja)}">${fmtDiff(d.diferencia_caja)}</strong></div>
      </section>`;

    const overlay = document.getElementById('cierre-turno-overlay');
    document.getElementById('btn-turno-cerrar').onclick = () => overlay.classList.remove('open');
    document.getElementById('btn-turno-revisar').onclick = () => { overlay.classList.remove('open'); abrirRevisionCierre(turnoId); };
    document.getElementById('btn-turno-imprimir').onclick = () => imprimirTicket(document.getElementById('turno-ticket-contenido'));
    document.getElementById('btn-turno-ver-dia').onclick = () => { overlay.classList.remove('open'); loadCierreDia(fecha); };
    overlay.classList.add('open');
    lucide.createIcons();
  } catch (e) {
    showToast(e.message || 'Error al cargar el ticket del turno', 'danger');
  }
};

function exportarCierresCSV() {
  if (cierresCache.length === 0) {
    showToast('No hay datos para exportar. Carga el historial primero.', 'warning');
    return;
  }
  const encabezado = ['Fecha', 'Turnos', 'Ventas Contado COP', 'Credito COP', 'Costo Produccion COP', 'Gastos COP', 'Compras de stock COP', 'Utilidad COP', 'Declarado COP', 'Diferencia COP'];
  const filas = cierresCache.map(c => [
    c.fecha,
    c.total_turnos,
    c.total_ventas_contado_cop ?? c.total_ventas_cop,
    c.total_ventas_credito_cop,
    c.costo_produccion,
    c.total_gastos_cop,
    c.reposicion,
    c.utilidad_neta,
    c.declarado_cop,
    c.diferencia_caja
  ]);
  const csv = [encabezado, ...filas]
    .map(fila => fila.map(v => `"${String(v).replace(/"/g, '""')}"`).join(','))
    .join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `cierres-diarios-${localDateStr()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

async function loadGastos() {
  if (!STATE.apiOnline) return;
  try {
    const res = await fetch('/api/gastos');
    const data = await res.json();
    const tbody = document.getElementById('tbody-gastos');
    if (!data.gastos || data.gastos.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="loading-cell">No hay gastos registrados hoy.</td></tr>';
      return;
    }
    tbody.innerHTML = data.gastos.map(g => `
      <tr>
        <td>${new Date(g.fecha).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        <td><span class="category-tag">${g.categoria}</span></td>
        <td>${g.descripcion}</td>
        <td>${g.moneda} ${parseFloat(g.monto).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
        <td>${parseFloat(g.tasa_cambio)}</td>
        <td class="font-outfit" style="color:var(--danger)">-$${parseFloat(g.monto_cop).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 })}</td>
      </tr>
    `).join('');
    window.filtrarTabla('search-gastos-input', 'tbody-gastos');
  } catch (err) {
    console.error('Error cargando gastos', err);
  }
}

function showAddGastoModal() {
  if (estaSinConexion()) { alert('Sin conexión. Los gastos necesitan internet; sin conexión solo se pueden hacer ventas.'); return; }
  openGenericModal('Registrar Gasto Operacional', `
    <div class="form-group">
      <label>Categoría</label>
      <select id="gasto-categoria">
        <option value="NOMINA">Nómina / Pago Empleados</option>
        <option value="GASTOS">Gasto General</option>
        <option value="REPOSICION">Reposición Extra</option>
      </select>
    </div>
    <div class="form-group">
      <label>Descripción</label>
      <input type="text" id="gasto-descripcion" placeholder="Ej. Pago Juan, Artículos Limpieza">
    </div>
    <div class="rates-grid" style="display:grid; grid-template-columns: 1fr 1fr 1fr; gap:10px;">
      <div class="form-group">
        <label>Moneda</label>
        <select id="gasto-moneda">
          <option value="COP">COP</option>
          <option value="USD">USD</option>
          <option value="VES">VES</option>
        </select>
      </div>
      <div class="form-group">
        <label>Monto</label>
        <input type="number" step="any" id="gasto-monto" value="0" min="0">
      </div>
      <div class="form-group">
        <label>Tasa Aplicada</label>
        <input type="number" step="any" id="gasto-tasa" value="1" min="0.1" step="0.1">
      </div>
    </div>
    <div class="form-group" style="margin-top:10px;">
      <label>Método de Pago (Cuenta Bancaria)</label>
      <select id="gasto-metodo">
        <option value="Efectivo COP">Efectivo COP</option>
        <option value="Dueño">Pagado por el dueño (no sale de ninguna cuenta)</option>
        <option value="Efectivo USD">Efectivo USD</option>
        <option value="Bancolombia">Bancolombia</option>
        <option value="Pago Móvil">Pago Móvil</option>
        <option value="Binance">Binance</option>
      </select>
    </div>
    <div class="form-group" style="margin-top:10px;">
      <label>¿De qué bolsillo sale?</label>
      <select id="gasto-bolsillo">
        <option value="">Automático (compras de inventario: Reposición · lo demás: Ganancia)</option>
        <option value="reposicion">Reposición</option>
        <option value="ganancia">Ganancia</option>
      </select>
    </div>
    <p style="font-size:0.8rem; color:var(--color-muted); margin-top:5px;">Si es COP, la tasa es 1.</p>
  `, async () => {
    const payload = {
      categoria: document.getElementById('gasto-categoria').value,
      descripcion: document.getElementById('gasto-descripcion').value,
      monto: parseFloat(document.getElementById('gasto-monto').value) || 0,
      moneda: document.getElementById('gasto-moneda').value,
      tasa_cambio: parseFloat(document.getElementById('gasto-tasa').value) || 1,
      metodo_pago: document.getElementById('gasto-metodo').value,
      bolsillo: document.getElementById('gasto-bolsillo').value || null
    };
    try {
      const res = await fetch('/api/gastos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if(res.ok) { showToast('Gasto registrado', 'success'); loadGastos(); closeGenericModal(); }
      else { const d = await res.json(); showToast(d.error || 'Error', 'danger'); }
    } catch(e) { console.error(e); }
  });
  
  // Logic to auto-fill Tasa when changing currency
  document.getElementById('gasto-moneda').addEventListener('change', (e) => {
    const t = document.getElementById('gasto-tasa');
    if (e.target.value === 'COP') t.value = 1;
    else if (e.target.value === 'USD') t.value = STATE.tasas.USD;
    else if (e.target.value === 'VES') t.value = STATE.tasas.VES;
  });
}

// CSS animation para toast
const style = document.createElement('style');
style.textContent = `@keyframes slideIn { from { transform: translateX(100px); opacity: 0; } to { transform: translateX(0); opacity: 1; } }`;
document.head.appendChild(style);

function showEditInsumoModal(id) {
  const ins = STATE.insumos.find(i => i.id === id);
  if (!ins) return;
  const esBaseLiquida = ins.es_base_liquida ? true : false;
  const esBatido = ins.es_para_batidos ? true : false;
  openGenericModal(`Editar Insumo: ${ins.nombre}`, `
    <div class="form-group">
      <label>Nombre del Insumo</label>
      <input type="text" id="edit-ins-nombre" value="${ins.nombre}">
    </div>
    <div class="form-group">
      <label>Unidad de Medida</label>
      <input type="text" id="edit-ins-unidad" value="${ins.unidad_medida}">
    </div>
    <div class="rates-grid" style="display:grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap:10px;">
      <div class="form-group">
        <label>Stock Actual</label>
        <input type="number" step="any" id="edit-ins-actual" value="${ins.stock_actual}" min="0" step="any">
      </div>
      <div class="form-group">
        <label>Stock Mínimo</label>
        <input type="number" step="any" id="edit-ins-min" value="${ins.stock_minimo}" min="0" step="any">
      </div>
      <div class="form-group">
        <label>Stock Fijo</label>
        <input type="number" step="any" id="edit-ins-fijo" value="${ins.stock_fijo}" min="0" step="any">
      </div>
      <div class="form-group">
        <label>Costo Unit.</label>
        <input type="number" step="any" id="edit-ins-costo" value="${ins.costo_unitario}" min="0" step="any">
      </div>
    </div>
      <div class="form-group" style="margin-bottom:10px;">
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" id="edit-ins-sin-inv" style="width:18px;height:18px;"${Number(ins.sin_inventario) ? ' checked' : ''}>
          <strong>💧 No se cuenta en inventario (agua, hielo)</strong>
        </label>
        <small style="color:var(--text-muted);">Sigue en la receta y en el costo, pero no se descuenta ni sale agotado.</small>
      </div>

    <div class="form-group" style="margin-top: 10px;">
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="edit-ins-batido" style="width:18px;height:18px;" ${esBatido ? 'checked' : ''} onchange="document.getElementById('base-liquida-section-edit').style.display = this.checked ? 'block' : 'none'"> 
        <strong>Disponible como opción para Batidos</strong>
      </label>
    </div>
    <div id="base-liquida-section-edit" style="display:${esBatido ? 'block' : 'none'}; margin-top:10px; padding:12px; background:rgba(100, 180, 196, 0.05); border:1px solid rgba(100, 180, 196, 0.2); border-radius:8px;">
      <div class="form-group" style="margin-bottom:10px;">
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" id="edit-ins-base-liquida" style="width:18px;height:18px;" ${esBaseLiquida ? 'checked' : ''} onchange="document.getElementById('cantidades-base-edit').style.display = (this.checked || document.getElementById('edit-ins-sabor-batido').checked) ? 'grid' : 'none'"> 
          <strong>🥛 Es Líquido/Base (Leche, Yogurt, Agua)</strong>
        </label>
      </div>
      <div class="form-group" style="margin-bottom:10px;">
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" id="edit-ins-sabor-batido" style="width:18px;height:18px;" ${ins.es_sabor_batido ? 'checked' : ''} onchange="document.getElementById('cantidades-base-edit').style.display = (this.checked || document.getElementById('edit-ins-base-liquida').checked) ? 'grid' : 'none'"> 
          <strong>🍓 Es Sabor/Fruta (Fresa, Cambur, etc.)</strong>
        </label>
      </div>

      <div id="cantidades-base-edit" style="display:${(esBaseLiquida || ins.es_sabor_batido) ? 'grid' : 'none'}; grid-template-columns: 1fr 1fr; gap:10px;">
        <div class="form-group">
          <label>Cantidad Sola</label>
          <input type="number" step="any" id="edit-ins-cant-sola" value="${parseFloat(ins.cantidad_sola) || 0}" min="0" step="any">
        </div>
        <div class="form-group">
          <label>Cantidad Combinada</label>
          <input type="number" step="any" id="edit-ins-cant-comb" value="${parseFloat(ins.cantidad_combinada) || 0}" min="0" step="any">
        </div>
      </div>
    </div>
    ${htmlPaqueteInsumo('edit-ins', ins)}
  `, async () => {
    const payload = {
      nombre: document.getElementById('edit-ins-nombre').value,
      unidad_medida: document.getElementById('edit-ins-unidad').value,
      stock_actual: parseFloat(document.getElementById('edit-ins-actual').value) || 0,
      stock_minimo: parseFloat(document.getElementById('edit-ins-min').value) || 0,
      stock_fijo: parseFloat(document.getElementById('edit-ins-fijo').value) || 0,
      costo_unitario: parseFloat(document.getElementById('edit-ins-costo').value) || 0,
      es_para_batidos: document.getElementById('edit-ins-batido').checked,
      es_base_liquida: document.getElementById('edit-ins-base-liquida').checked,
      es_sabor_batido: document.getElementById('edit-ins-sabor-batido').checked,
      sin_inventario: document.getElementById('edit-ins-sin-inv').checked,
      cantidad_sola: parseFloat(document.getElementById('edit-ins-cant-sola').value) || 0,
      cantidad_combinada: parseFloat(document.getElementById('edit-ins-cant-comb').value) || 0,
      ...leerPaqueteInsumo('edit-ins')
    };
    try {
      const res = await fetch(`/api/insumos/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if(res.ok) {
        showToast('Insumo actualizado exitosamente', 'success');
        closeGenericModal();
        await loadInventarioData();
        renderProducts();
      } else {
        showToast(data.error || 'Error al actualizar', 'danger');
      }
    } catch(e) { console.error(e); }
  });
}

// ============================================
// 11. MÓDULO CAJA Y GASTOS
// ============================================

let currentSessionId = null;

// Old duplicate code removed


// ============================================
// 12. SISTEMA DE TURNOS / ACCESO
// ============================================

const TURNO_STATE = {
  usuarios: [],
  sesionActiva: null
};

// ============================================
// AVISO DE CIERRE SEGÚN HORARIO DE TURNO
// Mañana: 7:00 AM – 2:00 PM | Tarde: 2:00 PM – 10:00 PM | Completo: 7:00 AM – 10:00 PM
// Avisa cuando pasan 15 minutos de la hora de cierre y la caja sigue abierta.
// ============================================
const HORARIOS_TURNO = {
  'Mañana':   { cierre: '2:00 PM',  aviso: '14:15', nombre: 'Turno de la mañana' },
  'Tarde':    { cierre: '10:00 PM', aviso: '22:15', nombre: 'Turno de la tarde' },
  'Completo': { cierre: '10:00 PM', aviso: '22:15', nombre: 'Día completo' }
};

let _avisoSesionId = null;
let _ultimoAvisoCierre = 0;

// Minutos transcurridos desde la medianoche en hora local Venezuela (UTC-4)
function minutosLocalVenezuela() {
  const now = new Date();
  const local = new Date(now.getTime() - 4 * 60 * 60 * 1000);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

// Verifica si la caja abierta ya pasó su hora de cierre y lanza un aviso
function verificarHorarioCierre() {
  const sesion = TURNO_STATE.sesionActiva;
  if (!sesion) {
    _avisoSesionId = null;
    return;
  }

  // Reiniciar el contador de avisos si cambió la sesión
  if (sesion.id !== _avisoSesionId) {
    _avisoSesionId = sesion.id;
    _ultimoAvisoCierre = 0;
  }

  const turno = sesion.turno || 'Mañana';
  const horario = HORARIOS_TURNO[turno];
  if (!horario) return;

  const [hh, mm] = horario.aviso.split(':').map(Number);
  const avisoMin = hh * 60 + mm;
  const ahoraMin = minutosLocalVenezuela();

  if (ahoraMin < avisoMin) return;

  // Reaviso cada 5 minutos para no saturar la pantalla
  const marca = Math.floor(ahoraMin / 5);
  if (marca === _ultimoAvisoCierre) return;
  _ultimoAvisoCierre = marca;

  showToast(`⏰ ${horario.nombre} ya terminó (cierre ${horario.cierre}). Debes cerrar la caja.`, 'warning');
}

/**
 * Cierra la sesión del dispositivo y vuelve a la pantalla de turno.
 */
async function cerrarSesion() {
  const pendientes = ventasPendientes().length;
  if (pendientes && !confirm(`⚠️ Hay ${pendientes} venta(s) hechas sin internet que todavía no se subieron.\n\n` +
      'Si cierras sesión no se perderán, pero solo se subirán cuando alguien vuelva a iniciar sesión en esta tablet con internet.\n\n¿Cerrar sesión de todos modos?')) return;
  // Revocar el token en el servidor (si existe)
  const auth = JSON.parse(sessionStorage.getItem('bf360_auth') || '{}');
  if (auth.token) {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-auth-token': auth.token }
      });
    } catch (e) {}
  }
  sessionStorage.removeItem('bf360_auth');
  TURNO_STATE.sesionActiva = null;

  const turnoScreen = document.getElementById('turno-screen');
  turnoScreen.classList.remove('hiding');
  turnoScreen.style.display = 'flex';

  const headerBadge = document.getElementById('header-turno-badge');
  if (headerBadge) headerBadge.style.display = 'none';
  const sidebarInfo = document.getElementById('sidebar-turno-info');
  if (sidebarInfo) sidebarInfo.style.display = 'none';

  await initTurnoSystem();
  showToast('Sesión cerrada correctamente', 'success');
}

/**
 * Punto de entrada: verifica si hay sesión activa.
 * Si la hay Y el dispositivo ya se autenticó (sessionStorage), entra directo.
 * Si la hay pero NO se autenticó, muestra Quick Login.
 * Si no hay sesión, muestra pantalla completa de turno.
 */
// Consulta si hay un turno abierto, con aviso de carga y reintentos: si el servidor tarda
// (p. ej. Render despertando) no se muestra un formulario equivocado ni una pantalla vacía.
async function obtenerEstadoCajaInicial() {
  const card = document.getElementById('turno-cargando-card');
  const texto = document.getElementById('turno-cargando-texto');
  const btn = document.getElementById('btn-turno-reintentar');
  if (card) card.style.display = '';
  if (btn) btn.style.display = 'none';
  if (texto) texto.textContent = 'Conectando con el servidor…';
  const inicio = Date.now();
  while (Date.now() - inicio < 90000) {
    try {
      const opciones = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(15000) } : {};
      const res = await fetch('/api/caja/estado', opciones);
      if (res.ok) {
        const data = await res.json();
        if (card) card.style.display = 'none';
        return data;
      }
    } catch (e) { /* sin respuesta todavía */ }
    if (texto) texto.textContent = 'El servidor está despertando, puede tardar hasta un minuto…';
    await new Promise(r => setTimeout(r, 3000));
  }
  if (texto) texto.textContent = 'No se pudo conectar con el servidor. Revisa tu internet y vuelve a intentar.';
  if (btn) {
    btn.style.display = 'inline-block';
    btn.onclick = () => initTurnoSystem();
  }
  return null;
}

// ¿El usuario guardado entró como administrador sin abrir caja, y su sesión sigue vigente?
async function restaurarAdminSinCaja() {
  try {
    const auth = JSON.parse(sessionStorage.getItem('bf360_auth') || 'null');
    if (!auth || auth.modo !== 'admin-sin-caja' || !auth.token) return null;
    const res = await fetch('/api/tasas'); // requiere sesión válida
    if (!res.ok) { sessionStorage.removeItem('bf360_auth'); return null; }
    return auth;
  } catch (e) { return null; }
}

async function initTurnoSystem() {
  const turnoScreen = document.getElementById('turno-screen');

  try {
    const data = await obtenerEstadoCajaInicial();
    if (!data) return; // se muestra el botón "Reintentar"

    if (data.abierta) {
      TURNO_STATE.sesionActiva = data.sesion;

      // Administrador que había entrado sin abrir caja: sigue adentro (ahora con el turno abierto)
      const adminSinCaja = await restaurarAdminSinCaja();
      if (adminSinCaja) {
        hideTurnoScreen({ ...data.sesion, permisos: adminSinCaja.permisos }, adminSinCaja.nombre);
        return;
      }

      // Verificar si este dispositivo ya se autenticó
      const savedAuth = sessionStorage.getItem('bf360_auth');
      if (savedAuth) {
        try {
          const authData = JSON.parse(savedAuth);
          // Verificar que el auth corresponda a la sesión activa
          if (authData.sesion_id === data.sesion.id) {
            const banner = document.getElementById('session-resume-banner');
            if (banner) banner.style.display = 'block';
            // Restaurar permisos del usuario guardado
            const sesionConPermisos = { ...data.sesion, permisos: authData.permisos };
            setTimeout(() => {
              hideTurnoScreen(sesionConPermisos, authData.nombre);
            }, 800);
            return;
          }
        } catch(e) {
          sessionStorage.removeItem('bf360_auth');
        }
      }
      
      // Dispositivo no autenticado → mostrar Quick Login
      showQuickLogin(data.sesion);
    } else {
      // Sin turno abierto. Si un administrador había entrado sin abrir caja, sigue adentro.
      const adminSinCaja = await restaurarAdminSinCaja();
      if (adminSinCaja) {
        entrarComoAdminSinCaja(adminSinCaja);
        return;
      }
      // Si no: mostrar pantalla completa de turno
      sessionStorage.removeItem('bf360_auth');
      mostrarFormularioTurno();
    }
  } catch (err) {
    console.warn('No se pudo verificar estado de caja:', err);
    mostrarFormularioTurno();
  }
}

// Deja la pantalla de entrada como nueva: botones activos (al entrar con éxito quedaban en
// "Verificando..." bloqueados y el siguiente cajero no podía entrar), sin contraseñas ni errores.
function prepararPantallaEntrada() {
  const botones = [
    ['btn-iniciar-turno', '<i data-lucide="play-circle"></i> Iniciar Turno'],
    ['btn-quick-login', '<i data-lucide="log-in"></i> Entrar']
  ];
  for (const [id, html] of botones) {
    const b = document.getElementById(id);
    if (b) { b.disabled = false; b.innerHTML = html; }
  }
  const sinCaja = document.getElementById('btn-entrar-sin-caja');
  if (sinCaja) sinCaja.disabled = false;
  for (const id of ['turno-password', 'ql-password']) {
    const p = document.getElementById(id);
    if (p) { p.value = ''; p.type = 'password'; p.classList.remove('input-error'); }
  }
  document.querySelectorAll('#turno-screen .pass-toggle-btn').forEach(b => { b.innerHTML = '<i data-lucide="eye"></i>'; });
  for (const id of ['turno-error', 'ql-error']) document.getElementById(id)?.classList.remove('visible');
  if (window.lucide) lucide.createIcons();
}

function mostrarFormularioTurno() {
  prepararPantallaEntrada();
  const qlCard = document.getElementById('quick-login-card');
  if (qlCard) qlCard.style.display = 'none';
  const brandP = document.querySelector('.turno-brand p');
  if (brandP) brandP.textContent = 'Selecciona tu turno para iniciar la jornada';
  const card = document.getElementById('turno-form-card');
  if (card) card.style.display = 'block';
  if (!mostrarFormularioTurno._listo) {
    mostrarFormularioTurno._listo = true; // los listeners se registran una sola vez
    setupTurnoForm();
    document.getElementById('btn-entrar-sin-caja')?.addEventListener('click', entrarSinCaja);
  }
}

// Administrador: entra a revisar el sistema sin abrir un turno de caja.
// No puede vender ni registrar abonos (ese dinero no quedaría en ningún cierre).
async function entrarSinCaja() {
  const errorEl = document.getElementById('turno-error');
  const btn = document.getElementById('btn-entrar-sin-caja');
  const usuario = (document.getElementById('turno-usuario-input')?.value || '').trim();
  const password = document.getElementById('turno-password')?.value || '';
  const mostrarError = (msg) => { if (errorEl) { errorEl.textContent = msg; errorEl.classList.add('visible'); } };
  if (errorEl) errorEl.classList.remove('visible');
  if (!usuario || !password) { mostrarError('Ingresa tu usuario y contraseña de administrador.'); return; }

  const textoOriginal = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Entrando…'; }
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario, password })
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo iniciar sesión');
    const permisos = d.usuario.permisos || [];
    if (!(permisos.includes('all') || permisos.includes('admin'))) {
      throw new Error('Solo un administrador puede entrar sin abrir caja. Para vender, inicia un turno.');
    }
    const auth = { usuario_id: d.usuario.id, nombre: d.usuario.nombre, permisos, token: d.token, sesion_id: null, modo: 'admin-sin-caja' };
    sessionStorage.setItem('bf360_auth', JSON.stringify(auth));
    if (d.debe_cambiar_password && !(await pedirCambioPassword())) return;
    entrarComoAdminSinCaja(auth);
    showToast(`Bienvenido/a ${d.usuario.nombre}. Estás sin turno de caja: puedes revisar todo, pero para vender hay que iniciar un turno.`, 'info');
  } catch (e) {
    mostrarError(e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = textoOriginal; lucide.createIcons(); }
  }
}

function entrarComoAdminSinCaja(auth) {
  TURNO_STATE.sesionActiva = null;
  hideTurnoScreen({ turno: 'Sin turno', nombre_cajero: auth.nombre, permisos: auth.permisos }, auth.nombre);
}

// Sin turno de caja abierto no se puede cobrar (el dinero no quedaría en ningún cierre)
function hayTurnoAbierto() {
  return !!TURNO_STATE.sesionActiva;
}
function avisarSinTurno() {
  showToast('No hay un turno de caja abierto. Para vender o cobrar, cierra sesión e inicia un turno.', 'warning');
}

/**
 * Muestra el Quick Login card (cuando ya hay caja abierta)
 */
function showQuickLogin(sesion) {
  prepararPantallaEntrada();
  // Ocultar el formulario de turno completo
  const turnoCard = document.querySelector('.turno-card:not(.quick-login-card)');
  if (turnoCard) turnoCard.style.display = 'none';
  
  // Cambiar el subtítulo del branding
  const brandP = document.querySelector('.turno-brand p');
  if (brandP) brandP.textContent = 'Identifícate para unirte al turno activo';
  
  // Mostrar Quick Login card
  const qlCard = document.getElementById('quick-login-card');
  if (qlCard) qlCard.style.display = 'block';
  

  
  // Setup listeners
  setupQuickLoginForm(sesion);
  lucide.createIcons();
}

/**
 * Configura los listeners del formulario Quick Login
 */
function setupQuickLoginForm(sesion) {
  // El turno al que se une puede cambiar entre un cierre de sesión y otro: se guarda aquí
  setupQuickLoginForm._sesion = sesion;
  // Los listeners se registran una sola vez (antes se sumaban en cada cierre de sesión
  // y un solo clic mandaba varios inicios de sesión)
  if (setupQuickLoginForm._listo) return;
  setupQuickLoginForm._listo = true;

  const btnQL = document.getElementById('btn-quick-login');
  const qlPass = document.getElementById('ql-password');

  btnQL?.addEventListener('click', () => handleQuickLogin(setupQuickLoginForm._sesion));
  qlPass?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !btnQL?.disabled) handleQuickLogin(setupQuickLoginForm._sesion);
  });

  // Enter en el campo de usuario pasa al de contraseña
  const qlUser = document.getElementById('ql-usuario-input');
  qlUser?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { qlPass?.focus(); }
  });
}

/**
 * Procesa el Quick Login: valida credenciales y une al turno activo
 */
async function handleQuickLogin(sesion) {
  const btnQL = document.getElementById('btn-quick-login');
  const errorEl = document.getElementById('ql-error');
  const qlPass = document.getElementById('ql-password');
  
  errorEl.classList.remove('visible');
  if (qlPass) qlPass.classList.remove('input-error');
  btnQL.disabled = true;
  btnQL.innerHTML = '<i data-lucide="loader"></i> Verificando...';
  lucide.createIcons();
  
  try {
    const qlUser = document.getElementById('ql-usuario-input');
    const nombreUsuario = (qlUser?.value || '').trim();
    const password = qlPass?.value || '';
    
    if (!nombreUsuario) {
      if (qlUser) {
        qlUser.classList.add('input-error');
        qlUser.focus();
      }
      throw new Error('Por favor ingresa tu usuario.');
    }
    if (!password) {
      if (qlPass) {
        qlPass.classList.add('input-error');
        const wrap = qlPass.closest('.pass-input-wrap') || qlPass.parentElement;
        wrap.classList.add('shake-anim');
        setTimeout(() => wrap.classList.remove('shake-anim'), 600);
        qlPass.focus();
      }
      throw new Error('Por favor ingresa tu contraseña.');
    }
    
    // Validar credenciales
    const resLogin = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario: nombreUsuario, password })
    });
    const dataLogin = await resLogin.json();
    
    if (!resLogin.ok) {
      if (qlPass) {
        qlPass.classList.add('input-error');
        qlPass.value = '';
        const wrap = qlPass.closest('.pass-input-wrap') || qlPass.parentElement;
        wrap.classList.add('shake-anim');
        setTimeout(() => wrap.classList.remove('shake-anim'), 600);
        qlPass.focus();
      }
      throw new Error(dataLogin.error || 'Contraseña incorrecta');
    }
    
    // Guardar autenticación del dispositivo
    const permisos = dataLogin.usuario.permisos || ['pos', 'caja'];
    sessionStorage.setItem('bf360_auth', JSON.stringify({
      usuario_id: dataLogin.usuario.id,
      nombre: dataLogin.usuario.nombre,
      permisos: permisos,
      token: dataLogin.token || null,
      sesion_id: sesion.id
    }));
    
    // Forzar cambio de contraseña en el primer login
    if (dataLogin.debe_cambiar_password) {
      const cambiada = await pedirCambioPassword();
      if (!cambiada) {
        btnQL.disabled = false;
        btnQL.innerHTML = '<i data-lucide="log-in"></i> Entrar';
        lucide.createIcons();
        return;
      }
    }

    // Unirse a la sesión activa con los permisos del usuario que hizo login
    const sesionConPermisos = { ...sesion, permisos: permisos };
    hideTurnoScreen(sesionConPermisos, dataLogin.usuario.nombre);
    showToast(`✅ Bienvenido/a ${dataLogin.usuario.nombre}!`, 'success');
    
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.add('visible');
    btnQL.disabled = false;
    btnQL.innerHTML = '<i data-lucide="log-in"></i> Entrar';
    lucide.createIcons();
  }
}



/**
 * Sincroniza el selector visual de turno cuando se elige un usuario
 */
function syncTurnoRadioFromUser(turno) {
  const radioManana = document.getElementById('radio-manana');
  const radioTarde = document.getElementById('radio-tarde');
  if (turno === 'Tarde') {
    radioTarde.checked = true;
    radioManana.checked = false;
  } else {
    radioManana.checked = true;
    radioTarde.checked = false;
  }
}

/**
 * Configura todos los listeners del formulario de turno (con contraseña)
 */
function setupTurnoForm() {
  const passInput = document.getElementById('turno-password');
  const btnIniciar = document.getElementById('btn-iniciar-turno');

  // Enter en el campo de usuario pasa al de contraseña
  const usuarioInput = document.getElementById('turno-usuario-input');
  usuarioInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { passInput?.focus(); }
  });

  // Botón iniciar turno
  btnIniciar?.addEventListener('click', iniciarTurno);

  // Enter en campo de contraseña también inicia turno
  passInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !btnIniciar?.disabled) iniciarTurno();
  });

  lucide.createIcons();
}

// Botones ojo (ver/ocultar contraseña): un solo listener para todos. Antes cada pantalla
// registraba el suyo sobre todos los botones y, con dos, el clic mostraba y ocultaba a la vez.
document.addEventListener('click', (e) => {
  const btn = e.target.closest && e.target.closest('.pass-toggle-btn');
  if (!btn) return;
  const input = document.getElementById(btn.dataset.target);
  if (!input) return;
  const isPassword = input.type === 'password';
  input.type = isPassword ? 'text' : 'password';
  btn.innerHTML = isPassword ? '<i data-lucide="eye-off"></i>' : '<i data-lucide="eye"></i>';
  lucide.createIcons();
  input.focus();
});

/**
 * Muestra el modal de cambio de contraseña obligatorio (primer login).
 * Retorna true si cambió la contraseña, false si el usuario canceló/salió.
 */
function pedirCambioPassword() {
  return new Promise((resolve) => {
    const overlay = document.getElementById('cambiar-password-overlay');
    const pass1 = document.getElementById('cp-password');
    const pass2 = document.getElementById('cp-password2');
    const errorEl = document.getElementById('cp-error');
    const btnGuardar = document.getElementById('cp-guardar');
    const btnSalir = document.getElementById('cp-salir');

    pass1.value = '';
    pass2.value = '';
    errorEl.classList.remove('visible');
    pass1.classList.remove('input-error');
    pass2.classList.remove('input-error');
    btnGuardar.disabled = false;
    btnGuardar.innerHTML = '<i data-lucide="check"></i> Guardar y continuar';
    overlay.classList.add('open');
    lucide.createIcons();

    const cerrar = () => overlay.classList.remove('open');

    btnSalir.onclick = () => {
      cerrar();
      sessionStorage.removeItem('bf360_auth');
      showTurnoScreen();
      resolve(false);
    };

    btnGuardar.onclick = async () => {
      const p1 = pass1.value;
      const p2 = pass2.value;
      errorEl.classList.remove('visible');
      pass1.classList.remove('input-error');
      pass2.classList.remove('input-error');

      if (p1.length < 6) {
        errorEl.textContent = 'La contraseña debe tener al menos 6 caracteres.';
        errorEl.classList.add('visible');
        pass1.classList.add('input-error');
        pass1.focus();
        return;
      }
      if (p1 !== p2) {
        errorEl.textContent = 'Las contraseñas no coinciden.';
        errorEl.classList.add('visible');
        pass2.classList.add('input-error');
        pass2.focus();
        return;
      }

      const auth = JSON.parse(sessionStorage.getItem('bf360_auth') || '{}');
      btnGuardar.disabled = true;
      btnGuardar.innerHTML = '<i data-lucide="loader"></i> Guardando...';
      lucide.createIcons();

      try {
        const res = await fetch('/api/auth/cambiar-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-auth-token': auth.token || '' },
          body: JSON.stringify({ password_nueva: p1 })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Error al cambiar la contraseña');
        cerrar();
        showToast('Contraseña actualizada correctamente', 'success');
        resolve(true);
      } catch (e) {
        errorEl.textContent = e.message;
        errorEl.classList.add('visible');
        btnGuardar.disabled = false;
        btnGuardar.innerHTML = '<i data-lucide="check"></i> Guardar y continuar';
        lucide.createIcons();
      }
    };

    pass1.addEventListener('keydown', (e) => { if (e.key === 'Enter') btnGuardar.click(); });
    pass2.addEventListener('keydown', (e) => { if (e.key === 'Enter') btnGuardar.click(); });
  });
}

/**
 * Procesa el inicio de turno con validación de contraseña
 */
async function iniciarTurno() {
  const btnIniciar = document.getElementById('btn-iniciar-turno');
  const errorEl = document.getElementById('turno-error');
  const fondoInput = document.getElementById('turno-fondo');
  const passInput = document.getElementById('turno-password');
  const usuarioInput = document.getElementById('turno-usuario-input');

  errorEl.classList.remove('visible');
  if (passInput) passInput.classList.remove('input-error');
  if (usuarioInput) usuarioInput.classList.remove('input-error');
  btnIniciar.disabled = true;
  btnIniciar.innerHTML = '<i data-lucide="loader"></i> Verificando...';
  lucide.createIcons();

  try {
    const nombreUsuario = usuarioInput?.value?.trim() || '';
    const password = passInput?.value || '';

    if (!nombreUsuario) {
      if (usuarioInput) {
        usuarioInput.classList.add('input-error');
        usuarioInput.focus();
      }
      throw new Error('Por favor ingresa tu usuario.');
    }
    if (!password) {
      // Hacer shake en el campo de contraseña
      if (passInput) {
        passInput.classList.add('input-error');
        const wrap = passInput.closest('.pass-input-wrap') || passInput.parentElement;
        wrap.classList.add('shake-anim');
        setTimeout(() => wrap.classList.remove('shake-anim'), 600);
        passInput.focus();
      }
      throw new Error('Por favor ingresa tu contraseña.');
    }

    // Llamar al endpoint de login (por nombre de usuario)
    const resLogin = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario: nombreUsuario, password })
    });
    const dataLogin = await resLogin.json();

    if (!resLogin.ok) {
      // Contraseña incorrecta → shake + error
      if (passInput) {
        passInput.classList.add('input-error');
        passInput.value = '';
        const wrap = passInput.closest('.pass-input-wrap') || passInput.parentElement;
        wrap.classList.add('shake-anim');
        setTimeout(() => wrap.classList.remove('shake-anim'), 600);
        passInput.focus();
      }
      throw new Error(dataLogin.error || 'Contraseña incorrecta');
    }

    // ── ABRIR SESIÓN DE CAJA ──────────────────────────
    const usuarioId = dataLogin.usuario.id;
    const nombreCajero = dataLogin.usuario.nombre;
    const turnoUsuario = dataLogin.usuario.turno || 'Mañana';
    syncTurnoRadioFromUser(turnoUsuario);

    // Guardar el token de autenticación ANTES de llamar a /api/caja/abrir
    // porque ese endpoint ahora está protegido.
    const permisosLogin = dataLogin.usuario.permisos || ['pos', 'caja'];
    sessionStorage.setItem('bf360_auth', JSON.stringify({
      usuario_id: usuarioId,
      nombre: nombreCajero,
      permisos: permisosLogin,
      token: dataLogin.token || null,
      sesion_id: null
    }));

    // Forzar cambio de contraseña en el primer login
    if (dataLogin.debe_cambiar_password) {
      const cambiada = await pedirCambioPassword();
      if (!cambiada) {
        btnIniciar.disabled = false;
        btnIniciar.innerHTML = '<i data-lucide="play-circle"></i> Iniciar Turno';
        lucide.createIcons();
        return;
      }
    }

    const fondo = leerMonto(fondoInput.value);
    if (fondo > 0 && fondo < 1000) {
      throw new Error(`El fondo en pesos parece incompleto ($${fondo}). ¿Quisiste decir $${(fondo * 1000).toLocaleString('de-DE')}? Corrígelo y vuelve a intentar.`);
    }
    const fondoUsdInput = document.getElementById('turno-fondo-usd');
    const fondoUsd = fondoUsdInput ? leerMonto(fondoUsdInput.value) : 0;
    
    const resCaja = await fetch('/api/caja/abrir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        usuario_id: usuarioId,
        fondo_inicial_cop: fondo,
        fondo_inicial_usd: fondoUsd,
        turno: turnoUsuario,
        nombre_cajero: nombreCajero
      })
    });
    const dataCaja = await resCaja.json();
    if (!resCaja.ok) throw new Error(dataCaja.error || 'Error al abrir caja');

    TURNO_STATE.sesionActiva = dataCaja.sesion;
    
    // Guardar la sesión activa en la autenticación del dispositivo
    const authGuardado = JSON.parse(sessionStorage.getItem('bf360_auth') || 'null');
    if (authGuardado) {
      authGuardado.sesion_id = dataCaja.sesion.id;
      sessionStorage.setItem('bf360_auth', JSON.stringify(authGuardado));
    }
    
    hideTurnoScreen(dataCaja.sesion, nombreCajero);
    showToast(`✅ Bienvenido/a ${nombreCajero}! Turno ${turnoUsuario} iniciado.`, 'success');

  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.add('visible');
    btnIniciar.disabled = false;
    btnIniciar.innerHTML = '<i data-lucide="play-circle"></i> Iniciar Turno';
    lucide.createIcons();
  }
}

/**
 * Oculta la pantalla de turno y entra a la app mostrando la info del turno activo
 */
function hideTurnoScreen(sesion, nombreOverride) {
  const turnoScreen = document.getElementById('turno-screen');
  const turno = sesion?.turno || 'Mañana';
  const cajero = nombreOverride || sesion?.nombre_cajero || sesion?.usuario_nombre || 'Cajero';

  // Actualizar badge del header
  const headerBadge = document.getElementById('header-turno-badge');
  if (headerBadge) {
    const emoji = turno === 'Tarde' ? '🌆' : (turno === 'Sin turno' ? '🛡️' : '🌅');
    const cls = turno === 'Tarde' ? 'badge-tarde' : 'badge-manana';
    headerBadge.innerHTML = `<span class="turno-badge ${cls}">${emoji} ${turno} — ${cajero}</span>`;
    headerBadge.style.display = 'inline-block';
  }

  // Actualizar info en sidebar
  const sidebarInfo = document.getElementById('sidebar-turno-info');
  const stName = document.getElementById('st-cajero-name');
  const stTurno = document.getElementById('st-turno-label');
  if (sidebarInfo) {
    stName.textContent = cajero;
    stTurno.textContent = `Turno ${turno}`;
    sidebarInfo.style.display = 'block';
  }

  // Ocultar menús según permisos
  let permisos = ['pos', 'caja'];
  if (sesion && sesion.permisos) {
    try {
      permisos = typeof sesion.permisos === 'string' ? JSON.parse(sesion.permisos) : sesion.permisos;
    } catch(e) {}
  }
  
  DOM.navItems.forEach(btn => {
    const view = btn.dataset.view;
    if (permisos.includes('all') || permisos.includes(view) || view === 'inventario-mes') {
      btn.style.display = 'flex';
    } else {
      btn.style.display = 'none';
    }
  });

  // Animar salida de la pantalla de turno
turnoScreen.classList.add('hiding');
  setTimeout(() => {
    turnoScreen.style.display = 'none';
  }, 400);
  // Cargar datos del POS inmediatamente después del login
  loadInitialData();
  // También cargar datos de caja por si se navega allí
  loadCajaData();
}

/**
 * Muestra la pantalla de turno (cuando se cierra el turno)
 */
async function showTurnoScreen() {
  const turnoScreen = document.getElementById('turno-screen');

  // Ocultar badge de turno
  const headerBadge = document.getElementById('header-turno-badge');
  if (headerBadge) headerBadge.style.display = 'none';

  const sidebarInfo = document.getElementById('sidebar-turno-info');
  if (sidebarInfo) sidebarInfo.style.display = 'none';

  // Limpiar estado y sessionStorage
  TURNO_STATE.sesionActiva = null;
  sessionStorage.removeItem('bf360_auth');
  document.getElementById('turno-fondo').value = '0';
  document.getElementById('turno-error').classList.remove('visible');
  document.getElementById('session-resume-banner').style.display = 'none';

  // Ocultar Quick Login y mostrar formulario completo
  const qlCard = document.getElementById('quick-login-card');
  if (qlCard) qlCard.style.display = 'none';
  const turnoCard = document.querySelector('.turno-card:not(.quick-login-card)');
  mostrarFormularioTurno(); // muestra el formulario y registra sus botones (una sola vez)
  const brandP = document.querySelector('.turno-brand p');
  if (brandP) brandP.textContent = 'Selecciona tu turno para iniciar la jornada';

  // Limpiar contraseña



  // Mostrar pantalla
  turnoScreen.classList.remove('hiding');
  turnoScreen.style.display = 'flex';
  lucide.createIcons();
}

// ============================================
// 14. GESTIÓN DE USUARIOS (ADMIN)
// ============================================

// Roles: "Administrador" = acceso a todo y su clave autoriza (anulaciones, inventario semanal,
// reaperturas). "Cajero" = solo los módulos marcados. Desactivar no borra: conserva el historial.
const MODULOS_USUARIO = [
  { id: 'pos', nombre: 'Punto de Venta', desc: 'Vender y cobrar' },
  { id: 'caja', nombre: 'Caja y Gastos', desc: 'Abrir y cerrar caja, registrar gastos' },
  { id: 'credito', nombre: 'Cuentas por Cobrar', desc: 'Ventas a crédito y abonos' },
  { id: 'inventario', nombre: 'Inventario', desc: 'Insumos, productos, recetas y compras' },
  { id: 'reportes', nombre: 'Reportes', desc: 'Cierres diario, semanal, mensual e historial' },
  { id: 'tesoreria', nombre: 'Tesorería', desc: 'Saldos de bancos y transferencias' },
  { id: 'flujos', nombre: 'Flujos', desc: 'Bolsillos de Reposición y Ganancia, y sus gastos' }
];
let usuariosCache = [];

// Cosas a revisar de cada usuario, con su arreglo de un clic
function problemasUsuario(u) {
  if (!u.activo) return [];
  const p = [];
  if (u.rol !== 'Administrador' && u.permisos.includes('all')) {
    p.push({ texto: 'Cajero con acceso total: ve costos y cierres y puede cambiar precios, pero su clave no sirve para autorizar nada.',
      acciones: u.es_yo
        ? [['Hacerme Administrador', `hacerAdministrador(${u.id})`]]
        : [['Hacer Administrador', `hacerAdministrador(${u.id})`], ['Dejar como cajero normal', `dejarComoCajero(${u.id})`]] });
  } else if (u.rol !== 'Administrador' && !u.permisos.length) {
    p.push({ texto: 'No tiene ningún permiso: puede entrar, pero no puede hacer nada.',
      acciones: u.es_yo || u.caja_abierta ? [] : [['Desactivar', `cambiarActivoUsuario(${u.id}, false)`]] });
  }
  return p;
}

async function loadUsuariosData() {
  const grid = document.getElementById('tabla-usuarios');
  try {
    const res = await fetch('/api/usuarios');
    if (!res.ok) throw new Error('Error al cargar usuarios');
    usuariosCache = await res.json();
  } catch (err) {
    console.error(err);
    showToast('Error cargando usuarios', 'error');
    return;
  }

  const orden = (u) => (u.activo ? 0 : 2) + (u.rol === 'Administrador' ? 0 : 1);
  const lista = [...usuariosCache].sort((a, b) => orden(a) - orden(b) || a.nombre.localeCompare(b.nombre));
  const admins = usuariosCache.filter(u => u.activo && u.rol === 'Administrador').length;
  const inactivos = usuariosCache.filter(u => !u.activo).length;
  const conProblemas = usuariosCache.filter(u => problemasUsuario(u).length).length;
  document.getElementById('usuarios-resumen').textContent =
    `${usuariosCache.length} usuarios · ${admins} administrador${admins === 1 ? '' : 'es'}${inactivos ? ` · ${inactivos} desactivado${inactivos === 1 ? '' : 's'}` : ''}`;
  const alerta = document.getElementById('usuarios-alertas');
  alerta.innerHTML = conProblemas
    ? `<div class="inv-aviso" style="border-color:var(--warning);">⚠️ <strong>${conProblemas} usuario${conProblemas === 1 ? '' : 's'} con algo por revisar</strong> (marcado${conProblemas === 1 ? '' : 's'} en amarillo). Cada uno trae su arreglo de un clic.</div>`
    : '';

  grid.innerHTML = lista.map(u => {
    const problemas = problemasUsuario(u);
    const chips = u.rol === 'Administrador'
      ? '<span class="usr-chip usr-chip-total">Acceso a todo</span>'
      : (MODULOS_USUARIO.filter(m => u.permisos.includes(m.id) || u.permisos.includes('all')).map(m => `<span class="usr-chip">${m.nombre}</span>`).join('') || '<span class="text-muted" style="font-size:0.8rem;">Sin permisos</span>');
    const actividad = u.turnos
      ? `${u.turnos} turno${u.turnos === 1 ? '' : 's'} · último ${escHtml(u.ultimo_turno.split('-').reverse().join('/'))}`
      : 'Nunca ha abierto un turno';
    return `
      <div class="usr-card ${!u.activo ? 'usr-inactivo' : ''} ${problemas.length ? 'usr-revisar' : ''}">
        <div class="usr-head">
          <div class="usr-avatar ${u.rol === 'Administrador' ? 'usr-avatar-admin' : ''}">${escHtml((u.nombre || '?').trim().charAt(0).toUpperCase())}</div>
          <div style="flex:1; min-width:0;">
            <div class="usr-nombre" title="${escHtml(u.nombre)}">${escHtml(u.nombre)}</div>
            <div class="usr-sub">${u.es_yo ? '<span class="usr-tu">Tú</span> ' : ''}Turno ${escHtml(u.turno || '—')} · ${u.activo ? '<span style="color:var(--success);">● Activo</span>' : '<span>○ Desactivado</span>'}${u.caja_abierta ? ' · <span style="color:var(--cyan-neon);">💵 Caja abierta</span>' : ''}</div>
          </div>
          <span class="usr-rol ${u.rol === 'Administrador' ? 'usr-rol-admin' : 'usr-rol-cajero'}">${escHtml(u.rol)}</span>
        </div>
        <div class="usr-permisos">${chips}</div>
        <div class="usr-actividad">🕒 ${actividad}${u.activo && u.debe_cambiar_password ? ' · 🔑 Debe cambiar su clave al entrar' : ''}</div>
        ${problemas.map(p => `
          <div class="usr-problema">
            <div>⚠️ ${escHtml(p.texto)}</div>
            ${p.acciones.length ? `<div class="usr-problema-acciones">${p.acciones.map(([t, fn]) => `<button class="action-btn btn-mini" onclick="${fn}">${t}</button>`).join('')}</div>` : ''}
          </div>`).join('')}
        <div class="usr-acciones">
          <button class="action-btn btn-mini" onclick="showEditarUsuarioModal(${u.id})"><i data-lucide="pencil"></i> Editar</button>
          ${u.es_yo ? '' : u.activo
            ? `<button class="action-btn btn-mini secondary" onclick="cambiarActivoUsuario(${u.id}, false)"><i data-lucide="user-x"></i> Desactivar</button>`
            : `<button class="action-btn btn-mini btn-primary" onclick="cambiarActivoUsuario(${u.id}, true)"><i data-lucide="user-check"></i> Activar</button>`}
        </div>
      </div>`;
  }).join('');
  lucide.createIcons();
}

async function guardarCambiosUsuario(id, cambios, mensajeOk) {
  const u = usuariosCache.find(x => x.id === id);
  if (!u) return;
  try {
    const res = await fetch('/api/usuarios/' + id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nombre: u.nombre, turno: u.turno, permisos: u.permisos, rol: u.rol, activo: u.activo, ...cambios })
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo guardar.');
    showToast(mensajeOk, 'success');
    loadUsuariosData();
  } catch (e) {
    showToast(e.message, 'danger');
  }
}

window.hacerAdministrador = function (id) {
  const u = usuariosCache.find(x => x.id === id);
  if (!u || !confirm(`¿Hacer Administrador a ${u.nombre}?\n\nTendrá acceso a todo y su clave servirá para autorizar anulaciones, el inventario semanal y reaperturas.`)) return;
  guardarCambiosUsuario(id, { rol: 'Administrador' }, `${u.nombre} ahora es Administrador.`);
};

window.dejarComoCajero = function (id) {
  const u = usuariosCache.find(x => x.id === id);
  if (!u || !confirm(`¿Dejar a ${u.nombre} como cajero normal?\n\nTendrá Punto de Venta, Caja y Gastos y Cuentas por Cobrar. Ya no verá costos, cierres ni tesorería.`)) return;
  guardarCambiosUsuario(id, { rol: 'Cajero', permisos: ['pos', 'caja', 'credito'] }, `${u.nombre} quedó como cajero.`);
};

window.cambiarActivoUsuario = function (id, activo) {
  const u = usuariosCache.find(x => x.id === id);
  if (!u) return;
  const msg = activo
    ? `¿Activar a ${u.nombre}? Podrá volver a entrar con su clave (si no la recuerda, ponle una nueva con "Editar").`
    : `¿Desactivar a ${u.nombre}?\n\nNo podrá entrar al sistema. No se borra nada: su historial de ventas y turnos se conserva y puedes activarlo cuando quieras.`;
  if (!confirm(msg)) return;
  guardarCambiosUsuario(id, { activo }, activo ? `${u.nombre} está activo.` : `${u.nombre} quedó desactivado.`);
};

window.showEditarUsuarioModal = function (id = null) {
  const u = id ? usuariosCache.find(x => x.id === id) : null;
  if (id && !u) return;
  const rol = u ? u.rol : 'Cajero';
  const permisos = u ? (u.permisos.includes('all') ? MODULOS_USUARIO.map(m => m.id) : u.permisos) : ['pos', 'caja'];
  const turno = u ? u.turno : 'Mañana';

  const formHtml = `
    <div class="form-group">
      <label>Nombre (con este nombre entra al sistema)</label>
      <input type="text" id="edit-usr-nombre" value="${escHtml(u ? u.nombre : '')}" maxlength="60" required>
    </div>
    <div class="form-group">
      <label>Turno</label>
      <select id="edit-usr-turno">
        <option value="Mañana" ${turno === 'Mañana' ? 'selected' : ''}>Mañana</option>
        <option value="Tarde" ${turno === 'Tarde' ? 'selected' : ''}>Tarde</option>
        <option value="Completo" ${turno === 'Completo' ? 'selected' : ''}>Día completo</option>
      </select>
    </div>
    <div class="form-group">
      <label>Rol</label>
      <div class="usr-roles">
        <label class="usr-rol-opcion"><input type="radio" name="edit-usr-rol" value="Cajero" ${rol !== 'Administrador' ? 'checked' : ''}>
          <span><strong>Cajero</strong><small>Solo los módulos que marques abajo. Su clave no autoriza nada.</small></span></label>
        <label class="usr-rol-opcion"><input type="radio" name="edit-usr-rol" value="Administrador" ${rol === 'Administrador' ? 'checked' : ''}>
          <span><strong>Administrador</strong><small>Acceso a todo. Su clave autoriza anulaciones, inventario semanal y reaperturas.</small></span></label>
      </div>
    </div>
    <div class="form-group" id="edit-usr-permisos-grupo">
      <label>¿Qué puede usar?</label>
      <div class="usr-modulos">
        ${MODULOS_USUARIO.map(m => `
          <label class="usr-modulo"><input type="checkbox" class="chk-permiso" value="${m.id}" ${permisos.includes(m.id) ? 'checked' : ''}>
            <span><strong>${m.nombre}</strong><small>${m.desc}</small></span></label>`).join('')}
      </div>
      <small class="text-muted">"Inventario Semanal" lo ven todos: se abre con la clave del administrador.</small>
    </div>
    <div class="form-group">
      <label>${u ? 'Nueva clave (déjala vacía para no cambiarla)' : 'Clave (mínimo 6 caracteres)'}</label>
      <input type="password" id="edit-usr-pass" placeholder="${u ? 'Sin cambios' : 'Mínimo 6 caracteres'}" autocomplete="new-password">
      ${u && !u.es_yo ? '<small class="text-muted">Si le pones una clave nueva, el sistema le pedirá cambiarla al entrar.</small>' : ''}
      ${!u ? '<small class="text-muted">Al entrar por primera vez, el sistema le pedirá cambiarla.</small>' : ''}
    </div>`;

  openGenericModal(u ? `Editar usuario — ${u.nombre}` : 'Nuevo usuario', formHtml, async () => {
    const nombre = document.getElementById('edit-usr-nombre').value.trim();
    const nuevoRol = document.querySelector('input[name="edit-usr-rol"]:checked')?.value || 'Cajero';
    const nuevosPermisos = [...document.querySelectorAll('.chk-permiso:checked')].map(c => c.value);
    const pass = document.getElementById('edit-usr-pass').value;
    if (!nombre) { showToast('Escribe el nombre.', 'warning'); return; }
    if (!u && pass.trim().length < 6) { showToast('La clave debe tener al menos 6 caracteres.', 'warning'); return; }
    if (nuevoRol === 'Cajero' && !nuevosPermisos.length && !confirm('No marcaste ningún módulo: podrá entrar pero no podrá hacer nada. ¿Guardar así?')) return;
    if (u && u.rol !== 'Administrador' && nuevoRol === 'Administrador' &&
      !confirm(`${nombre} tendrá acceso a todo y su clave servirá para autorizar. ¿Continuar?`)) return;

    const payload = { nombre, turno: document.getElementById('edit-usr-turno').value, rol: nuevoRol, permisos: nuevosPermisos };
    if (u) payload.activo = u.activo;
    if (pass) payload.password = pass;
    DOM.btnSubmitGeneric.disabled = true;
    try {
      const res = await fetch(u ? '/api/usuarios/' + u.id : '/api/usuarios', {
        method: u ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'No se pudo guardar.');
      showToast(u ? 'Usuario actualizado.' : `Usuario ${nombre} creado.`, 'success');
      closeGenericModal();
      loadUsuariosData();
    } catch (e) {
      showToast(e.message, 'danger');
      DOM.btnSubmitGeneric.disabled = false;
    }
  });

  // Administrador: tiene todo, no se marcan módulos
  const grupo = document.getElementById('edit-usr-permisos-grupo');
  const sync = () => { grupo.style.display = document.querySelector('input[name="edit-usr-rol"]:checked')?.value === 'Administrador' ? 'none' : ''; };
  document.querySelectorAll('input[name="edit-usr-rol"]').forEach(r => r.addEventListener('change', sync));
  sync();
};

window.deleteProducto = async function(id) {
  if(!confirm('¿Estás seguro de eliminar este producto?')) return;
  try {
    const res = await fetch('/api/productos/' + id, { method: 'DELETE' });
    const data = await res.json();
    if(res.ok) {
      showToast(data.mensaje, 'success');
      await loadInventarioData();
      renderProducts();
    } else {
      showToast(data.error, 'danger');
    }
  } catch(e) {
    showToast('Error de red', 'danger');
  }
};

window.deleteInsumo = async function(id) {
  if(!confirm('¿Estás seguro de eliminar este insumo?')) return;
  try {
    const res = await fetch('/api/insumos/' + id, { method: 'DELETE' });
    const data = await res.json();
    if(res.ok) {
      showToast(data.mensaje, 'success');
      await loadInventarioData();
      renderProducts();
    } else {
      showToast(data.error, 'danger');
    }
  } catch(e) {
    showToast('Error de red', 'danger');
  }
};
window.eliminarAbono = async function(id, esDeuda = false) {
  if (!confirm(esDeuda
    ? '¿Borrar esta deuda anotada a mano? Se le quita ese monto a lo que debe el cliente.'
    : '¿Está seguro de que desea eliminar este abono? El saldo del cliente será revertido.')) return;
  const adminPass = prompt('Ingrese contraseña de administrador:');
  if (!adminPass) return;
  
  try {
    const res = await fetch('/api/abonos/' + id, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ admin_password: adminPass })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error al eliminar');
    
    showToast(data.mensaje, 'success');
    if (STATE.selectedClientId) {
      loadClientDetail(STATE.selectedClientId);
    }
  } catch(err) {
    showToast(err.message, 'error');
  }
};

// ============================================
// CONTEO DE NEVERA (paso 1 de cada cierre de caja)
// El cajero cuenta lo que quedó en la nevera SIN ver lo que dice el sistema. Si algo no
// cuadra se le pide recontar solo esos productos (sin decirle cuánto); luego se guarda y
// se le muestra el resultado. Devuelve { ok, conteo }; ok = false si canceló.
// ============================================
async function pasoConteoNevera() {
  let data;
  try {
    const res = await fetch('/api/caja/conteo-nevera');
    data = await res.json();
    if (!res.ok) throw new Error(data.error || 'No se pudo cargar el conteo de nevera.');
  } catch (e) {
    showToast(e.message, 'danger');
    return { ok: false };
  }
  // Ya contado en este turno (p. ej. se canceló el arqueo y se vuelve a cerrar) o nada que contar
  if (data.conteo || !data.items.length) return { ok: true, conteo: data.conteo };

  const overlay = document.getElementById('cierre-caja-overlay');
  const vista = document.getElementById('cierre-caja-view-nevera');
  const lista = document.getElementById('nevera-lista');
  const resultado = document.getElementById('nevera-resultado');
  const instrucciones = document.getElementById('nevera-instrucciones');
  const btn = document.getElementById('btn-nevera-siguiente');
  document.getElementById('cierre-caja-view-arqueo').style.display = 'none';
  document.getElementById('cierre-caja-view-success').style.display = 'none';
  vista.style.display = 'block';
  overlay.classList.add('open');

  instrucciones.innerHTML = 'Cuenta cuántas unidades <strong>quedaron</strong> de cada producto en la nevera y escríbelo. ' +
    'Si algo no cuadra con el sistema, te pediremos volver a contarlo.';
  resultado.innerHTML = '';
  lista.style.display = '';
  lista.innerHTML = data.items.map(i => `
    <label class="nevera-item">
      <span class="nevera-nombre">${escHtml(i.nombre)}</span>
      <input type="number" class="nevera-input" min="0" step="1" inputmode="numeric" placeholder="¿Cuántas?" data-insumo="${i.insumo_id}">
    </label>`).join('');

  return new Promise(resolve => {
    let fase = 'primero'; // primero -> recontar -> listo
    let primerConteo = null;
    let conteoGuardado = null;
    const inputs = () => [...lista.querySelectorAll('.nevera-input')];
    const setBtn = (html, disabled = false) => { btn.innerHTML = html; btn.disabled = disabled; lucide.createIcons(); };
    const terminar = (ok) => {
      vista.style.display = 'none';
      if (!ok) overlay.classList.remove('open');
      resolve({ ok, conteo: conteoGuardado });
    };
    document.getElementById('btn-close-nevera').onclick = () => terminar(false);
    document.getElementById('btn-cancel-nevera').onclick = () => terminar(false);
    setBtn('<i data-lucide="check"></i> Verificar conteo');
    lista.querySelector('.nevera-input')?.focus();

    const leer = () => {
      const conteos = [];
      let vacio = null;
      for (const inp of inputs()) {
        const v = inp.value.trim();
        const ok = v !== '' && parseFloat(v) >= 0;
        inp.classList.toggle('nevera-vacio', !ok);
        if (!ok && !vacio) vacio = inp;
        conteos.push({ insumo_id: Number(inp.dataset.insumo), contado: parseFloat(v) });
      }
      if (vacio) { vacio.focus(); return null; }
      return conteos;
    };

    const guardar = async (conteos) => {
      setBtn('<i data-lucide="loader"></i> Guardando…', true);
      const res = await fetch('/api/caja/conteo-nevera', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conteos, primer_conteo: primerConteo || conteos })
      });
      const d = await res.json();
      if (res.ok) conteoGuardado = d.conteo;
      else if (d.ya_contado) conteoGuardado = (await fetch('/api/caja/conteo-nevera').then(r => r.json())).conteo;
      else throw new Error(d.error || 'No se pudo guardar el conteo.');

      fase = 'listo';
      lista.style.display = 'none';
      const conDif = (conteoGuardado?.items || []).filter(i => Math.abs(i.diferencia) > 0.001).length;
      instrucciones.innerHTML = conDif
        ? `⚠️ <strong>${conDif} producto(s) no cuadran con el sistema.</strong> Quedó registrado y el administrador lo revisará.`
        : '✅ <strong>Todo cuadra con el sistema.</strong>';
      resultado.innerHTML = htmlConteoNevera(conteoGuardado);
      setBtn('<i data-lucide="arrow-right"></i> Continuar al arqueo');
    };

    btn.onclick = async () => {
      try {
        if (fase === 'listo') { terminar(true); return; }
        const conteos = leer();
        if (!conteos) { showToast('Falta escribir la cantidad de algún producto (si no queda ninguno, escribe 0).', 'warning'); return; }

        if (fase === 'primero') {
          setBtn('<i data-lucide="loader"></i> Verificando…', true);
          const res = await fetch('/api/caja/conteo-nevera/verificar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ conteos })
          });
          const v = await res.json();
          if (!res.ok) throw new Error(v.error || 'No se pudo verificar el conteo.');
          if (v.cuadra) { await guardar(conteos); return; }

          // No cuadra: recontar SOLO los productos marcados (sin decir cuánto difieren)
          primerConteo = conteos;
          fase = 'recontar';
          const revisar = new Set(v.revisar.map(Number));
          inputs().forEach(inp => {
            const fila = inp.closest('.nevera-item');
            if (revisar.has(Number(inp.dataset.insumo))) {
              fila.classList.add('nevera-recontar');
              inp.value = '';
              inp.placeholder = 'Vuelve a contar';
            } else {
              fila.classList.add('nevera-ok');
              inp.readOnly = true;
            }
          });
          instrucciones.innerHTML = `⚠️ <strong>${revisar.size} producto(s) no cuadran.</strong> Vuelve a contar los marcados en amarillo y escribe lo que hay de verdad.`;
          setBtn('<i data-lucide="save"></i> Guardar conteo');
          lista.querySelector('.nevera-recontar .nevera-input')?.focus();
          return;
        }
        await guardar(conteos);
      } catch (e) {
        alert('Error: ' + e.message);
        setBtn(fase === 'primero' ? '<i data-lucide="check"></i> Verificar conteo' : '<i data-lucide="save"></i> Guardar conteo');
      }
    };
  });
}

// Tarjeta del conteo de nevera para los tickets de cierre (y el resultado al cajero)
function htmlConteoNevera(c) {
  if (!c) return '';
  const cant = (v) => Number(v || 0).toLocaleString('de-DE', { maximumFractionDigits: 2 });
  const conDif = (c.items || []).filter(i => Math.abs(i.diferencia) > 0.001);
  const filas = conDif.map(i => {
    const falta = i.diferencia < 0;
    return `<tr><td>${escHtml(i.nombre)}</td><td class="ctd-mono">${cant(i.contado)}</td><td class="ctd-mono">${cant(i.esperado)}</td>
      <td class="ctd-mono" style="color:${falta ? 'var(--danger)' : 'var(--warning)'}; font-weight:bold;">${falta ? 'Faltan' : 'Sobran'} ${cant(Math.abs(i.diferencia))}</td>
      <td class="ctd-mono">${falta ? '-' : '+'}$${numTicket(Math.abs(i.valor_diferencia))}</td></tr>`;
  }).join('');
  const total = (c.items || []).length;
  return `
    <section class="ctd-card">
      <div class="ctd-card-head">
        <span class="ctd-card-icon ctd-icon-cyan"><i data-lucide="refrigerator"></i></span>
        <span class="ctd-card-title">Conteo de Nevera</span>
        <span class="ctd-badge ${conDif.length ? 'ctd-badge-no' : 'ctd-badge-ok'}" style="margin-left:auto;">${conDif.length ? `${conDif.length} no cuadra(n)` : 'Todo cuadra'}</span>
      </div>
      ${conDif.length ? `<table class="ctd-table"><thead><tr><th>Producto</th><th>Contó</th><th>Sistema</th><th>Diferencia</th><th>Valor</th></tr></thead><tbody>${filas}</tbody></table>` : ''}
      <div class="ctd-row"><span>Productos que cuadran</span><strong class="ctd-mono">${total - conDif.length} de ${total}</strong></div>
      ${c.faltante_cop > 0 ? `<div class="ctd-foot-row ctd-foot-danger"><span><i data-lucide="alert-triangle"></i> Faltante (a costo)</span><strong class="ctd-mono">-$${numTicket(c.faltante_cop)}</strong></div>` : ''}
      ${c.recontado ? '<div class="ctd-row" style="font-size:12px;"><span class="text-muted">Hubo productos que se recontaron porque no cuadraban al primer conteo.</span></div>' : ''}
    </section>`;
}

const fechaCorta = (f) => f ? `${String(f).slice(8, 10)}/${String(f).slice(5, 7)}/${String(f).slice(0, 4)} ${String(f).slice(11, 16)}` : '—';
const cantInv = (v) => (v === null || v === undefined) ? '—' : Number(v).toLocaleString('de-DE', { maximumFractionDigits: 2 });

// ============================================
// CIERRES → CONTEOS DE NEVERA (admin): revisar diferencias de cada cierre
// ============================================
let conteosNeveraCache = [];

async function loadConteosNevera() {
  const inpDesde = document.getElementById('nevera-desde');
  const inpHasta = document.getElementById('nevera-hasta');
  if (inpDesde && !inpDesde.value) {
    const d = new Date(localDateStr() + 'T12:00:00');
    d.setDate(d.getDate() - 30);
    inpDesde.value = d.toISOString().slice(0, 10);
  }
  const cont = document.getElementById('nevera-conteos-lista');
  cont.innerHTML = '<div class="loading-cell">Cargando…</div>';
  try {
    const qs = new URLSearchParams();
    if (inpDesde?.value) qs.set('desde', inpDesde.value);
    if (inpHasta?.value) qs.set('hasta', inpHasta.value);
    const res = await fetch('/api/admin/conteos-nevera?' + qs.toString());
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudieron cargar los conteos.');
    conteosNeveraCache = d;
    pintarConteosNevera();
  } catch (e) {
    cont.innerHTML = `<div class="loading-cell">Error: ${escHtml(e.message)}</div>`;
  }
}

function pintarConteosNevera() {
  const cont = document.getElementById('nevera-conteos-lista');
  if (!cont) return;
  const solo = document.getElementById('nevera-solo-diferencias')?.checked;
  const lista = solo ? conteosNeveraCache.filter(c => c.items_con_diferencia > 0) : conteosNeveraCache;
  if (!lista.length) {
    cont.innerHTML = `<div class="loading-cell">${solo && conteosNeveraCache.length ? `✅ Los ${conteosNeveraCache.length} cierre(s) de estas fechas cuadraron.` : 'No hay conteos de nevera en estas fechas.'}</div>`;
    return;
  }
  cont.innerHTML = lista.map(c => {
    const conDif = c.items.filter(i => Math.abs(i.diferencia) > 0.001);
    const porRevisar = conDif.filter(i => !i.decision).length;
    const filas = (solo ? conDif : c.items).map(i => {
      const dif = i.diferencia;
      const cuadra = Math.abs(dif) <= 0.001;
      let accion = '<span style="color:var(--success);">✅ Cuadra</span>';
      if (!cuadra) {
        const etiqueta = { ajustado: dif < 0 ? 'Ajustado (descontado)' : 'Ajustado', reajustado: 'Reajustado sin descontar', ignorado: 'Ignorado' }[i.decision] || i.decision;
        accion = i.decision
          ? `<span class="ctd-badge ${i.decision !== 'ignorado' ? 'ctd-badge-ok' : ''}">${escHtml(etiqueta)}${i.decidido_por ? ' · ' + escHtml(i.decidido_por) : ''}</span>`
          : dif < 0
            ? `<button class="action-btn btn-primary btn-mini" onclick="decidirNevera(${i.id}, 'ajustar')" title="El faltante pasa a merma y resta de la ganancia">Ajustar y descontar</button>
               <button class="action-btn btn-mini" onclick="decidirNevera(${i.id}, 'reajustar')" title="Solo corrige el stock: no crea merma ni resta de la ganancia">Reajustar sin descontar</button>
               <button class="action-btn secondary btn-mini" onclick="decidirNevera(${i.id}, 'ignorar')">Ignorar</button>`
            : `<button class="action-btn btn-primary btn-mini" onclick="decidirNevera(${i.id}, 'ajustar')">Ajustar</button>
               <button class="action-btn secondary btn-mini" onclick="decidirNevera(${i.id}, 'ignorar')">Ignorar</button>`;
      }
      const recontado = i.primer_conteo !== null && Math.abs(i.primer_conteo - i.contado) > 0.001
        ? ` <span class="text-muted" style="font-size:11px;" title="Primer conteo">(1.º: ${cantInv(i.primer_conteo)})</span>` : '';
      return `<tr>
        <td>${escHtml(i.nombre)}</td>
        <td class="font-outfit">${cantInv(i.contado)}${recontado}</td>
        <td class="font-outfit">${cantInv(i.esperado)}</td>
        <td class="font-outfit" style="font-weight:bold; color:${cuadra ? 'var(--success)' : dif < 0 ? 'var(--danger)' : 'var(--warning)'};">${cuadra ? '0' : (dif < 0 ? 'Faltan ' : 'Sobran ') + cantInv(Math.abs(dif))}</td>
        <td class="font-outfit">${cuadra ? '—' : (dif < 0 ? '-' : '+') + '$' + numTicket(Math.abs(i.valor_diferencia))}</td>
        <td style="white-space:nowrap;">${accion}</td>
      </tr>`;
    }).join('');
    return `
      <div class="conteo-card">
        <div class="conteo-card-head">
          <div>
            <strong>${fechaCorta(c.fecha)}</strong> · Turno ${escHtml(c.turno || '—')} · ${escHtml(c.usuario_nombre || 'Cajero')}
            ${c.recontado ? '<span class="ctd-badge" style="margin-left:6px;">Recontado</span>' : ''}
          </div>
          <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            ${conDif.length
              ? `<span class="ctd-badge ctd-badge-no">${conDif.length} no cuadra(n)</span>
                 ${c.faltante_cop > 0 ? `<span style="color:var(--danger); font-weight:600;">-$${numTicket(c.faltante_cop)}</span>` : ''}
                 ${c.sobrante_cop > 0 ? `<span style="color:var(--warning); font-weight:600;">+$${numTicket(c.sobrante_cop)}</span>` : ''}
                 ${porRevisar ? `<span class="text-muted" style="font-size:12px;">${porRevisar} por revisar</span>` : '<span style="color:var(--success); font-size:12px;">Revisado</span>'}`
              : '<span class="ctd-badge ctd-badge-ok">Todo cuadra</span>'}
          </div>
        </div>
        <div class="data-table-container">
          <table class="data-table">
            <thead><tr><th>Producto</th><th>Contó</th><th>Sistema</th><th>Diferencia</th><th>Valor (costo)</th><th>Acción</th></tr></thead>
            <tbody>${filas}</tbody>
          </table>
        </div>
      </div>`;
  }).join('');
}

window.decidirNevera = async function (itemId, accion) {
  const item = conteosNeveraCache.flatMap(c => c.items).find(i => i.id === itemId);
  if (!item) return;
  const n = cantInv(Math.abs(item.diferencia));
  const msg = accion === 'ajustar'
    ? (item.diferencia < 0
      ? `¿Ajustar y DESCONTAR "${item.nombre}"?\n\nSe registrará una merma de ${n} (-$${numTicket(Math.abs(item.valor_diferencia))}) que resta de la ganancia, y el stock bajará ${n}.`
      : `¿Ajustar "${item.nombre}"?\n\nSe sumarán ${n} al stock del sistema.`)
    : accion === 'reajustar'
      ? `¿Reajustar "${item.nombre}" SIN DESCONTAR?\n\nEl stock ${item.diferencia < 0 ? 'bajará' : 'subirá'} ${n} para quedar igual a lo contado.\nNO se registra merma y NO cambia la ganancia.`
      : `¿Ignorar la diferencia de "${item.nombre}"?\n\nEl stock queda como está (úsalo si fue un error al contar).`;
  if (!confirm(msg)) return;
  try {
    const res = await fetch(`/api/admin/conteos-nevera/items/${itemId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accion })
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo guardar.');
    showToast(accion === 'ajustar' ? 'Stock ajustado.' : accion === 'reajustar' ? 'Stock reajustado (sin descontar).' : 'Diferencia ignorada.', 'success');
    loadConteosNevera();
  } catch (e) {
    showToast(e.message, 'danger');
  }
};

// ============================================
// CIERRES → INVENTARIO SEMANAL (admin): conteo de todo el inventario cada semana.
// La semana se identifica por la fecha de su lunes (AAAA-MM-DD). Los cierres viejos eran
// mensuales (AAAA-MM) y se siguen viendo desde el Cierre Mensual.
// ============================================
let invMesDatos = null;
const SECCIONES_INV = ['Nevera', 'Batidos', 'Otros'];

async function loadInventarioMensual() {
  const mes = document.getElementById('inv-mes')?.value;
  const cont = document.getElementById('inv-mes-contenido');
  if (!mes || !cont) return;
  cont.innerHTML = '<div class="loading-cell">Cargando…</div>';
  try {
    const res = await fetch(`/api/admin/inventario-mensual?mes=${encodeURIComponent(mes)}`);
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo cargar el inventario.');
    invMesDatos = d;
    pintarInventarioMensual();
  } catch (e) {
    cont.innerHTML = `<div class="loading-cell">Error: ${escHtml(e.message)}</div>`;
  }
}

const NOMBRES_MES_INV = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

// Lunes (AAAA-MM-DD) de la semana de una fecha AAAA-MM-DD
function lunesDe(fecha) {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

function sumarSemanas(lunes, n) {
  const d = new Date(`${lunes}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 7 * n);
  return d.toISOString().slice(0, 10);
}

// "la semana del 7 al 13 dic 2026" (AAAA-MM-DD del lunes) o "Diciembre 2026" (AAAA-MM, cierres viejos)
function nombreMes(periodo) {
  const p = String(periodo);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p)) {
    const [a, m] = p.split('-').map(Number);
    return `${NOMBRES_MES_INV[m - 1] || ''} ${a}`;
  }
  const ini = new Date(`${p}T12:00:00Z`);
  const fin = new Date(ini.getTime() + 6 * 24 * 60 * 60 * 1000);
  const dia = (d) => `${d.getUTCDate()} ${NOMBRES_MES_INV[d.getUTCMonth()].slice(0, 3).toLowerCase()}`;
  return `la semana del ${ini.getUTCMonth() === fin.getUTCMonth() ? ini.getUTCDate() : dia(ini)} al ${dia(fin)} ${fin.getUTCFullYear()}`;
}

// Opciones de <select> con las últimas `cuantas` semanas (la actual primero)
function opcionesSemanasInventario(cuantas, seleccion) {
  const actual = lunesDe(localDateStr());
  const opciones = [];
  for (let i = 0; i < cuantas; i++) {
    const lunes = sumarSemanas(actual, -i);
    const txt = nombreMes(lunes).replace(/^la semana del /, 'Semana del ');
    opciones.push(`<option value="${lunes}" ${lunes === seleccion ? 'selected' : ''}>${i === 0 ? txt + ' (esta semana)' : txt}</option>`);
  }
  return opciones.join('');
}

function pintarInventarioMensual() {
  const d = invMesDatos;
  const cont = document.getElementById('inv-mes-contenido');
  if (!d || !cont) return;
  if (d.cierre && d.cierre.estado === 'cerrado') { pintarInventarioCerrado(d, cont); return; }
  pintarFormularioInventario(cont, d, (conteos, cerrar) => guardarInventarioMensualUI(conteos, cerrar));
  if (d.reaperturas && d.reaperturas.length) cont.querySelector('.inv-aviso')?.insertAdjacentHTML('afterend', htmlReaperturas(d.reaperturas));
}

// Formulario del conteo semanal (a ciegas). Lo usan el admin (Cierres → Inventario Semanal)
// y el cajero ("Inventario Semanal", con la clave del admin). guardar(conteos, cerrar).
function pintarFormularioInventario(cont, d, guardar) {
  const porSeccion = SECCIONES_INV.map(s => ({ s, items: d.items.filter(i => i.seccion === s) })).filter(x => x.items.length);
  cont.innerHTML = `
    <div class="inv-aviso">
      <div>Cuenta <strong>todo el inventario</strong> de ${escHtml(nombreMes(d.mes))} y escribe lo que hay. Es a ciegas: el sistema se compara al cerrar.
      Puedes <strong>guardar el avance</strong> y seguir después. Lo que dejes en blanco no entra en el cierre.</div>
      ${d.cierre ? `<div class="text-muted" style="font-size:12px; margin-top:4px;">Avance guardado · empezado por ${escHtml(d.cierre.usuario_nombre || '—')} el ${fechaCorta(d.cierre.creado_en)}</div>` : ''}
    </div>
    <div class="inv-barra">
      <input type="search" class="date-picker inv-buscar" placeholder="🔍 Buscar producto…" style="flex:1; min-width:180px;">
      <span class="text-muted inv-progreso"></span>
      <button class="action-btn inv-btn-guardar"><i data-lucide="save"></i> Guardar avance</button>
      <button class="action-btn btn-primary inv-btn-cerrar"><i data-lucide="lock"></i> Cerrar inventario de la semana</button>
    </div>
    ${porSeccion.map(({ s, items }) => `
      <div class="inv-seccion">
        <h4>${s === 'Nevera' ? '🧊' : s === 'Batidos' ? '🥤' : '📦'} ${s} <span class="text-muted" style="font-weight:normal; font-size:0.8rem;">(${items.length})</span></h4>
        <div class="data-table-container">
          <table class="data-table">
            <thead><tr><th>Producto</th><th>Unidad</th><th style="width:150px;">Contado</th></tr></thead>
            <tbody>${items.map(i => `
              <tr class="inv-fila" data-nombre="${escHtml(i.nombre.toLowerCase())}">
                <td>${escHtml(i.nombre)}</td>
                <td class="text-muted">${escHtml(i.unidad || '')}</td>
                <td><input type="number" class="nevera-input inv-input" min="0" step="any" inputmode="decimal" data-insumo="${i.insumo_id}" value="${i.contado ?? ''}" placeholder="—"></td>
              </tr>`).join('')}</tbody>
          </table>
        </div>
      </div>`).join('')}`;

  const inputs = [...cont.querySelectorAll('.inv-input')];
  const progreso = () => {
    const n = inputs.filter(i => i.value.trim() !== '').length;
    cont.querySelector('.inv-progreso').textContent = `${n} de ${inputs.length} contados`;
  };
  inputs.forEach(i => i.addEventListener('input', progreso));
  progreso();
  cont.querySelector('.inv-buscar').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    cont.querySelectorAll('.inv-fila').forEach(f => { f.style.display = !q || f.dataset.nombre.includes(q) ? '' : 'none'; });
  });
  const leer = () => inputs.map(i => ({ insumo_id: Number(i.dataset.insumo), contado: i.value.trim() === '' ? null : parseFloat(i.value) }));
  cont.querySelector('.inv-btn-guardar').onclick = () => guardar(leer(), false);
  cont.querySelector('.inv-btn-cerrar').onclick = () => {
    const conteos = leer();
    const sinContar = conteos.filter(c => c.contado === null).length;
    if (sinContar === conteos.length) { showToast('No has contado ningún producto.', 'warning'); return; }
    if (!confirm(`¿Cerrar el inventario de ${nombreMes(d.mes)}?\n\nSe comparará con lo que dice el sistema en este momento y ya no se podrá modificar.` +
      (sinContar ? `\n\n⚠️ ${sinContar} producto(s) sin contar NO entrarán en el cierre.` : ''))) return;
    guardar(conteos, true);
  };
  lucide.createIcons();
}

async function guardarInventarioMensualUI(conteos, cerrar) {
  try {
    const res = await fetch('/api/admin/inventario-mensual', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mes: invMesDatos.mes, conteos, cerrar })
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo guardar.');
    showToast(cerrar ? 'Inventario de la semana cerrado.' : 'Avance guardado.', 'success');
    if (cerrar) loadInventarioMensual();
  } catch (e) {
    showToast(e.message, 'danger');
  }
}

function pintarInventarioCerrado(d, cont) {
  const c = d.cierre;
  const neta = (c.valor_contado || 0) - (c.valor_sistema || 0);
  const pct = c.valor_sistema ? (neta / c.valor_sistema) * 100 : 0;
  const conDif = d.items.filter(i => Math.abs(i.diferencia || 0) > 0.001);
  cont.innerHTML = `
    <div class="inv-aviso">
      Inventario de <strong>${escHtml(nombreMes(d.mes))}</strong> registrado por ${escHtml(c.usuario_nombre || '—')}${c.autorizado_por && c.autorizado_por !== c.usuario_nombre ? ` (autorizó ${escHtml(c.autorizado_por)})` : ''} el ${fechaCorta(c.cerrado_en)} ·
      ${c.items_contados} producto(s) contados, <strong>${c.items_con_diferencia}</strong> con diferencia.
      ${c.ajustado ? `<span class="ctd-badge ctd-badge-ok" style="margin-left:6px;">${c.ajuste_sin_descontar ? 'Stock reajustado sin descontar' : 'Stock ajustado (descontado de la ganancia)'}${c.ajustado_por ? ' · ' + escHtml(c.ajustado_por) : ''}</span>` : ''}
    </div>
    <div class="inv-kpis">
      <div class="inv-kpi"><span>Según el sistema</span><strong>$${numTicket(c.valor_sistema)}</strong></div>
      <div class="inv-kpi"><span>Físico (contado)</span><strong>$${numTicket(c.valor_contado)}</strong></div>
      <div class="inv-kpi"><span>Faltantes</span><strong style="color:var(--danger);">-$${numTicket(c.faltante_cop)}</strong></div>
      <div class="inv-kpi"><span>Sobrantes</span><strong style="color:var(--warning);">+$${numTicket(c.sobrante_cop)}</strong></div>
      <div class="inv-kpi"><span>Diferencia neta</span><strong style="color:${neta < 0 ? 'var(--danger)' : 'var(--success)'};">${neta < 0 ? '-' : '+'}$${numTicket(Math.abs(neta))} <small>(${pct.toLocaleString('de-DE', { maximumFractionDigits: 1 })}%)</small></strong></div>
    </div>
    ${htmlReaperturas(d.reaperturas)}
    <h4 style="margin:4px 0 8px;"><i data-lucide="list"></i> Producto por producto: sistema vs físico</h4>
    <div class="inv-barra">
      <input type="search" class="date-picker" id="inv-buscar-cerrado" placeholder="🔍 Buscar producto…" style="flex:1; min-width:180px;">
      <label style="display:flex; align-items:center; gap:6px; font-size:0.85rem; color:var(--color-muted);"><input type="checkbox" id="inv-solo-dif"> Solo con diferencia</label>
      <button class="action-btn" id="btn-inv-excel"><i data-lucide="file-spreadsheet"></i> Exportar a Excel</button>
      <button class="action-btn" id="btn-inv-reabrir"><i data-lucide="rotate-ccw"></i> Volver a hacer</button>
      ${!c.ajustado && conDif.length ? `
        <button class="action-btn" id="btn-inv-reajustar" title="Deja el stock igual a lo contado. No crea mermas ni resta de la ganancia del mes."><i data-lucide="refresh-cw"></i> Reajustar sin descontar</button>
        <button class="action-btn btn-primary" id="btn-inv-ajustar" title="Deja el stock igual a lo contado y los faltantes pasan a mermas que restan de la ganancia."><i data-lucide="wrench"></i> Ajustar y descontar</button>` : ''}
    </div>
    <div class="data-table-container">
      <table class="data-table">
        <thead><tr><th>Sección</th><th>Producto</th><th>Sistema</th><th>Físico (contado)</th><th>Diferencia</th><th>Valor (costo)</th></tr></thead>
        <tbody id="inv-tabla-cerrado"></tbody>
      </table>
    </div>`;
  const pintarFilas = () => {
    const solo = document.getElementById('inv-solo-dif').checked;
    const q = (document.getElementById('inv-buscar-cerrado').value || '').trim().toLowerCase();
    const filas = (solo ? conDif : d.items).filter(i => !q || i.nombre.toLowerCase().includes(q)).map(i => {
      const dif = i.diferencia || 0;
      const cuadra = Math.abs(dif) <= 0.001;
      return `<tr>
        <td class="text-muted">${escHtml(i.seccion || '')}</td>
        <td>${escHtml(i.nombre)}</td>
        <td class="font-outfit">${cantInv(i.esperado)} <span class="text-muted" style="font-size:11px;">${escHtml(i.unidad || '')}</span></td>
        <td class="font-outfit">${cantInv(i.contado)}</td>
        <td class="font-outfit" style="font-weight:bold; color:${cuadra ? 'var(--success)' : dif < 0 ? 'var(--danger)' : 'var(--warning)'};">${cuadra ? '0' : (dif < 0 ? '' : '+') + cantInv(dif)}</td>
        <td class="font-outfit">${cuadra ? '—' : (dif < 0 ? '-' : '+') + '$' + numTicket(Math.abs(i.valor_diferencia))}</td>
      </tr>`;
    }).join('');
    document.getElementById('inv-tabla-cerrado').innerHTML = filas || '<tr><td colspan="6" class="loading-cell">✅ Todo lo contado cuadra con el sistema.</td></tr>';
  };
  document.getElementById('inv-solo-dif').addEventListener('change', pintarFilas);
  document.getElementById('inv-buscar-cerrado').addEventListener('input', pintarFilas);
  pintarFilas();
  document.getElementById('btn-inv-reabrir').onclick = () => reabrirInventario(d.mes, !!c.ajustado, () => loadInventarioMensual());
  document.getElementById('btn-inv-excel').onclick = () => {
    const filas = d.items.map(i => [i.seccion || '', i.nombre, i.unidad || '', i.esperado ?? '', i.contado ?? '', i.diferencia || 0, i.costo_unitario || 0, i.valor_diferencia || 0]);
    descargarExcel(`inventario_semana_${d.mes}.xlsx`, [{
      nombre: 'Sistema vs físico',
      columnas: [
        { titulo: 'Sección', ancho: 11 }, { titulo: 'Producto', ancho: 40 }, { titulo: 'Unidad', ancho: 10 },
        { titulo: 'Sistema', ancho: 12 }, { titulo: 'Físico (contado)', ancho: 16 }, { titulo: 'Diferencia', ancho: 12 },
        { titulo: 'Costo Unit.', ancho: 13 }, { titulo: 'Valor diferencia', ancho: 16 }
      ],
      filas
    }]);
  };
  const ajustarStock = async (descontar) => {
    const aviso = descontar
      ? `¿Ajustar el stock del sistema a lo contado en ${nombreMes(d.mes)} Y DESCONTAR?\n\n` +
        `• Los faltantes (-$${numTicket(c.faltante_cop)}) se registran como mermas y restan de la ganancia.\n` +
        `• Los sobrantes (+$${numTicket(c.sobrante_cop)}) se suman al stock.\n\nSolo se puede hacer una vez.`
      : `¿Reajustar el stock del sistema a lo contado en ${nombreMes(d.mes)} SIN DESCONTAR?\n\n` +
        `• El stock de cada producto queda igual a lo contado (faltantes se restan, sobrantes se suman).\n` +
        `• NO se registran mermas y NO cambia la ganancia del mes.\n\nSolo se puede hacer una vez.`;
    if (!confirm(aviso)) return;
    try {
      const res = await fetch(`/api/admin/inventario-mensual/${c.id}/ajustar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ descontar })
      });
      const r = await res.json();
      if (!res.ok) throw new Error(r.error || 'No se pudo ajustar.');
      showToast(descontar ? 'Stock ajustado y faltantes descontados de la ganancia.' : 'Stock reajustado al conteo (sin descontar).', 'success');
      loadInventarioMensual();
    } catch (e) {
      showToast(e.message, 'danger');
    }
  };
  const btnAjustar = document.getElementById('btn-inv-ajustar');
  if (btnAjustar) btnAjustar.onclick = () => ajustarStock(true);
  const btnReajustar = document.getElementById('btn-inv-reajustar');
  if (btnReajustar) btnReajustar.onclick = () => ajustarStock(false);
  lucide.createIcons();
}

// ============================================
// CIERRE MENSUAL (Reportes): inventario físico vs sistema + nevera por cajero
// ============================================
async function pintarInventarioEnCierreMensual(mes, utilidadMes) {
  const el = document.getElementById('inventario-mensual-reporte');
  if (!el) return;
  try {
    const res = await fetch(`/api/reportes/inventario-mes?mes=${encodeURIComponent(mes)}`);
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Error');
    const inv = d.inventario;
    const nev = d.nevera;
    const neta = inv ? (inv.valor_contado || 0) - (inv.valor_sistema || 0) : 0;
    const pct = inv && inv.valor_sistema ? (neta / inv.valor_sistema) * 100 : 0;

    // Semanas del mes ya cerradas (el resumen de arriba es la última, la más reciente)
    const semanas = d.semanas || [];
    const lineaSemanas = semanas.length > 1 ? `<div class="ctd-row" style="font-size:12px; display:block;"><span class="text-muted">Semanas contadas este mes:</span> ${semanas.map(s => `${escHtml(nombreMes(s.mes).replace(/^la semana del /, ''))} (<span style="color:${(s.faltante_cop || 0) > 0 ? 'var(--danger)' : 'inherit'};">-$${numTicket(s.faltante_cop)}</span>)`).join(' · ')}</div>` : '';
    const tarjetaInv = inv ? `
      <div class="ctd-row" style="font-size:12px;"><span class="text-muted">Último conteo: <strong>${escHtml(nombreMes(inv.mes))}</strong></span></div>
      <div class="ctd-row"><span>Según el sistema</span><strong class="ctd-mono">$${numTicket(inv.valor_sistema)}</strong></div>
      <div class="ctd-row"><span>Contado físicamente</span><strong class="ctd-mono">$${numTicket(inv.valor_contado)}</strong></div>
      <div class="ctd-row"><span>Faltantes</span><strong class="ctd-mono" style="color:var(--danger);">-$${numTicket(inv.faltante_cop)}</strong></div>
      <div class="ctd-row"><span>Sobrantes</span><strong class="ctd-mono" style="color:var(--warning);">+$${numTicket(inv.sobrante_cop)}</strong></div>
      <div class="ctd-foot-row ${neta < 0 ? 'ctd-foot-danger' : 'ctd-foot-total'}"><span>Diferencia neta</span><strong class="ctd-mono">${neta < 0 ? '-' : '+'}$${numTicket(Math.abs(neta))} (${pct.toLocaleString('de-DE', { maximumFractionDigits: 1 })}%)</strong></div>
      <div class="ctd-row" style="font-size:12px;"><span class="text-muted">${inv.items_contados} contados · ${inv.items_con_diferencia} con diferencia · ${!inv.ajustado ? 'stock sin ajustar' : inv.ajuste_sin_descontar ? 'stock reajustado sin descontar (no cambia la utilidad)' : 'stock ajustado y descontado de la utilidad'}</span></div>
      <div class="ctd-row"><button class="action-btn btn-mini" onclick="verInventarioProductoPorProducto('${escHtml(inv.mes)}')"><i data-lucide="list"></i> Ver sistema vs físico de cada producto</button></div>
      ${lineaSemanas}
      ${d.top_faltantes.length ? `<div class="ctd-row" style="font-size:12px; display:block;"><span class="text-muted">Mayores faltantes:</span> ${d.top_faltantes.map(f => `${escHtml(f.nombre)} (${cantInv(f.diferencia)})`).join(', ')}</div>` : ''}`
      : `<div class="ctd-row"><span class="text-muted">Todavía no se ha cerrado ningún inventario semanal en este mes. Hazlo en <strong>Cierres → Inventario Semanal</strong>.</span></div>`;

    const tarjetaNev = `
      <div class="ctd-row"><span>Cierres con conteo</span><strong class="ctd-mono">${nev.conteos}</strong></div>
      <div class="ctd-row"><span>Cierres con diferencias</span><strong class="ctd-mono" style="color:${nev.con_diferencia ? 'var(--danger)' : 'var(--success)'};">${nev.con_diferencia}</strong></div>
      <div class="ctd-row"><span>Faltante total (a costo)</span><strong class="ctd-mono" style="color:var(--danger);">-$${numTicket(nev.faltante_cop)}</strong></div>
      ${nev.faltante_sin_revisar_cop > 0 ? `<div class="ctd-row"><span>Sin revisar todavía</span><strong class="ctd-mono" style="color:var(--warning);">-$${numTicket(nev.faltante_sin_revisar_cop)}</strong></div>` : ''}
      ${nev.por_cajero.length ? `<table class="ctd-table"><thead><tr><th>Cajero</th><th>Cierres</th><th>Con dif.</th><th>Faltante</th></tr></thead><tbody>
        ${nev.por_cajero.map(p => `<tr><td>${escHtml(p.cajero)}</td><td class="ctd-mono">${p.conteos}</td><td class="ctd-mono">${p.con_diferencia}</td><td class="ctd-mono" style="color:${p.faltante_cop > 0 ? 'var(--danger)' : 'inherit'};">-$${numTicket(p.faltante_cop)}</td></tr>`).join('')}
      </tbody></table>` : ''}`;

    const utilAjustada = inv && !inv.ajustado && Math.abs(neta) > 0.01
      ? `<div class="ctd-foot-row ctd-foot-total" style="margin-top:10px;"><span><i data-lucide="calculator"></i> Utilidad del mes si se ajusta el inventario</span><strong class="ctd-mono">$${numTicket(utilidadMes + neta)}</strong></div>
         <div class="ctd-row" style="font-size:12px;"><span class="text-muted">Utilidad del mes $${numTicket(utilidadMes)} ${neta < 0 ? '−' : '+'} diferencia del inventario $${numTicket(Math.abs(neta))}. En Cierres → Inventario Semanal: <strong>Ajustar y descontar</strong> pasa los faltantes a mermas (restan de la utilidad); <strong>Reajustar sin descontar</strong> solo corrige el stock y la utilidad queda igual.</span></div>`
      : '';

    el.innerHTML = `
      <h4><i data-lucide="clipboard-check"></i> Inventario: Físico vs Sistema (último conteo semanal del mes)</h4>
      <div class="inv-reporte-grid">
        <section class="ctd-card"><div class="ctd-card-head"><span class="ctd-card-icon ctd-icon-gold"><i data-lucide="clipboard-list"></i></span><span class="ctd-card-title">Cierre de inventario semanal</span></div>${tarjetaInv}</section>
        <section class="ctd-card"><div class="ctd-card-head"><span class="ctd-card-icon ctd-icon-cyan"><i data-lucide="refrigerator"></i></span><span class="ctd-card-title">Nevera en los cierres de caja</span></div>${tarjetaNev}</section>
      </div>
      ${utilAjustada}`;
    el.style.display = '';
    lucide.createIcons();
  } catch (e) {
    el.style.display = 'none';
    console.error('Error cargando inventario del mes:', e);
  }
}

// ============================================
// INVENTARIO SEMANAL (cajero): registra el conteo de la semana con la CLAVE DEL ADMINISTRADOR,
// que debe estar presente. Se pide cada vez que se abre esta pantalla; al salir se bloquea.
// El administrador lo revisa en Cierres → Inventario Semanal.
// ============================================
let autorizacionInventario = null; // { token, admin } — solo en memoria, nunca guardado

function semanaSugeridaInventario() {
  // El lunes normalmente se cuenta el cierre de la semana que acaba de terminar
  const hoy = localDateStr();
  const lunes = lunesDe(hoy);
  return hoy === lunes ? sumarSemanas(lunes, -1) : lunes;
}

function bloquearInventarioCajero() {
  autorizacionInventario = null;
  const cont = document.getElementById('invc-contenido');
  if (!cont) return;
  cont.innerHTML = `
    <div class="invc-bloqueado">
      <div style="font-size:2.5rem;">🔒</div>
      <h3>Se necesita la clave del administrador</h3>
      <p class="text-muted">El inventario de la semana se registra con el administrador presente. Pídele que ingrese su clave para empezar.</p>
      <button class="action-btn btn-primary" id="btn-invc-desbloquear"><i data-lucide="key-round"></i> Ingresar clave del administrador</button>
    </div>`;
  document.getElementById('btn-invc-desbloquear').onclick = () => pedirClaveInventario();
  lucide.createIcons();
}

// alAutorizar: qué hacer con la clave correcta (por defecto, cargar el formulario)
function pedirClaveInventario(alAutorizar = cargarInventarioCajero) {
  openGenericModal('🔒 Clave del administrador', `
    <p class="text-muted" style="margin-bottom:12px;">Para registrar el inventario de la semana, el administrador debe estar presente e ingresar su clave.</p>
    <div class="form-group">
      <label>Contraseña de Administrador</label>
      <input type="password" id="invc-admin-pass" placeholder="Clave del administrador" autocomplete="new-password">
    </div>`, async () => {
    const pass = document.getElementById('invc-admin-pass').value;
    if (!pass) { showToast('Escribe la clave del administrador.', 'warning'); return; }
    DOM.btnSubmitGeneric.disabled = true;
    try {
      const res = await fetch('/api/inventario-mensual/autorizar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ admin_password: pass })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Clave incorrecta.');
      autorizacionInventario = { token: d.autorizacion, admin: d.admin };
      closeGenericModal();
      showToast(`Autorizado por ${d.admin}.`, 'success');
      alAutorizar();
    } catch (e) {
      showToast(e.message, 'danger');
      DOM.btnSubmitGeneric.disabled = false;
      const inp = document.getElementById('invc-admin-pass');
      if (inp) { inp.value = ''; inp.focus(); }
    }
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="unlock"></i> Autorizar';
  lucide.createIcons();
  setTimeout(() => document.getElementById('invc-admin-pass')?.focus(), 100);
}

function abrirInventarioCajero() {
  const sel = document.getElementById('invc-mes');
  if (sel && !sel.options.length) {
    // Semana actual y anterior
    sel.innerHTML = opcionesSemanasInventario(2, semanaSugeridaInventario());
    sel.addEventListener('change', () => { if (autorizacionInventario) cargarInventarioCajero(); });
  }
  bloquearInventarioCajero();
  pedirClaveInventario();
}

async function cargarInventarioCajero() {
  const cont = document.getElementById('invc-contenido');
  const mes = document.getElementById('invc-mes')?.value;
  if (!cont || !mes || !autorizacionInventario) return;
  cont.innerHTML = '<div class="loading-cell">Cargando…</div>';
  try {
    const res = await fetch(`/api/inventario-mensual?mes=${encodeURIComponent(mes)}`, {
      headers: { 'x-autorizacion-admin': autorizacionInventario.token }
    });
    const d = await res.json();
    if (res.status === 403 && d.requiere_autorizacion) { bloquearInventarioCajero(); pedirClaveInventario(); return; }
    if (!res.ok) throw new Error(d.error || 'No se pudo cargar el inventario.');
    if (d.cierre && d.cierre.estado === 'cerrado') {
      cont.innerHTML = `
        <div class="invc-bloqueado">
          <div style="font-size:2.5rem;">✅</div>
          <h3>El inventario de ${escHtml(nombreMes(d.mes))} ya está cerrado</h3>
          <p class="text-muted">Lo registró ${escHtml(d.cierre.usuario_nombre || '—')} el ${fechaCorta(d.cierre.cerrado_en)}${d.cierre.autorizado_por ? `, autorizado por ${escHtml(d.cierre.autorizado_por)}` : ''}. El administrador lo revisa.</p>
          <button class="action-btn" id="btn-invc-reabrir"><i data-lucide="rotate-ccw"></i> Volver a hacerlo (clave del administrador)</button>
        </div>`;
      document.getElementById('btn-invc-reabrir').onclick = () => reabrirInventario(d.mes, false, (r) => {
        autorizacionInventario = { token: r.autorizacion, admin: r.admin };
        cargarInventarioCajero();
      });
      lucide.createIcons();
      return;
    }
    pintarFormularioInventario(cont, d, guardarInventarioCajero);
    const aviso = cont.querySelector('.inv-aviso');
    if (aviso) aviso.insertAdjacentHTML('afterbegin', `<div style="margin-bottom:6px;">🔓 Autorizado por <strong>${escHtml(autorizacionInventario.admin)}</strong></div>`);
    cont.dataset.mes = d.mes;
  } catch (e) {
    cont.innerHTML = `<div class="loading-cell">Error: ${escHtml(e.message)}</div>`;
  }
}

async function guardarInventarioCajero(conteos, cerrar) {
  const mes = document.getElementById('invc-contenido')?.dataset.mes;
  if (!autorizacionInventario || !mes) { bloquearInventarioCajero(); pedirClaveInventario(); return; }
  try {
    const res = await fetch('/api/inventario-mensual', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-autorizacion-admin': autorizacionInventario.token },
      body: JSON.stringify({ mes, conteos, cerrar })
    });
    const d = await res.json();
    if (res.status === 403 && d.requiere_autorizacion) {
      // Lo contado sigue en pantalla: con la clave se vuelve a guardar sin perder nada
      showToast('La autorización venció. Pide de nuevo la clave del administrador.', 'warning');
      autorizacionInventario = null;
      pedirClaveInventario(() => guardarInventarioCajero(conteos, cerrar));
      return;
    }
    if (!res.ok) throw new Error(d.error || 'No se pudo guardar.');
    if (cerrar) {
      showToast('Inventario de la semana cerrado. El administrador lo revisará.', 'success');
      await cargarInventarioCajero();
      autorizacionInventario = null; // cerrado: la próxima vez hay que volver a pedir la clave
    } else {
      showToast('Avance guardado.', 'success');
    }
  } catch (e) {
    showToast(e.message, 'danger');
  }
}

// Historial de veces que se volvió a hacer el inventario de la semana (con los totales del cierre anterior)
function htmlReaperturas(lista) {
  if (!lista || !lista.length) return '';
  return `
    <div class="inv-aviso" style="border-color:var(--warning);">
      <strong>🔁 Este inventario se volvió a hacer ${lista.length} ${lista.length === 1 ? 'vez' : 'veces'}:</strong>
      <ul style="margin:6px 0 0 18px; font-size:0.85rem; line-height:1.6;">${lista.map(r => `
        <li>${fechaCorta(r.fecha)} · reabierto por ${escHtml(r.reabierto_por || '—')}, autorizó ${escHtml(r.autorizado_por || '—')}.
          Cierre anterior (${escHtml(r.registrado_por || '—')}): sistema $${numTicket(r.valor_sistema)} · físico $${numTicket(r.valor_contado)} ·
          <span style="color:var(--danger);">faltante -$${numTicket(r.faltante_cop)}</span>${r.ajustado ? (r.ajuste_sin_descontar ? ' · ya se había reajustado el stock (sin descontar)' : ' · ya se había ajustado el stock') : ''}</li>`).join('')}
      </ul>
    </div>`;
}

// Volver a hacer un inventario semanal cerrado: siempre con la clave del administrador
function reabrirInventario(mes, estabaAjustado, alTerminar) {
  openGenericModal('🔒 Volver a hacer el inventario', `
    <p style="margin-bottom:10px;">Se reabrirá el inventario de <strong>${escHtml(nombreMes(mes))}</strong> para volver a contarlo.</p>
    <ul class="text-muted" style="margin:0 0 12px 18px; font-size:0.85rem; line-height:1.5;">
      <li>Lo contado se mantiene, para corregir solo lo que haga falta.</li>
      <li>El cierre anterior queda guardado en el historial.</li>
      ${estabaAjustado ? '<li>El stock ya se había ajustado: ese ajuste se mantiene y el nuevo conteo se compara con el stock actual.</li>' : ''}
    </ul>
    <div class="form-group">
      <label>Contraseña de Administrador</label>
      <input type="password" id="reabrir-admin-pass" placeholder="Clave del administrador" autocomplete="new-password">
    </div>`, async () => {
    const pass = document.getElementById('reabrir-admin-pass').value;
    if (!pass) { showToast('Escribe la clave del administrador.', 'warning'); return; }
    DOM.btnSubmitGeneric.disabled = true;
    try {
      const res = await fetch('/api/inventario-mensual/reabrir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mes, admin_password: pass })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'No se pudo reabrir.');
      closeGenericModal();
      showToast(`Inventario de ${nombreMes(mes)} reabierto (autorizó ${d.admin}).`, 'success');
      alTerminar(d);
    } catch (e) {
      showToast(e.message, 'danger');
      DOM.btnSubmitGeneric.disabled = false;
      const inp = document.getElementById('reabrir-admin-pass');
      if (inp) { inp.value = ''; inp.focus(); }
    }
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="rotate-ccw"></i> Reabrir';
  lucide.createIcons();
  setTimeout(() => document.getElementById('reabrir-admin-pass')?.focus(), 100);
}

// Desde el Cierre Mensual: abrir Cierres → Inventario Semanal en esa semana (o mes, si es un cierre viejo)
window.verInventarioProductoPorProducto = function (periodo) {
  switchView('cierres');
  document.querySelector('[data-cierres-tab="inventario"]')?.click();
  const sel = document.getElementById('inv-mes');
  if (!sel) return;
  if (![...sel.options].some(o => o.value === periodo)) {
    sel.insertAdjacentHTML('beforeend', `<option value="${escHtml(periodo)}">${escHtml(nombreMes(periodo).replace(/^la semana del /, 'Semana del '))}</option>`);
  }
  sel.value = periodo;
  loadInventarioMensual();
};

// ============================================
// FACTURAS EN ESPERA: el pedido se guarda con el nombre del cliente para cobrarlo después.
// Se guardan en el servidor (se ven desde cualquier dispositivo). El stock y la caja se
// mueven solo al cobrar: la venta lleva espera_id y el servidor la quita de la lista.
// ============================================
var facturasEspera = []; // var: renderCart puede usarla antes de que se ejecute esta línea
STATE.esperaActual = null; // { id, nombre, telefono, notas } si el carrito viene de una factura en espera

function totalCarritoYResumen() {
  const resumen = STATE.cart.map(item => {
    const p = STATE.products.find(x => x.id === item.producto_id);
    return `${item.cantidad}x ${p ? p.nombre : 'Producto'}`;
  }).join(', ');
  return { total: calculateCartTotal(), resumen };
}

// Notas de la venta con el nombre del cliente cuando viene de una factura en espera
function notasConCliente(base) {
  const e = STATE.esperaActual;
  return e ? `${base} · Cliente: ${e.nombre}${e.telefono ? ' (' + e.telefono + ')' : ''}` : base;
}

async function cargarFacturasEspera() {
  try {
    const res = await fetch('/api/ventas-espera');
    if (res.ok) {
      const lista = await res.json();
      // Las que ya se cobraron sin internet (en la cola de la tablet) no se muestran,
      // para no cobrarlas dos veces mientras se suben
      const cobradas = new Set(ventasPendientes().map(v => Number(v.payload && v.payload.espera_id)).filter(Boolean));
      facturasEspera = lista.filter(f => !cobradas.has(Number(f.id)));
    }
  } catch (e) { /* sin conexión: se mantiene la lista anterior */ }
  pintarContadorEspera();
}

function pintarContadorEspera() {
  const cont = document.getElementById('espera-count');
  if (cont) cont.textContent = facturasEspera.length;
  const btnVer = document.getElementById('btn-ver-espera');
  if (btnVer) btnVer.classList.toggle('espera-hay', facturasEspera.length > 0);
  const btnPoner = document.getElementById('btn-poner-espera');
  if (btnPoner) btnPoner.disabled = STATE.cart.length === 0;
  const banner = document.getElementById('espera-actual');
  if (banner) {
    const e = STATE.esperaActual;
    banner.style.display = e ? 'flex' : 'none';
    banner.innerHTML = e ? `<span>📋 Factura en espera de <strong>${escHtml(e.nombre)}</strong>${e.telefono ? ' · ' + escHtml(e.telefono) : ''}</span>
      <button type="button" title="Soltar: el carrito deja de estar ligado a esta factura (la factura sigue guardada)" onclick="soltarFacturaEspera()">✕</button>` : '';
  }
}

window.abrirPonerEnEspera = function () {
  if (!STATE.cart.length) { showToast('El carrito está vacío.', 'warning'); return; }
  if (!hayTurnoAbierto()) { avisarSinTurno(); return; }
  if (estaSinConexion()) { alert('Sin conexión. Las facturas en espera necesitan internet para guardarse.'); return; }
  const e = STATE.esperaActual;
  const { total } = totalCarritoYResumen();
  openGenericModal(e ? `Actualizar factura en espera — ${e.nombre}` : 'Poner factura en espera', `
    <p class="text-muted" style="margin-bottom:12px;">El pedido queda guardado con el nombre del cliente para cobrarlo después.
      Total: <strong>$${numTicket(total)} COP</strong>. No descuenta inventario hasta que se cobre.</p>
    <div class="form-group">
      <label>Nombre del cliente *</label>
      <input type="text" id="espera-nombre" maxlength="80" placeholder="Ej: María (la de la toalla azul)" value="${escHtml(e ? e.nombre : '')}">
    </div>
    <div class="form-group">
      <label>Teléfono (opcional)</label>
      <input type="tel" id="espera-telefono" maxlength="30" placeholder="0414 1234567" value="${escHtml(e && e.telefono ? e.telefono : '')}">
    </div>
    <div class="form-group">
      <label>Nota (opcional)</label>
      <input type="text" id="espera-notas" maxlength="300" placeholder="Ej: paga al salir del entrenamiento" value="${escHtml(e && e.notas ? e.notas : '')}">
    </div>`, async () => {
    const nombre = document.getElementById('espera-nombre').value.trim();
    if (!nombre) { showToast('Escribe el nombre del cliente.', 'warning'); document.getElementById('espera-nombre').focus(); return; }
    const datos = {
      nombre,
      telefono: document.getElementById('espera-telefono').value.trim(),
      notas: document.getElementById('espera-notas').value.trim(),
      items: JSON.parse(JSON.stringify(STATE.cart)),
      ...totalCarritoYResumen()
    };
    DOM.btnSubmitGeneric.disabled = true;
    try {
      let res = await fetch(e ? `/api/ventas-espera/${e.id}` : '/api/ventas-espera', {
        method: e ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      if (e && res.status === 404) {
        // La factura original ya no existe (se eliminó en otro dispositivo): se guarda como nueva
        res = await fetch('/api/ventas-espera', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos) });
      }
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'No se pudo guardar.');
      closeGenericModal();
      STATE.cart = [];
      STATE.esperaActual = null;
      renderCart();
      showToast(`Factura de ${nombre} puesta en espera.`, 'success');
      cargarFacturasEspera();
    } catch (err) {
      showToast(err.message, 'danger');
      DOM.btnSubmitGeneric.disabled = false;
    }
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="pause-circle"></i> Poner en espera';
  lucide.createIcons();
  setTimeout(() => document.getElementById('espera-nombre')?.focus(), 100);
};

window.verFacturasEspera = async function () {
  await cargarFacturasEspera();
  const filas = facturasEspera.map(f => `
    <div class="espera-card">
      <div class="espera-card-head">
        <strong>${escHtml(f.nombre)}</strong>
        <span class="font-outfit">$${numTicket(f.total)}</span>
      </div>
      ${f.telefono ? `<div class="text-muted" style="font-size:0.8rem;">📞 ${escHtml(f.telefono)}</div>` : ''}
      <div style="font-size:0.85rem; margin:4px 0;">${escHtml(f.resumen || '')}</div>
      ${f.notas ? `<div class="text-muted" style="font-size:0.8rem;">📝 ${escHtml(f.notas)}</div>` : ''}
      <div class="espera-card-pie">
        <span class="text-muted" style="font-size:0.75rem;">${fechaCorta(f.actualizado_en || f.creado_en)} · ${escHtml(f.usuario_nombre || '—')}</span>
        <span style="display:flex; gap:6px;">
          <button class="action-btn btn-mini" style="background:var(--danger); color:#fff; border:none;" onclick="eliminarFacturaEspera(${f.id})">Eliminar</button>
          <button class="action-btn btn-primary btn-mini" onclick="retomarFacturaEspera(${f.id})">Retomar</button>
        </span>
      </div>
    </div>`).join('');
  openGenericModal(`Facturas en espera (${facturasEspera.length})`,
    filas || '<p class="text-muted" style="text-align:center; padding:20px;">No hay facturas en espera.</p>', () => closeGenericModal());
  DOM.btnSubmitGeneric.textContent = 'Cerrar';
};

window.retomarFacturaEspera = function (id) {
  const f = facturasEspera.find(x => x.id === id);
  if (!f) return;
  if (STATE.cart.length && !(STATE.esperaActual && STATE.esperaActual.id === id)) {
    if (!confirm('El carrito actual tiene productos y se reemplazará por la factura de ' + f.nombre + '.\n\nSi quieres conservarlo, cancela y ponlo en espera primero. ¿Continuar?')) return;
  }
  const items = (f.items || []).filter(it => STATE.products.some(p => p.id === it.producto_id));
  if (items.length < (f.items || []).length) showToast('Algún producto de la factura ya no está en el catálogo y se quitó.', 'warning');
  STATE.cart = items;
  STATE.esperaActual = { id: f.id, nombre: f.nombre, telefono: f.telefono, notas: f.notas };
  closeGenericModal();
  renderCart();
  showToast(`Factura de ${f.nombre} en el carrito: puedes agregar productos o cobrarla.`, 'success');
};

window.eliminarFacturaEspera = async function (id) {
  const f = facturasEspera.find(x => x.id === id);
  if (!f || !confirm(`¿Eliminar la factura en espera de ${f.nombre} ($${numTicket(f.total)})?\n\nNo se cobra nada: solo se borra de la lista.`)) return;
  try {
    const res = await fetch(`/api/ventas-espera/${id}`, { method: 'DELETE' });
    const d = await res.json();
    if (!res.ok && !d.no_existe) throw new Error(d.error || 'No se pudo eliminar.');
    if (STATE.esperaActual && STATE.esperaActual.id === id) STATE.esperaActual = null;
    showToast('Factura en espera eliminada.', 'success');
    verFacturasEspera();
  } catch (e) {
    showToast(e.message, 'danger');
  }
};

window.soltarFacturaEspera = function () {
  STATE.esperaActual = null;
  pintarContadorEspera();
};

// Se cobró la factura que estaba en el carrito: el servidor ya la quitó de la lista
function ventaCobradaDesdeEspera() {
  const e = STATE.esperaActual;
  if (!e) return;
  STATE.esperaActual = null;
  titulosRecibo('¡Venta Procesada!', `Cliente: ${e.nombre}`);
  facturasEspera = facturasEspera.filter(f => f.id !== e.id);
  pintarContadorEspera();
  setTimeout(cargarFacturasEspera, 800);
}

// Otras tablets pueden poner facturas en espera: se refresca el contador cada minuto
setInterval(() => {
  if (!estaSinConexion() && sessionStorage.getItem('bf360_auth') && hayTurnoAbierto()) cargarFacturasEspera();
}, 60000);

// ============================================
// RESPALDO DE DATOS (Tesorería, solo administrador)
// ============================================
async function cargarEstadoRespaldo() {
  const card = document.getElementById('respaldo-card');
  if (!card) return;
  try {
    const res = await fetch('/api/respaldo/estado');
    if (!res.ok) { card.style.display = 'none'; return; } // no es administrador
    const d = await res.json();
    card.style.display = '';
    const partes = [];
    if (d.activado && d.destino) partes.push(`Cada noche (desde las ${d.hora}) se envía una copia de todos los datos por WhatsApp al ${escHtml(d.destino)}.`);
    else partes.push('El respaldo automático por WhatsApp no tiene número configurado (Cuentas por Cobrar → WhatsApp, resumen semanal).');
    partes.push(d.ultimo_envio ? `Último enviado: <strong>${escHtml(d.ultimo_envio.split('-').reverse().join('/'))}</strong>.` : 'Todavía no se ha enviado ninguno.');
    if (!d.whatsapp_conectado) partes.push('<span style="color:var(--warning);">WhatsApp no está conectado ahora.</span>');
    document.getElementById('respaldo-estado').innerHTML = partes.join(' ');
    lucide.createIcons();
  } catch (e) { card.style.display = 'none'; }
}

window.descargarRespaldo = async function () {
  const btn = document.getElementById('btn-descargar-respaldo');
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i data-lucide="loader"></i> Generando…';
  lucide.createIcons();
  try {
    const res = await fetch('/api/backup');
    if (!res.ok) throw new Error((await res.text()) || 'No se pudo generar el respaldo.');
    const nombre = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || `respaldo_fit360_${localDateStr()}.json.gz`;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    showToast('Respaldo descargado. Guárdalo en un lugar seguro (Drive, correo…).', 'success');
  } catch (e) {
    showToast(e.message, 'danger');
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
    lucide.createIcons();
  }
};

// ============================================
// VENTAS A CRÉDITO CON NOMBRE (reportes y tickets): quién quedó debiendo
// ============================================
function pintarCreditosReporte(id, creditos, detallado) {
  const sec = document.getElementById(id);
  if (!sec) return;
  if (!creditos || !creditos.ventas.length) { sec.style.display = 'none'; return; }
  const fmt = (v) => numTicket(v);
  const total = creditos.ventas.reduce((s, v) => s + v.monto, 0);
  const resumen = `
    <table class="data-table"><thead><tr><th>Cliente</th><th>Ventas</th><th>A crédito en estas fechas</th><th>Debe hoy (total)</th></tr></thead>
      <tbody>${creditos.por_cliente.map(c => `
        <tr><td><strong>${escHtml(c.cliente)}</strong></td><td>${c.ventas}</td>
          <td class="font-outfit" style="color:var(--warning);">$${fmt(c.total)}</td>
          <td class="font-outfit">${c.debe_hoy !== null ? '$' + fmt(c.debe_hoy) : '—'}</td></tr>`).join('')}
      </tbody>
      <tfoot><tr><td><strong>Total</strong></td><td>${creditos.ventas.length}</td><td class="font-outfit"><strong>$${fmt(total)}</strong></td><td></td></tr></tfoot>
    </table>`;
  const detalle = detallado ? `
    <table class="data-table" style="margin-top:10px;"><thead><tr><th>Hora</th><th>Cliente</th><th>Venta</th><th>Productos</th><th>Monto</th></tr></thead>
      <tbody>${creditos.ventas.map(v => `
        <tr><td style="white-space:nowrap;">${escHtml(v.fecha)}</td><td>${escHtml(v.cliente)}</td><td>#${v.venta_id}</td>
          <td>${escHtml(v.productos || '—')}</td><td class="font-outfit">$${fmt(v.monto)}</td></tr>`).join('')}
      </tbody></table>` : '';
  sec.querySelector('.creditos-reporte').innerHTML = `<div class="data-table-wrapper">${resumen}${detalle}</div>`;
  sec.style.display = '';
  lucide.createIcons();
}

function htmlCreditosTicket(porCliente) {
  if (!porCliente || !porCliente.length) return '';
  return `<div class="ctd-creditos">${porCliente.map(c =>
    `<div class="ctd-row"><span>• ${escHtml(c.cliente)}${c.ventas > 1 ? ` (${c.ventas} ventas)` : ''}</span><strong class="ctd-mono">$${numTicket(c.total)}</strong></div>`).join('')}</div>`;
}

// ============================================
// MONTOS ESCRITOS A MANO: se leen con o sin puntos de miles y se muestran con puntos y en
// palabras, para que no se confunda $50 con $50.000. En pesos, menos de $1.000 da aviso.
// ============================================
function leerMonto(txt) {
  let s = String(txt ?? '').trim().replace(/[^\d.,]/g, '');
  if (!s) return 0;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');      // 3.226,45 o 3226,45
  else if ((s.match(/\./g) || []).length > 1) {                           // 1.250.000 o 4.838.71
    const partes = s.split('.');
    const ultima = partes.pop();
    s = partes.join('') + (ultima.length <= 2 ? '.' : '') + ultima;       // ".71" al final = céntimos
  }
  else if (/\.\d{3}$/.test(s)) s = s.replace('.', '');                   // 50.000 = cincuenta mil
  const n = parseFloat(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

function numeroEnLetras(n) {
  n = Math.floor(Math.abs(n));
  if (n === 0) return 'cero';
  const U = ['', 'un', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince',
    'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiún', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco',
    'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
  const D = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
  const C = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];
  const menor1000 = (x) => {
    if (x === 100) return 'cien';
    const c = Math.floor(x / 100), r = x % 100;
    let t = c ? C[c] : '';
    if (r) t += (t ? ' ' : '') + (r < 30 ? U[r] : D[Math.floor(r / 10)] + (r % 10 ? ' y ' + U[r % 10] : ''));
    return t;
  };
  const millones = Math.floor(n / 1e6), miles = Math.floor((n % 1e6) / 1000), resto = n % 1000;
  const partes = [];
  if (millones) partes.push(millones === 1 ? 'un millón' : menor1000(millones) + ' millones');
  if (miles) partes.push(miles === 1 ? 'mil' : menor1000(miles) + ' mil');
  if (resto) partes.push(menor1000(resto));
  return partes.join(' ');
}

function fmtMontoMoneda(v, moneda) {
  const dec = moneda === 'COP' ? 0 : 2;
  const t = (Number(v) || 0).toLocaleString('de-DE', { minimumFractionDigits: moneda === 'COP' ? 0 : (Number.isInteger(v) ? 0 : 2), maximumFractionDigits: dec });
  return moneda === 'COP' ? `$${t}` : moneda === 'VES' ? `Bs ${t}` : `US$${t}`;
}

function montoEnPalabras(v, moneda) {
  if (!v) return '';
  const entero = Math.floor(v), cents = Math.round((v - entero) * 100);
  if (moneda === 'COP') return `${numeroEnLetras(entero)} pesos`;
  if (moneda === 'VES') return `${numeroEnLetras(entero)} bolívar${entero === 1 ? '' : 'es'}${cents ? ` con ${cents} céntimos` : ''}`;
  return `${numeroEnLetras(entero)} dólar${entero === 1 ? '' : 'es'}${cents ? ` con ${cents} centavos` : ''}`;
}

// Un solo monto así de alto es raro (el Pago Móvil más grande hasta hoy fue de Bs 14.193 y el
// Binance de US$24): casi siempre es que se olvidó la coma de los céntimos (483871 por 4.838,71).
const MONTO_RARO = { VES: 50000, USD: 200 };

// Le pone a un campo de monto la ayuda visual: monto con puntos, en palabras y el aviso de ceros
// (o de coma olvidada). alCambiar(valor) se llama con el número leído cada vez que cambia.
function conAyudaMonto(input, moneda, ayuda, alCambiar) {
  if (!input || !ayuda) return;
  const pintar = () => {
    const v = leerMonto(input.value);
    const palabras = montoEnPalabras(v, moneda);
    let html = v ? `<span class="monto-eco">= ${fmtMontoMoneda(v, moneda)}</span>${palabras ? ` <span class="monto-palabras">(${palabras})</span>` : ''}` : '';
    if (moneda === 'COP' && v > 0 && v < 1000) {
      html += `<div class="monto-aviso">⚠️ ¿Escribiste ${fmtMontoMoneda(v, 'COP')} pesos? El billete más pequeño es de $1.000.
        <button type="button" class="action-btn btn-mini monto-corregir" data-valor="${v * 1000}">Sí, son ${fmtMontoMoneda(v * 1000, 'COP')}</button></div>`;
    } else if (MONTO_RARO[moneda] && v >= MONTO_RARO[moneda]) {
      const conComa = Number.isInteger(v) ? v / 100 : null;
      html += `<div class="monto-aviso">⚠️ ¿${fmtMontoMoneda(v, moneda)}? Es una cifra muy alta. ¿Se te olvidó la coma de los ${moneda === 'VES' ? 'céntimos' : 'centavos'}?
        ${conComa ? `<button type="button" class="action-btn btn-mini monto-corregir" data-valor="${conComa}">Sí, son ${fmtMontoMoneda(conComa, moneda)}</button>` : ''}</div>`;
    }
    ayuda.innerHTML = html;
    const fix = ayuda.querySelector('.monto-corregir');
    if (fix) fix.onclick = () => { input.value = Number(fix.dataset.valor).toLocaleString('de-DE', { maximumFractionDigits: 2 }); pintar(); };
    if (alCambiar) alCambiar(v);
  };
  input.oninput = pintar;
  input.onblur = () => { const v = leerMonto(input.value); if (v) input.value = v.toLocaleString('de-DE', { maximumFractionDigits: 2 }); };
  pintar();
}

// Fondo al abrir el turno
conAyudaMonto(document.getElementById('turno-fondo'), 'COP', document.getElementById('turno-fondo-ayuda'));
conAyudaMonto(document.getElementById('turno-fondo-usd'), 'USD', document.getElementById('turno-fondo-usd-ayuda'));

// ============================================
// CIERRE DE CAJA A CIEGAS: el cajero no ve lo que dice el sistema. Los pagos digitales se
// agregan uno por uno (el sistema los suma) y el efectivo se escribe en total. Antes de
// cerrar, el servidor dice QUÉ métodos no cuadran (sin decir por cuánto) para revisarlos una vez.
// ============================================
const METODOS_CIEGO = [
  { metodo: 'Pago Móvil', clave: 'pago-movil', moneda: 'VES', lista: true, nombre: 'Pago Móvil', icono: 'smartphone', ayuda: 'Agrega cada Pago Móvil que te llegó' },
  { metodo: 'Bancolombia', clave: 'bancolombia', moneda: 'COP', lista: true, nombre: 'Bancolombia', icono: 'building-2', ayuda: 'Agrega cada transferencia que te llegó' },
  { metodo: 'Binance', clave: 'binance', moneda: 'USD', lista: true, nombre: 'Binance', icono: 'bitcoin', ayuda: 'Agrega cada pago que te llegó' },
  { metodo: 'Efectivo COP', clave: 'pesos', moneda: 'COP', lista: false, nombre: 'Pesos en efectivo', icono: 'banknote', ayuda: 'Total contado, sin el fondo' },
  { metodo: 'Efectivo USD', clave: 'usd', moneda: 'USD', lista: false, nombre: 'Dólares en efectivo', icono: 'dollar-sign', ayuda: 'Total contado, sin el fondo' }
];
let arqueoCiego = null;      // { ventas: { metodo: [montos] }, abonos: {...} }
let ultimoDetalleArqueo = null;

function montarArqueoCiego() {
  arqueoCiego = { ventas: {}, abonos: {} };
  ultimoDetalleArqueo = null;
  const revision = document.getElementById('cc-revision');
  if (revision) { revision.style.display = 'none'; revision.innerHTML = ''; }
  const btn = document.getElementById('btn-confirm-cierre');
  if (btn) { delete btn.dataset.revisado; btn.disabled = false; btn.innerHTML = '<i data-lucide="check-square"></i> Confirmar Cierre'; }
  const abonos = document.getElementById('cc-hubo-abonos');
  const wrapAbonos = document.getElementById('cc-arqueo-abonos-wrap');
  if (abonos) {
    abonos.checked = false;
    abonos.onchange = () => { wrapAbonos.style.display = abonos.checked ? '' : 'none'; recalcArqueoCiego(); };
  }
  if (wrapAbonos) wrapAbonos.style.display = 'none';
  ['ventas', 'abonos'].forEach(seccion => {
    const cont = document.getElementById(`cc-arqueo-${seccion}`);
    if (!cont) return;
    cont.innerHTML = METODOS_CIEGO.map(m => `
      <div class="arqueo-metodo" data-seccion="${seccion}" data-metodo="${m.metodo}">
        <div class="arqueo-metodo-head">
          <span><i data-lucide="${m.icono}"></i> ${m.nombre} <small>(${m.moneda === 'VES' ? 'Bs' : m.moneda})</small></span>
          <span class="arqueo-sub"></span>
        </div>
        <div class="arqueo-ayuda">${m.ayuda}</div>
        <div class="arqueo-filas"></div>
        ${m.lista ? '<button type="button" class="action-btn btn-mini arqueo-agregar"><i data-lucide="plus"></i> Agregar pago</button>' : ''}
      </div>`).join('');
    cont.querySelectorAll('.arqueo-metodo').forEach(card => {
      const m = METODOS_CIEGO.find(x => x.metodo === card.dataset.metodo);
      arqueoCiego[seccion][m.metodo] = [];
      if (m.lista) card.querySelector('.arqueo-agregar').onclick = () => agregarFilaArqueo(card, m, seccion, true);
      else agregarFilaArqueo(card, m, seccion, false);
    });
  });
  recalcArqueoCiego();
  lucide.createIcons();
}

function agregarFilaArqueo(card, m, seccion, enfocar) {
  const filas = card.querySelector('.arqueo-filas');
  const fila = document.createElement('div');
  fila.className = 'arqueo-fila';
  fila.innerHTML = `
    <span class="arqueo-mon">${m.moneda === 'COP' ? '$' : m.moneda === 'VES' ? 'Bs' : 'US$'}</span>
    <input type="text" inputmode="decimal" placeholder="${m.lista ? 'Monto del pago' : 'Total'}" autocomplete="off">
    ${m.lista ? '<button type="button" class="arqueo-quitar" title="Quitar este pago"><i data-lucide="x"></i></button>' : ''}
    <div class="monto-ayuda"></div>`;
  filas.appendChild(fila);
  const input = fila.querySelector('input');
  const leerTodo = () => {
    arqueoCiego[seccion][m.metodo] = [...filas.querySelectorAll('input')].map(i => leerMonto(i.value));
    recalcArqueoCiego();
  };
  conAyudaMonto(input, m.moneda, fila.querySelector('.monto-ayuda'), leerTodo);
  const quitar = fila.querySelector('.arqueo-quitar');
  if (quitar) quitar.onclick = () => { fila.remove(); leerTodo(); };
  lucide.createIcons();
  if (enfocar) input.focus();
}

// Suma de cada método -> campos ocultos que lee el cierre (cc-dec-*), y subtotal visible
function recalcArqueoCiego() {
  if (!arqueoCiego) return;
  const hayAbonos = document.getElementById('cc-hubo-abonos')?.checked;
  ['ventas', 'abonos'].forEach(seccion => {
    METODOS_CIEGO.forEach(m => {
      const montos = (arqueoCiego[seccion][m.metodo] || []).filter(v => v > 0);
      const total = seccion === 'abonos' && !hayAbonos ? 0 : montos.reduce((s, v) => s + v, 0);
      const oculto = document.getElementById(`cc-dec-${seccion === 'abonos' ? 'abono-' : ''}${m.clave}`);
      if (oculto) oculto.value = String(Math.round(total * 100) / 100);
      const sub = document.querySelector(`.arqueo-metodo[data-seccion="${seccion}"][data-metodo="${m.metodo}"] .arqueo-sub`);
      if (sub) sub.textContent = m.lista
        ? `${montos.length} pago${montos.length === 1 ? '' : 's'} · ${fmtMontoMoneda(total, m.moneda)}`
        : (total ? fmtMontoMoneda(total, m.moneda) : '');
    });
  });
}

function declaradoArqueoCiego() {
  const hayAbonos = document.getElementById('cc-hubo-abonos')?.checked;
  const out = { ventas: {}, abonos: {} };
  ['ventas', 'abonos'].forEach(seccion => METODOS_CIEGO.forEach(m => {
    const montos = (arqueoCiego?.[seccion]?.[m.metodo] || []).filter(v => v > 0);
    out[seccion][m.metodo] = seccion === 'abonos' && !hayAbonos ? 0 : montos.reduce((s, v) => s + v, 0);
  }));
  return out;
}

// Devuelve la lista de métodos que no cuadran ([] si todo cuadra) o null si no se pudo verificar
async function verificarArqueoCiego() {
  try {
    const res = await fetch('/api/caja/verificar-arqueo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(declaradoArqueoCiego())
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo revisar el cierre.');
    return d.revisar || [];
  } catch (e) {
    alert('Error: ' + e.message);
    return null;
  }
}

function mostrarRevisionArqueo(revisar) {
  const nombre = (r) => `${(METODOS_CIEGO.find(m => m.metodo === r.metodo) || {}).nombre || r.metodo}${r.seccion === 'abonos' ? ' (abonos)' : ''}`;
  document.querySelectorAll('.arqueo-metodo').forEach(c => c.classList.remove('arqueo-revisar'));
  revisar.forEach(r => document.querySelector(`.arqueo-metodo[data-seccion="${r.seccion}"][data-metodo="${r.metodo}"]`)?.classList.add('arqueo-revisar'));
  if (revisar.some(r => r.seccion === 'abonos')) {
    const chk = document.getElementById('cc-hubo-abonos');
    if (chk && !chk.checked) { chk.checked = true; chk.onchange(); }
  }
  const box = document.getElementById('cc-revision');
  box.innerHTML = `⚠️ <strong>Revisa antes de cerrar.</strong> No cuadra: ${revisar.map(nombre).join(', ')}.
    Mira otra vez la app del banco o vuelve a contar. Si ya lo revisaste y está bien, toca <strong>Cerrar de todos modos</strong>.`;
  box.style.display = '';
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function detalleArqueoCiego(revisar) {
  const hayAbonos = document.getElementById('cc-hubo-abonos')?.checked;
  const det = { ventas: {}, abonos: {}, no_cuadraba: revisar || [] };
  ['ventas', 'abonos'].forEach(seccion => {
    if (seccion === 'abonos' && !hayAbonos) return;
    METODOS_CIEGO.forEach(m => {
      const montos = (arqueoCiego?.[seccion]?.[m.metodo] || []).filter(v => v > 0);
      if (montos.length) det[seccion][m.metodo] = montos;
    });
  });
  return det;
}

// Ticket: lo que el cajero agregó uno por uno y si el sistema le avisó que no cuadraba
function htmlDetalleDeclarado(det) {
  if (!det || (!Object.keys(det.ventas || {}).length && !Object.keys(det.abonos || {}).length)) return '';
  const moneda = (metodo) => (METODOS_CIEGO.find(m => m.metodo === metodo) || {}).moneda || 'COP';
  const filas = (seccion, titulo) => Object.entries(det[seccion] || {}).map(([metodo, montos]) => {
    const lista = Array.isArray(montos) ? montos : [montos];
    const total = lista.reduce((s, v) => s + (Number(v) || 0), 0);
    const detalle = lista.length > 1 ? lista.map(v => fmtMontoMoneda(v, moneda(metodo))).join(' + ') + ' = ' : '';
    return `<div class="ctd-row"><span>${escHtml(metodo)}${titulo}</span><strong class="ctd-mono" style="text-align:right;">${detalle}${fmtMontoMoneda(total, moneda(metodo))}</strong></div>`;
  }).join('');
  const aviso = (det.no_cuadraba || []).length
    ? `<div class="ctd-row" style="font-size:12px;"><span style="color:var(--warning);">⚠️ Al cerrar, el sistema le avisó que no cuadraba: ${det.no_cuadraba.map(r => escHtml(r.metodo) + (r.seccion === 'abonos' ? ' (abonos)' : '')).join(', ')}</span></div>`
    : '';
  return `
    <section class="ctd-card">
      <div class="ctd-card-head"><span class="ctd-card-icon ctd-icon-cyan"><i data-lucide="list-plus"></i></span><span class="ctd-card-title">Lo que escribió el cajero</span></div>
      ${filas('ventas', '')}${filas('abonos', ' (abonos)')}
      ${aviso}
    </section>`;
}

// ============================================
// DEUDAS POR ANTIGÜEDAD: quién debe y desde cuándo (cada compra cuenta desde su día)
// ============================================
async function loadAntiguedad() {
  const tbody = document.getElementById('tbody-antiguedad');
  const tramosBox = document.getElementById('antiguedad-tramos');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="6" class="loading-cell">Cargando…</td></tr>';
  try {
    const res = await fetch('/api/clientes/antiguedad');
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo cargar.');
    const color = (dias) => dias === null ? 'antig-vieja' : dias > 60 ? 'antig-vieja' : dias > 30 ? 'antig-media' : dias > 15 ? 'antig-alerta' : 'antig-ok';
    tramosBox.innerHTML = d.tramos.map((x, i) => (i === 4 && !x.compras) ? '' : `
      <div class="antig-tramo antig-t${i}">
        <span>${escHtml(x.nombre)}</span>
        <strong>${fmtMontoMoneda(x.total, 'COP')}</strong>
        <small>${x.compras} compra${x.compras === 1 ? '' : 's'}</small>
      </div>`).join('');
    tbody.innerHTML = d.clientes.length ? d.clientes.map(c => `
      <tr>
        <td><strong>${escHtml(c.nombre)}</strong>${c.telefono ? `<br><small class="text-muted">${escHtml(c.telefono)}</small>` : ''}</td>
        <td class="font-outfit">${fmtMontoMoneda(c.debe, 'COP')}</td>
        <td>${escHtml(c.desde_txt || '—')}</td>
        <td><span class="antig-dias ${color(c.dias)}">${c.dias === null ? 'Antes' : c.dias + ' días'}</span></td>
        <td>${c.compras}</td>
        <td><button class="table-btn btn-detail" onclick="verClienteDesdeAntiguedad(${c.id})"><i data-lucide="eye" style="width:12px; height:12px;"></i> Ver</button></td>
      </tr>`).join('') : '<tr><td colspan="6" class="loading-cell">Nadie debe nada. 🎉</td></tr>';
    lucide.createIcons();
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="6" class="loading-cell">${escHtml(e.message)}</td></tr>`;
  }
}
window.verClienteDesdeAntiguedad = function(id) {
  document.querySelector('[data-cred-tab="clientes"]')?.click();
  loadClientDetail(id);
  setTimeout(() => document.getElementById('client-detail-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 400);
};
document.getElementById('btn-antiguedad-cargar')?.addEventListener('click', loadAntiguedad);

// ============================================
// DEUDAS PASADAS A PÉRDIDAS (solo administrador)
// ============================================
function esAdminPerdidas() {
  try {
    const p = JSON.parse(sessionStorage.getItem('bf360_auth') || '{}').permisos || [];
    return p.includes('all') || p.includes('admin');
  } catch (e) { return false; }
}
function mostrarTabPerdidas() {
  const tab = document.getElementById('tab-cred-perdidas');
  if (tab) tab.style.display = esAdminPerdidas() ? '' : 'none';
}

function showPasarAPerdidasModal(clientId, nombre, saldo) {
  openGenericModal(`Pasar a pérdidas — ${nombre}`, `
    <div class="perdida-aviso">
      Debe <strong>${fmtMontoMoneda(saldo, 'COP')}</strong>. Si no lo va a pagar, esta deuda:
      <ul style="margin:6px 0 0 18px;">
        <li>deja de sumar en <strong>cuentas por cobrar</strong> y en los recordatorios de WhatsApp,</li>
        <li>queda en la lista de <strong>Pérdidas</strong> con su nombre y el monto,</li>
        <li><strong>no se borra</strong>: sus compras siguen en el historial. Si después paga, se puede recuperar.</li>
      </ul>
    </div>
    <div class="form-group"><label>Motivo (opcional)</label><input type="text" id="inp-perdida-motivo" maxlength="300" placeholder="Ej: No contesta, se fue del gimnasio"></div>
  `, async () => {
    DOM.btnSubmitGeneric.disabled = true;
    try {
      const res = await fetch(`/api/clientes/${clientId}/perdida`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: document.getElementById('inp-perdida-motivo').value })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'No se pudo pasar a pérdidas.');
      showToast(`${nombre}: ${fmtMontoMoneda(d.monto_cop, 'COP')} pasó a pérdidas.`, 'success');
      closeGenericModal();
      loadClientesData();
      loadClientDetail(clientId);
    } catch (e) {
      showToast(e.message, 'danger');
      DOM.btnSubmitGeneric.disabled = false;
    }
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="user-x"></i> Sí, pasar a pérdidas';
  lucide.createIcons();
}
window.showPasarAPerdidasModal = showPasarAPerdidasModal;

async function loadPerdidas() {
  const tbody = document.getElementById('tbody-perdidas');
  const totalBox = document.getElementById('perdidas-total');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5" class="loading-cell">Cargando…</td></tr>';
  try {
    const res = await fetch('/api/perdidas');
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo cargar.');
    loadPerdidas.lista = d.perdidas;
    totalBox.innerHTML = `<span>Total en pérdidas:</span><strong>${fmtMontoMoneda(d.total, 'COP')}</strong><small>${d.cantidad} deuda${d.cantidad === 1 ? '' : 's'} sin cobrar</small>`;
    tbody.innerHTML = d.perdidas.length ? d.perdidas.map(p => `
      <tr class="${p.recuperada ? 'perdida-recuperada' : ''}">
        <td><strong>${escHtml(p.nombre)}</strong>${p.telefono ? `<br><small class="text-muted">${escHtml(p.telefono)}</small>` : ''}</td>
        <td class="font-outfit">${fmtMontoMoneda(p.monto_cop, 'COP')}</td>
        <td>${escHtml(p.fecha_txt || '—')}${p.usuario ? `<br><small class="text-muted">${escHtml(p.usuario)}</small>` : ''}</td>
        <td>${escHtml(p.motivo || '—')}</td>
        <td>${p.recuperada
          ? `<span class="status-pill status-ok">Recuperada ${escHtml(p.recuperada_txt)}</span>`
          : `<div class="table-actions">
              <button class="table-btn btn-detail" onclick="verClienteDesdeAntiguedad(${p.cliente_id})"><i data-lucide="eye" style="width:12px; height:12px;"></i> Ver</button>
              <button class="table-btn" style="background:var(--warning); color:#000;" onclick="recuperarPerdida(${p.id})"><i data-lucide="undo-2" style="width:12px; height:12px;"></i> Recuperar</button>
            </div>`}</td>
      </tr>`).join('') : '<tr><td colspan="5" class="loading-cell">No hay deudas en pérdidas.</td></tr>';
    lucide.createIcons();
  } catch (e) {
    totalBox.innerHTML = '';
    tbody.innerHTML = `<tr><td colspan="5" class="loading-cell">${escHtml(e.message)}</td></tr>`;
  }
}
window.recuperarPerdida = function(id) {
  const p = (loadPerdidas.lista || []).find(x => x.id === id);
  if (!p) return;
  const nombre = p.nombre, monto = p.monto_cop;
  openGenericModal(`Recuperar deuda — ${nombre}`, `
    <p>${escHtml(nombre)} vuelve a deber <strong>${fmtMontoMoneda(monto, 'COP')}</strong>: sale de la lista de pérdidas y se le puede cobrar con <strong>Abonar</strong>.</p>
  `, async () => {
    DOM.btnSubmitGeneric.disabled = true;
    try {
      const res = await fetch(`/api/perdidas/${id}/recuperar`, { method: 'POST' });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'No se pudo recuperar.');
      showToast(`${nombre} vuelve a deber ${fmtMontoMoneda(d.monto_cop, 'COP')}.`, 'success');
      closeGenericModal();
      loadPerdidas();
      loadClientesData();
    } catch (e) {
      showToast(e.message, 'danger');
      DOM.btnSubmitGeneric.disabled = false;
    }
  });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="undo-2"></i> Sí, recuperar';
  lucide.createIcons();
};
document.getElementById('btn-perdidas-cargar')?.addEventListener('click', loadPerdidas);

// ============================================
// ERRORES DE CIERRE POR CAJERO
// ============================================
async function loadErroresCierre() {
  const tbody = document.getElementById('tbody-errores');
  const desdeEl = document.getElementById('errores-desde');
  const hastaEl = document.getElementById('errores-hasta');
  if (!tbody) return;
  const q = new URLSearchParams();
  if (desdeEl.value) q.set('desde', desdeEl.value);
  if (hastaEl.value) q.set('hasta', hastaEl.value);
  tbody.innerHTML = '<tr><td colspan="9" class="loading-cell">Cargando…</td></tr>';
  try {
    const res = await fetch('/api/reportes/errores-cierre?' + q.toString());
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo cargar.');
    desdeEl.value = d.desde;
    hastaEl.value = d.hasta;
    if (!d.cajeros.length) { tbody.innerHTML = '<tr><td colspan="9" class="loading-cell">No hay cierres en esas fechas.</td></tr>'; return; }
    tbody.innerHTML = d.cajeros.map((c, i) => `
      <tr class="errores-fila" onclick="document.getElementById('errores-det-${i}').classList.toggle('abierto')">
        <td><strong>${escHtml(c.cajero)}</strong></td>
        <td>${c.cierres}</td>
        <td><span class="antig-dias ${c.porcentaje_error >= 30 ? 'antig-vieja' : c.porcentaje_error >= 15 ? 'antig-media' : 'antig-ok'}">${c.con_diferencia} (${c.porcentaje_error}%)</span></td>
        <td class="font-outfit" style="color:var(--danger)">${c.faltante ? '-' + fmtMontoMoneda(c.faltante, 'COP') : '—'}</td>
        <td class="font-outfit" style="color:var(--warning)">${c.sobrante ? '+' + fmtMontoMoneda(c.sobrante, 'COP') : '—'}</td>
        <td>${c.avisos}</td>
        <td>${c.fondo_incompleto}</td>
        <td>${c.nevera_con_diferencia}</td>
        <td>${c.metodos.length ? c.metodos.slice(0, 3).map(m => `${escHtml(m.metodo)} (${m.veces})`).join(', ') : '—'}</td>
      </tr>
      <tr class="errores-detalle" id="errores-det-${i}"><td colspan="9">${
        c.turnos.filter(x => x.problema).map(x => `
          <div class="errores-turno">
            <span>${escHtml(x.fecha)} · ${escHtml(x.turno || '')}</span>
            <span class="font-outfit" style="color:${x.diferencia < 0 ? 'var(--danger)' : 'var(--warning)'}">${Math.abs(x.diferencia) >= d.umbral ? (x.diferencia < 0 ? '-' : '+') + fmtMontoMoneda(Math.abs(x.diferencia), 'COP') : 'caja cuadró'}</span>
            <span class="text-muted">${x.avisos.length ? 'Avisó: ' + escHtml(x.avisos.join(', ')) : ''}${x.fondo_completo ? '' : ' · Fondo incompleto'}</span>
            <span style="display:flex; gap:6px;"><button class="table-btn btn-detail" onclick="event.stopPropagation(); verTicketTurno(${x.id}, '${x.fecha}')">Ver ticket</button>
            <button class="table-btn" style="background:var(--warning); color:#000;" onclick="event.stopPropagation(); abrirRevisionCierre(${x.id})">Revisar</button></span>
          </div>`).join('') || '<span class="text-muted">Sin turnos con problemas.</span>'
      }</td></tr>`).join('');
    lucide.createIcons();
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="9" class="loading-cell">${escHtml(e.message)}</td></tr>`;
  }
}
document.getElementById('btn-errores-cargar')?.addEventListener('click', loadErroresCierre);

// ============================================
// REVISIÓN DEL CIERRE (administrador): qué pasó de verdad en un cierre que no cuadró
// ============================================
const RESULTADOS_REVISION = [
  { valor: 'cuadra', texto: '✅ Cuadra (no pasó nada)' },
  { valor: 'error_cajero', texto: '✏️ Error al escribir del cajero (la plata está completa)' },
  { valor: 'faltante_real', texto: '🔴 Faltante real' },
  { valor: 'sobrante', texto: '🟡 Sobrante real' },
  { valor: 'pendiente', texto: '⏳ Pendiente (falta averiguar)' }
];
const ESTADO_ANOTADO = {
  ok: ['✓', 'rev-chip-ok', 'está en el sistema'],
  coma: ['⚠️', 'rev-chip-error', 'olvidó la coma'],
  ceros: ['⚠️', 'rev-chip-error', 'faltan ceros'],
  suma: ['➕', 'rev-chip-info', 'suma de 2 pagos'],
  repetido: ['⚠️', 'rev-chip-error', 'anotado 2 veces'],
  sin_registrar: ['❓', 'rev-chip-alerta', 'no está en el sistema'],
  total: ['', 'rev-chip-info', 'total']
};
const fmtRev = (v, moneda) => fmtMontoMoneda(Math.abs(Number(v) || 0), moneda);

window.abrirRevisionCierre = async function(turnoId) {
  const overlay = document.getElementById('revision-overlay');
  const cont = document.getElementById('revision-contenido');
  cont.innerHTML = '<p class="loading-cell">Revisando el cierre…</p>';
  overlay.classList.add('open');
  try {
    const res = await fetch(`/api/admin/cierres/turno/${turnoId}/revision`);
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo revisar el cierre.');
    const t = d.turno;
    const rev = d.revision || {};
    const vistos = new Set(rev.vistos || []);
    const nivel = { error: ['rev-h-error', '⚠️'], alerta: ['rev-h-alerta', '🔴'], info: ['rev-h-info', 'ℹ️'], ok: ['rev-h-ok', ''] };

    const hallazgos = d.hallazgos.map(h => `<div class="rev-h ${nivel[h.nivel]?.[0] || 'rev-h-info'}">${nivel[h.nivel]?.[1] || ''} ${escHtml(h.texto)}</div>`).join('');
    const tabla = d.metodos.map(m => `
      <tr>
        <td><strong>${escHtml(m.nombre)}</strong></td>
        <td class="font-outfit">${fmtRev(m.sistema, m.moneda)}${m.sistema_abonos ? `<br><small class="text-muted">ventas ${fmtRev(m.sistema_ventas, m.moneda)} · abonos ${fmtRev(m.sistema_abonos, m.moneda)}</small>` : ''}</td>
        <td class="font-outfit">${fmtRev(m.cajero, m.moneda)}${m.cajero_abonos ? `<br><small class="text-muted">ventas ${fmtRev(m.cajero_ventas, m.moneda)} · abonos ${fmtRev(m.cajero_abonos, m.moneda)}</small>` : ''}</td>
        <td class="font-outfit" style="font-weight:700; color:${m.cuadra ? 'var(--success)' : m.diferencia < 0 ? 'var(--danger)' : 'var(--warning)'}">${m.cuadra ? '✅ cuadra' : `${m.diferencia < 0 ? 'faltan' : 'sobran'} ${fmtRev(m.diferencia, m.moneda)}`}</td>
      </tr>`).join('');

    const grupos = [...d.metodos.map(m => ({ metodo: m.metodo, nombre: m.nombre, moneda: m.moneda })), { metodo: null, nombre: 'Método que no corresponde a la moneda', moneda: null }]
      .map(g => {
        const pagos = d.pagos.filter(p => p.metodo === g.metodo);
        const anot = g.metodo ? (d.anotados[g.metodo] || []) : [];
        if (!pagos.length && !anot.length) return '';
        const filas = pagos.map(p => `
          <label class="rev-pago ${p.emparejado || !anot.length ? '' : 'rev-pago-falta'}">
            <input type="checkbox" class="rev-visto" value="${p.clave}" ${vistos.has(p.clave) ? 'checked' : ''}>
            <span class="rev-pago-hora">${escHtml(p.hora || '')}</span>
            <span class="rev-pago-tipo">${p.tipo === 'abono' ? 'Abono' : 'Venta'}</span>
            <span class="rev-pago-det">${escHtml(p.detalle)}${p.metodo ? '' : ` <small>(${escHtml(p.metodo_registrado)} en ${escHtml(p.moneda)})</small>`}</span>
            <span class="rev-pago-monto font-outfit">${fmtRev(p.monto, p.moneda)}${p.referencia ? `<small> · Ref. ${escHtml(p.referencia)}</small>` : ''}</span>
            <span class="rev-pago-estado">${!anot.length ? '' : p.emparejado ? '✓ anotado' : '✗ no lo anotó'}</span>
          </label>`).join('');
        const chips = anot.map(a => {
          const [ic, cls, txt] = ESTADO_ANOTADO[a.estado] || ['', 'rev-chip-info', ''];
          return `<span class="rev-chip ${cls}">${fmtRev(a.monto, g.moneda)}${a.seccion === 'abonos' ? ' (abono)' : ''} ${ic} <small>${txt}</small></span>`;
        }).join('');
        return `
          <div class="rev-grupo">
            <div class="rev-grupo-titulo">${escHtml(g.nombre)}</div>
            ${pagos.length ? filas : '<p class="text-muted" style="font-size:0.8rem;">No hay pagos de este método en el sistema.</p>'}
            ${anot.length ? `<div class="rev-anotado"><span class="text-muted">El cajero escribió:</span> ${chips}</div>` : ''}
          </div>`;
      }).join('');

    cont.innerHTML = `
      <div class="rev-cabecera">
        <strong>Turno ${escHtml(t.turno || '')} · ${escHtml(t.cajero)}</strong>
        <span>${escHtml(t.fecha_txt)} · ${escHtml(t.hora_apertura || '—')} a ${escHtml(t.hora_cierre || '—')}</span>
        <span>Fondo ${fmtRev(t.fondo_cop, 'COP')} + ${fmtRev(t.fondo_usd, 'USD')} · ${t.fondo_completo ? 'completo' : '<b style="color:var(--danger)">incompleto</b>'}</span>
        ${d.revision ? `<span class="rev-ya">Revisado por ${escHtml(rev.por || '')} · ${escHtml((RESULTADOS_REVISION.find(r => r.valor === rev.resultado) || {}).texto || '')}</span>` : ''}
      </div>

      <h3 class="rev-titulo">🔎 Qué pasó</h3>
      <div class="rev-hallazgos">${hallazgos}</div>

      <h3 class="rev-titulo">💳 Por método</h3>
      <div class="data-table-wrapper"><table class="data-table rev-tabla">
        <thead><tr><th>Método</th><th>Sistema</th><th>Cajero</th><th>Resultado</th></tr></thead>
        <tbody>${tabla || '<tr><td colspan="4" class="loading-cell">Sin pagos en este turno.</td></tr>'}</tbody>
      </table></div>

      <h3 class="rev-titulo">🧾 Pagos del turno</h3>
      <p class="text-muted" style="font-size:0.8rem; margin:0 0 8px;">Abre la app del banco y marca cada pago cuando lo veas ahí. Lo marcado se guarda con la revisión.</p>
      ${grupos || '<p class="text-muted">No hubo pagos.</p>'}

      <h3 class="rev-titulo">📝 Resultado de la revisión</h3>
      <div class="rev-resultado">
        ${RESULTADOS_REVISION.map(r => `<label class="rev-opcion"><input type="radio" name="rev-resultado" value="${r.valor}" ${rev.resultado === r.valor ? 'checked' : ''}> ${r.texto}</label>`).join('')}
        <div id="rev-monto-wrap" class="form-group" style="display:${['faltante_real', 'sobrante'].includes(rev.resultado) ? '' : 'none'};">
          <label>¿Cuánto faltó o sobró de verdad? (pesos)</label>
          <input type="text" id="rev-monto" inputmode="decimal" value="${rev.monto_real ? Number(rev.monto_real).toLocaleString('de-DE') : ''}" placeholder="Ej: 22.000">
        </div>
        <div class="form-group"><label>Nota</label><textarea id="rev-nota" rows="2" placeholder="Ej: Se habló con Hennelyn; los $22.000 se usaron para comprar hielo.">${escHtml(rev.nota || '')}</textarea></div>
      </div>`;

    cont.querySelectorAll('input[name="rev-resultado"]').forEach(r => {
      r.onchange = () => { document.getElementById('rev-monto-wrap').style.display = ['faltante_real', 'sobrante'].includes(r.value) ? '' : 'none'; };
    });
    const cerrar = () => overlay.classList.remove('open');
    document.getElementById('btn-revision-cerrar-x').onclick = cerrar;
    document.getElementById('btn-revision-cancelar').onclick = cerrar;
    document.getElementById('btn-revision-guardar').onclick = async () => {
      const resultado = cont.querySelector('input[name="rev-resultado"]:checked')?.value;
      if (!resultado) { showToast('Elige el resultado de la revisión.', 'warning'); return; }
      const body = {
        resultado,
        monto_real: leerMonto(document.getElementById('rev-monto').value),
        nota: document.getElementById('rev-nota').value,
        vistos: [...cont.querySelectorAll('.rev-visto:checked')].map(c => c.value)
      };
      const r = await fetch(`/api/admin/cierres/turno/${turnoId}/revision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const out = await r.json();
      if (!r.ok) { showToast(out.error || 'No se pudo guardar.', 'danger'); return; }
      showToast('Revisión guardada.', 'success');
      cerrar();
      if (typeof loadCierresAdmin === 'function' && document.getElementById('view-cierres')?.classList.contains('active')) loadCierresAdmin();
    };
    lucide.createIcons();
  } catch (e) {
    cont.innerHTML = `<p class="loading-cell">${escHtml(e.message)}</p>`;
  }
};

// ============================================
// SABORES MÁS VENDIDOS: de qué fueron los batidos vendidos (fruta, leche, extras)
// ============================================
async function loadSabores() {
  const cont = document.getElementById('sabores-contenido');
  const desdeEl = document.getElementById('sabores-desde');
  const hastaEl = document.getElementById('sabores-hasta');
  if (!cont) return;
  const q = new URLSearchParams();
  if (desdeEl.value) q.set('desde', desdeEl.value);
  if (hastaEl.value) q.set('hasta', hastaEl.value);
  cont.innerHTML = '<p class="loading-cell">Cargando…</p>';
  try {
    const res = await fetch('/api/reportes/sabores?' + q.toString());
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'No se pudo cargar.');
    desdeEl.value = d.desde;
    hastaEl.value = d.hasta;
    if (!d.total_batidos) { cont.innerHTML = '<p class="loading-cell">No se vendieron batidos en esas fechas.</p>'; return; }
    const lista = (titulo, items, conEmoji = true) => {
      if (!items.length) return '';
      const max = Math.max(...items.map(x => x.veces));
      return `
        <div class="sabor-bloque">
          <h4>${titulo}</h4>
          ${items.map(x => `
            <div class="sabor-fila">
              <span class="sabor-nombre">${conEmoji ? emojiBatido(x.nombre) + ' ' : ''}${escHtml(x.nombre)}</span>
              <span class="sabor-barra"><span style="width:${Math.max(4, (x.veces / max) * 100)}%"></span></span>
              <strong class="sabor-veces">${Number(x.veces).toLocaleString('es-CO')}</strong>
            </div>`).join('')}
        </div>`;
    };
    cont.innerHTML = `
      <div class="sabores-resumen">
        <div class="antig-tramo antig-t0"><span>Batidos vendidos</span><strong>${Number(d.total_batidos).toLocaleString('es-CO')}</strong><small>${d.por_producto.map(p => `${escHtml(p.nombre)}: ${p.veces}`).join(' · ')}</small></div>
        ${d.frutas[0] ? `<div class="antig-tramo antig-t1"><span>La fruta que más sale</span><strong>${emojiBatido(d.frutas[0].nombre)} ${escHtml(d.frutas[0].nombre)}</strong><small>${d.frutas[0].veces} batidos</small></div>` : ''}
        ${d.combinaciones[0] ? `<div class="antig-tramo antig-t2"><span>El batido más pedido</span><strong style="font-size:0.95rem;">${escHtml(d.combinaciones[0].nombre)}</strong><small>${d.combinaciones[0].veces} veces</small></div>` : ''}
      </div>
      <div class="sabores-grid">
        ${lista('🍓 Frutas', d.frutas)}
        ${lista('🥛 Leches', d.leches)}
        ${lista('💪 Proteínas y extras', d.extras)}
        ${lista('🥤 Combinaciones más pedidas', d.combinaciones, false)}
      </div>
      <p class="text-muted" style="font-size:0.78rem;">Cuenta lo que se eligió en cada batido vendido (ventas anuladas no cuentan). Sirve para saber cuánta fruta comprar.</p>`;
  } catch (e) {
    cont.innerHTML = `<p class="loading-cell">${escHtml(e.message)}</p>`;
  }
}
document.getElementById('btn-sabores-cargar')?.addEventListener('click', loadSabores);


// ============================================
// LECHE A ESCOGER (matcha, lattes, frappés…)
// La primera leche es la de la receta; las otras pueden cobrar un adicional.
// ============================================
async function cargarLeches() {
  try {
    const r = await fetch('/api/opciones-leche');
    if (r.ok) STATE.leches = await r.json();
  } catch (e) { /* sin conexión: se queda la lista anterior */ }
}

const textoRecargo = (n) => Number(n) > 0 ? `+$${Number(n).toLocaleString('es-CO')}` : 'sin costo';

function escogerLeche(prod, stock) {
  const leches = STATE.leches || [];
  window._lecheSel = leches[0].insumo_id;
  const botones = leches.map((l, i) => `
    <button type="button" class="leche-op${i === 0 ? ' sel' : ''}" data-id="${l.insumo_id}" onclick="marcarLeche(${l.insumo_id})">
      <i data-lucide="milk"></i>
      <span class="leche-nom">${escHtml(l.nombre)}</span>
      <span class="leche-rec">${textoRecargo(l.recargo)}</span>
    </button>`).join('');
  openGenericModal(`🥛 ${prod.nombre}`, `
    <p style="margin:0 0 10px;color:var(--color-muted)">¿Con qué leche?</p>
    <div class="leche-grid">${botones}</div>
    <div id="leche-total" class="leche-total"></div>`, () => {
      const l = leches.find(x => x.insumo_id === window._lecheSel) || leches[0];
      const esBase = l.insumo_id === leches[0].insumo_id;
      const id = esBase ? null : l.insumo_id;
      const existing = STATE.cart.find(item => item.producto_id === prod.id && (item.leche_insumo_id || null) === id && (!item.extras || item.extras.length === 0));
      if (existing) {
        if (existing.cantidad < stock) existing.cantidad++;
        else showToast(`Stock máximo: ${stock} unidades`, 'warning');
      } else {
        const linea = { producto_id: prod.id, cantidad: 1 };
        if (!esBase) {
          linea.leche_insumo_id = l.insumo_id;
          linea.leche_nombre = l.nombre;
          linea.leche_recargo = Number(l.recargo) || 0;
          linea.opciones_txt = `Leche ${l.nombre}${l.recargo > 0 ? ' (' + textoRecargo(l.recargo) + ')' : ''}`;
        }
        STATE.cart.push(linea);
      }
      renderCart();
      closeGenericModal();
    });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="plus"></i> Agregar al pedido';
  window._lecheProd = prod;
  marcarLeche(leches[0].insumo_id);
  lucide.createIcons();
}

window.marcarLeche = function (id) {
  window._lecheSel = id;
  document.querySelectorAll('.leche-op').forEach(b => b.classList.toggle('sel', Number(b.dataset.id) === id));
  const l = (STATE.leches || []).find(x => x.insumo_id === id);
  const t = document.getElementById('leche-total');
  if (t && l && window._lecheProd) t.innerHTML = `Total: <strong>$${(Number(window._lecheProd.precio_venta) + (Number(l.recargo) || 0)).toLocaleString('es-CO')}</strong>`;
};

// Inventario → Leches: cuáles leches se ofrecen y cuánto cobran de más
window.gestionarLeches = async function () {
  await cargarLeches();
  const insumos = (STATE.insumos || []).slice().sort((a, b) => String(a.nombre).trim().localeCompare(String(b.nombre).trim()));
  const leches = (STATE.leches || []).slice();
  const opcionesIns = (sel) => insumos.map(i => `<option value="${i.id}"${Number(i.id) === Number(sel) ? ' selected' : ''}>${escHtml(String(i.nombre).trim())} (${escHtml(i.unidad_medida)})</option>`).join('');
  const fila = (l, i) => `
    <div class="leche-fila" data-i="${i}">
      <label class="leche-base" title="La leche que trae la receta"><input type="radio" name="leche-base" ${l.base ? 'checked' : ''}> Receta</label>
      <input class="lf-nombre" type="text" maxlength="40" value="${escHtml(l.nombre || '')}" placeholder="Nombre (ej. Almendra)">
      <select class="lf-insumo">${opcionesIns(l.insumo_id)}</select>
      <input class="lf-recargo" type="number" min="0" step="500" value="${Number(l.recargo) || 0}" title="Adicional a cobrar (COP)">
      <input class="lf-equiv" type="number" min="0.01" step="any" value="${Number(l.equivalencia) || 1}" title="Unidades de esta leche por 1 de la leche de la receta">
      <button type="button" class="action-btn danger" onclick="this.closest('.leche-fila').remove()" title="Quitar">✕</button>
    </div>`;
  window._lecheFila = fila;
  openGenericModal('🥛 Leches para escoger al vender', `
    <p style="margin:0 0 8px;color:var(--color-muted);font-size:0.88rem">Las bebidas cuya receta lleva la leche marcada como <strong>Receta</strong> dejan escoger otra leche al venderlas. Se descuenta la leche escogida y se cobra su adicional.</p>
    <div class="leche-cab"><span>Receta</span><span>Nombre</span><span>Insumo del inventario</span><span>Adicional $</span><span>Equivale</span><span></span></div>
    <div id="leche-filas">${leches.map(fila).join('')}</div>
    <button type="button" class="action-btn secondary" style="margin-top:8px" onclick="document.getElementById('leche-filas').insertAdjacentHTML('beforeend', window._lecheFila({nombre:'',recargo:0,equivalencia:1}, Date.now()))">+ Agregar leche</button>
    <p style="margin:10px 0 0;color:var(--color-muted);font-size:0.8rem">"Equivale": cuántas unidades de esa leche reemplazan 1 unidad de la leche de la receta (normalmente 1).</p>`,
    async () => {
      const opciones = [...document.querySelectorAll('#leche-filas .leche-fila')].map(f => ({
        base: f.querySelector('input[type=radio]').checked,
        nombre: f.querySelector('.lf-nombre').value.trim(),
        insumo_id: Number(f.querySelector('.lf-insumo').value),
        recargo: parseFloat(f.querySelector('.lf-recargo').value) || 0,
        equivalencia: parseFloat(f.querySelector('.lf-equiv').value) || 1
      }));
      const r = await fetch('/api/opciones-leche', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ opciones }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { showToast(d.error || 'No se pudo guardar.', 'error'); return; }
      STATE.leches = d.opciones || [];
      showToast('Leches guardadas.', 'success');
      closeGenericModal();
      loadProductsFromAPI();
    });
  DOM.btnSubmitGeneric.innerHTML = '<i data-lucide="save"></i> Guardar';
  lucide.createIcons();
};
