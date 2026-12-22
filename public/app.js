'use strict';
/* global code128svg */
const $ = (s, el = document) => el.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = n => (+n || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = n => (+n || 0).toLocaleString('en-PK', { maximumFractionDigits: 2 });
const r4 = n => Math.round(n * 1e4) / 1e4;
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const main = $('#main');
let ME = null, DIRTY = false;
let TB = {}; // toolbar handlers of the open page: new, save, edit, del, first, prev, next, last, print, stat
const ICONS = { plus: 'M12 5v14M5 12h14', save: 'M5 3h11l3 3v15H5zM8 3v6h8V3M8 21v-7h8v7', edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', first: 'M6 5v14M18 6l-7 6 7 6', prev: 'M15 6l-6 6 6 6', next: 'M9 6l6 6-6 6',
  last: 'M18 5v14M6 6l7 6-7 6', print: 'M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z', x: 'M6 6l12 12M18 6L6 18' };
const ico = n => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`;
const cache = {};

async function api(url, body) {
  const r = await fetch(url, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== '/api/login') { ME = null; loginPage(); throw new Error('Please log in'); }
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const master = async t => (cache[t] ??= await api('/api/m/' + t));
function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = err ? 'err show' : 'show';
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = ''), 4000);
}
const can = r => ME.rights.includes(r);
const options = (list, sel, label = x => x.name) => list.map(x => `<option value="${esc(x.id)}" ${String(sel) === String(x.id) ? 'selected' : ''}>${esc(label(x))}</option>`).join('');
const stockText = (pieces, pcs) => pcs > 1 ? `${Math.trunc(pieces / pcs)} packs + ${num(pieces - Math.trunc(pieces / pcs) * pcs)} pcs` : `${num(pieces)}`;

// ---------- definitions ----------
const DOCS = {
  SALE: { title: 'Sale (cash / credit)', key: 'F2', party: 'customer', paid: true, salesman: true, level: true, bonus: true, from: ['QUO', 'SO'] },
  SRET: { title: 'Sales Return', key: 'F7', party: 'customer', paid: true, batch: true, from: ['SALE'] },
  QUO: { title: 'Quotation', party: 'customer', salesman: true, level: true, noGodown: true },
  SO: { title: 'Sale Order', party: 'customer', salesman: true, level: true, noGodown: true, from: ['QUO'] },
  REF: { title: 'Refused Sale (not in stock)', party: 'customer', noGodown: true, noRate: true },
  PUR: { title: 'Purchase (GRN)', key: 'F3', party: 'supplier', buy: true, paid: true, batch: true, bonus: true, ref: true, from: ['PO'] },
  PRET: { title: 'Purchase Return', party: 'supplier', buy: true, paid: true, batch: true, ref: true, from: ['PUR'] },
  PO: { title: 'Purchase Order', party: 'supplier', buy: true, bonus: true, noGodown: true },
  TRF: { title: 'Stock Transfer', buy: true, noRate: true },
  ADJ: { title: 'Stock Adjustment / Opening / Count', buy: true, batch: true, count: true },
};
const VOUCHERS = { CPV: ['Cash Payment Voucher', 'F8'], CRV: ['Cash Receipt Voucher'], JV: ['Journal Voucher'] };
const TITLES = { ...Object.fromEntries(Object.entries(DOCS).map(([k, v]) => [k, v.title])), ...Object.fromEntries(Object.entries(VOUCHERS).map(([k, v]) => [k, v[0]])) };
const FIN = new Set(['ledger', 'cashbook', 'parties', 'trial', 'pnl', 'balance', 'profit']);
const ADMIN_REPORTS = new Set(['activity', 'sessions']);
const D7 = () => new Date(Date.now() - 7 * 864e5 - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const REPORTS = {
  stock: { title: 'Stock in hand', key: 'F5', params: [['godown_id', 'godown'], ['company', 'text']] },
  stock_ledger: { title: 'Stock ledger (item)', params: [['item_id', 'item'], ['godown_id', 'godown'], ['from', 'date'], ['to', 'date']], manual: true },
  expiry: { title: 'Near expiry', params: [['days', 'number', 90]] },
  reorder: { title: 'Reorder list' },
  autopo: { title: 'Auto purchase order (from sales)', params: [['days', 'number', 30], ['proj_days', 'number', 15], ['company', 'text']] },
  zero: { title: 'Zero / sold-out stock' },
  movement: { title: 'Fast / slow / dead items', params: [['days', 'number', 30]] },
  narcotics: { title: 'Narcotics register', params: [['from', 'date'], ['to', 'date']] },
  refused: { title: 'Refused sales', params: [['from', 'date'], ['to', 'date']] },
  sales: { title: 'Daily sales', params: [['from', 'date', D7], ['to', 'date', today]] },
  sales_people: { title: 'User / salesman sales', params: [['from', 'date', today], ['to', 'date', today]] },
  profit: { title: 'Item-wise profit', params: [['from', 'date'], ['to', 'date']] },
  prices: { title: 'Purchase price history', params: [['item_id', 'item']] },
  daybook: { title: 'Day book (audit)', params: [['from', 'date', today], ['to', 'date', today]] },
  cashbook: { title: 'Cash book / daily closing', params: [['from', 'date', today], ['to', 'date', today]] },
  ledger: { title: 'Account ledger', key: 'F6', params: [['account_id', 'account'], ['from', 'date'], ['to', 'date']], manual: true },
  parties: { title: 'Party balances', params: [['party', 'select:customer,supplier']] },
  trial: { title: 'Trial balance', params: [['to', 'date']] },
  pnl: { title: 'Profit & loss', params: [['from', 'date'], ['to', 'date']] },
  balance: { title: 'Balance sheet', params: [['to', 'date']] },
  activity: { title: 'Activity log', params: [['from', 'date', today], ['to', 'date', today]] },
  sessions: { title: 'Logged-in users' },
};
const reportRight = r => (ADMIN_REPORTS.has(r) ? 'users' : FIN.has(r) ? 'fin_reports' : 'reports');
const yesNo = 'select:0=No,1=Yes';
const MASTERS = {
  items: { title: 'Items', key: 'F4', cols: ['code', 'name', 'generic', 'company', 'pcs', 'sale_price', 'location'], fields: [
    ['code'], ['barcode'], ['name', 'Name *'], ['generic', 'Generic / salt'], ['company', 'Manufacturer'], ['category'], ['item_class', 'Class'],
    ['location', 'Rack / location'], ['pack', 'Pack (e.g. 10x10)'], ['pcs', 'Pieces per pack', 'number', 1], ['sale_price', 'Sale price (pack)', 'number'],
    ['sale_price2', 'Sale price 2 (pack)', 'number'], ['cost_price', 'Avg cost (pack)', 'number'], ['tax_pct', 'Tax %', 'number'],
    ['reorder_level', 'Reorder level (packs)', 'number'], ['optimum_level', 'Optimum level (packs)', 'number'], ['max_disc', 'Max sale disc %', 'number'],
    ['lock_price', 'Lock sale price', yesNo], ['narcotic', 'Narcotic', yesNo], ['active', 'Active', 'select:1=Yes,0=No']] },
  accounts: { title: 'Accounts & parties', cols: ['code', 'name', 'type', 'party', 'area', 'phone', 'credit_limit'], fields: [
    ['code'], ['name', 'Name *'], ['type', 'Type', 'select:asset,liability,equity,income,expense'], ['party', 'Party', 'select:=--,customer,supplier'],
    ['contact', 'Contact person'], ['phone'], ['address'], ['city'], ['area', 'Area / route'], ['cnic', 'CNIC'], ['ntn', 'NTN'], ['email'],
    ['credit_limit', 'Credit limit', 'number'], ['credit_days', 'Credit days', 'number'], ['price_level', 'Price level', 'select:1,2']] },
  godowns: { title: 'Godowns', cols: ['name'], fields: [['name', 'Name *']] },
  users: { title: 'Users', cols: ['username', 'role', 'active'], fields: [['username', 'Username *'], ['password', 'New password', 'password'], ['role', 'Group', 'groups'], ['active', 'Active', 'select:1=Yes,0=No']] },
  groups: { title: 'Groups & rights', cols: ['name', 'rights'], fields: [['name', 'Group name *'], ['rights', 'Rights', 'rights']] },
};
const RIGHT_LABELS = { edit_docs: 'Edit / cancel saved documents', price_change: 'Sell below locked price / max discount', items: 'Edit items', accounts: 'Edit accounts',
  godowns: 'Edit godowns', reports: 'Stock & sales reports', fin_reports: 'Accounts reports, costs, profit', backup: 'Take backups', users: 'Users, groups, activity log' };
const KEYS = { F1: ['#/', 'Dashboard'], F2: ['#/doc/SALE', 'Sale'], F3: ['#/doc/PUR', 'Purchase'], F4: ['#/m/items', 'Items'],
  F5: ['#/r/stock', 'Stock in hand'], F6: ['#/r/ledger', 'Account ledger'], F7: ['#/doc/SRET', 'Sales return'], F8: ['#/doc/CPV', 'Cash payment'], F10: ['#/list', 'All documents'] };

// ---------- shell ----------
function go(h) {
  if (DIRTY && !confirm('Leave this form without saving?')) return;
  DIRTY = false;
  if (location.hash === h) render(); else location.hash = h;
}
document.addEventListener('keydown', e => {
  if (!ME || $('dialog[open]')) return;
  if (KEYS[e.key]) { e.preventDefault(); go(KEYS[e.key][0]); }
  else if (e.key === 'F9' || (e.ctrlKey && e.key.toLowerCase() === 's')) { e.preventDefault(); $('#save')?.click(); }
  else if (e.ctrlKey && e.key.toLowerCase() === 'h' && $('#find')) { e.preventDefault(); $('#hist')?.click(); }
  else if (e.key === 'Escape' && !e.target.closest('input,select')) go('#/');
});
addEventListener('hashchange', render);
addEventListener('beforeunload', e => { if (DIRTY) e.preventDefault(); });
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="#"]');
  if (a && DIRTY) { e.preventDefault(); go(a.getAttribute('href')); }
});

function loginPage() {
  $('#who').textContent = ''; $('#logout').hidden = true; $('#form').textContent = 'Log in'; $('#menubar').innerHTML = ''; $('#toolbar').innerHTML = '';
  main.innerHTML = `<form class="form login"><h2>Log in</h2>
    <label>Username<input name="u" autocomplete="username" required></label>
    <label>Password<input name="p" type="password" autocomplete="current-password" required></label>
    <button>Log in</button><div class="err"></div></form>`;
  $('form', main).onsubmit = async e => {
    e.preventDefault();
    try { await api('/api/login', { username: e.target.u.value, password: e.target.p.value }); ME = null; render(); }
    catch (err) { $('.err', main).textContent = err.message; }
  };
  $('[name=u]', main).focus();
  api('/api/demo').then(d => {
    if (!d.password) return;
    const f = $('form', main); f.u.value = 'admin'; f.p.value = d.password;
    f.insertAdjacentHTML('beforeend', `<p class="demo">Online demo with made-up data. Users: ${d.users.map(esc).join(', ')}. Password for all: <b>${esc(d.password)}</b>. Changes are lost when the demo restarts.</p>`);
  }).catch(() => {});
}


// ---------- menu bar + record toolbar ----------
async function takeBackup() { try { const r = await api('/api/backup', {}); toast('Backup saved: ' + r.file); } catch (e) { toast(e.message, true); } }
function menus() {
  const doc = t => can(t) && [TITLES[t], '#/doc/' + t, DOCS[t]?.key || VOUCHERS[t]?.[1]];
  const rep = r => can(reportRight(r)) && [REPORTS[r].title, '#/r/' + r, REPORTS[r].key];
  const mas = t => (['users', 'groups'].includes(t) ? can('users') : true) && [MASTERS[t].title, '#/m/' + t, MASTERS[t].key];
  return [
    ['File', [['Dashboard', '#/', 'F1'], ['All documents', '#/list', 'F10'], '-', can('backup') && ['Take backup now', takeBackup], '-', ['Log out', () => $('#logout').click()]]],
    ['Sales', [doc('SALE'), doc('SRET'), doc('QUO'), doc('SO'), doc('REF'), '-', rep('sales'), rep('sales_people'), rep('refused')]],
    ['Purchase', [doc('PUR'), doc('PRET'), doc('PO'), '-', rep('autopo'), rep('prices')]],
    ['Transactions', [doc('TRF'), doc('ADJ'), '-', doc('CPV'), doc('CRV'), doc('JV')]],
    ['Inventory', [rep('stock'), rep('stock_ledger'), rep('expiry'), rep('reorder'), rep('zero'), rep('movement'), rep('narcotics'), '-', can('items') && ['Barcode labels', '#/labels']]],
    ['Accounts', [rep('ledger'), rep('cashbook'), rep('parties'), '-', rep('trial'), rep('pnl'), rep('balance'), rep('profit'), rep('daybook')]],
    ['Basic Data', [mas('items'), mas('accounts'), mas('godowns')]],
    ['Manage', [mas('users'), mas('groups'), rep('activity'), rep('sessions')]],
    ['Help', [['Keyboard shortcuts (on the dashboard)', '#/', 'F1']]],
  ].map(([t, items]) => [t, items.filter(Boolean).filter((x, i, a) => x !== '-' || (i > 0 && a[i - 1] !== '-' && i < a.length - 1))]).filter(([, items]) => items.some(x => x !== '-'));
}
function renderMenubar() {
  const M = menus();
  const bar = $('#menubar');
  bar.innerHTML = M.map(([t, items], m) => `<div class="mb"><button class="mbt" data-m="${m}" aria-haspopup="true">${t}</button><div class="mdd" role="menu">
    ${items.map((x, i) => x === '-' ? '<div class="msep"></div>' : typeof x[1] === 'string'
      ? `<a class="mi" role="menuitem" href="${x[1]}">${esc(x[0])}${x[2] ? `<kbd>${x[2]}</kbd>` : ''}</a>`
      : `<button class="mi" role="menuitem" data-fn="${m}:${i}">${esc(x[0])}${x[2] ? `<kbd>${x[2]}</kbd>` : ''}</button>`).join('')}</div></div>`).join('');
  bar.onclick = e => {
    const t = e.target.closest('.mbt');
    if (t) { const open = t.parentNode.classList.contains('open'); closeMenus(); if (!open) t.parentNode.classList.add('open'); return; }
    const f = e.target.closest('[data-fn]');
    if (f) { const [m, i] = f.dataset.fn.split(':'); closeMenus(); M[m][1][i][1](); }
    if (e.target.closest('.mi')) closeMenus();
  };
  bar.onmouseover = e => { const t = e.target.closest('.mbt'); if (t && bar.querySelector('.mb.open') && !t.parentNode.classList.contains('open')) { closeMenus(); t.parentNode.classList.add('open'); } };
}
const closeMenus = () => document.querySelectorAll('#menubar .mb.open').forEach(x => x.classList.remove('open'));
document.addEventListener('click', e => { if (!e.target.closest('#menubar')) closeMenus(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#menubar .mb.open')) { closeMenus(); e.stopPropagation(); } }, true);
const TOOLS = [['new', 'plus', 'New'], ['save', 'save', 'Save'], ['edit', 'edit', 'Edit'], ['del', 'trash', 'Delete'], '-',
  ['first', 'first', 'First'], ['prev', 'prev', 'Previous'], ['next', 'next', 'Next'], ['last', 'last', 'Last'], '-', ['print', 'print', 'Print'], ['close', 'x', 'Close']];
function renderToolbar() {
  TB.close ??= () => go('#/');
  $('#toolbar').innerHTML = TOOLS.map(t => t === '-' ? '<span class="tsep"></span>'
    : `<button class="tb" id="tb-${t[0]}" title="${t[2]}" ${TB[t[0]] ? '' : 'disabled'}>${ico(t[1])}<span>${t[2]}</span></button>`).join('')
    + `<span class="tstat" id="tstat">${esc(TB.stat || '')}</span>`;
  $('#toolbar').onclick = e => { const b = e.target.closest('.tb'); if (b && !b.disabled) TB[b.id.slice(3)](); };
}
const setStat = t => { TB.stat = t; if ($('#tstat')) $('#tstat').textContent = t; };
// Move between saved documents of one type by number (First / Previous / Next / Last).
async function docNav(type, no, dir) {
  try {
    let id;
    if (dir === 'last' || (dir === 'prev' && !no)) id = (await api(`/api/docs?type=${type}&from=0000-01-01&to=9999-12-31`))[0]?.id;
    else id = (await api(`/api/docs/find?type=${type}&no=${dir === 'first' ? 1 : dir === 'prev' ? no - 1 : no + 1}`)).id;
    if (!id) return toast('No saved documents yet', true);
    go('#/view/' + id);
  } catch { toast(dir === 'next' ? 'This is the last document' : dir === 'prev' ? 'This is the first document' : 'Not found', true); }
}
const docTools = (type, no) => ({ first: () => docNav(type, no, 'first'), prev: () => docNav(type, no, 'prev'), next: no ? () => docNav(type, no, 'next') : null, last: () => docNav(type, no, 'last') });

async function render() {
  if (!ME) { try { ME = await api('/api/me'); } catch { return; } }
  DIRTY = false;
  $('#shop').textContent = ME.shop;
  $('#who').textContent = `${ME.username.toUpperCase()} : ${new Date().toLocaleDateString('en-GB')}`;
  $('#logout').hidden = false;
  $('#logout').onclick = async e => {
    e.preventDefault();
    if (DIRTY && !confirm('Leave this form without saving?')) return;
    DIRTY = false;
    await api('/api/logout', {}); ME = null; Object.keys(cache).forEach(k => delete cache[k]); loginPage();
  };
  const h = location.hash || '#/';
  let m;
  main.innerHTML = '';
  TB = {};
  renderMenubar();
  try {
    if ((m = h.match(/^#\/doc\/(\w+)$/))) await (DOCS[m[1]] ? docForm(m[1]) : voucherForm(m[1]));
    else if ((m = h.match(/^#\/edit\/(\d+)$/))) { const d = await api('/api/docs/' + m[1]); await (DOCS[d.type] ? docForm(d.type, d) : voucherForm(d.type, d)); }
    else if ((m = h.match(/^#\/view\/(\d+)$/))) await viewDoc(m[1]);
    else if ((m = h.match(/^#\/m\/(\w+)$/))) await masterPage(m[1]);
    else if ((m = h.match(/^#\/r\/(\w+)$/))) await reportPage(m[1]);
    else if (h === '#/list') await docList();
    else if (h === '#/labels') await labelsPage();
    else await dash();
  } catch (e) { main.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  TB.print ??= () => print();
  renderToolbar();
  $('#form').textContent = $('h2', main)?.textContent || 'Dashboard';
  $('[autofocus]', main)?.focus();
}

// ---------- dashboard ----------
async function dash() {
  const d = await api('/api/dash');
  const card = (h, t, v, warn) => `<a class="card ${warn ? 'warn' : ''}" href="${h}"><span>${t}</span><b>${v}</b></a>`;
  const bk = d.backup_hours;
  const bkWarn = bk === null || bk > 24;
  main.innerHTML = `<h2>Dashboard</h2><div class="cards">
    ${card('#/r/sales', `Today's net sales (${d.sales_today.n} bills)`, fmt(d.sales_today.v))}
    ${'cash' in d ? card('#/r/cashbook', 'Cash in hand', fmt(d.cash)) + card('#/r/parties', 'Receivable (customers)', fmt(d.receivable)) + card('#/r/parties', 'Payable (suppliers)', fmt(d.payable)) : ''}
    ${card('#/r/reorder', 'Items at reorder level', d.reorder, d.reorder > 0)}${card('#/r/expiry', 'Batches expiring in 90 days', d.expiring, d.expiring > 0)}
    ${card('#/', 'Last backup', bk === null ? 'Never' : bk < 1 ? 'Less than 1 hour ago' : `${num(bk)} hours ago`, bkWarn)}</div>
    ${can('backup') ? `<p><button id="bk" class="${bkWarn ? '' : 'light'}">Take backup now</button> ${bkWarn ? '<span class="err">Backup is older than one day.</span>' : ''}</p>` : ''}
    <h3>Keyboard</h3><table class="keys" style="width:auto">
    ${Object.entries(KEYS).map(([k, [, t]]) => `<tr><td><kbd>${k}</kbd></td><td>${esc(t)}</td></tr>`).join('')}
    <tr><td><kbd>F9</kbd> / <kbd>Ctrl+S</kbd></td><td>Save the open form</td></tr>
    <tr><td><kbd>Ctrl+H</kbd></td><td>On a bill: history of the last item</td></tr>
    <tr><td><kbd>Enter</kbd></td><td>Item box: add item. Qty box: back to item box</td></tr>
    <tr><td><kbd>Esc</kbd></td><td>Back to dashboard</td></tr></table>`;
  if ($('#bk')) $('#bk').onclick = async () => { try { const r = await api('/api/backup', {}); toast('Backup saved: ' + r.file); render(); } catch (e) { toast(e.message, true); } };
}

// ---------- stock documents ----------
async function docForm(type, doc = null) {
  const D = DOCS[type];
  if (!can(type)) throw new Error('Not allowed');
  if (doc && !can('edit_docs')) throw new Error('Not allowed to edit saved documents');
  const [items, accounts, godowns] = await Promise.all([master('items'), master('accounts'), master('godowns')]);
  const itemById = new Map(items.map(i => [i.id, i]));
  const cash = accounts.find(a => a.code === '1001');
  const parties = [cash, ...accounts.filter(a => a.party === D.party)];
  const st = { lines: [], last: null };
  const prefill = JSON.parse(sessionStorage.getItem('prefill') || 'null');
  if (prefill?.type === type) sessionStorage.removeItem('prefill');
  const src = doc || (prefill?.type === type ? prefill : null);
  const cols = { unit: true, batch: !!D.batch, bonus: !!D.bonus, rate: !D.noRate, count: false };
  main.innerHTML = `<h2>${doc ? `Edit ${D.title} #${doc.no}` : D.title}</h2>
  <div class="bar">
    <label>Date<input type="date" id="date" value="${today()}"></label>
    ${D.party ? `<label>${D.party === 'customer' ? 'Customer' : 'Supplier'}<select id="party">${options(parties, cash.id, a => a.code === '1001' ? 'Cash' : `${a.name}${a.area ? ' – ' + a.area : ''}`)}</select></label>` : ''}
    ${D.noGodown ? '' : `<label>${type === 'TRF' ? 'From godown' : 'Godown'}<select id="godown">${options(godowns)}</select></label>`}
    ${type === 'TRF' ? `<label>To godown<select id="togodown">${options(godowns, godowns[1]?.id)}</select></label>` : ''}
    ${D.level ? '<label>Price<select id="level"><option value="1">Price 1</option><option value="2">Price 2</option></select></label>' : ''}
    ${D.salesman ? '<label>Salesman<input id="salesman" style="width:120px"></label>' : ''}
    ${D.ref ? '<label>Supplier invoice #<input id="ref" style="width:120px"></label>' : ''}
    <label>Note<input id="note" style="width:200px"></label>
    ${D.count ? '<label class="chk"><input type="checkbox" id="count"> Physical count</label><label class="chk" title="Value goes to Opening Balance Equity, not profit"><input type="checkbox" id="opening"> Opening stock</label>' : ''}
  </div>
  <div class="bar"><input id="find" list="itemlist" placeholder="Scan barcode, or type code / name / generic and press Enter" autocomplete="off" autofocus>
    <datalist id="itemlist">${items.filter(i => i.active).map(i => `<option value="${esc(i.code ? i.code + ' | ' + i.name : i.name)}">${esc(i.generic || '')}</option>`).join('')}</datalist>
    <button class="light" id="hist" title="Ctrl+H">History</button>
    ${D.from && !doc ? `<span class="copy">Copy from <select id="ctype">${D.from.map(t => `<option value="${t}">${t}</option>`).join('')}</select>
      <input id="cno" type="number" placeholder="No." style="width:80px"><button class="light" id="cload">Load</button></span>` : ''}</div>
  <div class="info" id="info"></div>
  <table class="grid"><thead id="head"></thead><tbody id="lines"></tbody></table>
  <div class="totals">${D.noRate ? '' : `<span>Sub total <b id="sub">0.00</b></span><span>Tax <b id="tax">0.00</b></span>
    <label>Bill discount<input id="disc" type="number" step="any" min="0" value="0" style="width:100px"></label>
    <span>Total <b id="total">0.00</b></span>
    ${D.paid ? `<label>${type === 'SALE' || type === 'PRET' ? 'Received now' : 'Paid now'}<input id="paid" type="number" step="any" min="0" value="0" style="width:100px"></label>` : ''}
    ${type === 'SALE' ? '<label>Cash given<input id="recv" type="number" step="any" style="width:100px"></label><span>Change <b id="change">0.00</b></span>' : ''}
    ${['SALE', 'QUO', 'SO'].includes(type) && can('fin_reports') ? '<span>Margin <b id="margin">0.00</b></span>' : ''}`}
    <button id="save">Save (F9)</button></div>
  <dialog id="dlg"><div id="dlgbody"></div><form method="dialog"><button>Close (Esc)</button></form></dialog>`;

  const find = $('#find');
  const per = l => (l.unit === 'pc' ? 1 : l.pcs);
  const amount = l => Math.round(l.qty * l.rate * (1 - l.disc_pct / 100) * 100) / 100;
  const counting = () => !!$('#count')?.checked;
  const partyId = () => $('#party')?.value || '';
  function head() {
    $('#head').innerHTML = `<tr><th>#</th><th>Item</th><th>Unit</th>${cols.batch ? '<th>Batch</th><th>Expiry</th>' : ''}
      ${counting() ? '<th class="n">System</th><th class="n">Counted</th>' : ''}<th class="n">Qty${type === 'ADJ' ? ' (+/-)' : ''}</th>
      ${cols.bonus ? '<th class="n">Bonus</th>' : ''}${cols.rate ? '<th class="n">Rate</th><th class="n">Disc %</th><th class="n">Tax %</th><th class="n">Amount</th>' : ''}<th></th></tr>`;
  }
  function totals() {
    if (D.noRate) return;
    let sub = 0, tax = 0, cost = 0, known = true;
    st.lines.forEach((l, i) => {
      const a = amount(l); sub += a; tax += a * l.tax_pct / 100;
      const it = itemById.get(l.item_id);
      if (it?.cost_price === undefined) known = false; else cost += (l.qty + (l.bonus || 0)) * per(l) * it.cost_price / it.pcs;
      const cell = $(`#amt${i}`); if (cell) cell.textContent = fmt(a);
    });
    const disc = +$('#disc').value || 0;
    const total = sub + tax - disc;
    $('#sub').textContent = fmt(sub); $('#tax').textContent = fmt(tax); $('#total').textContent = fmt(total);
    if ($('#recv')) $('#change').textContent = $('#recv').value ? fmt(+$('#recv').value - total) : '0.00';
    if ($('#margin')) $('#margin').textContent = known && sub ? `${fmt(sub - disc - cost)} (${num((sub - disc - cost) / (sub - disc || 1) * 100)}%)` : '–';
  }
  function draw() {
    head();
    const inp = (i, k, v, attrs = 'type="number" step="any"') => `<input ${attrs} data-i="${i}" data-k="${k}" value="${esc(v ?? '')}">`;
    $('#lines').innerHTML = st.lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.name)}</td>
      <td>${l.pcs > 1 ? `<select data-i="${i}" data-k="unit"><option value="pack" ${l.unit === 'pack' ? 'selected' : ''}>Pack</option><option value="pc" ${l.unit === 'pc' ? 'selected' : ''}>Piece</option></select>` : 'Pack'}</td>
      ${cols.batch ? `<td>${inp(i, 'batch', l.batch, 'class="w"')}</td><td>${inp(i, 'expiry', l.expiry, 'type="date"')}</td>` : ''}
      ${counting() ? `<td class="n">${num(l.sysPcs / per(l))}</td><td class="n">${inp(i, 'counted', l.counted)}</td><td class="n" id="q${i}">${num(l.qty)}</td>`
      : `<td class="n">${inp(i, 'qty', l.qty)}</td>`}
      ${cols.bonus ? `<td class="n">${inp(i, 'bonus', l.bonus)}</td>` : ''}
      ${cols.rate ? ['rate', 'disc_pct', 'tax_pct'].map(k => `<td class="n">${inp(i, k, l[k])}</td>`).join('') + `<td class="n" id="amt${i}"></td>` : ''}
      <td><button class="light" data-del="${i}" title="Remove">✕</button></td></tr>`).join('');
    totals();
  }
  async function info(itemId) {
    const p = new URLSearchParams({ item_id: itemId || '', party_id: partyId(), godown_id: $('#godown')?.value || '' });
    const r = await api('/api/info?' + p).catch(() => ({}));
    const parts = [];
    if (r.stock !== undefined) parts.push(`${itemById.get(+itemId)?.name}: in stock ${stockText(r.stock, r.pcs)}`);
    if (r.cost_price !== undefined) parts.push(`avg cost ${fmt(r.cost_price)}/pack`);
    if (r.last_rate) parts.push(`last rate to this party ${fmt(r.last_rate.rate)}/${r.last_rate.unit}`);
    if (r.balance !== undefined && partyId() !== String(cash.id)) parts.push(`party balance ${fmt(r.balance)}${r.credit_limit ? ` / limit ${fmt(r.credit_limit)}` : ''}`);
    $('#info').textContent = parts.join('  ·  ');
    return r;
  }
  const listRate = it => (D.buy ? it.cost_price : +$('#level')?.value === 2 && it.sale_price2 > 0 ? it.sale_price2 : it.sale_price) || 0;
  async function add(it) {
    DIRTY = true;
    st.last = it.id;
    const same = st.lines.findIndex(l => l.item_id === it.id && !l.batch);
    let i = same;
    if (same >= 0 && !D.batch && !counting()) st.lines[same].qty++;
    else {
      st.lines.push({ item_id: it.id, name: it.name, pcs: it.pcs, unit: 'pack', qty: counting() ? 0 : 1, bonus: 0, rate: r4(listRate(it)), disc_pct: 0, tax_pct: it.tax_pct || 0, batch: '', expiry: '', sysPcs: 0, counted: '' });
      i = st.lines.length - 1;
    }
    // Count mode needs the system stock before drawing; otherwise draw and focus at once so fast scanning keeps up.
    if (counting()) st.lines[i].sysPcs = (await info(it.id)).stock || 0;
    else info(it.id);
    draw();
    const next = $(`[data-i="${i}"][data-k="${counting() ? 'counted' : D.batch ? 'batch' : 'qty'}"]`);
    next?.focus(); next?.select?.();
  }
  const fromDoc = d => {
    if ($('#party') && d.party_id && [...$('#party').options].some(o => +o.value === d.party_id)) $('#party').value = d.party_id;
    st.lines = d.lines.map(l => ({ item_id: l.item_id, name: l.item || itemById.get(l.item_id)?.name, pcs: l.pcs || itemById.get(l.item_id)?.pcs || 1, unit: l.unit || 'pack',
      qty: l.qty, bonus: l.bonus || 0, rate: l.rate ?? 0, disc_pct: l.disc_pct || 0, tax_pct: l.tax_pct || 0,
      batch: D.batch ? l.batch || '' : '', expiry: D.batch ? l.expiry || '' : '', sysPcs: 0, counted: '' }));
    DIRTY = true;
    draw();
  };
  find.onkeydown = e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = find.value.trim().toLowerCase();
    if (!v) return;
    const act = items.filter(i => i.active);
    let hit = act.find(i => [i.barcode, i.code, i.name, i.code && i.code + ' | ' + i.name].some(x => x && String(x).toLowerCase() === v));
    if (!hit) {
      const like = act.filter(i => [i.name, i.generic, i.code].some(x => x && String(x).toLowerCase().includes(v)));
      if (like.length === 1) hit = like[0];
      else return toast(like.length ? `${like.length} items match: pick one from the list` : 'No item found', true);
    }
    find.value = '';
    add(hit);
  };
  $('#lines').oninput = $('#lines').onchange = e => {
    const { i, k } = e.target.dataset;
    if (i === undefined) return;
    const l = st.lines[i];
    DIRTY = true;
    if (k === 'unit') {
      const old = l.unit; l.unit = e.target.value;
      if (old !== l.unit && cols.rate) l.rate = r4(l.unit === 'pc' ? l.rate / l.pcs : l.rate * l.pcs);
      if (e.type === 'change') draw();
      return;
    }
    l[k] = ['batch', 'expiry'].includes(k) ? e.target.value : k === 'counted' ? e.target.value : +e.target.value;
    if (k === 'counted') { l.qty = r4((+l.counted || 0) - l.sysPcs / per(l)); $(`#q${i}`).textContent = num(l.qty); }
    st.last = l.item_id;
    totals();
  };
  $('#lines').onfocusin = e => { const i = e.target.dataset.i; if (i !== undefined && st.lines[i].item_id !== st.last) { st.last = st.lines[i].item_id; info(st.last); } };
  $('#lines').onkeydown = e => { if (e.key === 'Enter' && e.target.dataset.k) { e.preventDefault(); find.focus(); } };
  $('#lines').onclick = e => { if (e.target.dataset.del !== undefined) { st.lines.splice(+e.target.dataset.del, 1); draw(); find.focus(); } };
  for (const id of ['disc', 'recv', 'paid']) if ($('#' + id)) $('#' + id).oninput = totals;
  if ($('#party')) $('#party').onchange = async () => {
    const r = await info(st.last);
    if ($('#level') && r.price_level) $('#level').value = r.price_level;
  };
  if ($('#count')) $('#count').onchange = async () => {
    if (counting()) for (const l of st.lines) { l.sysPcs = (await info(l.item_id)).stock || 0; l.counted = ''; l.qty = 0; }
    draw();
  };
  if ($('#godown') && D.count) $('#godown').onchange = () => $('#count').checked && $('#count').onchange();
  $('#hist').onclick = async () => {
    if (!st.last) return toast('Add or pick an item first', true);
    const rows = await api(`/api/history?item_id=${st.last}`);
    $('#dlgbody').innerHTML = `<h3>${esc(itemById.get(st.last)?.name)} – last movements</h3><table><thead><tr><th>Date</th><th>Doc</th><th>Party</th><th class="n">Qty</th><th>Unit</th><th class="n">Bonus</th><th class="n">Rate</th><th class="n">Disc %</th><th>Batch</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>${r.date}</td><td>${r.type} #${r.no}</td><td>${esc(r.party || '')}</td><td class="n">${num(r.qty)}</td><td>${r.unit}</td><td class="n">${num(r.bonus)}</td><td class="n">${fmt(r.rate)}</td><td class="n">${num(r.disc_pct)}</td><td>${esc(r.batch || '')}</td></tr>`).join('')}</tbody></table>${rows.length ? '' : '<p>No history.</p>'}`;
    $('#dlg').showModal();
  };
  if ($('#cload')) $('#cload').onclick = async () => {
    try { fromDoc(await api(`/api/docs/find?type=${$('#ctype').value}&no=${+$('#cno').value}`)); toast('Lines copied'); find.focus(); }
    catch (e) { toast(e.message, true); }
  };
  if (src) {
    fromDoc(src);
    const set = (id, v) => { if ($('#' + id) && v !== undefined && v !== null) $('#' + id).value = v; };
    if (doc) { set('date', doc.date); set('godown', doc.godown_id); set('togodown', doc.to_godown_id); set('note', doc.note); set('ref', doc.ref);
      set('salesman', doc.salesman); set('disc', doc.discount); set('paid', doc.paid); if ($('#opening')) $('#opening').checked = !!doc.opening; }
    totals();
    DIRTY = false;
  } else draw();
  $('#save').onclick = async () => {
    try {
      const r = await api('/api/docs', {
        id: doc?.id, type, date: $('#date').value, party_id: $('#party')?.value, godown_id: $('#godown')?.value,
        to_godown_id: $('#togodown')?.value, note: $('#note').value, ref: $('#ref')?.value, salesman: $('#salesman')?.value,
        discount: +$('#disc')?.value || 0, paid: +$('#paid')?.value || 0, opening: !!$('#opening')?.checked,
        lines: st.lines.filter(l => !counting() || l.qty).map(({ name, pcs, sysPcs, counted, ...l }) => l),
      });
      DIRTY = false;
      delete cache.items; // average cost may have changed
      toast(`Saved ${D.title} #${r.no}`);
      location.hash = '#/view/' + r.id;
    } catch (e) { toast(e.message, true); }
  };
  Object.assign(TB, { new: () => go('#/doc/' + type), save: () => $('#save').click(), ...docTools(type, doc?.no), print: null,
    stat: doc ? `Editing #${doc.no}` : 'New document' });
}

