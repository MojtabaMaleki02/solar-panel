/* Sunlane demo: shared code for every page. Everything here is fake and kept in this browser (localStorage). */
'use strict';
(function () {
  const SL = window.SL = {};
  const KEY = 'sunlane-demo';
  const $ = SL.$ = (s, r = document) => r.querySelector(s);
  SL.$$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  SL.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  SL.fmt = (n, d = 0) => (n == null || !isFinite(n)) ? '–' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  SL.money = (n, d = 0) => (n == null || !isFinite(n)) ? '–' : new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR', minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
  SL.date = (iso, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => new Date(iso + (iso.length === 10 ? 'T12:00:00' : '')).toLocaleDateString('en-GB', opts);
  SL.today = () => new Date().toISOString().slice(0, 10);
  SL.param = (k) => new URLSearchParams(location.search).get(k);
  const UNIT = { panel: '/ panel', month: '/ month', year: '/ year', visit: '/ visit', installed: 'installed', unit: '', system: '' };
  SL.unit = (u) => UNIT[u] || '';
  SL.recurring = (p) => p.unit === 'month' || p.unit === 'year';

  /* ---------------- state */
  const DEFAULT = () => ({
    role: 'visitor',
    quote: { kwp: 6, pkg: 'comfort', addons: {}, promo: null, check: null },
    orders: [], tickets: [], replies: {}, bookings: [], overrides: {}, stages: {}, leads: [], handovers: [],
    kbExtra: [], kbOff: {}, answered: {}, profile: null, notif: { email: true, sms: false, reports: true, offers: false },
  });
  let state;
  try { state = Object.assign(DEFAULT(), JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { state = DEFAULT(); }
  SL.state = () => state;
  SL.save = (change) => {
    if (change) change(state);
    localStorage.setItem(KEY, JSON.stringify(state));
    window.dispatchEvent(new CustomEvent('sl:change'));
  };
  SL.reset = () => { localStorage.removeItem(KEY); sessionStorage.clear(); location.reload(); };
  SL.isCustomer = () => state.role === 'customer';

  /* ---------------- data (fake, from /static/demo) */
  const cache = {};
  SL.data = (name) => cache[name] || (cache[name] = fetch('/static/demo/' + name + '.json').then((r) => r.json()));
  SL.catalog = async () => {
    const c = await SL.data('products');
    c.products.forEach((p) => { if (state.overrides[p.id] != null) p.price = state.overrides[p.id]; });
    c.byId = Object.fromEntries(c.products.map((p) => [p.id, p]));
    return c;
  };
  SL.customer = async () => {
    const c = JSON.parse(JSON.stringify(await SL.data('customer')));
    if (state.profile) Object.assign(c, state.profile);
    c.orders = state.orders.concat(c.orders);
    c.tickets = state.tickets.concat(c.tickets);
    c.tickets.forEach((t) => { if (state.replies[t.id]) t.messages = t.messages.concat(state.replies[t.id]); });
    if (state.resched) c.orders.forEach((o) => o.steps.forEach((s) => { if (o.id === 'SL-26311' && /^(Installation|Switch-on)/.test(s.name)) s.note = 'Rescheduled to ' + state.resched; }));
    return c;
  };

  /* ---------------- AI (Langflow flows behind /api/ai; demo stand-ins until a flow is set) */
  let aiStatus = null;
  SL.aiStatus = () => aiStatus || (aiStatus = fetch('/api/ai/status').then((r) => r.json()).catch(() => ({ flows: {} })));
  SL.aiLive = async (feature) => ((await SL.aiStatus()).flows[feature] || {}).mode === 'langflow';
  SL.session = () => sessionStorage.getItem('sl-session') || (sessionStorage.setItem('sl-session', 'web-' + Math.random().toString(36).slice(2, 12)), sessionStorage.getItem('sl-session'));
  SL.ai = async (feature, input, opts = {}) => {
    const r = await fetch('/api/ai/' + feature, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input, session_id: opts.session ? SL.session() : null, file: opts.file || null }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || 'The AI is not available right now.');
    return body; // { feature, source: 'langflow' | 'demo', result }
  };
  SL.readFile = (file) => new Promise((ok, fail) => {
    if (file.size > 8 * 1024 * 1024) return fail(new Error('Please use a file under 8 MB.'));
    const r = new FileReader();
    r.onload = () => ok({ name: file.name, data_b64: String(r.result).split(',')[1] });
    r.onerror = () => fail(new Error('The file could not be read.'));
    r.readAsDataURL(file);
  });
  SL.pickFile = (accept = 'image/*,application/pdf') => new Promise((ok) => {
    const f = document.createElement('input'); f.type = 'file'; f.accept = accept;
    f.addEventListener('change', () => ok(f.files[0] || null));
    f.click();
  });
  SL.aiBadge = (source) => source === 'langflow' ? '<span class="pill brand" title="Answered by a Langflow flow">✨ AI</span>' : '<span class="pill" title="Demo stand-in: connect the Langflow flow to get real AI here">✨ AI · demo</span>';
  // From the bill to a system size: plain arithmetic, the AI only reads the bill.
  SL.sizeFromBill = (bill) => {
    const kwp = Math.min(15, Math.max(3, Math.round(bill.yearly_kwh * 1.3 / 950 * 10) / 10));
    return { kwp, battery: bill.yearly_kwh > 6000 ? 'vault-10' : 'vault-5' };
  };

  // A new support ticket: the photo_check flow reads the photo (if any), support_triage sorts the ticket and
  // writes the first reply. Used by the chat and by the account page.
  SL.triageTicket = async (form, photoFile, customer) => {
    let photo = null;
    if (photoFile) { try { photo = (await SL.ai('photo_check', { purpose: 'support', customer_note: form.text }, { file: await SL.readFile(photoFile) })).result; } catch (e) { /* the ticket still opens */ } }
    let triage, source = 'demo';
    try { const r = await SL.ai('support_triage', Object.assign({}, form, { customer, photo_findings: photo })); triage = r.result; source = r.source; }
    catch (e) { triage = { category: form.topic || 'Other', urgency: 'normal', needs_technician: false, likely_cause: '', self_fix: '', first_reply: '' }; }
    const id = 'T-' + (1100 + state.tickets.length);
    SL.save((s) => s.tickets.unshift({ id, subject: form.subject, topic: form.topic, status: 'Waiting for us', created: SL.today(), updated: SL.today(),
      customer: customer.name, triage, triage_source: source, photo,
      messages: [{ from: customer.name, date: SL.today(), text: form.text || form.subject }]
        .concat(triage.first_reply ? [{ from: 'Sunlane assistant', date: SL.today(), text: triage.first_reply }] : []) }));
    return { id, triage, photo, source };
  };

  /* ---------------- quote maths */
  const panelWatt = (p) => parseInt(p.specs.Power, 10) || 430;
  SL.monthly = (amount, years, apr) => { const r = apr / 100 / 12, n = years * 12; return r ? amount * r / (1 - Math.pow(1 + r, -n)) : amount / n; };
  SL.quoteTotals = (cat, q = state.quote) => {
    const pkg = cat.packages.find((p) => p.id === q.pkg) || cat.packages[1];
    const panel = cat.byId[pkg.panel];
    const panels = Math.max(1, Math.ceil(q.kwp * 1000 / panelWatt(panel)));
    const kwp = panels * panelWatt(panel) / 1000;
    const system = pkg.per_kwp * kwp + pkg.fixed;
    const lines = [{ name: `${pkg.name} package · ${SL.fmt(kwp, 1)} kWp (${panels} panels)`, amount: system }];
    let monthlyExtras = 0;
    for (const [id, qty] of Object.entries(q.addons)) {
      const p = cat.byId[id];
      if (!p || !qty) continue;
      if (SL.recurring(p)) monthlyExtras += (p.unit === 'year' ? p.price / 12 : p.price) * qty;
      else lines.push({ id, name: (qty > 1 ? qty + ' × ' : '') + p.name, amount: p.price * qty });
    }
    const subtotal = lines.reduce((a, l) => a + l.amount, 0);
    const promo = q.promo && cat.promos[q.promo];
    const discount = promo ? (promo.pct ? subtotal * promo.pct / 100 : promo.amount) : 0;
    const total = subtotal - discount;
    // rough savings estimate for the summary
    const yieldPerKwp = (q.check && q.check.kwhPerKwp) || 950;
    const has = (id) => q.addons[id] > 0;
    let self = 0.35 + (pkg.id === 'premium' || has('vault-5') || has('vault-10') ? 0.3 : 0) + (has('charge-11') ? 0.1 : 0) + (has('calor-8') ? 0.08 : 0);
    self = Math.min(self, 0.8);
    const kwh = kwp * yieldPerKwp;
    const price = (q.bill && q.bill.price_per_kwh) || 0.30;   // the customer's own price once their bill is read
    const yearly = kwh * self * price + kwh * (1 - self) * 0.08;
    return { pkg, panel, panels, kwp, lines, subtotal, promo, discount, total, monthlyExtras, kwh, self, yearly, payback: total / yearly,
      count: 1 + Object.values(q.addons).filter((n) => n > 0).length };
  };
  SL.addToQuote = async (id, qty = 1, silent) => {
    const cat = await SL.catalog();
    SL.save((s) => { s.quote.addons[id] = (s.quote.addons[id] || 0) + qty; });
    if (!silent) SL.toast(`${SL.esc(cat.byId[id].name)} added to your quote`, '<a href="/quote">View quote</a>');
  };

  /* ---------------- product pictures (simple drawings: the demo has no photos) */
  const ART = {
    panels: '<svg viewBox="0 0 100 70" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M14 10h72l8 50H6z" fill="currentColor" fill-opacity=".12"/><path d="M14 10h72l8 50H6zM38 10l-4 50M62 10l4 50M10 27h80M8 44h84"/></svg>',
    inverters: '<svg viewBox="0 0 80 80" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="14" y="8" width="52" height="64" rx="6" fill="currentColor" fill-opacity=".12"/><rect x="24" y="18" width="32" height="18" rx="2"/><path d="M28 30l5-6 5 4 6-7 4 5"/><circle cx="30" cy="52" r="3"/><circle cx="40" cy="52" r="3"/><circle cx="50" cy="52" r="3"/></svg>',
    batteries: '<svg viewBox="0 0 80 80" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="18" y="12" width="44" height="60" rx="7" fill="currentColor" fill-opacity=".12"/><path d="M32 6h16"/><path d="M42 28l-8 14h12l-8 14"/></svg>',
    ev: '<svg viewBox="0 0 80 80" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="16" y="8" width="34" height="56" rx="8" fill="currentColor" fill-opacity=".12"/><circle cx="33" cy="30" r="9"/><path d="M50 40c12 0 14 6 14 14v10a6 6 0 0 1-12 0V58"/><path d="M33 26v8M29 30h8"/></svg>',
    heat: '<svg viewBox="0 0 90 70" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="6" y="10" width="78" height="50" rx="6" fill="currentColor" fill-opacity=".12"/><circle cx="36" cy="35" r="17"/><path d="M36 18v34M19 35h34M24 23l24 24M48 23L24 47"/><path d="M64 22h12M64 30h12M64 38h12M64 46h12"/></svg>',
    monitoring: '<svg viewBox="0 0 80 80" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="22" y="6" width="36" height="68" rx="7" fill="currentColor" fill-opacity=".12"/><path d="M29 50l7-9 6 5 9-13"/><path d="M29 22h22M29 29h14"/></svg>',
    services: '<svg viewBox="0 0 80 80" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M50 10a14 14 0 0 0-13 19L12 54a6 6 0 0 0 9 9l25-25a14 14 0 0 0 19-13l-8 4-7-4-1-8z" fill="currentColor" fill-opacity=".12"/></svg>',
    package: '<svg viewBox="0 0 80 80" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="40" cy="40" r="14" fill="currentColor" fill-opacity=".15"/><path d="M40 8v10M40 62v10M8 40h10M62 40h10M17 17l7 7M56 56l7 7M17 63l7-7M56 24l7-7"/></svg>',
  };
  SL.art = (cat, extra = '') => `<div class="art ${cat}">${ART[cat] || ART.package}${extra}</div>`;
  SL.stars = (r) => '★★★★★'.slice(0, Math.round(r)) + '☆☆☆☆☆'.slice(0, 5 - Math.round(r));
  SL.productCard = (p) => `<article class="product-card">
      <a href="/product?id=${p.id}" aria-label="${SL.esc(p.name)}">${SL.art(p.category, p.badge ? `<span class="pill brand">${SL.esc(p.badge)}</span>` : '')}</a>
      <div class="body">
        <a class="name" href="/product?id=${p.id}">${SL.esc(p.name)}</a>
        <div class="small"><span class="stars">${SL.stars(p.rating)}</span> <span class="muted">${p.rating} (${p.reviews})</span></div>
        <div class="short">${SL.esc(p.short)}</div>
        <div class="foot"><span class="price">${SL.money(p.price)} <span class="unit">${SL.unit(p.unit)}</span></span>
          <button class="btn small primary" data-add="${p.id}">Add to quote</button></div>
      </div></article>`;
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-add]');
    if (b && !b.closest('.as-panel')) { e.preventDefault(); SL.addToQuote(b.dataset.add); }
  });

  /* ---------------- toast and modal */
  SL.toast = (html, action = '') => {
    let box = $('.toasts');
    if (!box) { box = document.createElement('div'); box.className = 'toasts'; box.setAttribute('aria-live', 'polite'); document.body.appendChild(box); }
    const t = document.createElement('div');
    t.className = 'toast'; t.innerHTML = `<span>${html}</span>${action}`;
    box.appendChild(t);
    setTimeout(() => t.remove(), 4200);
  };
  SL.modal = (html, onReady) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
    const close = () => back.remove();
    back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-close]')) close(); });
    document.addEventListener('keydown', function esc(e) { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc); } });
    document.body.appendChild(back);
    if (onReady) onReady(back.querySelector('.modal'), close);
    const f = back.querySelector('input, textarea, select, .btn.primary'); if (f) f.focus();
    return close;
  };
  SL.fakeDownload = (name) => SL.toast(`Downloading “${SL.esc(name)}” (demo: no real file)`);

  /* ---------------- header and footer */
  const NAV = [['map', '/', 'Solar check'], ['shop', '/shop', 'Shop'], ['quote', '/quote', 'Packages & quote'], ['help', '/help', 'Help'], ['assistant', '/assistant', 'Assistant']];
  const ico = {
    cart: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h9.2a1 1 0 0 0 1-.8L20 8H6.2"/><circle cx="9" cy="20" r="1.4"/><circle cx="17" cy="20" r="1.4"/></svg>',
    burger: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    sun: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  };
  SL.icons = ico;
  function header() {
    const page = document.body.dataset.page;
    const h = document.createElement('header');
    h.className = 'site-header';
    h.innerHTML = `
      <a class="logo" href="/"><span class="logo-mark">${ico.sun}</span>Sunlane <span class="demo-tag">Demo</span></a>
      <nav class="nav" id="nav" aria-label="Main">${NAV.map(([id, href, label]) => `<a href="${href}" class="${page === id ? 'active' : ''}">${label}</a>`).join('')}</nav>
      <div class="header-right">
        <a class="icon-btn" href="/quote" aria-label="Your quote">${ico.cart}<span class="badge-count" id="cart-count" hidden></span></a>
        <button class="account-btn" id="account-btn" aria-haspopup="true" aria-expanded="false"><span class="avatar" id="hdr-avatar"></span><span class="name" id="hdr-name"></span></button>
        <button class="icon-btn burger" id="burger" aria-label="Menu">${ico.burger}</button>
      </div>
      <div class="menu" id="account-menu" hidden></div>`;
    document.body.prepend(h);
    $('#burger').addEventListener('click', () => $('#nav').classList.toggle('open'));
    const btn = $('#account-btn'), menu = $('#account-menu');
    btn.addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; btn.setAttribute('aria-expanded', String(!menu.hidden)); });
    document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); } });
    menu.addEventListener('click', (e) => {
      const r = e.target.closest('[data-role]');
      if (r) { SL.save((s) => { s.role = r.dataset.role; }); sessionStorage.removeItem('sl-chat'); location.reload(); }
      if (e.target.closest('[data-reset]')) SL.modal(`<h2>Reset the demo?</h2><p class="muted">Your quote, orders, tickets and every change you made in this demo are cleared.</p>
        <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="do-reset">Reset</button></div>`, (m) => m.querySelector('#do-reset').addEventListener('click', SL.reset));
    });
    refreshHeader();
  }
  function refreshHeader() {
    const c = state.role === 'customer';
    const prof = state.profile || { name: 'Anna Becker', first_name: 'Anna' };
    $('#hdr-avatar').textContent = c ? prof.name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase() : '';
    $('#hdr-avatar').className = 'avatar' + (c ? ' customer' : '');
    if (!c) $('#hdr-avatar').innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4.5-6 8-6s7 2 8 6"/></svg>';
    $('#hdr-name').textContent = c ? prof.first_name : 'Sign in';
    $('#account-menu').innerHTML = (c ? `
        <div class="label">Signed in as ${SL.esc(prof.name)}</div>
        <a href="/account">My system</a><a href="/account#orders">Orders</a><a href="/account#support">Support</a><a href="/account#documents">Documents</a>`
      : `<div class="label">Not signed in</div><button data-role="customer">Sign in as demo customer (Anna)</button>`) + `
        <hr><div class="label">Demo: view the site as</div>
        <button data-role="visitor">New visitor ${c ? '' : '<span class="check">✓</span>'}</button>
        <button data-role="customer">Existing customer ${c ? '<span class="check">✓</span>' : ''}</button>
        <hr><a href="/admin">Staff dashboard</a>
        <button data-reset>Reset demo data</button>${c ? '<hr><button data-role="visitor">Sign out</button>' : ''}`;
    const n = Object.values(state.quote.addons).filter((x) => x > 0).length + (state.quote.touched ? 1 : 0);
    const el = $('#cart-count'); el.hidden = !n; el.textContent = n;
  }
  window.addEventListener('sl:change', () => { if ($('#account-menu')) refreshHeader(); });
  function footer() {
    if (document.body.classList.contains('map-page')) return;
    const f = document.createElement('footer');
    f.className = 'site-footer';
    f.innerHTML = `<div class="inner"><div><a href="/shop">Shop</a><a href="/quote">Packages</a><a href="/help">Help centre</a><a href="/account">My account</a><a href="/admin">Staff</a></div>
      <div>Sunlane is a demo: all products, prices, people and orders are made up.</div></div>`;
    document.body.appendChild(f);
  }
  document.addEventListener('DOMContentLoaded', () => { header(); footer(); });
})();
