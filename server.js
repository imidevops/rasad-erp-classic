// Rasad ERP: POS / inventory / accounts portal. Zero dependencies, needs Node >= 22.13.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 8080;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'rasad.db');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(path.dirname(path.resolve(DB_FILE === ':memory:' ? 'x' : DB_FILE)), 'backups');
const SHOP = process.env.SHOP_NAME || 'My Medical Store';
// Online demo (DEMO=1): one public demo password, users and groups locked. Never set DEMO on a real shop.
const DEMO = process.env.DEMO === '1';
const DEMO_PASSWORD = 'demo1234';
const PUBLIC = path.join(__dirname, 'public');

if (DB_FILE !== ':memory:') fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = new DatabaseSync(DB_FILE);
// ponytail: no schema migrations yet; add an ALTER TABLE step here before changing columns on a live database.
db.exec(`
pragma journal_mode=wal; pragma foreign_keys=on;
create table if not exists groups(name text primary key, rights text not null default '');
create table if not exists users(id integer primary key, username text unique not null, pass text not null,
  role text not null default 'cashier' references groups(name), active int not null default 1);
create table if not exists godowns(id integer primary key, name text unique not null);
create table if not exists accounts(id integer primary key, code text unique, name text not null,
  type text not null check(type in ('asset','liability','equity','income','expense')),
  party text check(party in ('customer','supplier')), contact text, phone text, address text, city text, area text,
  cnic text, ntn text, email text, credit_limit real not null default 0, credit_days int not null default 0,
  price_level int not null default 1 check(price_level in (1,2)));
create table if not exists items(id integer primary key, code text unique, barcode text unique, name text not null,
  generic text, company text, category text, item_class text, location text, pack text,
  pcs int not null default 1 check(pcs >= 1), sale_price real not null default 0, sale_price2 real not null default 0,
  cost_price real not null default 0, tax_pct real not null default 0, reorder_level real not null default 0,
  optimum_level real not null default 0, max_disc real not null default 0, lock_price int not null default 0,
  narcotic int not null default 0, active int not null default 1);
create table if not exists docs(id integer primary key, type text not null, no int not null, date text not null,
  party_id int references accounts(id), godown_id int references godowns(id), to_godown_id int references godowns(id),
  discount real not null default 0, paid real not null default 0, total real not null default 0, note text, ref text, opening int not null default 0,
  salesman text, status text not null default 'ok', user_id int references users(id),
  created_at text not null default (datetime('now','localtime')), modified_by int references users(id), modified_at text,
  unique(type, no));
create table if not exists lines(id integer primary key, doc_id int not null references docs(id), item_id int not null references items(id),
  batch text, expiry text, unit text not null default 'pack', qty real not null, bonus real not null default 0,
  base_qty real not null default 0, rate real not null, disc_pct real not null default 0, tax_pct real not null default 0,
  amount real not null, cost real not null default 0);
create table if not exists stock(id integer primary key, doc_id int not null references docs(id), item_id int not null references items(id),
  godown_id int not null references godowns(id), batch text, expiry text, qty real not null, cost real not null default 0);
create table if not exists ledger(id integer primary key, doc_id int not null references docs(id), date text not null,
  account_id int not null references accounts(id), debit real not null default 0, credit real not null default 0, narration text);
create table if not exists audit(id integer primary key, at text not null default (datetime('now','localtime')),
  user_id int, action text not null, detail text);
create index if not exists stock_item on stock(item_id, godown_id);
create index if not exists stock_doc on stock(doc_id);
create index if not exists ledger_acc on ledger(account_id, date);
create index if not exists ledger_doc on ledger(doc_id);
create index if not exists lines_doc on lines(doc_id);
create index if not exists docs_type on docs(type, date);
`);
// Stock is kept in pieces. cost_price / sale_price are per pack; stock.cost and lines.cost are per piece.

// System accounts. Codes are fixed: posting rules below refer to them.
const SYS = { CASH: '1001', TAX: '2101', OPEN_EQ: '3001', SALES: '4001', SRET: '4002', PUR: '5001', PRET: '5002', OPEN_STOCK: '5104' };
const insA = db.prepare('insert or ignore into accounts(code,name,type) values(?,?,?)');
for (const a of [['1001', 'Cash in Hand', 'asset'], ['1002', 'Bank', 'asset'], ['2101', 'Sales Tax', 'liability'],
  ['3001', 'Opening Balance Equity', 'equity'], ['4001', 'Sales', 'income'], ['4002', 'Sales Return', 'income'],
  ['5001', 'Purchases', 'expense'], ['5002', 'Purchase Return', 'expense'], ['5101', 'Rent', 'expense'],
  ['5102', 'Salaries', 'expense'], ['5103', 'Utilities', 'expense'], ['5104', 'Opening Stock Entered', 'expense']]) insA.run(...a);
db.exec("insert into godowns(name) select 'Main Store' where not exists (select 1 from godowns)");

// ---------- rights ----------
const ALL_RIGHTS = ['SALE', 'SRET', 'QUO', 'SO', 'REF', 'PUR', 'PRET', 'PO', 'TRF', 'ADJ', 'CPV', 'CRV', 'JV',
  'edit_docs', 'price_change', 'items', 'accounts', 'godowns', 'reports', 'fin_reports', 'backup', 'users'];
const insG = db.prepare('insert or ignore into groups(name,rights) values(?,?)');
insG.run('admin', '*');
insG.run('manager', ALL_RIGHTS.filter(r => r !== 'users').join(','));
insG.run('cashier', 'SALE,SRET,QUO,REF,reports');
const rightsOf = role => {
  const g = db.prepare('select rights from groups where name=?').get(role);
  return new Set(!g ? [] : g.rights === '*' ? ALL_RIGHTS : g.rights.split(',').filter(Boolean));
};
const can = (u, right) => (u.rights || rightsOf(u.role)).has(right);

// ---------- auth ----------
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const verify = (pw, stored) => {
  const [salt, h] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(pw, salt, 32));
};
if (!db.prepare('select count(*) n from users').get().n) {
  const pw = process.env.ADMIN_PASSWORD || (DEMO ? DEMO_PASSWORD : crypto.randomBytes(9).toString('base64url'));
  db.prepare("insert into users(username,pass,role) values('admin',?,'admin')").run(hash(pw));
  if (!process.env.ADMIN_PASSWORD && !DEMO && DB_FILE !== ':memory:') {
    // Written to a file next to the database (not into the console or logs). Delete it after the first login.
    const f = path.join(path.dirname(DB_FILE), 'first-admin-password.txt');
    fs.writeFileSync(f, pw + '\n', { mode: 0o600 });
    console.log(`First run: user "admin", password is in ${f}. Change it under Setup > Users, then delete that file.`);
  }
}
const sessions = new Map(); // sid -> {userId, started, exp}. ponytail: in-memory, everyone logs in again after a restart
const fails = new Map();    // username -> {n, until}