// ---------- vouchers ----------
async function voucherForm(type, doc = null) {
  if (!VOUCHERS[type] || !can(type)) throw new Error('Not allowed');
  const accounts = await master('accounts');
  const cashId = accounts.find(a => a.code === '1001').id;
  let rows = doc ? doc.ledger.filter(l => type === 'JV' || !(l.account_id === cashId && l.narration === `${type} #${doc.no}`))
    .map(l => ({ account_id: l.account_id, narration: l.narration || '', debit: l.debit || '', credit: l.credit || '' })) : [];
  while (rows.length < 3) rows.push({});
  const hint = { CPV: 'Put the accounts you pay in Debit. The Cash credit is added for you.',
    CRV: 'Put the accounts you receive from in Credit. The Cash debit is added for you.', JV: 'Debits must equal credits.' }[type];
  main.innerHTML = `<h2>${doc ? `Edit ${VOUCHERS[type][0]} #${doc.no}` : VOUCHERS[type][0]}</h2><p>${hint}</p>
  <div class="bar"><label>Date<input type="date" id="date" value="${doc?.date || today()}"></label><label>Note<input id="note" style="width:300px" value="${esc(doc?.note || '')}"></label></div>
  <table><thead><tr><th>Account</th><th class="n">Current balance</th><th>Narration</th><th class="n">Debit</th><th class="n">Credit</th></tr></thead><tbody id="rows"></tbody></table>
  <div class="totals"><button class="light" id="addrow">Add row</button><span>Debit <b id="dr">0.00</b></span><span>Credit <b id="cr">0.00</b></span><button id="save">Save (F9)</button></div>`;
  const opts = '<option value="">--</option>' + options(accounts, null, a => `${a.code || ''} ${a.name}`);
  const sums = () => {
    $('#dr').textContent = fmt(rows.reduce((s, r) => s + (+r.debit || 0), 0));
    $('#cr').textContent = fmt(rows.reduce((s, r) => s + (+r.credit || 0), 0));
  };
  const bal = async i => { const id = rows[i].account_id; $(`#bal${i}`).textContent = id ? fmt((await api('/api/info?party_id=' + id)).balance) : ''; };
  const draw = () => {
    $('#rows').innerHTML = rows.map((r, i) => `<tr><td><select data-i="${i}" data-k="account_id">${opts}</select></td><td class="n" id="bal${i}"></td>
      <td><input data-i="${i}" data-k="narration" style="width:240px"></td>
      <td class="n"><input type="number" step="any" min="0" data-i="${i}" data-k="debit"></td><td class="n"><input type="number" step="any" min="0" data-i="${i}" data-k="credit"></td></tr>`).join('');
    rows.forEach((r, i) => { Object.entries(r).forEach(([k, v]) => ($(`[data-i="${i}"][data-k="${k}"]`).value = v)); if (r.account_id) bal(i); });
    sums();
  };
  draw();
  $('#rows').oninput = $('#rows').onchange = e => {
    const { i, k } = e.target.dataset;
    if (i === undefined) return;
    DIRTY = true;
    rows[i][k] = e.target.value;
    if (k === 'account_id' && e.type === 'change') bal(i);
    sums();
  };
  $('#addrow').onclick = () => { rows.push({}); draw(); };
  $('#save').onclick = async () => {
    try {
      const r = await api('/api/docs', { id: doc?.id, type, date: $('#date').value, note: $('#note').value, entries: rows });
      DIRTY = false;
      toast(`Saved ${type} #${r.no}`);
      location.hash = '#/view/' + r.id;
    } catch (e) { toast(e.message, true); }
  };
  Object.assign(TB, { new: () => go('#/doc/' + type), save: () => $('#save').click(), ...docTools(type, doc?.no), print: null,
    stat: doc ? `Editing #${doc.no}` : 'New voucher' });
}

