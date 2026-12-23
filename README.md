# Rasad ERP

Keyboard-first POS, inventory and accounts portal for pharmacies, distributors and retail shops.
**Live demo:** https://rasad-erp-classic.onrender.com (made-up data; password `demo1234` for admin / manager1 / cashier1; the first visit after a quiet spell can take about a minute).
Zero-dependency Node.js app with its own SQLite database. See also [rasad-erp](https://github.com/imidevops/rasad-erp): the latest version with a new design and more features.

The `data/` folder (database, passwords, backups) is not in this repository. The first run creates an empty database; `node seed-demo.js` fills it with invented demo data.

## Run
Needs Node.js 22.13 or newer. No `npm install`, no other dependencies.

```
node server.js          # http://localhost:8080
node seed-demo.js       # optional: one month of made-up pharmacy data (only on an empty database)
node test.js            # API check on an in-memory database (40+ checks)
node ui-test.js         # browser check of every screen in a private headless Chrome / Edge
```
First run: the `admin` password is written to `data/first-admin-password.txt`. Log in, change it under
Setup → Users, then delete that file. `seed-demo.js` adds users `manager1` and `cashier1`; their passwords are in `data/demo-users.txt`.

| Setting (env) | Default | Meaning |
|---|---|---|
| `PORT` | 8080 | HTTP port |
| `DB_FILE` | `data/rasad.db` | SQLite database file |
| `BACKUP_DIR` | `data/backups` | Where "Take backup now" writes (newest 30 kept) |
| `SHOP_NAME` | My Medical Store | Name on screens and printed bills |
| `ADMIN_PASSWORD` | random | First admin password (only used when there are no users) |

- **LAN:** run it on one shop PC, open `http://<that-pc-ip>:8080` on the counters.
- **Internet:** put it behind HTTPS (nginx / Caddy) first. The session cookie is not marked `Secure` here.
- **Backup:** Dashboard → "Take backup now" (warns when the last backup is older than one day). Copy `data/backups/` to another disk.
- **Upgrades:** there are no schema migrations yet. Before changing columns on a live database, add an ALTER TABLE step in `server.js`.

## Online demo (Render.com, free)
`render.yaml` sets up a free public demo: on render.com choose **New > Blueprint**, pick this repo, then **Apply**.
- Start command `npm run demo`: fills an empty database with made-up data, then starts the server.
- `DEMO=1`: users `admin`, `manager1`, `cashier1` all get the public password `demo1234`, shown on the login page;
  users and groups cannot be changed. **Never set `DEMO=1` on a real shop.**
- The free plan sleeps after 15 minutes without visitors (the next visit waits about a minute) and has no lasting
  disk: every restart starts again from fresh demo data.

## Features
| Area | What it does |
|---|---|
| Items | Code, barcode, generic / salt, manufacturer, category, class, rack, pack + pieces per pack, 2 sale prices, average cost, tax %, reorder / optimum level, max discount, price lock, narcotic flag |
| Parties | Customers / suppliers as accounts: contact, area, CNIC, NTN, credit limit, credit days, default price level |
| Sales | Cash / credit sale, sale return, quotation, sale order, refused-sale log. Barcode / code / name / generic search, pack or loose pieces, bonus, price level, salesman, "received now", cash given / change, margin preview, credit limit and price-lock checks |
| Purchase | Purchase order, purchase (GRN) with batch + expiry + bonus, supplier invoice no, "paid now", purchase return. Moving average cost |
| Conversions | Copy from QUO / SO into a sale, PO into a purchase, sale into a return, purchase into a purchase return; auto purchase order from sales |
| Stock | Godowns, transfer (batches kept), adjustment, opening stock (posted to capital), physical count (enter counted qty, difference posted), stock kept in pieces, nearest-expiry-first, expired stock blocked on sale, barcode labels (Code 128) |
| Documents | View / print (A4 or 80 mm receipt), edit and cancel with audit (refused when the stock is already used) |
| Accounts | Automatic posting of every bill, cash payment / cash receipt / journal vouchers with current balances |
| Reports | Stock in hand (packs + loose), stock ledger, near expiry, reorder, zero stock, fast / slow / dead, auto PO, narcotics register, refused sales, daily sales, user / salesman sales, item profit, purchase price history, day book, cash book, account ledger, party balances, trial balance, P&L, balance sheet, activity log, logged-in users. CSV (Excel) export and print on all |
| Users | Groups with tick-box rights (22 rights), admin / manager / cashier built in, hashed passwords, lockout after 5 wrong tries, deactivating a user ends their session, activity log |
| Keyboard | F1 dashboard, F2 sale, F3 purchase, F4 items, F5 stock, F6 ledger, F7 sales return, F8 cash payment, F9 / Ctrl+S save, F10 documents, Ctrl+H item history, Esc back |

## Accounting rules
| Document | Stock | Ledger |
|---|---|---|
| SALE | out | Dr party (or Cash) total · Cr Sales · Cr Sales Tax; "received now": Dr Cash · Cr party |
| SRET | in | Dr Sales Return · Dr Sales Tax · Cr party |
| PUR | in | Dr Purchases · Dr Sales Tax · Cr party; "paid now": Dr party · Cr Cash |
| PRET | out | Dr party · Cr Purchase Return · Cr Sales Tax |
| ADJ (opening stock) | in | Dr Opening Stock Entered · Cr Opening Balance Equity |
| ADJ / count / TRF | in / out / move | none (differences show in P&L through closing stock) |
| PO / QUO / SO / REF | none | none |
| CPV / CRV / JV | none | as typed; CPV / CRV add the Cash side |

Periodic inventory: P&L = income − expenses − opening stock + closing stock (at moving average cost).

## Not built (needs a decision or outside access)
FBR / PRA invoice integration (needs FBR credentials and their API), SMS, payroll + biometric attendance, hospital / lab
modules, distribution routes / order-booker app, multi-branch sync, Urdu screens, Excel import of items.
Editing / cancelling a purchase does not roll back the item's average cost.

## Files
`server.js` (API + database), `public/` (screens, `code128.js` barcodes), `seed-demo.js`, `test.js`, `ui-test.js`.