// ---------- helpers ----------
const round = (n, d = 2) => Math.round((+n + Number.EPSILON) * 10 ** d) / 10 ** d;
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10); // local date
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const accId = code => db.prepare('select id from accounts where code=?').get(code).id;
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
const range = q => [isDate(q.from) ? q.from : '0000-01-01', isDate(q.to) ? q.to : '9999-12-31'];
const table = (sql, params = []) => {
  const st = db.prepare(sql);
  return { columns: st.columns().map(c => c.name), rows: st.all(...params) };
};
const balance = id => db.prepare('select round(coalesce(sum(debit-credit),0),2) b from ledger where account_id=?').get(id).b;
const audit = (u, action, detail) => db.prepare('insert into audit(user_id,action,detail) values(?,?,?)').run(u?.id ?? null, action, detail ?? null);

// ---------- masters ----------
const MASTERS = {
  items: ['code', 'barcode', 'name', 'generic', 'company', 'category', 'item_class', 'location', 'pack', 'pcs', 'sale_price',
    'sale_price2', 'cost_price', 'tax_pct', 'reorder_level', 'optimum_level', 'max_disc', 'lock_price', 'narcotic', 'active'],
  accounts: ['code', 'name', 'type', 'party', 'contact', 'phone', 'address', 'city', 'area', 'cnic', 'ntn', 'email',
    'credit_limit', 'credit_days', 'price_level'],
  godowns: ['name'],
  users: ['username', 'role', 'active'],
  groups: ['name', 'rights'],
};
const NUMBERS = { pcs: 1, sale_price: 0, sale_price2: 0, cost_price: 0, tax_pct: 0, reorder_level: 0, optimum_level: 0, max_disc: 0,
  lock_price: 0, narcotic: 0, active: 1, credit_limit: 0, credit_days: 0, price_level: 1 };
const MASTER_RIGHT = { items: 'items', accounts: 'accounts', godowns: 'godowns', users: 'users', groups: 'users' };
function listMaster(t, q) {
  const cols = t === 'users' ? 'id,username,role,active' : t === 'groups' ? 'name id, name, rights' : '*';
  const s = q.q ? `%${q.q}%` : null;
  const where = !s ? '' : t === 'items' ? 'where name like ? or code like ? or barcode like ? or generic like ? or company like ?'
    : t === 'accounts' ? 'where name like ? or code like ? or phone like ? or area like ?' : '';
  const n = (where.match(/\?/g) || []).length;
  const order = { accounts: 'code', users: 'username', godowns: 'id' }[t] || 'name';
  return db.prepare(`select ${cols} from ${t} ${where} order by ${order} limit 5000`).all(...Array(n).fill(s));
}
function saveMaster(u, t, b) {
  if (!can(u, MASTER_RIGHT[t])) throw bad('Not allowed', 403);
  if (t === 'groups') {
    const name = String(b.name || '').trim().toLowerCase();
    if (!name) throw bad('Group name required');
    if (name === 'admin') throw bad('The admin group always has every right');
    const rights = String(b.rights || '').split(',').map(r => r.trim()).filter(r => ALL_RIGHTS.includes(r));
    db.prepare('insert into groups(name,rights) values(?,?) on conflict(name) do update set rights=excluded.rights').run(name, rights.join(','));
    audit(u, 'save group', name);
    return { id: name };
  }
  const fields = MASTERS[t].filter(f => f in b);
  const vals = fields.map(f => {
    const v = typeof b[f] === 'string' ? b[f].trim() : b[f];
    if (!(f in NUMBERS)) return v === '' ? null : v;
    if (v === '' || v === null || v === undefined) return NUMBERS[f]; // empty number box = default
    if (!Number.isFinite(+v) || +v < 0) throw bad(`${f.replace(/_/g, ' ')} must be a number, 0 or more`);
    return +v;
  });
  if (t === 'items' && fields.includes('pcs')) {
    const pcs = vals[fields.indexOf('pcs')];
    if (!(pcs >= 1) || !Number.isInteger(pcs)) throw bad('Pieces per pack must be a whole number, 1 or more');
    const old = b.id && db.prepare('select pcs from items where id=?').get(b.id);
    if (old && pcs !== old.pcs && db.prepare('select count(*) n from stock where item_id=?').get(b.id).n) throw bad('Pieces per pack cannot change after the item has stock movements');
  }
  if (t === 'users') {
    if ('role' in b && !db.prepare('select 1 from groups where name=?').get(b.role)) throw bad('Unknown group');
    if (b.password) { fields.push('pass'); vals.push(hash(String(b.password))); }
    if (!b.id && !b.password) throw bad('Password required');
    if (b.password && String(b.password).length < 6) throw bad('Password must be at least 6 characters');
  }
  db.exec('begin immediate');
  try {
    let id;
    if (b.id) {
      if (!fields.length) throw bad('Nothing to save');
      db.prepare(`update ${t} set ${fields.map(f => f + '=?').join(',')} where id=?`).run(...vals, b.id);
      id = +b.id;
    } else {
      id = Number(db.prepare(`insert into ${t}(${fields.join(',')}) values(${fields.map(() => '?').join(',')})`).run(...vals).lastInsertRowid);
    }
    if (t === 'users' && !db.prepare("select count(*) n from users where role='admin' and active=1").get().n) throw bad('At least one active admin is needed');
    audit(u, 'save ' + t.slice(0, -1), `${b.name || b.username || ''} #${id}${b.password ? ' (password changed)' : ''}`);
    db.exec('commit');
    return { id };
  } catch (e) {
    db.exec('rollback');
    throw e;
  }
}

// ---------- documents ----------
// s = stock direction, acc = goods account, dr = party is debited (else credited), party = party required.
const DOC = {
  SALE: { s: -1, acc: SYS.SALES, dr: true, party: true }, SRET: { s: 1, acc: SYS.SRET, dr: false, party: true },
  PUR: { s: 1, acc: SYS.PUR, dr: false, party: true }, PRET: { s: -1, acc: SYS.PRET, dr: true, party: true },
  PO: { party: true }, QUO: { party: true }, SO: { party: true }, REF: {},
  TRF: { s: -1 }, ADJ: { s: 1 },
};
const VOUCHERS = new Set(['JV', 'CPV', 'CRV']);