// ---------- view / print ----------
const CONVERT = { QUO: [['SALE', 'Make sale'], ['SO', 'Make sale order']], SO: [['SALE', 'Make sale']], PO: [['PUR', 'Receive (purchase)']],
  SALE: [['SRET', 'Return items']], PUR: [['PRET', 'Return to supplier']] };
async function viewDoc(id) {
  const d = await api('/api/docs/' + id);
  const title = TITLES[d.type] || d.type;
  const lines = d.lines.length ? `<table><thead><tr><th>#</th><th>Item</th><th>Batch</th><th>Expiry</th><th class="n">Qty</th><th>Unit</th><th class="n">Bonus</th><th class="n">Rate</th><th class="n">Disc %</th><th class="n">Tax %</th><th class="n">Amount</th></tr></thead><tbody>
    ${d.lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.item)} ${esc(l.pack || '')}</td><td>${esc(l.batch || '')}</td><td>${esc(l.expiry || '')}</td>
      <td class="n">${num(l.qty)}</td><td>${l.unit === 'pc' ? 'pc' : 'pack'}</td><td class="n">${l.bonus ? num(l.bonus) : ''}</td><td class="n">${fmt(l.rate)}</td><td class="n">${num(l.disc_pct)}</td><td class="n">${num(l.tax_pct)}</td><td class="n">${fmt(l.amount)}</td></tr>`).join('')}
    </tbody></table><p class="sum">Bill discount: ${fmt(d.discount)} &nbsp; <b>Total: ${fmt(d.total)}</b>${d.paid ? ` &nbsp; Paid: ${fmt(d.paid)} &nbsp; Balance on bill: ${fmt(d.total - d.paid)}` : ''}</p>` : '';
  const ledger = d.ledger.length ? `<h4>Accounts posting</h4><table><thead><tr><th>Account</th><th>Narration</th><th class="n">Debit</th><th class="n">Credit</th></tr></thead><tbody>
    ${d.ledger.map(l => `<tr><td>${esc(l.code)} ${esc(l.account)}</td><td>${esc(l.narration || '')}</td><td class="n">${l.debit ? fmt(l.debit) : ''}</td><td class="n">${l.credit ? fmt(l.credit) : ''}</td></tr>`).join('')}</tbody></table>` : '';
  const ok = d.status === 'ok';
  main.innerHTML = `<div class="bar noprint"><button id="pr">Print A4</button><button class="light" id="prt">Print receipt (80 mm)</button>
    <a href="#/doc/${d.type}"><button class="light">New ${esc(title)}</button></a>
    ${ok && can('edit_docs') ? `<a href="#/edit/${d.id}"><button class="light">Edit</button></a><button class="light danger" id="cancel">Cancel document</button>` : ''}
    ${ok ? (CONVERT[d.type] || []).filter(([t]) => can(t)).map(([t, label]) => `<button class="light" data-conv="${t}">${label}</button>`).join('') : ''}</div>
  <div class="doc ${ok ? '' : 'cancelled'}"><div class="head"><div><b style="font-size:18px">${esc(ME.shop)}</b><br>${esc(title)} #${d.no}${ok ? '' : ' <b class="err">CANCELLED</b>'}</div>
    <div>Date: ${esc(d.date)}<br>${d.party ? 'Party: ' + esc(d.party) + '<br>' : ''}${d.godown ? 'Godown: ' + esc(d.godown) + (d.to_godown ? ' → ' + esc(d.to_godown) : '') + '<br>' : ''}
    ${d.ref ? 'Ref: ' + esc(d.ref) + '<br>' : ''}${d.salesman ? 'Salesman: ' + esc(d.salesman) + '<br>' : ''}User: ${esc(d.username)}
    ${d.modified_at ? `<br><span class="noprint">Changed by ${esc(d.modified_by_name)} at ${esc(d.modified_at)}</span>` : ''}</div></div>
    ${d.note ? `<p>${esc(d.note)}</p>` : ''}${lines}<div class="${d.lines.length ? 'noprint' : ''}">${ledger}</div></div>`;
  $('#pr').onclick = () => print();
  $('#prt').onclick = () => { document.body.classList.add('thermal'); print(); document.body.classList.remove('thermal'); };
  if ($('#cancel')) $('#cancel').onclick = async () => {
    if (!confirm(`Cancel ${title} #${d.no}? Its stock and accounts entries will be removed.`)) return;
    try { await api(`/api/docs/${d.id}/cancel`, {}); toast('Cancelled'); render(); } catch (e) { toast(e.message, true); }
  };
  main.querySelectorAll('[data-conv]').forEach(b => (b.onclick = () => {
    sessionStorage.setItem('prefill', JSON.stringify({ type: b.dataset.conv, party_id: d.party_id, lines: d.lines }));
    go('#/doc/' + b.dataset.conv);
  }));
  Object.assign(TB, { new: can(d.type) ? () => go('#/doc/' + d.type) : null, edit: ok && can('edit_docs') ? () => go('#/edit/' + d.id) : null,
    del: $('#cancel') ? () => $('#cancel').click() : null, ...docTools(d.type, d.no), stat: `${title} #${d.no}` });
}

