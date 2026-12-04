/* Sunlane assistant: the same chat on every page.
   With the Langflow "assistant" flow connected (data/ai.json), every question goes to the flow together with the
   context (page, customer, what is on screen, quote, catalogue). The flow answers in JSON: text, the documents it
   used, and "actions" from a fixed list (CARDS below). The page draws those actions and carries them out itself,
   so the AI suggests and explains, while prices, bookings and orders stay in the app's own hands.
   Without the flow, the keyword rules below stand in (demo mode). Bills, photos, triage and handover summaries
   use their own flows (see docs/langflow-flows.md). */
'use strict';
(function () {
  const { $, esc, fmt, money } = SL;
  const KEY = 'sl-chat';
  const page = document.body.dataset.page;
  let panel, log, input, send, chips, full = false, help = null, cat = null, busy = false, live = false, cust = null;
  let pendingFile = null, ticketPhoto = null; // files picked in the chat, kept in memory only

  /* ---------------- context: who is asking, on which page, about what */
  const mapResult = () => (typeof lastView !== 'undefined' ? lastView : null); // set by the solar check page
  const pageProduct = () => (window.SL_PAGE && SL_PAGE.product) || null;
  const customer = () => SL.isCustomer();
  const who = () => (SL.state().profile && SL.state().profile.name) || 'Anna Becker';
  const first = () => who().split(' ')[0];

  function contextHTML() {
    const r = mapResult(), p = pageProduct();
    if (page === 'map' && r) return [r.verdict[0], esc(r.addr), `${esc(r.verdict[2])} · ${fmt(r.size.kwp, 1)} kWp · pays back in ${yrs(r.e.payback)} years`];
    if (p) return ['', esc(p.name), `${money(p.price)} ${SL.unit(p.unit)} · ${p.rating}★ (${p.reviews} reviews)`];
    if ((page === 'quote' || page === 'checkout') && cat) { const t = SL.quoteTotals(cat); return ['', 'Your quote', `${esc(t.pkg.name)} · ${fmt(t.kwp, 1)} kWp · ${money(t.total)}`]; }
    if (customer()) return ['good', esc(who()) + ' · 7.2 kWp system', 'Producing normally · wallbox installation ' + esc(installText())];
    return null;
  }
  const yrs = (p) => p === Infinity || !isFinite(p) ? 'more than 25' : fmt(p, p < 10 ? 1 : 0);

  /* ---------------- sources: the documents an answer comes from (the help centre articles) */
  function src(id, where) {
    const a = help && help.articles.find((x) => x.id === id);
    return a ? `<a href="/help?a=${id}" title="Open the document"><svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 1.5h5l3.5 3.5v9.5h-8.5z M9 1.5V5h3.5"/></svg>${esc(a.doc)}${where ? ' · ' + where : ''}</a>` : '';
  }
  const sources = (...s) => `<div class="as-sources">${s.join('')}</div>`;

  /* ---------------- rich cards */
  function prodCards(items) { // items: [[id, why]]
    return `<div class="as-carousel">${items.map(([id, why]) => {
      const p = cat.byId[id];
      const inQuote = SL.state().quote.addons[id] > 0;
      return `<div class="as-prod">${SL.art(p.category)}<div class="in"><b>${esc(p.name)}</b>
        <span class="price">${money(p.price)} <span class="unit">${SL.unit(p.unit)}</span></span>
        <span class="why">${why}</span>
        <button class="btn small ${inQuote ? '' : 'primary'}" data-act="add:${id}" ${inQuote ? 'disabled' : ''}>${inQuote ? 'In your quote ✓' : 'Add to quote'}</button>
        <a class="btn small ghost" href="/product?id=${id}">Details</a></div></div>`;
    }).join('')}</div>`;
  }
  function quoteCard() {
    const t = SL.quoteTotals(cat);
    return `<div class="as-card"><h4>Your quote</h4>
      ${t.lines.map((l) => `<div class="line"><span>${esc(l.name)}</span><span>${money(l.amount)}</span></div>`).join('')}
      ${t.discount ? `<div class="line"><span>${esc(t.promo.label)}</span><span>−${money(t.discount)}</span></div>` : ''}
      <div class="line total"><span>Total, installed</span><span>${money(t.total)}</span></div>
      ${t.monthlyExtras ? `<div class="line small muted"><span>Plus subscriptions</span><span>${money(t.monthlyExtras, 2)} / month</span></div>` : ''}
      <div class="line small muted"><span>Estimated savings</span><span>${money(t.yearly)} / year · payback ~${fmt(t.payback, 1)} yrs</span></div>
      <div class="btns"><a class="btn small primary" href="/quote">Open quote</a><a class="btn small" href="/checkout">Checkout</a></div></div>`;
  }
  function slots(act) {
    const out = [], d = new Date();
    while (out.length < 4) {
      d.setDate(d.getDate() + 1);
      if (d.getDay() === 0 || d.getDay() === 6) continue;
      out.push(d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + (out.length % 2 ? '13–17' : '9–12'));
    }
    return `<div class="as-slots">${out.map((s) => `<button data-act="${act}:${s}">${s}</button>`).join('')}</div>`;
  }
  function finCard(amount) {
    const apr = 3.9;
    return `<div class="as-card" data-fin="${Math.round(amount)}"><h4>Pay monthly</h4>
      <div class="line"><span>Amount</span><span>${money(amount)}</span></div>
      <div class="line"><span>Term</span><span data-fin-years>10 years</span></div>
      <input class="as-range" type="range" min="5" max="15" step="5" value="10" data-fin-range aria-label="Term in years">
      <div class="line total"><span>Monthly payment</span><span data-fin-monthly>${money(SL.monthly(amount, 10, apr))}</span></div>
      <div class="small muted">${apr}% APR, no fees for paying early. Example only.</div>
      <div class="btns"><a class="btn small primary" href="/checkout">Choose at checkout</a></div></div>`;
  }
  function compareCard() {
    const cur = SL.state().quote.pkg;
    return `<div class="as-card"><table class="table small" style="font-size:12.5px"><tr><th></th>${cat.packages.map((p) => `<th>${p.name}${p.badge ? ' ★' : ''}</th>`).join('')}</tr>
        <tr><td>Per kWp</td>${cat.packages.map((p) => `<td>${money(p.per_kwp)}${p.fixed ? ' + ' + money(p.fixed) : ''}</td>`).join('')}</tr>
        <tr><td>Panels</td>${cat.packages.map((p) => `<td>${esc(cat.byId[p.panel].name.replace('Aurora ', ''))}</td>`).join('')}</tr>
        <tr><td>Battery</td>${cat.packages.map((p) => `<td>${p.id === 'premium' ? '10 kWh' : 'optional'}</td>`).join('')}</tr>
        <tr><td>Warranty (work)</td><td>5 yrs</td><td>10 yrs</td><td>15 yrs</td></tr>
        <tr><td></td>${cat.packages.map((p) => `<td>${p.id === cur ? '<span class="pill blue">Selected</span>' : `<button class="btn small" data-act="pkg:${p.id}">Choose</button>`}</td>`).join('')}</tr></table></div>`;
  }
  function orderCard() {
    const steps = [['Order placed', '20 Nov', 1], ['Remote check of your fuse box', '24 Nov', 1], ['Installation', esc(installText()) + ' · Jonas M.', 0], ['Switch-on and app setup', 'same day', 0]];
    return `<div class="as-card"><h4>Charge 11 Wallbox · SL-26311</h4><ul class="timeline">${steps.map(([t, d, done], i) => `<li class="${done ? 'done' : i === 2 ? 'next' : ''}"><span class="dot">${done ? '✓' : ''}</span><div class="t">${t}</div><div class="d">${d}</div></li>`).join('')}</ul>
      <div class="btns"><button class="btn small" data-act="ask:I need to reschedule">Reschedule</button><a class="btn small ghost" href="/account#orders">All orders</a></div></div>`;
  }
  function ticketForm(subject = '') {
    return `<div class="as-card"><div class="as-mini-form">
      <select data-f="topic"><option>Panels</option><option>Inverter</option><option>Battery</option><option>Wallbox</option><option>App or monitoring</option><option>Other</option></select>
      <input data-f="subject" placeholder="Short summary, e.g. Water on the inverter" value="${esc(subject)}">
      <textarea data-f="text" placeholder="What happened, and since when?"></textarea>
      <div class="btns"><button class="btn small" data-act="photo">${ticketPhoto ? '📎 ' + esc(ticketPhoto.name) : 'Attach photo'}</button><button class="btn small primary" data-act="ticket">Open ticket</button></div></div></div>`;
  }
  const button = (act, label, primary = true) => `<div class="as-card"><div class="btns"><button class="btn small ${primary ? 'primary' : ''}" data-act="${act}">${label}</button></div></div>`;
  // What the Langflow assistant may ask the page to show. Anything else it returns is ignored.
  const CARDS = {
    show_products: (a) => {
      const items = (a.items || []).map((x) => (typeof x === 'string' ? { id: x } : x)).filter((x) => cat.byId[x.id]).slice(0, 4);
      return items.length ? prodCards(items.map((x) => [x.id, esc(x.why || cat.byId[x.id].short)])) : '';
    },
    show_quote: () => quoteCard(),
    compare_packages: () => compareCard(),
    finance: () => finCard(SL.quoteTotals(cat).total),
    book_survey: () => slots('book'),
    reschedule: () => (customer() ? slots('resched') : ''),
    show_order: () => (customer() ? orderCard() : ''),
    open_ticket: (a) => (customer() ? ticketForm(a.subject || '') : button('signin', 'Sign in (demo customer)')),
    upload_bill: () => button('upload:bill', 'Upload my electricity bill'),
    upload_photo: () => button('upload:photo', 'Send a photo'),
    use_roof_result: () => (mapResult() ? button('use-check', `Make a quote for ${fmt(mapResult().size.kwp, 1)} kWp`) : ''),
    apply_promo: (a) => (cat.promos[a.code] ? button('promo:' + esc(a.code), 'Apply ' + esc(a.code)) : ''),
    show_documents: () => (customer() ? `<div class="as-card"><div class="btns"><a class="btn small primary" href="/account#documents">Open my documents</a></div></div>` : ''),
  };
  function md(s) { // the flow writes simple markdown: paragraphs, **bold**, - and 1. lists
    let html = '', list = null;
    for (const l of esc(s || '').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').split('\n')) {
      const m = l.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/);
      if (m) { const tag = m[1] ? 'ol' : 'ul'; if (list !== tag) { html += (list ? `</${list}>` : '') + `<${tag}>`; list = tag; } html += `<li>${m[2]}</li>`; continue; }
      if (list) { html += `</${list}>`; list = null; }
      if (l.trim()) html += `<p>${l}</p>`;
    }
    return html + (list ? `</${list}>` : '');
  }
  function srcOf(s) { // a source the flow cites: {id} of a help article, or {doc} by its name
    const a = help.articles.find((x) => x.id === s.id || (s.doc && x.doc.toLowerCase() === String(s.doc).toLowerCase()));
    return a ? src(a.id, s.section ? esc(s.section) : '') : '';
  }

  function production(days = 14) { // fake recent production for Anna's 7.2 kWp system in December
    const out = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const seed = Math.sin(d.getDate() * 12.9898) * 43758.5453;
      const cloud = seed - Math.floor(seed);
      out.push({ d, kwh: i < 2 ? 2.1 + cloud * 0.6 : 4 + cloud * 7 });
    }
    return out;
  }

  /* ---------------- answers (DEMO: keyword rules standing in for the AI) */
  const R = [];
  const rule = (re, fn, when) => R.push({ re, fn, when });

  rule(/\b(person|human|agent|advisor|someone|call me|phone|talk to|speak)\b|^yes, ask a person/i, () => handover());

  rule(/electricity bill|my (usage|consumption)|upload/i, () => ({ html: `<p>Send me a photo or PDF of your last electricity bill and I'll read your yearly usage and price, so the numbers fit your home.</p>
    ${button('upload:bill', 'Upload a bill')}` }));

  rule(/reschedul|another (day|date)|change .*(date|appointment)|move .*(appointment|installation)|postpone/i, () => customer() ? ({
    html: `<p>Your wallbox installation (order SL-26311) is booked for <b>${esc(installText())}</b>. Pick a new time:</p>${slots('resched')}` })
    : signInFirst('change an appointment'));

  rule(/\border|status|track|where is|when .*(install|come|arrive)|my wallbox|delivery/i, () => {
    if (!customer()) return signInFirst('see your orders');
    return { html: `<p>Your <b>Charge 11 Wallbox</b> (order SL-26311) is on track. Next step: installation.</p>${orderCard()}` };
  });

  rule(/ticket|claim|broken|damag|defect|leak|repair|complain|not working|problem with/i, () => customer() ? ({
    html: `<p>Sorry to hear that. Tell me what's wrong and I'll open a support ticket. A photo helps: I can often tell from it what's wrong.</p>
    ${ticketForm()}${sources(src('warranty', '§4'))}` }) : ({ html: `<p>If you're a customer, I can open a support ticket for you once you're signed in. For warranty questions: panels are covered for 25–30 years, inverters and batteries for 10.</p>
    <div class="as-card"><div class="btns"><button class="btn small primary" data-act="signin">Sign in (demo customer)</button></div></div>${sources(src('warranty'))}` }));

  rule(/invoice|document|certificate|receipt|paperwork/i, async () => {
    if (!customer()) return signInFirst('get your documents');
    const c = await SL.customer();
    return { html: `<p>Here are your documents:</p><div class="as-card">${c.documents.slice(0, 5).map((d) => `<div class="line"><span>${esc(d.name)}</span><button class="btn small ghost" data-act="doc:${esc(d.name)}">Download</button></div>`).join('')}
      <div class="btns"><a class="btn small ghost" href="/account#documents">All documents</a></div></div>` };
  });

  rule(/refer|friend|invite|neighbou?r/i, () => customer() ? ({
    html: `<p>Every friend who gets solar with us gets <b>€250 off</b>, and you get €250 too. You've earned €500 so far.</p>
    <div class="as-card"><div class="line"><span>Your code</span><b>ANNA-7K2</b></div><div class="btns"><button class="btn small primary" data-act="copy:ANNA-7K2">Copy code</button><a class="btn small ghost" href="/account#referrals">See invites</a></div></div>` })
    : ({ html: `<p>Our customers can refer friends: you both get €250. Got a code from a friend? Enter it in your quote.</p>` }));

  rule(/output|production|produc|low today|no data|app shows|\berror\b|\be-?\d{2}\b|not producing/i, () => {
    if (!customer()) return { html: `<p>If you're a customer, sign in and I can check your system live. Common causes: cloudy weather, or the inverter losing its Wi-Fi connection (then the app shows no data, but the system still produces).</p>
      <div class="as-card"><div class="btns"><button class="btn small primary" data-act="signin">Sign in (demo customer)</button></div></div>${sources(src('monitoring'))}` };
    const p = production(), max = Math.max(...p.map((x) => x.kwh));
    return { html: `<p>I checked your system: <b>it's working normally.</b> Today and yesterday were heavily overcast in Aachen, so output is low (about ${fmt(p[p.length - 1].kwh, 1)} kWh today). December days are short too.</p>
      <div class="as-card"><h4>Last 14 days, kWh</h4><div class="as-chart">${p.map((x, i) => `<i class="${i >= p.length - 2 ? 'low' : ''}" style="height:${x.kwh / max * 100}%" title="${x.d.toLocaleDateString('en-GB')}: ${fmt(x.kwh, 1)} kWh"></i>`).join('')}</div>
      <div class="small muted">Sunny days next week: the forecast says ~9 kWh on Tuesday.</div></div>
      <p>About the app: ticket <b>T-1077</b> is open; support can reconnect your inverter's Wi-Fi remotely.</p>${sources(src('monitoring'))}` };
  });

  rule(/discount|promo|coupon|voucher|deal|offers?\b.*(current|any)|cheaper|sale\b/i, () => ({
    html: `<p>There's a welcome offer right now: <b>5% off</b> your whole order with code <b>WELCOME5</b>. ${customer() ? '' : 'Or, if a friend referred you, their code gives €250 off.'}</p>
    <div class="as-card"><div class="btns"><button class="btn small primary" data-act="promo:WELCOME5">Apply WELCOME5 to my quote</button></div></div>` }));

  rule(/financ|monthly|loan|pay (over|later|in)|instal?l?ments|subsid|grant|afford/i, () => {
    const t = SL.quoteTotals(cat);
    return { html: `<p>You can pay in full after installation, pay a 20% deposit, or spread the cost over 5–15 years. Slide to see your monthly payment for your current quote:</p>${finCard(t.total)}
      <p>Subsidies depend on your region; your advisor checks which ones apply during the survey.</p>${sources(src('financing', '§1–2'))}` };
  });

  rule(/package|compare|difference|essential|comfort|premium/i, () => {
    return { wide: true, html: `<p>We have three packages. All include installation, grid registration and the app:</p>${compareCard()}${sources(src('prices', 'Packages'))}` };
  });

  rule(/survey|visit|book|appointment|come and (look|see)|inspect/i, () => {
    const r = mapResult();
    return { html: `<p>A free roof survey is the next step: an engineer checks the roof, fuse box and shading (about 1 hour), and you get a fixed-price offer within 3 working days.${r ? ` I'll attach your result for <b>${esc(r.addr)}</b>.` : ''}</p><p>Pick a time:</p>${slots('book')}` };
  });

  rule(/battery|batteries|storage|night|evening/i, () => {
    const r = mapResult(), t = SL.quoteTotals(cat), kwh = r ? r.e.kwh : t.kwh;
    return { html: `<p>A battery stores midday sun for the evening. Homes without one use about 35% of their solar power; with one, about 65%.${kwh ? ` For your system (~${fmt(kwh)} kWh a year) that's about <span class="num">${fmt(kwh * 0.3)} kWh</span> more of your own power, worth roughly <span class="num">${money(kwh * 0.3 * 0.22)}</span> a year.` : ''}</p>
      ${prodCards([['vault-5', 'Covers a typical evening. Good for 1–3 people.'], ['vault-10', 'For families, a heat pump or an electric car.']])}
      ${sources(src('battery', 'Q2–3'))}` };
  });
  rule(/wallbox|charger|electric car|\bev\b|\bcar\b|tesla/i, () => ({ html: `<p>With an electric car, the <b>Charge 11</b> in solar mode charges from your surplus sun first. That typically raises the share of solar you use yourself by about 10 points.</p>${prodCards([['charge-11', 'Solar mode, 11 kW, 7.5 m cable.'], ['smart-meter', 'Lets the wallbox see your surplus in real time.']])}` }));
  rule(/heat ?pump|heating|hot water/i, () => ({ html: `<p>A heat pump runs well on solar power, especially in spring and autumn. Together with a battery it can cover a large part of your heating electricity.</p>${prodCards([['calor-8', 'For homes up to ~160 m². Installed price.'], ['smart-meter', 'Runs the heat pump on surplus sun first.']])}${sources(src('financing', 'Subsidies'))}` }));
  rule(/\bpanels?\b|black|bifacial|flat roof|carport/i, () => ({ html: `<p>Three panels to choose from:</p>${prodCards([['aurora-430', 'Best value for most pitched roofs.'], ['aurora-450-black', 'All black: the nicest look on dark roofs.'], ['terra-400-bifacial', 'Extra yield on flat roofs and carports.']])}` }));

  rule(/right for me|goes? (well )?with|compatible|fit|what else|recommend|suggest|what should i (buy|get)|for (this|my) roof/i, () => {
    const p = pageProduct();
    if (p && p.compatible.length) return { html: `<p><b>${esc(p.name)}</b> works with these. Customers often buy them together:</p>${prodCards(p.compatible.map((id) => [id, esc(cat.byId[id].short)]))}` };
    const r = mapResult();
    const kwp = r ? r.size.kwp : SL.quoteTotals(cat).kwp;
    return { html: `<p>${r ? `For <b>${esc(r.addr)}</b>` : 'For a typical home'} I'd suggest about <b>${fmt(kwp, 1)} kWp</b> with the <b>Comfort</b> package, plus:</p>
      ${prodCards([['vault-5', 'Uses about 30% more of your own power in the evening.'], ['smart-meter', 'Shows where every kWh goes; makes the battery smarter.'], ['bird-mesh', 'Keeps pigeons out; worth it in towns.']])}
      <div class="as-card"><div class="btns">${r ? `<button class="btn small primary" data-act="use-check">Make a quote for ${fmt(kwp, 1)} kWp</button>` : '<a class="btn small primary" href="/">Check my roof first</a>'}</div></div>` };
  });

  rule(/quote|price|cost|how much|total|explain my/i, () => {
    const r = mapResult();
    const q = SL.state().quote;
    return { html: `<p>${q.touched ? 'Here is your current quote:' : 'Here is a starting quote. Change anything in it, or ask me to.'}</p>${quoteCard()}
      ${r && !q.check ? `<div class="as-card"><p class="small" style="margin:0 0 6px">Want it sized to the roof you just checked?</p><button class="btn small primary" data-act="use-check">Use my roof: ${fmt(r.size.kwp, 1)} kWp</button></div>` : ''}${sources(src('prices'))}` };
  });

  rule(/pay ?back|why .*(years?|long)|worth it|profit|return|savings?|save\b/i, () => {
    const r = mapResult();
    if (!r) {
      const t = SL.quoteTotals(cat);
      return { html: `<p>Payback is the cost divided by what the system earns each year: power you don't buy, plus power you sell, minus upkeep. For your current quote (${money(t.total)}), we estimate about <span class="num">${money(t.yearly)}</span> a year, so roughly <span class="num">${fmt(t.payback, 1)} years</span>.</p><p>Check your own roof on the map for exact numbers.</p>${sources(src('payback', '§1–3'))}` };
    }
    const e = r.e, f = e.first;
    return { html: `<p>For <b>${esc(r.addr)}</b> with <span class="num">${fmt(r.size.kwp, 1)} kWp</span>:</p>
      <ul><li>Installation costs about <span class="num">${money(e.cost)}</span>.</li>
      <li>Year one: you save <span class="num">${money(f.savings)}</span> on your bill and earn <span class="num">${money(f.sales)}</span> selling power, minus <span class="num">${money(f.maint)}</span> upkeep.</li>
      <li>That's about <span class="num">${money(f.net)}</span> a year, so it pays back in <span class="num">${yrs(e.payback)} years</span>.</li></ul>
      <p>The biggest lever is using more of the power yourself, e.g. with a battery or an electric car.</p>
      <div class="as-card"><div class="btns"><button class="btn small" data-act="ask:Would a battery help?">Would a battery help?</button></div></div>${sources(src('payback', '§1–3'), src('prices'))}` };
  });

  rule(/install|process|how long|steps?\b|timeline|what happens (after|next)/i, () => ({ html: `<p>From first contact to producing power usually takes <b>4–8 weeks</b>:</p>
    <ol><li><b>Roof survey</b>: about 1 hour, free.</li><li><b>Fixed-price offer</b> within 3 working days.</li><li><b>Grid registration</b>: we do the paperwork.</li><li><b>Installation</b>: 1–2 days.</li><li><b>Switch-on</b> and app setup.</li></ol>
    <div class="as-card"><div class="btns"><button class="btn small primary" data-act="ask:Book a free roof survey">Book a free roof survey</button></div></div>${sources(src('installation', 'ch. 1–5'))}` }));

  rule(/warrant|guarantee/i, () => ({ html: `<p>Panels: <b>25–30 years</b> product and performance warranty. Inverter and battery: <b>10 years</b> (15 with the Care plan). Our installation work: 5–15 years, depending on the package.</p>${sources(src('warranty', '§1–3'))}` }));
  rule(/clean|mainten|service plan|care plan|check-?up/i, () => ({ html: `<p>Panels need very little care: rain does most of the cleaning. We recommend a check every 2–3 years, or the Care plan with a yearly visit and longer warranty.</p>${prodCards([['care-plan', 'Yearly visit + 15-year warranty on inverter and battery.'], ['cleaning', 'Only needed near farms, trees or busy roads.']])}${sources(src('maintenance'))}` }));
  rule(/^(hi|hello|hey|hallo|good (morning|afternoon|evening))\b/i, () => ({ html: `<p>Hi${customer() ? ' ' + esc(first()) : ''}! How can I help?</p>` }));

  function signInFirst(what) {
    return { html: `<p>To ${what}, please sign in to your account.</p><div class="as-card"><div class="btns"><button class="btn small primary" data-act="signin">Sign in (demo customer)</button></div></div>` };
  }
  function fallback(text) {
    // Look through the documents before giving up, as the real assistant would.
    const words = text.toLowerCase().match(/[a-zäöüß]{4,}/g) || [];
    let best = null, score = 0;
    help.articles.forEach((a) => a.sections.forEach((s, i) => {
      const hay = (a.title + ' ' + s.h + ' ' + s.p).toLowerCase();
      const n = words.filter((w) => hay.includes(w)).length;
      if (n > score) { score = n; best = { a, s, i }; }
    }));
    if (best && score >= 2) return { html: `<p>${esc(best.s.p)}</p>${sources(src(best.a.id, '§' + (best.i + 1)))}` };
    SL.save((s) => { s.answered['unanswered:' + text] = true; });
    return { html: `<p>I couldn't find that in our documents, and I'd rather not guess. Shall I ask a solar advisor to answer you?</p>`, chips: ['Yes, ask a person', 'No thanks'] };
  }
  // What was said, for staff and the handover flow: cards become a short note ("[showed: Vault 5 Battery]"), not their button text.
  function bubbleText(bubble) {
    const copy = bubble.cloneNode(true);
    const shown = Array.from(copy.querySelectorAll('.as-prod b')).map((b) => b.textContent.trim());
    copy.querySelectorAll('.as-carousel, .as-card, .as-slots, .as-sources, .btns, button, form').forEach((el) => el.remove());
    copy.querySelectorAll('p, li, br, div, h3, h4, b, strong').forEach((el) => el.after(' '));
    const text = copy.textContent.replace(/\s+/g, ' ').replace(/ ([.,:;!?])/g, '$1').trim();
    return (text + (shown.length ? ' [showed: ' + shown.join(', ') + ']' : '')).trim().slice(0, 400);
  }
  function transcript() {
    return Array.from(log.querySelectorAll('.as-msg')).map((m) => ({ from: m.classList.contains('me') ? 'customer' : 'assistant',
      text: m.querySelector('.bubble') ? bubbleText(m.querySelector('.bubble')) : '' })).filter((m) => m.text).slice(-14);
  }
  async function handover() {
    const ctx = context(), conv = transcript();
    const asked = conv.filter((m) => m.from === 'customer' && !/person|human/i.test(m.text)).map((m) => m.text).slice(-3);
    let ai;
    try { ai = await SL.ai('handover_summary', { transcript: conv, customer: ctx.customer, on_screen: ctx.on_screen, quote: ctx.quote, page }); }
    catch (e) { ai = { source: 'demo', result: { summary: asked.join('; ') || 'Asked for a person.', intent: 'info', lead_score: 0, next_step: 'Reply to the customer.' } }; }
    const h = ai.result, t = SL.quoteTotals(cat);
    SL.save((s) => s.handovers.unshift({ id: 'h' + Date.now(), name: customer() ? who() : 'You (demo visitor)', summary: h.summary, intent: h.intent, lead_score: h.lead_score,
      next_step: h.next_step, urgency: h.urgency, source: ai.source, asked, transcript: conv, page, time: new Date().toISOString(), value: SL.state().quote.touched ? Math.round(t.total) : 0 }));
    return { html: `<p>I've passed this to a solar advisor, with a summary so you don't have to repeat yourself. Advisors reply Mon–Fri 8:00–18:00, usually within an hour.</p>
      <div class="as-card"><div class="row between"><h4 style="margin:0">Summary for the advisor</h4>${SL.aiBadge(ai.source)}</div><div class="small" style="margin-top:6px">${esc(h.summary)}</div>
      <div class="btns"><a class="btn small ghost" href="/admin#inbox">See it in the staff inbox (demo)</a></div></div>` };
  }

  /* ---------------- actions on cards (buttons inside answers) */
  const ACT = {
    add: async (id, btn) => { await SL.addToQuote(id, 1, true); btn.textContent = 'In your quote ✓'; btn.disabled = true; btn.classList.remove('primary'); SL.toast('Added to your quote', '<a href="/quote">View quote</a>'); },
    pkg: (id) => { SL.save((s) => { s.quote.pkg = id; s.quote.touched = true; }); const t = SL.quoteTotals(cat); bot({ html: `<p>Switched to <b>${esc(t.pkg.name)}</b>. Your quote is now <span class="num">${money(t.total)}</span>.</p>${quoteCard()}` }); },
    book: (slot, btn) => {
      btn.closest('.as-slots').querySelectorAll('button').forEach((b) => { b.disabled = true; b.style.opacity = b === btn ? 1 : .4; });
      const r = mapResult(), t = SL.quoteTotals(cat);
      SL.save((s) => {
        s.bookings.unshift({ slot, addr: r ? r.addr : (customer() ? 'Lindenweg 12, Aachen' : 'Address to confirm'), created: SL.today() });
        s.leads.unshift({ id: 'L-' + (900 + s.leads.length), name: customer() ? who() : 'You (demo visitor)', city: r ? r.addr.split(',').slice(-1)[0].trim() : 'Aachen',
          kwp: +(r ? r.size.kwp : t.kwp).toFixed(1), value: Math.round(t.total), stage: 'survey', source: 'Assistant', date: SL.today() });
      });
      bot({ html: `<p><b>Booked: ${esc(slot)}.</b> You'll get a confirmation email and a reminder the day before. The engineer will see your result before arriving.</p>
        <div class="as-card"><div class="btns"><button class="btn small" data-act="ask:What happens after the survey?">What happens next?</button>${customer() ? '<a class="btn small ghost" href="/account#orders">My appointments</a>' : ''}</div></div>` });
    },
    resched: (slot, btn) => {
      btn.closest('.as-slots').querySelectorAll('button').forEach((b) => { b.disabled = true; b.style.opacity = b === btn ? 1 : .4; });
      SL.save((s) => { s.resched = slot; });
      bot({ html: `<p><b>Done:</b> your wallbox installation is moved to <b>${esc(slot)}</b>. Jonas M. has been told, and you'll get a new confirmation.</p>` });
    },
    ticket: (_, btn) => {
      const card = btn.closest('.as-card'), f = (k) => card.querySelector(`[data-f="${k}"]`).value.trim();
      if (!f('subject')) { card.querySelector('[data-f="subject"]').focus(); return; }
      card.querySelectorAll('input, textarea, select, button').forEach((el) => { el.disabled = true; });
      const form = { subject: f('subject'), text: f('text'), topic: f('topic') }, photo = ticketPhoto;
      ticketPhoto = null;
      think(async () => {
        const x = await SL.triageTicket(form, photo, { name: who(), first_name: first(), system: cust && cust.system });
        const tr = x.triage;
        return { html: `<p>Ticket <b>${x.id}</b> is open. ${tr.needs_technician ? 'A technician will contact you within 24 hours.' : 'Our team will reply within one working day.'}</p>
          <div class="as-card"><div class="row between"><h4 style="margin:0">${esc(tr.category)}</h4>${SL.aiBadge(x.source)}</div>
            <div class="row wrap" style="margin:6px 0"><span class="pill ${tr.urgency === 'urgent' || tr.urgency === 'high' ? 'bad' : tr.urgency === 'low' ? 'good' : 'warn'}">Urgency: ${esc(tr.urgency)}</span>${tr.needs_technician ? '<span class="pill blue">Technician visit</span>' : ''}</div>
            ${x.photo ? `<div class="small"><b>From your photo:</b> ${esc(x.photo.what_it_shows)}</div>` : ''}
            ${tr.likely_cause ? `<div class="small"><b>Likely cause:</b> ${esc(tr.likely_cause)}</div>` : ''}
            ${tr.self_fix ? `<div class="notice ${tr.urgency === 'urgent' ? 'warn' : ''}" style="margin-top:8px"><div><b>${tr.urgency === 'urgent' ? 'Do this now' : 'While you wait, try this'}</b><div class="small">${esc(tr.self_fix)}</div></div></div>` : ''}
            <div class="btns"><a class="btn small primary" href="/account#support/${x.id}">View ticket</a></div></div>` };
      });
    },
    photo: async (_, btn) => { const file = await SL.pickFile('image/*'); if (file) { ticketPhoto = file; btn.textContent = '📎 ' + file.name; } },
    read: (kind) => (kind === 'bill' ? readBill(pendingFile) : checkPhoto(pendingFile)),
    doc: (name) => SL.fakeDownload(name),
    copy: (code) => { navigator.clipboard && navigator.clipboard.writeText(code); SL.toast(`Code ${esc(code)} copied`); },
    promo: (code) => { SL.save((s) => { s.quote.promo = code; s.quote.touched = true; }); bot({ html: `<p>Applied <b>${esc(code)}</b>.</p>${quoteCard()}` }); },
    'use-check': () => {
      const r = mapResult();
      SL.save((s) => { s.quote.kwp = +r.size.kwp.toFixed(1); s.quote.check = { addr: r.addr, kwhPerKwp: r.kwhPerKwp }; s.quote.touched = true; });
      bot({ html: `<p>Done: your quote is now sized for <b>${esc(r.addr)}</b>.</p>${quoteCard()}` });
    },
    signin: () => { SL.save((s) => { s.role = 'customer'; }); bot({ html: '<p>Signed in as <b>' + esc(who()) + '</b> (demo customer). Ask me again and I can see your system, orders and tickets.</p>' }); setTimeout(() => location.reload(), 900); },
    upload: async (kind) => {
      const file = await SL.pickFile(kind === 'photo' ? 'image/*' : 'image/*,application/pdf');
      if (!file) return;
      pendingFile = file;
      me(`<span class="as-file">${kind === 'photo' ? '🖼' : '📄'} ${esc(file.name)}</span>`);
      if (kind) return ACT.read(kind);
      if (/bill|rechnung|invoice|stadtwerke|energy|strom/i.test(file.name)) return ACT.read('bill');
      bot({ html: '<p>Got it. What is this?</p>' + `<div class="as-card"><div class="btns"><button class="btn small primary" data-act="read:bill">My electricity bill</button><button class="btn small" data-act="read:photo">A photo of a problem</button></div></div>` });
    },
    'bill-apply': () => {
      const b = SL.state().lastBill; if (!b) return;
      const size = SL.sizeFromBill(b);
      SL.save((s) => { s.quote.kwp = size.kwp; s.quote.addons[size.battery] = Math.max(1, s.quote.addons[size.battery] || 0); s.quote.bill = { yearly_kwh: b.yearly_kwh, price_per_kwh: b.price_per_kwh }; s.quote.touched = true; });
      bot({ html: `<p>Updated your quote: <b>${fmt(size.kwp, 1)} kWp</b> with a ${esc(cat.byId[size.battery].name)}, priced with your own electricity price.</p>${quoteCard()}` });
    },
    ticketphoto: () => { ticketPhoto = pendingFile; bot({ html: `<p>I'll attach the photo. Tell me a bit more:</p>${ticketForm(SL.state().lastPhoto ? SL.state().lastPhoto.what_it_shows : '')}` }); },
    ask: (text) => ask(text),
  };
  function readBill(file) {
    think(async () => {
      const r = await SL.ai('bill_reader', { page }, { file: await SL.readFile(file) });
      const b = r.result;
      if (!b.yearly_kwh) return { html: `<p>I couldn't read the yearly use from that file. Could you send a clearer photo of the page with your consumption?</p>${button('upload:bill', 'Try another file')}` };
      SL.save((s) => { s.lastBill = b; });
      const size = SL.sizeFromBill(b), q = SL.state().quote;
      const t = SL.quoteTotals(cat, Object.assign({}, q, { kwp: size.kwp, addons: Object.assign({}, q.addons, { [size.battery]: 1 }), bill: b }));
      return { html: `<p>I read your bill:</p>
        <div class="as-card"><div class="row between"><h4 style="margin:0">From your bill</h4>${SL.aiBadge(r.source)}</div>
          <div class="line"><span>Yearly use</span><b>${fmt(b.yearly_kwh)} kWh</b></div>${b.price_per_kwh ? `<div class="line"><span>Your price</span><b>${money(b.price_per_kwh, 2)} / kWh</b></div>` : ''}
          ${b.supplier ? `<div class="line"><span>Supplier</span><span>${esc(b.supplier)}</span></div>` : ''}${b.period ? `<div class="line"><span>Period</span><span>${esc(b.period)}</span></div>` : ''}
          ${b.confidence && b.confidence !== 'high' ? '<div class="small muted">Please check these numbers: the bill was hard to read.</div>' : ''}
          ${b.notes ? `<div class="small muted">${esc(b.notes)}</div>` : ''}</div>
        <p>For that use, I'd suggest <b>${fmt(t.kwp, 1)} kWp</b> with a <b>${esc(cat.byId[size.battery].name)}</b>. At your price you'd save about <span class="num">${money(t.yearly)}</span> a year; payback ~${fmt(t.payback, 1)} years.</p>
        ${button('bill-apply', 'Use this in my quote')}` };
    });
  }
  function checkPhoto(file) {
    think(async () => {
      const r = await SL.ai('photo_check', { purpose: customer() ? 'support' : 'survey', page, customer_note: '' }, { file: await SL.readFile(file) });
      const x = r.result;
      SL.save((s) => { s.lastPhoto = x; });
      return { html: `<div class="as-card"><div class="row between"><h4 style="margin:0">What I see</h4>${SL.aiBadge(r.source)}</div>
          <p class="small" style="margin:6px 0">${esc(x.what_it_shows || '')}</p>
          ${x.error_code ? `<div class="line"><span>Error code</span><b>${esc(x.error_code)}</b></div>` : ''}
          ${x.likely_cause ? `<div class="small"><b>Likely cause:</b> ${esc(x.likely_cause)}</div>` : ''}
          ${x.safe_to_use === false ? '<div class="notice warn" style="margin-top:8px"><div><b>Please don\'t touch it.</b> <span class="small">Switch off the inverter if you can do so safely.</span></div></div>' : ''}
          ${x.self_fix ? `<div class="small" style="margin-top:6px"><b>Try this:</b> ${esc(x.self_fix)}</div>` : ''}</div>
        ${customer() ? (x.needs_technician ? button('ticketphoto', 'Open a ticket with this photo') : button('ticketphoto', 'Still a problem? Open a ticket', false)) : button('ask:Talk to a person', 'Ask a person', false)}` };
    });
  }
  function installText() { return SL.state().resched || 'Tue 15 Dec, 8:00–12:00'; }

  /* ---------------- conversation */
  function msg(who, html, extra = '') {
    const el = document.createElement('div');
    el.className = `as-msg ${who}${extra}`;
    el.innerHTML = `<div class="bubble">${html}</div>` + (who === 'bot' ? '<div class="as-foot"><button title="Helpful" data-fb>👍</button><button title="Not helpful" data-fb>👎</button></div>' : '');
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    persist();
    return el;
  }
  const me = (html) => msg('me', html);
  function bot(a) {
    // keep the wide layout for tables: they need the room
    msg('bot', a.html, a.wide ? ' wide' : '');
    setChips(a.chips);
  }
  function think(answer) {
    busy = true; setChips([]);
    const t = document.createElement('div'); t.className = 'as-msg bot'; t.innerHTML = '<div class="as-typing"><i></i><i></i><i></i></div>';
    log.appendChild(t); log.scrollTop = log.scrollHeight;
    setTimeout(async () => {
      let a;
      try { a = await answer(); } catch (e) { a = { html: `<p>Sorry, I can't answer right now. ${esc(e.message || '')}</p>`, chips: ['Talk to a person'] }; console.error(e); }
      t.remove(); bot(a); busy = false;
    }, 550 + Math.random() * 450);
  }
  function ask(text) {
    text = text.trim();
    if (!text || busy) return;
    me(esc(text).replace(/\n/g, '<br>'));
    input.value = ''; resize(); send.disabled = true;
    if (/^no thanks$/i.test(text)) return think(() => ({ html: '<p>No problem. Anything else I can help with?</p>' }));
    if (/^(yes, ask a person|talk to a person)$/i.test(text)) return think(handover);
    if (live) return think(() => askFlow(text));
    const hit = R.find((r) => r.re.test(text));
    think(() => hit ? hit.fn(text) : fallback(text));
  }

  /* ---------------- the Langflow assistant flow */
  function context() {
    const r = mapResult(), p = pageProduct(), q = SL.state().quote, t = SL.quoteTotals(cat);
    const open = cust ? cust.orders.filter((o) => o.status !== 'Completed') : [];
    return {
      page, signed_in: customer(),
      customer: cust ? { name: who(), address: cust.address, system: cust.system,
        open_orders: open.map((o) => ({ id: o.id, title: o.title, status: o.status, next_step: (o.steps.find((s) => !s.done) || {}).name, note: (o.steps.find((s) => !s.done) || {}).note || installText() })),
        open_tickets: cust.tickets.filter((x) => x.status !== 'Resolved').map((x) => ({ id: x.id, subject: x.subject, status: x.status })) } : null,
      on_screen: r ? { type: 'roof_result', address: r.addr, kwp: +r.size.kwp.toFixed(1), panels: r.size.panels, yearly_kwh: Math.round(r.e.kwh), cost: Math.round(r.e.cost),
        first_year_net: Math.round(r.e.first.net), payback_years: isFinite(r.e.payback) ? +r.e.payback.toFixed(1) : null, verdict: r.verdict[2] }
        : p ? { type: 'product', id: p.id, name: p.name, price: p.price, unit: p.unit } : null,
      quote: q.touched ? { package: t.pkg.name, kwp: +t.kwp.toFixed(1), total: Math.round(t.total), items: t.lines.map((l) => l.name), promo: q.promo, yearly_savings: Math.round(t.yearly) } : null,
      catalog: cat.products.map((x) => ({ id: x.id, name: x.name, category: x.category, price: x.price, unit: x.unit, short: x.short })),
      packages: cat.packages.map((x) => ({ id: x.id, name: x.name, per_kwp: x.per_kwp, fixed: x.fixed, features: x.features })),
      promos: ['WELCOME5'],
      allowed_actions: Object.keys(CARDS),
    };
  }
  async function askFlow(text) {
    const r = await SL.ai('assistant', Object.assign(context(), { message: text }), { session: true });
    const a = r.result;
    // no source and "I don't know": count it as a knowledge gap for the staff dashboard
    if (!a.sources.length && /couldn't find|don't know|not sure|no information/i.test(a.answer)) SL.save((s) => { s.answered['unanswered:' + text] = true; });
    let html = md(a.answer) + a.actions.map((x) => (CARDS[x.type] ? CARDS[x.type](x) : '')).join('');
    const cites = a.sources.map(srcOf).filter(Boolean);
    if (cites.length) html += sources(...cites);
    if (a.handover) html += (await handover()).html;
    return { html, chips: a.suggestions.length ? a.suggestions : undefined, wide: a.actions.some((x) => x.type === 'compare_packages') };
  }

  function suggestions() {
    const r = mapResult(), p = pageProduct(), c = customer();
    if (page === 'map' && r) return [r.e.payback === Infinity ? "Why won't this pay back?" : `Why ${yrs(r.e.payback)} years to pay back?`, 'What should I buy for this roof?', 'Turn this into a quote', 'Book a free roof survey'];
    if (p) return [`Is the ${p.name} right for me?`, 'What goes well with it?', 'How is it installed?', 'Any current offers?'];
    if (page === 'quote') return ['Explain my quote', 'Compare packages', 'How can I pay monthly?', 'Any current offers?', 'Book a free roof survey'];
    if (page === 'checkout') return ['What payment options are there?', 'What happens after I order?', 'Talk to a person'];
    if (c) return ['When is my wallbox installed?', 'Why is my output low today?', 'I need to reschedule', 'Download my invoice', 'Something is broken', 'Refer a friend'];
    if (page === 'help') return ['The app shows no data', 'What does the warranty cover?', 'Talk to a person'];
    if (page === 'shop') return ['Which battery is right for me?', 'Do I need a wallbox?', 'Compare packages', 'Any current offers?'];
    return ['How does installation work?', 'Do I need a battery?', 'Compare packages', 'Upload my electricity bill', 'Book a free roof survey'];
  }
  function setChips(list) {
    chips.innerHTML = (list || suggestions()).map((s) => `<button>${esc(s)}</button>`).join('');
    persist();
  }
  function greet() {
    const r = mapResult(), c = customer();
    let h = c ? `<p>Hi ${esc(first())}! Your system is <b>producing normally</b>, and your wallbox installation is on <b>${esc(installText())}</b>. What can I do for you?</p>`
      : r ? `<p>Hi! I see you're looking at <b>${esc(r.addr)}</b>. Ask me anything about the result, or about going solar with us.</p>`
      : `<p>Hi! I'm the Sunlane assistant. I can help you check your roof, pick products, build a quote, book a survey, and answer questions using our guides and price lists.</p>`;
    if (full) h += `<div class="as-card"><div class="btns">${(c ? [['Track my order', 'Where is my order?'], ['Check my system', 'Why is my output low today?'], ['Get support', 'Something is broken'], ['Documents', 'Download my invoice']]
      : [['Check my roof', null], ['Find products', 'What should I buy?'], ['Build a quote', 'Explain my quote'], ['Book a survey', 'Book a free roof survey'], ['Pay monthly', 'How can I pay monthly?']])
      .map(([l, q]) => q ? `<button class="btn small" data-act="ask:${q}">${l}</button>` : '<a class="btn small" href="/">Check my roof</a>').join('')}</div></div>`;
    bot({ html: h });
  }

  /* ---------------- panel */
  function persist() { sessionStorage.setItem(KEY, JSON.stringify({ log: log.innerHTML, chips: chips.innerHTML, open: panel && !panel.hidden, role: SL.state().role })); }
  function renderContext() {
    const el = panel.querySelector('.as-ctx'), c = contextHTML();
    el.hidden = !c;
    if (c) el.innerHTML = `<span class="dot ${c[0]}"></span><div><b>${c[1]}</b><span class="muted">${c[2]}</span></div>`;
  }
  const resize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 110) + 'px'; };

  function build(host) {
    panel = document.createElement('section');
    panel.className = 'as-panel' + (full ? ' full' : '');
    panel.setAttribute('role', full ? 'region' : 'dialog');
    panel.setAttribute('aria-label', 'Sunlane assistant');
    panel.innerHTML = `
      <div class="as-head"><span class="as-sun">${SL.icons.sun}</span>
        <div><b>Sunlane assistant</b><span class="as-status"><i></i><span data-status>${live ? 'AI · answers from our documents' : 'Demo answers · Langflow not connected'}</span></span></div>
        <div class="acts">
          <button data-new title="New conversation" aria-label="New conversation"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></button>
          ${full ? '' : `<a href="/assistant" title="Open full screen" aria-label="Open full screen"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg></a>
          <button data-close title="Close" aria-label="Close"><svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" stroke-width="1.8"><path d="M3 3l10 10M13 3L3 13"/></svg></button>`}
        </div></div>
      <div class="as-ctx" hidden></div>
      <div class="as-log" aria-live="polite"></div>
      <div class="as-chips"></div>
      <form class="as-form">
        <button type="button" class="attach" title="Attach a bill or photo" aria-label="Attach a file"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/></svg></button>
        <textarea rows="1" placeholder="Ask about solar, products, your order…" aria-label="Your message"></textarea>
        <button class="send" disabled aria-label="Send"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5"/></svg></button>
      </form>
      <div class="as-fine">${live ? 'AI can make mistakes; prices and dates come from our systems.' : 'Demo: scripted answers until the Langflow flow is connected.'} · <button data-human>Talk to a person</button></div>`;
    host.appendChild(panel);
    log = panel.querySelector('.as-log'); input = panel.querySelector('textarea'); send = panel.querySelector('.send'); chips = panel.querySelector('.as-chips');

    panel.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); ask(input.value); });
    input.addEventListener('input', () => { send.disabled = !input.value.trim(); resize(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input.value); } });
    panel.querySelector('.attach').addEventListener('click', () => ACT.upload(''));
    panel.querySelector('[data-human]').addEventListener('click', () => ask('Talk to a person'));
    panel.querySelector('[data-new]').addEventListener('click', () => { log.innerHTML = ''; greet(); });
    chips.addEventListener('click', (e) => { if (e.target.tagName === 'BUTTON') ask(e.target.textContent); });
    log.addEventListener('click', (e) => {
      const fb = e.target.closest('[data-fb]');
      if (fb) { fb.parentElement.querySelectorAll('button').forEach((b) => b.classList.remove('on')); fb.classList.add('on'); persist(); return; }
      const b = e.target.closest('[data-act]');
      if (!b || b.disabled) return;
      e.preventDefault();
      const [name, ...rest] = b.dataset.act.split(':');
      if (ACT[name]) ACT[name](rest.join(':'), b);
      persist();
    });
    log.addEventListener('input', (e) => {
      if (!e.target.matches('[data-fin-range]')) return;
      const card = e.target.closest('[data-fin]'), years = +e.target.value;
      card.querySelector('[data-fin-years]').textContent = years + ' years';
      card.querySelector('[data-fin-monthly]').textContent = money(SL.monthly(+card.dataset.fin, years, 3.9));
    });

    const saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (saved && saved.log && saved.role === SL.state().role) { log.innerHTML = saved.log; log.scrollTop = log.scrollHeight; setChips(); } // keep the conversation, suggest for this page
    else greet();
    renderContext();
  }

  function open() {
    panel.hidden = false; $('.as-launch').hidden = true;
    renderContext(); if (!chips.innerHTML) setChips();
    persist(); input.focus();
  }
  function close() { panel.hidden = true; $('.as-launch').hidden = false; persist(); }

  window.SLAssistant = {
    open, ask: (t) => { if (!full) open(); ask(t); },
    contextChanged() { // called by pages when what's on screen changes (e.g. a new roof result)
      if (!panel) return;
      renderContext();
      if (!busy) setChips();
      if (!full && panel.hidden && !sessionStorage.getItem('sl-nudged')) {
        sessionStorage.setItem('sl-nudged', '1');
        const n = $('.as-nudge'); n.textContent = 'Questions about this result? I can explain the numbers.'; n.hidden = false;
        setTimeout(() => { n.hidden = true; }, 9000);
      }
    },
  };

  async function init() {
    [help, cat, live] = await Promise.all([SL.data('help'), SL.catalog(), SL.aiLive('assistant')]);
    cust = SL.isCustomer() ? await SL.customer() : null;
    help = Object.assign({}, help, { articles: help.articles.concat(SL.state().kbExtra).filter((x) => !SL.state().kbOff[x.id]) });
    const host = $('#assistant-full');
    full = !!host;
    if (full) { build(host); setChips(); input.focus(); return; }
    const l = document.createElement('div');
    l.className = 'as-launch';
    l.innerHTML = `<div class="as-nudge" hidden></div><button class="as-fab" aria-label="Open the assistant"><span class="as-sun">${SL.icons.sun}</span>Ask Sunlane</button>`;
    document.body.appendChild(l);
    build(document.body);
    panel.hidden = true;
    l.querySelector('.as-fab').addEventListener('click', open);
    l.querySelector('.as-nudge').addEventListener('click', open);
    panel.querySelector('[data-close]').addEventListener('click', close);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) close(); });
    window.addEventListener('sl:change', renderContext);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