// Adds a stock movement in pieces. Outgoing stock is taken from batches, nearest expiry first (FEFO).
function moveStock(docId, item, godownId, qty, batch, expiry, cost, skipExpired, date) {
  const insS = db.prepare('insert into stock(doc_id,item_id,godown_id,batch,expiry,qty,cost) values(?,?,?,?,?,?,?)');
  if (qty > 0) { insS.run(docId, item.id, godownId, batch || null, expiry || null, qty, cost); return [{ batch, expiry, qty }]; }
  let need = -qty;
  const out = [];
  const p = [item.id, godownId];
  let filter = '';
  if (batch) { filter += ' and batch=?'; p.push(batch); }
  if (skipExpired) { filter += ' and (expiry is null or expiry >= ?)'; p.push(date); }
  const rows = db.prepare(`select batch, expiry, sum(qty) q from stock where item_id=? and godown_id=?${filter}
    group by batch, expiry having q > 0.0001 order by expiry is null, expiry`).all(...p);
  for (const r of rows) {
    if (need <= 1e-6) break;
    const take = Math.min(need, r.q);
    insS.run(docId, item.id, godownId, r.batch, r.expiry, -take, cost);
    out.push({ batch: r.batch, expiry: r.expiry, qty: take });
    need -= take;
  }
  if (need > 1e-6) {
    const pcs = need >= item.pcs ? `${round(need / item.pcs)} packs` : `${round(need)} pieces`;
    throw bad(`Not enough stock of ${item.name}${batch ? ' batch ' + batch : ''}${skipExpired ? ' (expired stock is not sold)' : ''}: short by ${pcs}`);
  }
  return out;
}

function postLines(u, id, no, t, R, date, b) {
  const lines = Array.isArray(b.lines) ? b.lines : [];
  if (!lines.length) throw bad('Add at least one item');
  if (R.party && !b.party_id) throw bad('Party required');
  if (R.s && !b.godown_id) throw bad('Godown required');
  if (t === 'TRF' && (!b.to_godown_id || +b.to_godown_id === +b.godown_id)) throw bad('Pick a different target godown');
  let net = 0, tax = 0, inValue = 0;
  const insL = db.prepare(`insert into lines(doc_id,item_id,batch,expiry,unit,qty,bonus,base_qty,rate,disc_pct,tax_pct,amount,cost)
    values(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const l of lines) {
    const item = db.prepare('select * from items where id=?').get(l.item_id);
    if (!item) throw bad('Unknown item');
    const unit = l.unit === 'pc' && item.pcs > 1 ? 'pc' : 'pack';
    const per = unit === 'pc' ? 1 : item.pcs; // pieces in one unit of this line
    const qty = +l.qty, bonus = +l.bonus || 0, rate = +l.rate || 0, disc = +l.disc_pct || 0;
    const tp = l.tax_pct === undefined || l.tax_pct === '' || l.tax_pct === null ? item.tax_pct : +l.tax_pct;
    if (!Number.isFinite(qty) || !qty || (t !== 'ADJ' && qty < 0)) throw bad(`Wrong quantity for ${item.name}`);
    if (!Number.isFinite(rate) || rate < 0 || disc < 0 || disc > 100 || !(tp >= 0) || bonus < 0 || (bonus && t === 'ADJ')) throw bad(`Wrong rate, discount, bonus or tax for ${item.name}`);
    if (t === 'SALE' && !can(u, 'price_change')) {
      const list = Math.min(...[item.sale_price, item.sale_price2].filter(x => x > 0)) / (unit === 'pc' ? item.pcs : 1);
      if (item.lock_price && Number.isFinite(list) && rate < list - 0.005) throw bad(`Price of ${item.name} is locked`);
      if (item.max_disc > 0 && disc > item.max_disc) throw bad(`Max discount on ${item.name} is ${item.max_disc}%`);
    }
    const amount = round(qty * rate * (1 - disc / 100));
    net += amount; tax += round(amount * tp / 100);
    const base = round((qty + bonus) * per, 4);
    const costPc = item.cost_price / item.pcs;
    let moveCost = costPc;
    if (base > 0 && (t === 'PUR' || (t === 'ADJ' && rate))) {
      // Moving average cost; bonus pieces lower the cost. ponytail: bill discount is not spread into cost,
      // and editing / cancelling a purchase does not roll the average back.
      moveCost = amount / base;
      const onHand = db.prepare('select coalesce(sum(qty),0) q from stock where item_id=?').get(item.id).q;
      const avg = onHand > 0 ? (onHand * costPc + base * moveCost) / (onHand + base) : moveCost;
      db.prepare('update items set cost_price=? where id=?').run(round(avg * item.pcs, 4), item.id);
    }
    insL.run(id, item.id, l.batch || null, l.expiry || null, unit, qty, bonus, base, rate, disc, tp, amount, costPc);
    if (b.opening && t === 'ADJ') {
      if (base < 0) throw bad('Opening stock cannot have minus quantities');
      inValue += base * moveCost;
    }
    if (!R.s) continue;
    const moved = moveStock(id, item, +b.godown_id, R.s * base, l.batch, l.expiry, moveCost, t === 'SALE', date);
    if (t === 'TRF') for (const m of moved) moveStock(id, item, +b.to_godown_id, m.qty, m.batch, m.expiry, costPc);
  }
  const goods = round(net - (+b.discount || 0));
  tax = round(tax);
  const total = round(goods + tax);
  if (b.opening && t === 'ADJ' && round(inValue)) {
    // Opening stock is capital, not profit: Dr Opening Stock Entered (P&L) / Cr Opening Balance Equity.
    const v = round(inValue);
    const insO = db.prepare('insert into ledger(doc_id,date,account_id,debit,credit,narration) values(?,?,?,?,?,?)');
    insO.run(id, date, accId(SYS.OPEN_STOCK), v, 0, `Opening stock ADJ #${no}`);
    insO.run(id, date, accId(SYS.OPEN_EQ), 0, v, `Opening stock ADJ #${no}`);
    return v;
  }
  if (!R.acc) return R.party ? total : 0;
  if (goods < 0) throw bad('Discount is larger than the bill');
  const paid = round(+b.paid || 0);
  const cash = accId(SYS.CASH);
  if (paid < 0 || paid > total + 0.005) throw bad('Paid amount must be between 0 and the bill total');
  const p = db.prepare('select name, party, credit_limit from accounts where id=?').get(b.party_id);
  if (!p) throw bad('Unknown party');
  if (t === 'SALE' && p.credit_limit > 0 && balance(b.party_id) + total - paid > p.credit_limit + 0.005) throw bad(`Credit limit of ${p.name} exceeded`);
  const insGl = db.prepare('insert into ledger(doc_id,date,account_id,debit,credit,narration) values(?,?,?,?,?,?)');
  const side = (dr, amt) => (dr ? [amt, 0] : [0, amt]);
  const nar = `${t} #${no}${b.note ? ' ' + b.note : ''}`;
  insGl.run(id, date, +b.party_id, ...side(R.dr, total), nar);
  insGl.run(id, date, accId(R.acc), ...side(!R.dr, goods), nar);
  if (tax) insGl.run(id, date, accId(SYS.TAX), ...side(!R.dr, tax), nar);
  if (paid && +b.party_id !== cash) { // money paid / received on the spot
    insGl.run(id, date, +b.party_id, ...side(!R.dr, paid), `Paid on ${t} #${no}`);
    insGl.run(id, date, cash, ...side(R.dr, paid), `Paid on ${t} #${no}`);
  }
  return total;
}