async function docList() {
  main.innerHTML = `<h2>All documents</h2><div class="bar"><label>Type<select id="t"><option value="">All</option>
    ${Object.entries(TITLES).filter(([k]) => can(k) || can('reports')).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
    <label>From<input type="date" id="f" value="${today()}"></label><label>To<input type="date" id="to" value="${today()}"></label></div><div id="out"></div>`;
  const load = async () => {
    try {
      const rows = await api(`/api/docs?type=${$('#t').value}&from=${$('#f').value}&to=${$('#to').value}`);
      $('#out').innerHTML = `<table><thead><tr><th>Date</th><th>Type</th><th>No</th><th>Party</th><th>Ref</th><th class="n">Total</th><th>Status</th><th>User</th></tr></thead><tbody>
        ${rows.map(r => `<tr class="click ${r.status === 'ok' ? '' : 'muted'}" data-id="${r.id}"><td>${r.date}</td><td>${esc(TITLES[r.type] || r.type)}</td><td>${r.no}</td><td>${esc(r.party || '')}</td><td>${esc(r.ref || '')}</td><td class="n">${fmt(r.total)}</td><td>${r.status}</td><td>${esc(r.user)}</td></tr>`).join('')}</tbody></table>${rows.length ? '' : '<p>No documents.</p>'}`;
    } catch (e) { $('#out').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  };
  $('#out').onclick = e => { const tr = e.target.closest('tr[data-id]'); if (tr) location.hash = '#/view/' + tr.dataset.id; };
  main.querySelectorAll('select,input').forEach(x => (x.onchange = load));
  await load();
}

// ---------- masters: Detail / List tabs, record navigation on the toolbar ----------
async function masterPage(t) {
  const M = MASTERS[t];
  if (!M) throw new Error('Not found');
  const editable = ['users', 'groups'].includes(t) ? can('users') : can(t);
  const groups = t === 'users' ? await master('groups') : [];
  const field = ([k, label, type = 'text', def]) => {
    const lab = esc(label || k[0].toUpperCase() + k.slice(1).replace('_', ' '));
    const req = lab.endsWith('*') ? 'class="req"' : '';
    if (type === 'rights') return `<fieldset class="rights"><legend>${lab}</legend>${ME.all_rights.map(r => `<label class="chk"><input type="checkbox" value="${r}"> ${esc(TITLES[r] || RIGHT_LABELS[r] || r)}</label>`).join('')}</fieldset>`;
    if (type === 'groups') return `<label ${req}>${lab}<select name="${k}">${groups.map(g => `<option>${esc(g.name)}</option>`).join('')}</select></label>`;
    if (type.startsWith('select:')) return `<label ${req}>${lab}<select name="${k}">${type.slice(7).split(',').map(o => { const [v, l = v] = o.split('='); return `<option value="${esc(v)}">${esc(l)}</option>`; }).join('')}</select></label>`;
    return `<label ${req}>${lab}<input name="${k}" type="${type}" ${type === 'number' ? 'step="any"' : ''} ${def !== undefined ? `data-def="${def}"` : ''} ${type === 'password' ? 'autocomplete="new-password"' : ''}></label>`;
  };
  main.innerHTML = `<h2>${M.title}</h2>
    ${editable ? `<div class="tabs" role="tablist"><button class="tab on" data-tab="detail" role="tab">Detail</button><button class="tab" data-tab="list" role="tab">List (<span id="cntp"></span>)</button></div>
    <div id="tab-detail"><form class="form detail" id="f"><b id="ftitle" class="fh">New</b>${M.fields.map(field).join('')}
      <div class="fbtn"><button id="save">Save (F9)</button><button type="button" class="light" id="new">New</button></div></form></div>` : ''}
    <div id="tab-list" ${editable ? 'hidden' : ''}><div class="bar"><input id="q" placeholder="Search" style="width:300px" ${editable ? '' : 'autofocus'}></div>
    <div id="list" class="scroll"></div></div>`;
  let rows = [], cur = null;
  const tab = name => {
    if (!editable) return;
    main.querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
    $('#tab-detail').hidden = name !== 'detail'; $('#tab-list').hidden = name !== 'list';
    (name === 'list' ? $('#q') : $('#f').querySelector('input:not([readonly]),select'))?.focus();
  };
  const list = async () => {
    rows = await api(`/api/m/${t}?q=${encodeURIComponent($('#q').value)}`);
    $('#list').innerHTML = `<table><thead><tr>${M.cols.map(c => `<th>${esc(c.replace('_', ' '))}</th>`).join('')}</tr></thead><tbody>
      ${rows.map((r, i) => `<tr class="click" data-i="${i}">${M.cols.map(c => `<td>${esc(r[c])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    if ($('#cntp')) $('#cntp').textContent = rows.length;
  };
  const pos = () => { const i = cur ? rows.indexOf(cur) : -1; setStat(i >= 0 ? `Record ${i + 1} of ${rows.length}` : `New record (${rows.length} saved)`); };
  const fill = r => {
    cur = r;
    if (!editable) return;
    $('#ftitle').textContent = r ? `Edit: ${r.name || r.username || ''}` : 'New';
    for (const [k, , type] of M.fields) {
      if (type === 'rights') { const set = new Set((r?.rights || '').split(',')); $('#f').querySelectorAll('.rights input').forEach(c => (c.checked = set.has(c.value))); continue; }
      const el = $('#f').elements[k];
      el.value = r?.[k] ?? el.dataset.def ?? (el.tagName === 'SELECT' ? el.options[0].value : '');
    }
    if (t === 'groups') $('#f').elements.name.readOnly = !!r;
    pos();
  };
  const step = dir => {
    if (!rows.length) return;
    const i = cur ? rows.indexOf(cur) : -1;
    fill(rows[dir === 'first' ? 0 : dir === 'last' ? rows.length - 1 : dir === 'prev' ? Math.max(0, i - 1) : Math.min(rows.length - 1, i + 1)]);
    tab('detail');
  };
  $('#q').oninput = list;
  $('#list').onclick = e => { const tr = e.target.closest('tr[data-i]'); if (tr && editable) { fill(rows[tr.dataset.i]); tab('detail'); } };
  if (editable) {
    main.querySelector('.tabs').onclick = e => { const b = e.target.closest('.tab'); if (b) tab(b.dataset.tab); };
    $('#new').onclick = () => { fill(null); tab('detail'); };
    $('#f').onsubmit = async e => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData($('#f')));
      if (!body.password) delete body.password;
      if (t === 'groups') body.rights = [...$('#f').querySelectorAll('.rights input:checked')].map(c => c.value).join(',');
      try {
        await api('/api/m/' + t, cur && t !== 'groups' ? { ...body, id: cur.id } : body);
        delete cache[t];
        toast('Saved');
        fill(null);
        await list();
        pos();
      } catch (err) { toast(err.message, true); }
    };
    Object.assign(TB, { new: () => $('#new').click(), save: () => $('#f').requestSubmit(), edit: () => tab('detail'),
      first: () => step('first'), prev: () => step('prev'), next: () => step('next'), last: () => step('last') });
    fill(null);
  }
  await list();
  if (editable) pos(); else setStat(`${rows.length} record(s)`);
}

// ---------- barcode labels ----------
async function labelsPage() {
  const items = await master('items');
  const st = [];
  main.innerHTML = `<h2>Barcode labels</h2><div class="bar noprint"><input id="find" list="itemlist" placeholder="Item code / name, Enter" autofocus style="width:320px">
    <datalist id="itemlist">${items.map(i => `<option value="${esc(i.code ? i.code + ' | ' + i.name : i.name)}">`).join('')}</datalist>
    <label class="chk"><input type="checkbox" id="price" checked> Show price</label><button id="pr">Print</button></div>
    <table class="noprint" style="width:auto"><tbody id="rows"></tbody></table><div id="labels" class="labels"></div>`;
  const draw = () => {
    $('#rows').innerHTML = st.map((r, i) => `<tr><td>${esc(r.it.name)}</td><td>${esc(r.it.barcode || r.it.code || '')}</td><td><input type="number" min="1" value="${r.n}" data-i="${i}" style="width:70px"> labels</td><td><button class="light" data-del="${i}">✕</button></td></tr>`).join('');
    const showPrice = $('#price').checked;
    $('#labels').innerHTML = st.flatMap(r => Array(Math.min(500, Math.max(1, r.n))).fill(r.it)).map(it => {
      const code = it.barcode || it.code;
      let svg = '';
      try { svg = code ? code128svg(code) : ''; } catch { svg = '<i>barcode not possible</i>'; }
      return `<div class="label"><b>${esc(it.name)}</b>${svg}<span>${esc(code || '')}</span>${showPrice ? `<span>Rs ${fmt(it.sale_price)}</span>` : ''}</div>`;
    }).join('');
  };
  $('#find').onkeydown = e => {
    if (e.key !== 'Enter') return;
    const v = e.target.value.trim().toLowerCase();
    const it = items.find(i => [i.barcode, i.code, i.name, i.code && i.code + ' | ' + i.name].some(x => x && String(x).toLowerCase() === v));
    if (!it) return toast('No item found', true);
    if (!it.barcode && !it.code) return toast('This item has no barcode or code', true);
    st.push({ it, n: 1 }); e.target.value = ''; draw();
  };
  $('#rows').oninput = e => { if (e.target.dataset.i !== undefined) { st[e.target.dataset.i].n = +e.target.value || 1; draw(); } };
  $('#rows').onclick = e => { if (e.target.dataset.del !== undefined) { st.splice(+e.target.dataset.del, 1); draw(); } };
  $('#price').onchange = draw;
  $('#pr').onclick = () => print();
}

// ---------- reports ----------
const MONEY = new Set(['total', 'debit', 'credit', 'balance', 'amount', 'sales', 'returns', 'net', 'cost', 'profit', 'value', 'avg_cost', 'rate', 'credit_limit']);
async function reportPage(name) {
  const R = REPORTS[name];
  if (!R) throw new Error('Unknown report');
  const need = (R.params || []).map(p => p[1]);
  const [godowns, accounts, items] = await Promise.all([need.includes('godown') && master('godowns'), need.includes('account') && master('accounts'), need.includes('item') && master('items')]);
  const input = ([k, type, def = '']) => {
    const v = typeof def === 'function' ? def() : def;
    if (type === 'godown') return `<select name="${k}"><option value="">All</option>${options(godowns)}</select>`;
    if (type === 'account') return `<select name="${k}"><option value="">-- pick --</option>${options(accounts, null, a => `${a.code || ''} ${a.name}`)}</select>`;
    if (type === 'item') return `<select name="${k}"><option value="">${name === 'prices' ? 'All' : '-- pick --'}</option>${options(items, null, i => `${i.name}${i.code ? ' (' + i.code + ')' : ''}`)}</select>`;
    if (type.startsWith('select:')) return `<select name="${k}">${type.slice(7).split(',').map(o => `<option>${o}</option>`).join('')}</select>`;
    return `<input name="${k}" type="${type}" value="${esc(v)}">`;
  };
  main.innerHTML = `<h2>${R.title}</h2><form class="bar noprint" id="p">${(R.params || []).map(p => `<label>${p[0].replace('_id', '').replace('_', ' ')}${input(p)}</label>`).join('')}
    <button>Run</button><button type="button" class="light" id="csv">Export CSV (Excel)</button><button type="button" class="light" onclick="print()">Print</button>
    ${name === 'autopo' && can('PO') ? '<button type="button" id="mkpo">Create purchase order</button>' : ''}</form><div id="out"></div>`;
  let data = null;
  const run = async () => {
    try {
      data = await api(`/api/r/${name}?` + new URLSearchParams(new FormData($('#p'))));
      const isNum = c => data.rows.some(r => typeof r[c] === 'number') && !['no', 'id', 'bills'].includes(c);
      $('#out').innerHTML = `${data.title ? `<h3>${esc(data.title)}</h3>` : ''}<table><thead><tr>${data.columns.map(c => `<th class="${isNum(c) ? 'n' : ''}">${esc(c.replace(/_/g, ' '))}</th>`).join('')}</tr></thead><tbody>
        ${data.rows.map(r => `<tr class="${r.id ? 'click' : ''} ${/^(TOTAL|NET)/.test(r.name || r.narration || '') ? 'tot' : ''}" ${r.id ? `data-id="${r.id}"` : ''}>${data.columns.map(c => `<td class="${isNum(c) ? 'n' : ''}">${typeof r[c] === 'number' && isNum(c) ? (MONEY.has(c) ? fmt(r[c]) : num(r[c])) : esc(r[c])}</td>`).join('')}</tr>`).join('')}
        </tbody></table>${data.rows.length ? '' : '<p>No rows.</p>'}`;
    } catch (e) { $('#out').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  };
  $('#p').onsubmit = e => { e.preventDefault(); run(); };
  $('#out').onclick = e => { const tr = e.target.closest('tr[data-id]'); if (tr && typeof data.rows[0]?.id === 'number') location.hash = '#/view/' + tr.dataset.id; };
  $('#csv').onclick = () => {
    if (!data) return;
    const cell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [data.columns.map(cell).join(','), ...data.rows.map(r => data.columns.map(c => cell(r[c])).join(','))].join('\r\n');
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' })), download: `${name}-${today()}.csv` });
    a.click();
  };
  if ($('#mkpo')) $('#mkpo').onclick = () => {
    if (!data?.rows.length) return toast('Nothing to order', true);
    sessionStorage.setItem('prefill', JSON.stringify({ type: 'PO', lines: data.rows.map(r => ({ item_id: r.item_id, item: r.name, qty: r.order_packs, rate: r.rate, unit: 'pack' })) }));
    go('#/doc/PO');
  };
  if (!R.manual) await run();
}

render();
