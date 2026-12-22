// End-to-end check on a throw-away in-memory database: node test.js
'use strict';
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DB_FILE = ':memory:';
process.env.BACKUP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rasad-test-'));
process.env.ADMIN_PASSWORD = 'test-only-' + Date.now();
const assert = require('node:assert/strict');
const { server } = require('./server');

server.listen(0, async () => {
  const base = `http://localhost:${server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (url, body) => {
      const r = await fetch(base + url, body === undefined ? { headers: { cookie } }
        : { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
      const j = await r.json();
      return Array.isArray(j) ? Object.assign(j, { status: r.status }) : { status: r.status, ...j };
    };
  };
  const ok = r => { assert.equal(r.status, 200, r.error); return r; };
  let step = 'start';
  try {
    const admin = client();
    step = 'login';
    assert.equal((await admin('/api/login', { username: 'admin', password: 'wrong' })).status, 401);
    ok(await admin('/api/login', { username: 'admin', password: process.env.ADMIN_PASSWORD }));
    assert.ok((await admin('/api/me')).rights.includes('users'));

    step = 'masters';
    const item = ok(await admin('/api/m/items', { code: 'P500', name: 'Paracetamol 500mg', sale_price: 120 })).id;
    const sup = ok(await admin('/api/m/accounts', { code: '2201', name: 'ABC Distributors', type: 'liability', party: 'supplier' })).id;
    const cus = ok(await admin('/api/m/accounts', { code: '1201', name: 'Hospital X', type: 'asset', party: 'customer', credit_limit: 500 })).id;
    const cus2 = ok(await admin('/api/m/accounts', { code: '1202', name: 'Clinic Y', type: 'asset', party: 'customer', area: 'Saddar' })).id;
    const cash = (await admin('/api/m/accounts?q=Cash')).find(a => a.code === '1001').id;
    assert.equal((await admin('/api/m/items', { code: 'P500', name: 'Duplicate code' })).status, 400);
    ok(await admin('/api/m/items', { code: 'EMPTY', name: 'Empty numbers', sale_price: '', pcs: '', sale_price2: '' })); // form with blank boxes
    assert.match((await admin('/api/m/items', { code: 'NEG', name: 'Bad', sale_price: '-5' })).error, /must be a number/);

    step = 'purchase + FEFO';
    ok(await admin('/api/docs', { type: 'PUR', party_id: sup, godown_id: 1, ref: 'INV-77', lines: [
      { item_id: item, qty: 10, rate: 100, batch: 'B1', expiry: '2099-01-10' },
      { item_id: item, qty: 5, rate: 130, batch: 'B2', expiry: '2099-06-01' }] }));
    assert.equal((await admin('/api/info?item_id=' + item)).cost_price, 110);
    ok(await admin('/api/docs', { type: 'SALE', party_id: cash, godown_id: 1, lines: [{ item_id: item, qty: 12, rate: 120 }] }));
    assert.deepEqual((await admin('/api/r/expiry?days=999999')).rows.map(r => [r.batch, r.packs]), [['B2', 3]]);

    step = 'refusals';
    assert.match((await admin('/api/docs', { type: 'SALE', party_id: cus, godown_id: 1, lines: [{ item_id: item, qty: 5, rate: 120 }] })).error, /Not enough stock/);
    assert.match((await admin('/api/docs', { type: 'SALE', party_id: cus, godown_id: 1, lines: [{ item_id: item, qty: 3, rate: 200 }] })).error, /Credit limit/);
    assert.equal((await admin('/api/info?item_id=' + item)).stock, 3);

    step = 'vouchers';
    const rent = (await admin('/api/m/accounts?q=Rent'))[0].id;
    ok(await admin('/api/docs', { type: 'CPV', entries: [{ account_id: rent, debit: 1000 }] }));
    assert.match((await admin('/api/docs', { type: 'JV', entries: [{ account_id: rent, debit: 5 }] })).error, /do not match/);

    step = 'pnl';
    // sales 1440 - purchases 1650 + closing stock 330 - rent 1000 = -880; gross profit 1440 - 12*110 = 120
    assert.equal((await admin('/api/r/pnl')).rows.at(-1).amount, -880);
    assert.equal((await admin('/api/r/profit')).rows.find(r => r.name === 'Paracetamol 500mg').profit, 120);

    step = 'users + groups';
    ok(await admin('/api/m/users', { username: 'cash1', password: 'test-only-cashier', role: 'cashier' }));
    const cashier = client();
    ok(await cashier('/api/login', { username: 'cash1', password: 'test-only-cashier' }));
    assert.equal((await cashier('/api/docs', { type: 'PUR', party_id: sup, godown_id: 1, lines: [{ item_id: item, qty: 1, rate: 1 }] })).status, 403);
    assert.equal((await cashier('/api/r/trial')).status, 403);
    assert.equal((await cashier('/api/info?item_id=' + item)).cost_price, undefined); // cost hidden from cashier

    step = 'loose + bonus';
    const pan = ok(await admin('/api/m/items', { code: 'PAN', name: 'Panadol strip', pcs: 10, sale_price: 30, lock_price: 1, max_disc: 10 })).id;
    const purPan = ok(await admin('/api/docs', { type: 'PUR', party_id: sup, godown_id: 1, lines: [{ item_id: pan, qty: 10, bonus: 2, rate: 200, batch: 'L1', expiry: '2099-03-01' }] }));
    let info = await admin('/api/info?item_id=' + pan);
    assert.equal(info.stock, 120);                    // 12 packs x 10 pieces
    assert.equal(info.cost_price, 166.6667);          // 2000 / 12 packs
    assert.match((await cashier('/api/docs', { type: 'SALE', party_id: cash, godown_id: 1, lines: [{ item_id: pan, unit: 'pc', qty: 5, rate: 2 }] })).error, /locked/);
    assert.match((await cashier('/api/docs', { type: 'SALE', party_id: cash, godown_id: 1, lines: [{ item_id: pan, unit: 'pc', qty: 5, rate: 3, disc_pct: 15 }] })).error, /Max discount/);
    ok(await cashier('/api/docs', { type: 'SALE', party_id: cash, godown_id: 1, lines: [{ item_id: pan, unit: 'pc', qty: 5, rate: 3 }] }));
    ok(await admin('/api/docs', { type: 'SALE', party_id: cash, godown_id: 1, lines: [{ item_id: pan, qty: 1, rate: 25 }] })); // admin may go below
    assert.equal((await admin('/api/info?item_id=' + pan)).stock, 105);
    const stockRow = (await admin('/api/r/stock')).rows.find(r => r.code === 'PAN');
    assert.deepEqual([stockRow.packs, stockRow.loose_pcs], [10, 5]);

    step = 'paid now + edit + cancel';
    const s1 = ok(await admin('/api/docs', { type: 'SALE', party_id: cus2, godown_id: 1, paid: 20, salesman: 'Ali', lines: [{ item_id: pan, qty: 2, rate: 30 }] }));
    assert.equal((await admin('/api/info?party_id=' + cus2)).balance, 40);
    const e1 = ok(await admin('/api/docs', { id: s1.id, party_id: cus2, godown_id: 1, paid: 20, lines: [{ item_id: pan, qty: 3, rate: 30 }] }));
    assert.equal(e1.no, s1.no);
    assert.equal((await admin('/api/info?party_id=' + cus2)).balance, 70);
    assert.equal((await admin('/api/info?item_id=' + pan)).stock, 75);
    assert.equal((await cashier('/api/docs/' + s1.id + '/cancel', {})).status, 403);
    ok(await admin('/api/docs/' + s1.id + '/cancel', {}));
    assert.equal((await admin('/api/info?item_id=' + pan)).stock, 105);
    assert.equal((await admin('/api/info?party_id=' + cus2)).balance, 0);
    assert.match((await admin('/api/docs', { id: s1.id, party_id: cus2, godown_id: 1, lines: [{ item_id: pan, qty: 1, rate: 30 }] })).error, /cancelled/);
    assert.match((await admin('/api/docs/' + purPan.id + '/cancel', {})).error, /already sold/);
    assert.equal((await admin('/api/info?item_id=' + pan)).stock, 105); // refused cancel changed nothing

    step = 'narcotics + transfer + quotation + refused';
    const narc = ok(await admin('/api/m/items', { code: 'NARC', name: 'Tramadol 50mg', narcotic: 1, sale_price: 80 })).id;
    ok(await admin('/api/docs', { type: 'PUR', party_id: sup, godown_id: 1, lines: [{ item_id: narc, qty: 5, rate: 50 }] }));
    ok(await admin('/api/docs', { type: 'SALE', party_id: cash, godown_id: 1, note: 'Patient: test', lines: [{ item_id: narc, qty: 1, rate: 80 }] }));
    assert.equal((await admin('/api/r/narcotics')).rows.length, 2);
    const g2 = ok(await admin('/api/m/godowns', { name: 'Back Store' })).id;
    ok(await admin('/api/docs', { type: 'TRF', godown_id: 1, to_godown_id: g2, lines: [{ item_id: item, qty: 2 }] }));
    const inG2 = (await admin('/api/r/expiry?days=999999')).rows.find(r => r.godown === 'Back Store');
    assert.deepEqual([inG2.batch, inG2.packs], ['B2', 2]);
    const q1 = ok(await admin('/api/docs', { type: 'QUO', party_id: cus2, lines: [{ item_id: pan, qty: 1, rate: 30 }] }));
    assert.equal((await admin('/api/info?item_id=' + pan)).stock, 105);
    assert.equal((await admin(`/api/docs/find?type=QUO&no=${q1.no}`)).lines.length, 1);
    ok(await cashier('/api/docs', { type: 'REF', note: 'customer asked', lines: [{ item_id: narc, qty: 3 }] }));
    assert.equal((await admin('/api/r/refused')).rows.length, 1);

    step = 'reports';
    const tb = (await admin('/api/r/trial')).rows.at(-1);
    assert.equal(tb.debit, tb.credit);
    const bs = (await admin('/api/r/balance')).rows;
    assert.equal(bs.find(r => r.name === 'TOTAL ASSETS').amount, bs.find(r => r.name === 'TOTAL LIABILITIES + EQUITY').amount);
    ok(await admin('/api/r/cashbook'));
    assert.ok((await admin('/api/r/autopo?days=30&proj_days=15')).rows.some(r => r.code === 'P500'));
    assert.equal((await admin('/api/r/stock_ledger?item_id=' + item)).rows.at(-1).balance, 3);
    for (const r of ['stock', 'reorder', 'zero', 'movement', 'sales', 'sales_people', 'prices', 'daybook', 'parties', 'activity', 'sessions']) ok(await admin('/api/r/' + r));
    assert.equal((await admin('/api/r/sales')).rows.reduce((s, r) => s + r.bills, 0), 4); // 4 saved sales; the cancelled one is not counted
    assert.equal((await admin('/api/history?item_id=' + pan)).length > 0, true);

    step = 'custom group + deactivate';
    ok(await admin('/api/m/groups', { name: 'store', rights: 'SALE,reports,bogus' }));
    assert.equal((await admin('/api/m/groups')).find(g => g.name === 'store').rights, 'SALE,reports');
    const u2 = ok(await admin('/api/m/users', { username: 'store1', password: 'test-only-store', role: 'store' })).id;
    const store = client();
    ok(await store('/api/login', { username: 'store1', password: 'test-only-store' }));
    ok(await store('/api/r/stock'));
    assert.equal((await store('/api/r/pnl')).status, 403);
    ok(await admin('/api/m/users', { id: u2, active: 0 }));
    assert.equal((await store('/api/me')).status, 401);
    assert.match((await admin('/api/m/users', { id: 1, active: 0 })).error, /active admin/);

    step = 'backup + audit';
    ok(await admin('/api/backup', {}));
    assert.equal(fs.readdirSync(process.env.BACKUP_DIR).length, 1);
    assert.equal((await admin('/api/dash')).backup_hours, 0);
    assert.ok((await admin('/api/r/activity')).rows.some(r => r.action === 'cancel'));
    step = 'opening stock';
    const pnlBefore = (await admin('/api/r/pnl')).rows.at(-1).amount;
    const ob = ok(await admin('/api/m/items', { code: 'OB1', name: 'Opening item', sale_price: 10 })).id;
    const adj = ok(await admin('/api/docs', { type: 'ADJ', opening: true, godown_id: 1, lines: [{ item_id: ob, qty: 50, rate: 4 }] }));
    assert.equal((await admin('/api/r/pnl')).rows.at(-1).amount, pnlBefore); // opening stock is not profit
    assert.equal((await admin('/api/docs/' + adj.id)).total, 200);
    assert.match((await admin('/api/docs', { type: 'ADJ', opening: true, godown_id: 1, lines: [{ item_id: ob, qty: -1, rate: 4 }] })).error, /minus/);
    const bs2 = (await admin('/api/r/balance')).rows;
    assert.equal(bs2.find(r => r.name === 'TOTAL ASSETS').amount, bs2.find(r => r.name === 'TOTAL LIABILITIES + EQUITY').amount);

    step = 'barcode';
    const { C128, code128 } = require('./public/code128.js');
    assert.equal(new Set(C128).size, 107);
    C128.forEach((p, i) => assert.equal([...p].reduce((s, d) => s + +d, 0), i === 106 ? 13 : 11));
    assert.equal(code128('A'), C128[104] + C128[33] + C128[34] + C128[106]);
    console.log('ALL CHECKS PASSED');
  } catch (e) {
    console.error(`FAILED at step "${step}":`, e);
    process.exitCode = 1;
  } finally {
    server.close();
    fs.rmSync(process.env.BACKUP_DIR, { recursive: true, force: true });
  }
});