// CPV / CRV: cash side is added automatically. JV: entries must balance by themselves.
function postVoucher(id, no, t, date, b) {
  const rows = (Array.isArray(b.entries) ? b.entries : [])
    .map(e => ({ a: +e.account_id, d: round(+e.debit || 0), c: round(+e.credit || 0), n: e.narration || b.note || null }))
    .filter(e => e.a && (e.d || e.c));
  if (!rows.length) throw bad('Add at least one entry');
  if (rows.some(r => r.d < 0 || r.c < 0 || !Number.isFinite(r.d) || !Number.isFinite(r.c))) throw bad('Amounts must be positive numbers');
  const sum = k => round(rows.reduce((s, r) => s + r[k], 0));
  if (t !== 'JV') {
    const diff = round(sum('d') - sum('c'));
    if (diff) rows.push({ a: accId(SYS.CASH), d: diff < 0 ? -diff : 0, c: diff > 0 ? diff : 0, n: `${t} #${no}` });
  }
  if (sum('d') !== sum('c')) throw bad(`Debit ${sum('d')} and credit ${sum('c')} do not match`);
  const insGl = db.prepare('insert into ledger(doc_id,date,account_id,debit,credit,narration) values(?,?,?,?,?,?)');
  for (const r of rows) insGl.run(id, date, r.a, r.d, r.c, r.n);
  return sum('d');
}

// Removes a document's stock and ledger rows; returns the items it touched.
function clearPostings(id) {
  const items = db.prepare('select distinct item_id from stock where doc_id=?').all(id).map(r => r.item_id);
  db.prepare('delete from stock where doc_id=?').run(id);
  db.prepare('delete from ledger where doc_id=?').run(id);
  return items;
}
function assertNoNegative(items) {
  if (!items.length) return;
  const r = db.prepare(`select i.name, s.batch from stock s join items i on i.id=s.item_id where s.item_id in (${items.map(() => '?').join(',')})
    group by s.item_id, s.godown_id, s.batch, s.expiry having sum(s.qty) < -0.0001 limit 1`).get(...items);
  if (r) throw bad(`Not possible: stock of ${r.name}${r.batch ? ' batch ' + r.batch : ''} from this document is already sold or moved`);
}

