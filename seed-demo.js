// Fills an EMPTY database with one month of made-up pharmacy data: node seed-demo.js  (uses DB_FILE like server.js)
// All names are invented. Extra demo users get random passwords, written to data/demo-users.txt.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, saveMaster, saveDoc, cancelDoc, DEMO, DEMO_PASSWORD } = require('./server');
if (db.prepare('select count(*) n from items').get().n) { console.log('Database already has items, nothing done.'); process.exit(0); }

let seed = 42; // fixed seed: same data every run
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = a => a[Math.floor(rnd() * a.length)];
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const day = n => new Date(Date.now() - n * 864e5 - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const admin = { id: 1, role: 'admin' };
const m = (t, b) => saveMaster(admin, t, b).id;
const doc = b => { try { return saveDoc(admin, b); } catch (e) { skipped.push(`${b.type}: ${e.message}`); return null; } };
const skipped = [];

const back = m('godowns', { name: 'Back Store' });
const companies = ['Alpha Pharma', 'Beta Labs', 'Crescent Pharma', 'Delta Healthcare', 'Evergreen Labs'];
// [code, name, generic, pcs per pack, pack text, sale price per pack, cost per pack, reorder, narcotic]
const list = [
  ['PCM500', 'Paracetamol 500mg Tab', 'Paracetamol', 10, '20x10', 30, 22, 20], ['IBU400', 'Ibuprofen 400mg Tab', 'Ibuprofen', 10, '10x10', 60, 45, 10],
  ['AMX500', 'Amoxicillin 500mg Cap', 'Amoxicillin', 10, '10x10', 180, 140, 8], ['AZT250', 'Azithromycin 250mg Cap', 'Azithromycin', 6, '6', 320, 250, 5],
  ['OMP20', 'Omeprazole 20mg Cap', 'Omeprazole', 14, '14', 210, 160, 6], ['MET500', 'Metformin 500mg Tab', 'Metformin', 10, '5x10', 75, 55, 10],
  ['AML5', 'Amlodipine 5mg Tab', 'Amlodipine', 10, '3x10', 95, 70, 6], ['ATV10', 'Atorvastatin 10mg Tab', 'Atorvastatin', 10, '3x10', 240, 185, 5],
  ['CET10', 'Cetirizine 10mg Tab', 'Cetirizine', 10, '10x10', 40, 28, 10], ['LOR10', 'Loratadine 10mg Tab', 'Loratadine', 10, '10x10', 45, 32, 8],
  ['ORS1', 'ORS Sachet', 'Oral rehydration salts', 1, '1', 25, 18, 50], ['SAL100', 'Salbutamol Inhaler', 'Salbutamol', 1, '1', 420, 330, 5],
  ['CIP500', 'Ciprofloxacin 500mg Tab', 'Ciprofloxacin', 10, '10x10', 150, 112, 6], ['MTZ400', 'Metronidazole 400mg Tab', 'Metronidazole', 10, '20x10', 35, 24, 10],
  ['DIC50', 'Diclofenac 50mg Tab', 'Diclofenac', 10, '20x10', 40, 28, 10], ['VITC', 'Vitamin C 500mg Tab', 'Ascorbic acid', 10, '10x10', 90, 65, 5],
  ['CAL500', 'Calcium + D3 Tab', 'Calcium carbonate', 10, '3x10', 160, 120, 5], ['FER', 'Iron Folic Tab', 'Ferrous sulphate', 10, '3x10', 85, 60, 5],
  ['COUGH', 'Cough Syrup 120ml', 'Dextromethorphan', 1, '1', 140, 105, 10], ['ANTAC', 'Antacid Suspension 120ml', 'Aluminium hydroxide', 1, '1', 120, 88, 10],
  ['INS10', 'Insulin Vial 10ml', 'Insulin', 1, '1', 1450, 1200, 3], ['BAND', 'Crepe Bandage 4in', 'Bandage', 1, '1', 110, 70, 10],
  ['SYR5', 'Disposable Syringe 5ml', 'Syringe', 1, 'box of 100', 1200, 900, 2], ['GLOV', 'Surgical Gloves (pair)', 'Gloves', 1, '1', 35, 22, 20],
  ['THERM', 'Digital Thermometer', 'Thermometer', 1, '1', 450, 320, 3], ['NS500', 'Normal Saline 500ml', 'Sodium chloride', 1, '1', 160, 120, 10],
  ['TRM50', 'Tramadol 50mg Cap', 'Tramadol', 10, '10x10', 120, 85, 3, 1], ['ALP05', 'Alprazolam 0.5mg Tab', 'Alprazolam', 10, '3x10', 90, 60, 3, 1],
  ['LEV500', 'Levofloxacin 500mg Tab', 'Levofloxacin', 10, '1x10', 260, 200, 4], ['PRED5', 'Prednisolone 5mg Tab', 'Prednisolone', 10, '10x10', 30, 20, 5],
];
const items = list.map(([code, name, generic, pcs, pack, sale, cost, reorder, narcotic], i) => ({
  id: m('items', { code, barcode: String(8960000000000 + i * 7 + 3), name, generic, company: companies[i % 5], category: pcs > 1 ? 'Tablets / capsules' : 'Others',
    location: `R${1 + (i % 6)}-S${1 + (i % 4)}`, pack, pcs, sale_price: sale, sale_price2: Math.round(sale * 0.95), cost_price: cost,
    reorder_level: reorder, optimum_level: reorder * 3, max_disc: 10, lock_price: i % 3 === 0 ? 1 : 0, narcotic: narcotic || 0 }), pcs, sale, cost, reorder }));

const sups = companies.slice(0, 4).map((c, i) => m('accounts', { code: `22${10 + i}`, name: `${c} Distributors`, type: 'liability', party: 'supplier',
  contact: 'Sales office', phone: `042-555000${i}`, city: 'Lahore', credit_days: 30 }));
const areas = ['Saddar', 'Model Town', 'Gulberg', 'Johar Town'];
const custs = ['City Clinic', 'Care Hospital', 'Family Health Centre', 'Green Valley Clinic', 'Hope Dental', 'Kids Care Clinic', 'Al-Noor Lab', 'Sunrise Nursing Home']
  .map((n, i) => m('accounts', { code: `12${10 + i}`, name: n, type: 'asset', party: 'customer', area: areas[i % 4], phone: `0300-000000${i}`,
    credit_limit: i === 7 ? 2000 : 50000, credit_days: 15, price_level: i % 4 === 0 ? 2 : 1 }));
const cash = db.prepare("select id from accounts where code='1001'").get().id;
const bank = db.prepare("select id from accounts where code='1002'").get().id;
const acc = code => db.prepare('select id from accounts where code=?').get(code).id;

// Extra users with random passwords (shared via a local file, never printed).
const pw = {};
for (const [u, role] of [['manager1', 'manager'], ['cashier1', 'cashier']]) {
  pw[u] = DEMO ? DEMO_PASSWORD : crypto.randomBytes(6).toString('base64url');
  m('users', { username: u, password: pw[u], role });
}
const dir = path.dirname(process.env.DB_FILE || path.join(__dirname, 'data', 'x'));
fs.writeFileSync(path.join(dir, 'demo-users.txt'), Object.entries(pw).map(([u, p]) => `${u}\t${p}`).join('\n') + '\n', { mode: 0o600 });

// Opening stock 35 days ago; capital via journal voucher.
doc({ type: 'ADJ', opening: true, date: day(35), godown_id: 1, note: 'Opening stock', lines: items.map((it, i) => ({ item_id: it.id, qty: it.reorder * 4, rate: it.cost,
  batch: `OP${100 + i}`, expiry: i === 10 ? day(-40) : i === 11 ? day(2) : day(-(200 + i * 20)) })) });
doc({ type: 'JV', date: day(35), note: 'Opening capital', entries: [{ account_id: cash, debit: 150000 }, { account_id: bank, debit: 350000 }, { account_id: acc('3001'), credit: 500000 }] });

// Purchase orders and purchases with bonus, partly paid.
for (let k = 0; k < 6; k++) {
  const sup = sups[k % 4];
  const lines = items.filter((_, i) => i % 4 === k % 4).map((it, j) => ({ item_id: it.id, qty: it.reorder * 2, bonus: j % 2 ? Math.ceil(it.reorder / 5) : 0,
    rate: it.cost, disc_pct: j % 3 ? 0 : 2, batch: `P${k}${j}`, expiry: day(-(300 + j * 15)) }));
  const date = day(30 - k * 5);
  doc({ type: 'PO', date, party_id: sup, lines: lines.map(({ batch, expiry, ...l }) => l) });
  doc({ type: 'PUR', date, party_id: sup, godown_id: 1, ref: `SI-${2000 + k}`, paid: k % 2 ? 5000 : 0, lines });
}

// Return and transfer before the random sales use up that stock.
doc({ type: 'PRET', date: day(8), party_id: sups[0], godown_id: 1, note: 'Near expiry return', lines: [{ item_id: items[11].id, qty: 2, rate: items[11].cost, batch: 'OP111' }] });
doc({ type: 'TRF', date: day(6), godown_id: 1, to_godown_id: back, lines: [{ item_id: items[22].id, qty: 2 }, { item_id: items[24].id, qty: 3 }] });

// About a month of sales: cash counter bills (some loose) and credit bills.
for (let d = 30; d >= 0; d--) {
  for (let b = 0; b < int(4, 8); b++) {
    const credit = rnd() < 0.3;
    const party = credit ? pick(custs) : cash;
    const lines = [];
    for (let k = 0; k < int(1, 4); k++) {
      const it = pick(items);
      const loose = it.pcs > 1 && rnd() < 0.4;
      lines.push({ item_id: it.id, unit: loose ? 'pc' : 'pack', qty: loose ? int(2, it.pcs - 1) : int(1, 3),
        rate: loose ? Math.round(it.sale / it.pcs * 100) / 100 : it.sale, disc_pct: credit && rnd() < 0.5 ? 5 : 0 });
    }
    doc({ type: 'SALE', date: day(d), party_id: party, godown_id: 1, salesman: credit ? pick(['Ali', 'Bilal']) : '',
      paid: credit && rnd() < 0.3 ? 500 : 0, lines });
  }
}

// Returns, vouchers, transfer, quotation, sale order, refused sales.
doc({ type: 'SRET', date: day(10), party_id: cash, godown_id: 1, note: 'Wrong item', lines: [{ item_id: items[0].id, qty: 1, rate: items[0].sale }] });
for (const [n, code, amt] of [[28, '5101', 10000], [27, '5102', 12000], [15, '5103', 2500], [5, '5103', 2000]]) doc({ type: 'CPV', date: day(n), entries: [{ account_id: acc(code), debit: amt }] });
for (const c of custs.slice(0, 4)) doc({ type: 'CRV', date: day(3), note: 'Payment received', entries: [{ account_id: c, credit: 1500 }] });
doc({ type: 'CPV', date: day(2), note: 'Supplier payment', entries: [{ account_id: sups[0], debit: 10000 }] });
doc({ type: 'QUO', date: day(1), party_id: custs[1], salesman: 'Ali', lines: items.slice(0, 5).map(it => ({ item_id: it.id, qty: 5, rate: it.sale })) });
doc({ type: 'SO', date: day(1), party_id: custs[2], salesman: 'Bilal', lines: items.slice(5, 8).map(it => ({ item_id: it.id, qty: 3, rate: it.sale })) });
doc({ type: 'REF', date: day(1), party_id: cash, note: 'Customer asked', lines: [{ item_id: items[20].id, qty: 2 }] });
doc({ type: 'SALE', date: day(0), party_id: cash, godown_id: 1, note: 'Rx #4411, Dr. Demo', lines: [{ item_id: items[26].id, qty: 1, rate: items[26].sale }] });

// One edited and one cancelled bill, so the audit trail has examples.
const e = doc({ type: 'SALE', date: day(0), party_id: cash, godown_id: 1, lines: [{ item_id: items[1].id, qty: 1, rate: items[1].sale }] });
if (e) saveDoc(admin, { id: e.id, party_id: cash, godown_id: 1, note: 'Qty corrected', lines: [{ item_id: items[1].id, qty: 2, rate: items[1].sale }] });
const c = doc({ type: 'SALE', date: day(0), party_id: cash, godown_id: 1, lines: [{ item_id: items[2].id, qty: 1, rate: items[2].sale }] });
if (c) cancelDoc(admin, c.id);

const n = db.prepare("select type, count(*) n from docs group by type order by type").all().map(r => `${r.type} ${r.n}`).join(', ');
console.log(`Demo data added: ${items.length} items, ${custs.length} customers, ${sups.length} suppliers. Documents: ${n}.`);
console.log(`Skipped ${skipped.length} random bills (mostly out of stock or over credit limit): this is expected.`);
console.log(`Demo users manager1 / cashier1: passwords are in ${path.join(dir, 'demo-users.txt')}.`);