function saveDoc(u, b) {
  let t = b.type, old = null;
  if (b.id) {
    old = db.prepare('select * from docs where id=?').get(+b.id);
    if (!old) throw bad('Not found', 404);
    if (old.status !== 'ok') throw bad('A cancelled document cannot be edited');
    if (!can(u, 'edit_docs')) throw bad('Not allowed to edit saved documents', 403);
    t = old.type;
  }
  const R = DOC[t];
  if (!R && !VOUCHERS.has(t)) throw bad('Unknown document type');
  if (!can(u, t)) throw bad('Not allowed', 403);
  const date = isDate(b.date) ? b.date : today();
  b.opening = t === 'ADJ' && !!b.opening;
  const head = [date, +b.party_id || null, +b.godown_id || null, +b.to_godown_id || null, +b.discount || 0, +b.paid || 0,
    b.note || null, b.ref || null, b.salesman || null, b.opening ? 1 : 0];
  db.exec('begin immediate');
  try {
    let id, no, touched = [];
    if (old) {
      ({ id, no } = old);
      touched = clearPostings(id);
      db.prepare('delete from lines where doc_id=?').run(id);
      db.prepare(`update docs set date=?,party_id=?,godown_id=?,to_godown_id=?,discount=?,paid=?,note=?,ref=?,salesman=?,opening=?,
        modified_by=?,modified_at=datetime('now','localtime') where id=?`).run(...head, u.id, id);
    } else {
      no = db.prepare('select coalesce(max(no),0)+1 n from docs where type=?').get(t).n;
      id = Number(db.prepare(`insert into docs(type,no,date,party_id,godown_id,to_godown_id,discount,paid,note,ref,salesman,opening,user_id)
        values(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(t, no, ...head, u.id).lastInsertRowid);
    }
    const total = R ? postLines(u, id, no, t, R, date, b) : postVoucher(id, no, t, date, b);
    assertNoNegative(touched);
    db.prepare('update docs set total=? where id=?').run(total, id);
    audit(u, old ? 'edit' : 'create', `${t} #${no} total ${total}`);
    db.exec('commit');
    return { id, no };
  } catch (e) {
    db.exec('rollback');
    throw e;
  }
}

function cancelDoc(u, id) {
  const d = db.prepare('select * from docs where id=?').get(id);
  if (!d) throw bad('Not found', 404);
  if (!can(u, 'edit_docs') || !can(u, d.type)) throw bad('Not allowed', 403);
  if (d.status !== 'ok') throw bad('Already cancelled');
  db.exec('begin immediate');
  try {
    assertNoNegative(clearPostings(id));
    db.prepare("update docs set status='cancelled', modified_by=?, modified_at=datetime('now','localtime') where id=?").run(u.id, id);
    audit(u, 'cancel', `${d.type} #${d.no} total ${d.total}`);
    db.exec('commit');
    return { ok: true };
  } catch (e) {
    db.exec('rollback');
    throw e;
  }
}

const getDoc = id => {
  const doc = db.prepare(`select d.*, a.name party, a.phone party_phone, a.address party_address, g.name godown, g2.name to_godown,
    u.username, m.username modified_by_name from docs d left join accounts a on a.id=d.party_id left join godowns g on g.id=d.godown_id
    left join godowns g2 on g2.id=d.to_godown_id left join users u on u.id=d.user_id left join users m on m.id=d.modified_by where d.id=?`).get(id);
  if (!doc) throw bad('Not found', 404);
  doc.lines = db.prepare(`select l.*, i.name item, i.code, i.pack, i.pcs from lines l join items i on i.id=l.item_id
    where doc_id=? order by l.id`).all(id);
  doc.ledger = db.prepare('select l.*, a.code, a.name account from ledger l join accounts a on a.id=l.account_id where doc_id=? order by l.id').all(id);
  return doc;
};

// ---------- backup ----------
function backup(u) {
  if (DB_FILE === ':memory:' && !process.env.BACKUP_DIR) throw bad('No database file to back up');
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 19).replace(/[-:T]/g, '');
  const file = path.join(BACKUP_DIR, `rasad-${stamp}.db`);
  db.prepare('vacuum into ?').run(file);
  const old = fs.readdirSync(BACKUP_DIR).filter(f => /^rasad-\d+\.db$/.test(f)).sort().reverse().slice(30); // keep the newest 30
  for (const f of old) fs.unlinkSync(path.join(BACKUP_DIR, f));
  audit(u, 'backup', path.basename(file));
  return { file: path.basename(file) };
}
const lastBackupHours = () => {
  try {
    const t = fs.readdirSync(BACKUP_DIR).filter(f => /^rasad-\d+\.db$/.test(f)).map(f => fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs);
    return t.length ? round((Date.now() - Math.max(...t)) / 3600e3, 1) : null;
  } catch { return null; }
};

// ---------- reports ----------
const stockValueBefore = (d, inclusive) => db.prepare(`select coalesce(round(sum(s.qty*s.cost),2),0) v
  from stock s join docs d on d.id=s.doc_id where d.date ${inclusive ? '<=' : '<'} ?`).get(d).v;
const PACKS = 'round(sum(s.qty)/i.pcs, 2)';
const FIN = new Set(['ledger', 'cashbook', 'parties', 'trial', 'pnl', 'balance', 'profit']);
const ADMIN_REPORTS = new Set(['activity', 'sessions']);
const REPORTS = {
  stock: q => table(`select i.code, i.name, i.company, i.location, g.name godown, cast(sum(s.qty)/i.pcs as int) packs,
    round(sum(s.qty) - cast(sum(s.qty)/i.pcs as int)*i.pcs, 2) loose_pcs, round(i.cost_price,2) avg_cost,
    round(sum(s.qty)*i.cost_price/i.pcs,2) value from stock s join items i on i.id=s.item_id join godowns g on g.id=s.godown_id
    where (?=0 or s.godown_id=?) and (?='' or i.company like ?) group by s.item_id, s.godown_id having abs(sum(s.qty))>0.0001 order by i.name`,
  [+q.godown_id || 0, +q.godown_id || 0, q.company || '', `%${q.company || ''}%`]),
  stock_ledger: q => {
    const item = db.prepare('select * from items where id=?').get(+q.item_id);
    if (!item) throw bad('Pick an item');
    const [f, t] = range(q);
    const g = +q.godown_id || 0;
    const open = db.prepare(`select coalesce(sum(s.qty),0) q from stock s join docs d on d.id=s.doc_id
      where s.item_id=? and (?=0 or s.godown_id=?) and d.date<?`).get(item.id, g, g, f).q;
    const rows = db.prepare(`select d.id, d.date, d.type, d.no, a.name party, gd.name godown, s.batch, s.expiry,
      case when s.qty>0 then s.qty else 0 end qty_in, case when s.qty<0 then -s.qty else 0 end qty_out
      from stock s join docs d on d.id=s.doc_id left join accounts a on a.id=d.party_id join godowns gd on gd.id=s.godown_id
      where s.item_id=? and (?=0 or s.godown_id=?) and d.date between ? and ? order by d.date, s.id`).all(item.id, g, g, f, t);
    let bal = open;
    for (const r of rows) r.balance = bal = round(bal + r.qty_in - r.qty_out, 4);
    rows.unshift({ date: f, type: '', no: '', party: 'Opening', godown: '', batch: '', expiry: '', qty_in: 0, qty_out: 0, balance: round(open, 4) });
    return { columns: ['date', 'type', 'no', 'party', 'godown', 'batch', 'expiry', 'qty_in', 'qty_out', 'balance'], rows,
      title: `${item.name} – quantities in ${item.pcs > 1 ? `pieces (${item.pcs} per pack)` : 'packs'}` };
  },
  expiry: q => table(`select i.name, g.name godown, s.batch, s.expiry, ${PACKS} packs, round(sum(s.qty),2) pieces from stock s
    join items i on i.id=s.item_id join godowns g on g.id=s.godown_id where s.expiry is not null and s.expiry <= date('now', 'localtime', ?)
    group by s.item_id, s.godown_id, s.batch, s.expiry having sum(s.qty)>0.0001 order by s.expiry`, [`+${Math.max(0, +q.days || 90)} days`]),
  reorder: () => table(`select * from (select i.code, i.name, i.company, round(coalesce((select sum(qty) from stock where item_id=i.id),0)/i.pcs,2) packs,
    i.reorder_level, i.optimum_level from items i where i.reorder_level>0 and i.active=1) where packs<=reorder_level order by name`),
  zero: () => table(`select i.code, i.name, i.company, i.location from items i where i.active=1
    and coalesce((select sum(qty) from stock where item_id=i.id),0) <= 0.0001 order by i.name`),
  movement: q => table(`select i.code, i.name, i.company, round(coalesce((select sum(-s.qty) from stock s join docs d on d.id=s.doc_id
    where s.item_id=i.id and d.type='SALE' and d.date >= date('now','localtime', ?)),0)/i.pcs,2) sold_packs,
    round(coalesce((select sum(qty) from stock where item_id=i.id),0)/i.pcs,2) stock_packs from items i where i.active=1
    order by sold_packs desc, i.name`, [`-${Math.max(1, +q.days || 30)} days`]),
  autopo: q => {
    const days = Math.max(1, +q.days || 30), proj = Math.max(1, +q.proj_days || 15);
    const rows = db.prepare(`select i.id item_id, i.code, i.name, i.company, i.pcs, i.cost_price, i.reorder_level, i.optimum_level,
      coalesce((select sum(-s.qty) from stock s join docs d on d.id=s.doc_id where s.item_id=i.id and d.type='SALE'
        and d.date >= date('now','localtime', ?)),0) sold, coalesce((select sum(qty) from stock where item_id=i.id),0) stock
      from items i where i.active=1 and (?='' or i.company like ?) order by i.company, i.name`).all(`-${days} days`, q.company || '', `%${q.company || ''}%`);
    const out = [];
    for (const r of rows) {
      const projected = r.sold / days * proj;
      const target = Math.max(projected, r.optimum_level * r.pcs, r.reorder_level * r.pcs);
      const need = target - r.stock;
      if (need > 0.0001 && (r.stock <= r.reorder_level * r.pcs || projected > r.stock || r.stock < r.optimum_level * r.pcs)) {
        out.push({ item_id: r.item_id, code: r.code, name: r.name, company: r.company, sold_packs: round(r.sold / r.pcs),
          stock_packs: round(r.stock / r.pcs), projected_packs: round(projected / r.pcs), order_packs: Math.ceil(need / r.pcs), rate: round(r.cost_price) });
      }
    }
    return { columns: ['code', 'name', 'company', 'sold_packs', 'stock_packs', 'projected_packs', 'order_packs', 'rate'], rows: out,
      title: `Sold in the last ${days} days, projected for ${proj} days` };
  },
  narcotics: q => table(`select d.id, d.date, i.name item, d.type, d.no, a.name party, s.batch,
    case when s.qty>0 then round(s.qty,2) else 0 end qty_in, case when s.qty<0 then round(-s.qty,2) else 0 end qty_out, d.note
    from stock s join docs d on d.id=s.doc_id join items i on i.id=s.item_id left join accounts a on a.id=d.party_id
    where i.narcotic=1 and d.date between ? and ? order by d.date, s.id`, range(q)),
  refused: q => table(`select d.id, d.date, a.name party, i.name item, l.qty, l.unit, d.note from lines l join docs d on d.id=l.doc_id
    join items i on i.id=l.item_id left join accounts a on a.id=d.party_id where d.type='REF' and d.status='ok' and d.date between ? and ?
    order by d.date desc`, range(q)),
  sales: q => table(`select date, sum(type='SALE') bills, round(sum(case when type='SALE' then total else 0 end),2) sales,
    round(sum(case when type='SRET' then total else 0 end),2) returns,
    round(sum(case when type='SALE' then total when type='SRET' then -total else 0 end),2) net
    from docs where type in ('SALE','SRET') and status='ok' and date between ? and ? group by date order by date`, range(q)),
  sales_people: q => table(`select u.username user, coalesce(d.salesman,'') salesman, sum(d.type='SALE') bills,
    round(sum(case when d.type='SALE' then d.total else 0 end),2) sales, round(sum(case when d.type='SRET' then d.total else 0 end),2) returns,
    round(sum(case when d.type='SALE' then d.total else -d.total end),2) net from docs d left join users u on u.id=d.user_id
    where d.type in ('SALE','SRET') and d.status='ok' and d.date between ? and ? group by d.user_id, d.salesman order by net desc`, range(q)),
  profit: q => table(`select i.name, round(sum(case d.type when 'SALE' then l.base_qty else -l.base_qty end)/i.pcs,2) packs,
    round(sum(case d.type when 'SALE' then l.amount else -l.amount end),2) sales,
    round(sum(case d.type when 'SALE' then l.base_qty*l.cost else -l.base_qty*l.cost end),2) cost,
    round(sum(case d.type when 'SALE' then l.amount-l.base_qty*l.cost else -(l.amount-l.base_qty*l.cost) end),2) profit
    from lines l join docs d on d.id=l.doc_id join items i on i.id=l.item_id where d.type in ('SALE','SRET') and d.status='ok'
    and d.date between ? and ? group by i.id order by profit desc`, range(q)),
  prices: q => table(`select d.id, d.date, a.name supplier, i.name item, l.qty, l.unit, l.bonus, l.rate, l.disc_pct, d.type, d.no
    from lines l join docs d on d.id=l.doc_id join items i on i.id=l.item_id left join accounts a on a.id=d.party_id
    where d.type in ('PUR','PO') and d.status='ok' and (?=0 or l.item_id=?) order by i.name, d.date desc limit 1000`, [+q.item_id || 0, +q.item_id || 0]),
  daybook: q => table(`select d.id, d.date, d.type, d.no, a.name party, d.total, d.status, u.username user, d.created_at,
    m.username modified_by, d.modified_at from docs d left join accounts a on a.id=d.party_id left join users u on u.id=d.user_id
    left join users m on m.id=d.modified_by where d.date between ? and ? order by d.id`, range(q)),
  ledger: q => {
    const [f, t] = range(q);
    const a = db.prepare('select * from accounts where id=?').get(+q.account_id);
    if (!a) throw bad('Pick an account');
    const open = db.prepare('select round(coalesce(sum(debit-credit),0),2) b from ledger where account_id=? and date<?').get(a.id, f).b;
    const rows = db.prepare(`select d.id, l.date, d.type, d.no, l.narration, l.debit, l.credit from ledger l join docs d on d.id=l.doc_id
      where l.account_id=? and l.date between ? and ? order by l.date, l.id`).all(a.id, f, t);
    let bal = open, dr = 0, cr = 0;
    for (const r of rows) { r.balance = bal = round(bal + r.debit - r.credit); dr += r.debit; cr += r.credit; }
    rows.unshift({ date: f, type: '', no: '', narration: 'Opening balance', debit: 0, credit: 0, balance: open });
    rows.push({ date: '', type: '', no: '', narration: 'TOTAL / CLOSING', debit: round(dr), credit: round(cr), balance: bal });
    return { columns: ['date', 'type', 'no', 'narration', 'debit', 'credit', 'balance'], rows, title: `${a.code} ${a.name}` };
  },
  cashbook: q => {
    const r = REPORTS.ledger({ from: isDate(q.from) ? q.from : today(), to: isDate(q.to) ? q.to : today(), account_id: accId(SYS.CASH) });
    r.columns = ['date', 'type', 'no', 'narration', 'debit', 'credit', 'balance'];
    r.title = 'Cash book (debit = cash in, credit = cash out)';
    return r;
  },
  parties: q => table(`select a.code, a.name, a.area, a.phone, a.credit_limit, a.credit_days, round(coalesce(sum(l.debit-l.credit),0),2) balance
    from accounts a left join ledger l on l.account_id=a.id where a.party=? group by a.id order by a.name`,
  [q.party === 'supplier' ? 'supplier' : 'customer']),
  trial: q => {
    const [, t] = range(q);
    const r = table(`select a.code, a.name, a.type, round(sum(l.debit),2) debit, round(sum(l.credit),2) credit,
      round(sum(l.debit-l.credit),2) balance from ledger l join accounts a on a.id=l.account_id where l.date<=?
      group by a.id having sum(l.debit)<>0 or sum(l.credit)<>0 order by a.code`, [t]);
    const s = k => round(r.rows.reduce((x, y) => x + y[k], 0));
    r.rows.push({ code: '', name: 'TOTAL', type: '', debit: s('debit'), credit: s('credit'), balance: s('balance') });
    return r;
  },
  pnl: q => {
    const [f, t] = range(q);
    const rows = db.prepare(`select a.name, a.type, round(sum(l.credit-l.debit),2) amount from ledger l join accounts a on a.id=l.account_id
      where a.type in ('income','expense') and l.date between ? and ? group by a.id order by a.type desc, a.code`).all(f, t);
    rows.push({ name: 'Opening stock', type: 'stock', amount: -stockValueBefore(f, false) });
    rows.push({ name: 'Closing stock', type: 'stock', amount: stockValueBefore(t, true) });
    rows.push({ name: 'NET PROFIT', type: '', amount: round(rows.reduce((s, r) => s + r.amount, 0)) });
    return { columns: ['name', 'type', 'amount'], rows };
  },
  balance: q => {
    const [, t] = range(q);
    const accs = db.prepare(`select a.type, a.name, round(sum(l.debit-l.credit),2) bal from ledger l join accounts a on a.id=l.account_id
      where l.date<=? group by a.id having abs(sum(l.debit-l.credit))>0.004 order by a.code`).all(t);
    const stock = stockValueBefore(t, true);
    const profit = round(stock - accs.filter(a => ['income', 'expense'].includes(a.type)).reduce((s, a) => s + a.bal, 0));
    const rows = [];
    let ta = 0, tl = 0;
    for (const a of accs.filter(a => a.type === 'asset')) { rows.push({ section: 'Assets', name: a.name, amount: a.bal }); ta += a.bal; }
    rows.push({ section: 'Assets', name: 'Stock in hand (at cost)', amount: stock }); ta += stock;
    rows.push({ section: 'Assets', name: 'TOTAL ASSETS', amount: round(ta) });
    for (const a of accs.filter(a => ['liability', 'equity'].includes(a.type))) { rows.push({ section: a.type === 'equity' ? 'Equity' : 'Liabilities', name: a.name, amount: -a.bal }); tl -= a.bal; }
    rows.push({ section: 'Equity', name: 'Profit to date', amount: profit }); tl += profit;
    rows.push({ section: '', name: 'TOTAL LIABILITIES + EQUITY', amount: round(tl) });
    return { columns: ['section', 'name', 'amount'], rows };
  },
  activity: q => table(`select a.at, coalesce(u.username,'') user, a.action, a.detail from audit a left join users u on u.id=a.user_id
    where date(a.at) between ? and ? order by a.id desc limit 2000`, range(q)),
  sessions: () => ({ columns: ['user', 'role', 'logged_in', 'expires'], rows: [...sessions.values()].filter(s => s.exp > Date.now()).map(s => {
    const u = db.prepare('select username, role from users where id=?').get(s.userId) || {};
    return { user: u.username, role: u.role, logged_in: new Date(s.started).toLocaleString(), expires: new Date(s.exp).toLocaleString() };
  }) }),
};

// ---------- http ----------
const routes = [
  ['GET', /^\/api\/demo$/, () => DEMO ? { users: ['admin', 'manager1', 'cashier1'], password: DEMO_PASSWORD } : {}, true],
  ['POST', /^\/api\/login$/, (req, res, b) => {
    const name = String(b.username || '');
    const f = fails.get(name);
    if (f && f.until > Date.now()) throw bad('Too many wrong passwords. Wait 5 minutes.', 429);
    const u = db.prepare('select * from users where username=? and active=1').get(name);
    if (!u || !verify(String(b.password || ''), u.pass)) {
      const n = (f?.n || 0) + 1;
      fails.set(name, { n, until: n >= 5 ? Date.now() + 5 * 60e3 : 0 });
      audit(null, 'login failed', name.slice(0, 50));
      throw bad('Wrong username or password', 401);
    }
    fails.delete(name);
    const sid = crypto.randomBytes(24).toString('hex');
    sessions.set(sid, { userId: u.id, started: Date.now(), exp: Date.now() + 12 * 3600e3 });
    audit(u, 'login', '');
    res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Strict; Path=/`);
    return { ok: true };
  }, true],
  ['POST', /^\/api\/logout$/, (req, res) => {
    sessions.delete(req.sid);
    res.setHeader('Set-Cookie', 'sid=; Max-Age=0; Path=/');
    return { ok: true };
  }],
  ['GET', /^\/api\/me$/, req => ({ id: req.user.id, username: req.user.username, role: req.user.role, shop: SHOP, rights: [...req.user.rights], all_rights: ALL_RIGHTS })],
  ['GET', /^\/api\/dash$/, req => ({
    sales_today: db.prepare("select round(coalesce(sum(case type when 'SALE' then total else -total end),0),2) v, coalesce(sum(type='SALE'),0) n from docs where type in ('SALE','SRET') and status='ok' and date=?").get(today()),
    reorder: REPORTS.reorder().rows.length,
    expiring: REPORTS.expiry({ days: 90 }).rows.length,
    ...(can(req.user, 'fin_reports') ? {
      receivable: db.prepare("select round(coalesce(sum(debit-credit),0),2) v from ledger l join accounts a on a.id=l.account_id where a.party='customer'").get().v,
      payable: db.prepare("select round(coalesce(sum(credit-debit),0),2) v from ledger l join accounts a on a.id=l.account_id where a.party='supplier'").get().v,
      cash: balance(accId(SYS.CASH)),
    } : {}),
    backup_hours: lastBackupHours(),
  })],
  ['GET', /^\/api\/m\/(items|accounts|godowns|users|groups)$/, (req, res, b, q, m) => {
    if (['users', 'groups'].includes(m[1]) && !can(req.user, 'users')) throw bad('Not allowed', 403);
    const rows = listMaster(m[1], q);
    if (m[1] === 'items' && !can(req.user, 'fin_reports') && !can(req.user, 'PUR')) for (const r of rows) delete r.cost_price;
    return rows;
  }],
  ['POST', /^\/api\/m\/(items|accounts|godowns|users|groups)$/, (req, res, b, q, m) => {
    if (DEMO && ['users', 'groups'].includes(m[1])) throw bad('Users and groups cannot be changed in the online demo', 403);
    return saveMaster(req.user, m[1], b);
  }],
  // Bill-screen info: stock, cost, last rate to this party, party balance and credit limit.
  ['GET', /^\/api\/info$/, (req, res, b, q) => {
    const out = {};
    const item = +q.item_id && db.prepare('select pcs, cost_price from items where id=?').get(+q.item_id);
    if (item) {
      Object.assign(out, item);
      out.stock = round(db.prepare('select coalesce(sum(qty),0) q from stock where item_id=? and (?=0 or godown_id=?)').get(+q.item_id, +q.godown_id || 0, +q.godown_id || 0).q, 4);
      if (!can(req.user, 'fin_reports')) delete out.cost_price;
      if (+q.party_id) out.last_rate = db.prepare(`select l.rate, l.unit from lines l join docs d on d.id=l.doc_id
        where l.item_id=? and d.party_id=? and d.status='ok' and d.type in ('SALE','PUR') order by d.id desc limit 1`).get(+q.item_id, +q.party_id);
    }
    if (+q.party_id) {
      out.balance = balance(+q.party_id);
      Object.assign(out, db.prepare('select credit_limit, price_level, party from accounts where id=?').get(+q.party_id));
    }
    return out;
  }],
  // Item history (Ctrl+H): last movements of an item; purchase rates only for users who may purchase.
  ['GET', /^\/api\/history$/, (req, res, b, q) => db.prepare(`select d.id, d.date, d.type, d.no, a.name party, l.qty, l.unit, l.bonus, l.rate, l.disc_pct, l.batch
    from lines l join docs d on d.id=l.doc_id left join accounts a on a.id=d.party_id where l.item_id=? and d.status='ok'
    and d.type in (${can(req.user, 'PUR') ? "'SALE','SRET','PUR','PRET','QUO'" : "'SALE','SRET','QUO'"}) and (?=0 or d.party_id=?)
    order by d.date desc, d.id desc limit 30`).all(+q.item_id, +q.party_id || 0, +q.party_id || 0)],
  ['GET', /^\/api\/docs$/, (req, res, b, q) => {
    // Users without report rights see only the document types they may make (e.g. a cashier: sales).
    const types = can(req.user, 'reports') ? [...Object.keys(DOC), ...VOUCHERS] : [...Object.keys(DOC), ...VOUCHERS].filter(t => can(req.user, t));
    if (q.type && !types.includes(q.type)) throw bad('Not allowed', 403);
    const list = q.type ? [q.type] : types;
    return db.prepare(`select d.id, d.date, d.type, d.no, a.name party, d.total, d.status, d.ref, u.username user
      from docs d left join accounts a on a.id=d.party_id left join users u on u.id=d.user_id
      where d.type in (${list.map(() => '?').join(',')}) and d.date between ? and ? order by d.id desc limit 1000`).all(...list, ...range(q));
  }],
  ['GET', /^\/api\/docs\/find$/, (req, res, b, q) => {
    const d = db.prepare('select id from docs where type=? and no=?').get(String(q.type), +q.no);
    if (!d) throw bad(`${q.type} #${q.no} not found`, 404);
    const doc = getDoc(d.id);
    if (!can(req.user, 'reports') && !can(req.user, doc.type)) throw bad('Not allowed', 403);
    return doc;
  }],
  ['GET', /^\/api\/docs\/(\d+)$/, (req, res, b, q, m) => {
    const d = getDoc(+m[1]);
    if (!can(req.user, 'reports') && !can(req.user, d.type)) throw bad('Not allowed', 403);
    return d;
  }],
  ['POST', /^\/api\/docs$/, (req, res, b) => saveDoc(req.user, b)],
  ['POST', /^\/api\/docs\/(\d+)\/cancel$/, (req, res, b, q, m) => cancelDoc(req.user, +m[1])],
  ['POST', /^\/api\/backup$/, req => {
    if (!can(req.user, 'backup')) throw bad('Not allowed', 403);
    return backup(req.user);
  }],
  ['GET', /^\/api\/r\/(\w+)$/, (req, res, b, q, m) => {
    const name = m[1];
    if (!Object.hasOwn(REPORTS, name)) throw bad('Unknown report', 404);
    const need = ADMIN_REPORTS.has(name) ? 'users' : FIN.has(name) ? 'fin_reports' : 'reports';
    if (!can(req.user, need)) throw bad('Not allowed', 403);
    return REPORTS[name](q);
  }],
];

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(req, res, pathname) {
  const file = path.resolve(PUBLIC, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404).end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname);
  const send = (status, obj) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(obj));
  try {
    const route = routes.find(([m, re]) => m === req.method && re.test(url.pathname));
    if (!route) throw bad('Not found', 404);
    const [, re, fn, isPublic] = route;
    const sid = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
    const s = sid && sessions.get(sid);
    if (s && s.exp < Date.now()) sessions.delete(sid);
    const u = s && s.exp >= Date.now() && db.prepare('select id, username, role from users where id=? and active=1').get(s.userId);
    if (s && !u) sessions.delete(sid); // user was deactivated or deleted
    if (!isPublic && !u) throw bad('Please log in', 401);
    Object.assign(req, { sid, user: u ? { ...u, rights: rightsOf(u.role) } : null });
    let body = {};
    if (req.method === 'POST') {
      if (!String(req.headers['content-type']).startsWith('application/json')) throw bad('JSON only', 415);
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2e6) throw bad('Request too large', 413);
      }
      try { body = JSON.parse(raw || '{}'); } catch { throw bad('Bad JSON'); }
      if (!body || typeof body !== 'object') throw bad('Bad JSON');
    }
    send(200, await fn(req, res, body, Object.fromEntries(url.searchParams), url.pathname.match(re)));
  } catch (e) {
    const sqlErr = /constraint/i.test(e.message);
    if (!e.status && !sqlErr) console.error(e);
    send(e.status || (sqlErr ? 400 : 500), { error: sqlErr ? 'Duplicate or invalid value: ' + e.message.replace(/^.*?: /, '') : e.status ? e.message : 'Server error' });
  }
});

if (require.main === module) server.listen(PORT, () => console.log(`Rasad ERP on http://localhost:${PORT}`));
module.exports = { server, db, DEMO, DEMO_PASSWORD, saveMaster, saveDoc, cancelDoc };
