# Bakery Management System — Complete Architecture & Pipeline Reference

> Verified against source code (backend + frontend). Line counts and function names
> are accurate as of this writing. All business dates are **IST (Asia/Kolkata)** —
> `utils/businessDates.js` is the single source of truth; `toISOString()` is never
> used for business dates.

## 1. System Overview

Monginis franchise management system — bakery operations platform:

- **Multi-tenant**: every operational table has `store_id`; store users are locked
  to their store, `super_admin`/`admin` can act across stores.
- **Document automation**: PDF invoices / credit notes (CRDR) / ROS receipts arrive
  by email per store mailbox and are parsed + reconciled automatically.
- **FEFO inventory**: batch-level stock with expiry dates; sales consume
  earliest-expiring batches first.
- **Sales truth = invoices − credit notes**: the `sales`/`sale_items` tables hold
  POS/manual sales; most "sales" views are *computed* from `invoices` +
  `invoice_items` minus `credit_notes` deductions.
- **Tomorrow AI**: separate ML pipeline (`tomorrow_ai_*` tables) for daily-sales
  forecasting per ML group, driven by events (festivals/holidays).

## 2. Repository Layout

```
backend/
  server.js                  Express app, auth middleware, route mounting, cluster mode, migrations+jobs boot
  emailProcessor.js          Legacy single-mailbox IMAP processor (receipt5@mongini.in) — superseded by storeEmailSync
  config/database.js         mysql2 pool (default limit 40, keepalive, IST DATETIME typeCast for sale_date)
  controllers/               24 controllers (business logic)
  routes/                    25 route files (thin — delegate to controllers)
  models/                    11 model classes (raw SQL via db pool)
  utils/                     29 helpers (parsers live here, run in worker threads)
  jobs/                      9 scheduled/background jobs (node-cron)
  migrations/                13 versioned migrations + runner.js (schema_migrations table)
  scripts/                   ~150 one-off ops/migration/bulk-upload scripts + JSON logs
  utils/parsePool.js + parseWorker.js   worker_threads pool for PDF parsing
frontend/
  app/                       Next.js App Router (page.tsx, layout, birthday, private-policy)
  components/                ~45 page components + shadcn/ui kit
  hooks/                     use-auth, use-date-context, use-persisted-state, use-refresh, use-toast
  lib/                       apiClient.ts, businessDates.ts, schemas.ts, utils.ts, brand.ts
  contexts/SaleContext.tsx
```

## 3. Backend Bootstrap (`server.js`)

Order of operations:

1. `dotenv` loads `backend/.env`; Express app created.
2. Middleware: CORS (allowlist: localhost:3000-3002, `mongenie.vercel.app`,
   `FRONTEND_URL`), helmet, compression, JSON/urlencoded, morgan (path-only logs).
3. **IST session reset**: JWT `iat` is compared to current IST calendar day —
   tokens issued on a previous IST day are rejected (`sessionExpired: true`)
   even though JWT `exp` is 365d.
4. **authMiddleware(roles)**: verifies JWT (`utils/jwtSecret.getJwtSecret()` —
   throws in prod if `JWT_SECRET` unset), maps legacy roles
   (`staff→store_manager`, `admin→super_admin`), back-fills `store_id` from DB
   if missing from token, checks `stores.status='active'` via cached
   `utils/storeStatus.isStoreActive` (fails open on DB error; super_admin exempt),
   enforces role list.
5. Rate limiters: `/api/auth/login` 10/15min/IP; `/api/birthdays/register` 30/15min.
6. Routes mounted (all under `/api`, all behind `authMiddleware` except
   `/api/auth`, `/api/birthdays` public register, `/api/store-setup`).
7. `GET /health`: `SELECT 1` + DB pool stats + parsePool stats; 503 if DB down.
8. **Cluster mode**: `cluster` module, `CLUSTER_WORKERS` env (default
   min(cpus,4); forced 1 on Render). Primary runs migrations + background jobs
   once, forks workers; workers serve HTTP only. `CLUSTER=0` disables.
   Graceful shutdown drains connections then closes the DB pool.

### Route → controller map (auth roles in brackets)

| Mount | Roles | Controller(s) |
|---|---|---|
| `/api/auth` | public | routes/auth.js (login, validate, developer CRUD) |
| `/api/stores` | any auth | storeController (CRUD, credits, user assignment) |
| `/api/invoices` | store_manager, staff, super_admin | invoiceController |
| `/api/credit-notes` | same | creditNoteController |
| `/api/stock` | same | stockController + inline routes in routes/stock.js |
| `/api/sales` | same | salesController |
| `/api/add-sales` | same | routes/add-sales.js (available-stock + record) |
| `/api/returns` | same | returnsController |
| `/api/decorations` | same | decorationsController |
| `/api/expenses` | same | expensesController |
| `/api/reports` | **super_admin only** | reportsController |
| `/api/ros-receipts` | store roles | rosReceiptController |
| `/api/insights` | store roles | insightsController |
| `/api/taxation` | store roles | taxationController |
| `/api/extra-products` | store roles | extraProductsController |
| `/api/tomorrow-ai/*` | all roles | tomorrowAI{,Product,Event,Features,Model} controllers |
| `/api/products` | store roles | productsController (+ productCategories) |
| `/api/analytics` | super_admin, store_manager | analyticsController |
| `/api/birthdays` | public register + auth rest | birthdayController |
| `/api/store-setup` | **public-ish (setup flow)** | storeSetupController |
| `/api/presence` | any auth | routes/presence.js → utils/presence.js |
| `/api/documents` | any auth | routes/documents.js |

### Background jobs (started once in cluster primary)

| Job | Schedule (IST) | Purpose |
|---|---|---|
| `storeSetupWorker.resumeActiveSetups` | on boot (setImmediate) | resume interrupted store imports |
| `rollForwardFixedEvents` | Oct 31 00:05 | create next-year dates for fixed events; delete beyond next year |
| `birthdayReminderJob` | daily 09:00 | WhatsApp reminders via `processBirthdayReminders()` |
| `tomorrowAISyncJob` | 23:55 (today) + 00:30 (yesterday) | sync daily sales for all active stores |
| `storeSyncJob` | hourly :10 | `syncAllStores()` + upload digest email |
| `uploadDigestJob` | daily 23:55 | per-store daily upload summary email |
| `cloudinaryCleanupJob` | daily 23:59 | delete Cloudinary raw PDFs older than `CLOUDINARY_RETENTION_DAYS` (default 7) |

`dailySyncJob.js` exists but is **not scheduled** in server.js (legacy/superseded
by tomorrowAISyncJob).

## 4. Authentication (`routes/auth.js`)

- `POST /api/auth/login`: username+password → bcrypt check → issues JWT
  (`{id, username, role}`, **no store_id in payload** — middleware back-fills it)
  with `expiresIn: '365d'`. Also supports **trusted-device login**: PIN
  (`APP_PIN`, default `123456`) + `deviceToken` issued on first password login
  (stored hashed in `device_tokens`, 365-day expiry).
- Store active check at login; inactive → 403.
- `GET /api/auth/validate`: JWT verify + IST-day check.
- Developer management (`/developers` GET/POST/PUT/DELETE): requires existing
  super_admin/admin; prevents deleting own account or last developer.
- Frontend stores token + user in localStorage; a global `fetch` wrapper in
  `hooks/use-auth.ts` clears session on any 401 carrying the token.

## 5. Document Ingestion Pipelines

### 5.1 Store email sync (the main ingestion path)

Two cooperating pieces:

**`jobs/storeSetupWorker.js`** — one-time/historical import per `store_setups` row:
- `runCounting`: connects via `utils/imapClient` to the store's Gmail (app
  password), searches `[Gmail]/All Mail` (not just INBOX) per year×docType
  (`invoice`/`crdr`/`ros`) from watched senders; classifies by subject
  (`SUBJECT_MATCH`/`classifySubject`); stores UID lists + counts in
  `store_setup_tasks`.
- `processTask`: fetches each message, extracts PDF attachments, calls
  `uploadPdf()` → POSTs to the local API (`http://127.0.0.1:PORT`) with a fresh
  6h JWT minted for the store's `store_manager` user. Form fields include
  `store_id`, `imap_uid`, `imap_message_id`, `imap_filename`, `source=email`.
  Upload routes: invoice→`/api/invoices/upload` (field `file`),
  crdr→`/api/credit-notes/upload` (`file`), ros→`/api/ros-receipts/upload`
  (`rosReceipt`). Dedupe responses ("No new …", "already exists") treated as
  success; deadlocks/lock-waits retried with backoff (≤5); network/5xx/429
  retried (≤2).
- Per-item audit in `store_setup_item_log`; progress in
  `store_setup_tasks` (`processed_count`, `retry_ids`, `retry_pos`…).

**`jobs/storeEmailSync.js`** — ongoing incremental sync (`syncAllStores`):
- For every `store_setups` row with `gmail_app_password`, status not in
  (draft, pending_oauth), `run_kind='import'`: IMAP search FROM watched senders
  SINCE `last_sync_at` (2-day first-run lookback), dedupe on RFC Message-ID in
  `store_email_sync.seen_ids` (cap 1500). Max 400 messages/run/store.
- `processImapMessage`: classify subject → per attachment, **store-code routing**:
  `extractPdfStoreCodes` (pdfjs, first 5 pages) pulls `R\d{3,6}` codes,
  preferring codes on lines containing "ENTERPRISE" (receiver). Exactly one
  known code → reroute upload to that store (fresh JWT via `ctx.tokenFor`,
  which mints tokens for the target store's store_manager). Otherwise own store.
- Results logged to `store_upload_log` (per-file status:
  uploaded/duplicate/failed/skipped + doc_type + filename + message_id) and
  rolled up daily into `store_email_sync_daily`.
- Stale-run guard: `status='syncing'` older than 10 min is treated as dead.
- `syncStore(setup, opts)` supports `sinceDays` (lookback) and `nonInboxOnly`
  (backfill: only mail NOT in INBOX, diffed by Message-ID) and `ignoreSeen`
  (re-pass skipped/failed).

**`jobs/storeSyncJob.js`** — hourly wrapper: runs `syncAllStores()`, logs
per-store results, then `sendUploadEmail()` — collects `store_upload_log` rows
since run start, joins invoices/credit_notes/ros_receipts via
`imap_filename`/`imap_message_id` to recover doc numbers + dates, groups by
target store, emails an HTML/text digest. Sends **only if ≥1 upload**.
(GitHub Action `store-email-sync.yml` pings `/sync-now` as a wake-up backstop;
the upload email also fires from those endpoints because Render free tier
sleeps between requests.)

**`emailProcessor.js`** — legacy single-mailbox processor for
`receipt5@mongini.in`; same classify→upload pattern, dedupes via local
`processed_emails.json`. Largely superseded by storeEmailSync.

### 5.2 Invoice pipeline (`controllers/invoiceController.js`)

Endpoints (`routes/invoices.js`, all behind `uploadLimiter` +
`requestTimeout(280s)` where noted):

- `POST /upload` — parse PDF → `insertInvoiceRecord` per invoice found.
- `POST /upload-multiple` — same but loops all invoices in the PDF.
- `POST /parse` — parse only, returns preview (no DB writes).
- `POST /check` — parse + preview without saving.
- `POST /verify` — stub (returns success).
- `GET /` — invoices by `?month&year` (supports `YYYY-all`/bare year).
- `GET /packing-material-total` — sum of packing-material line totals.
- `GET /from-ros-receipts` — SR bills in ROS receipts with no invoice row.
- `GET /:id`, `GET /:id/items`, `PATCH /:id/status` (pending|cleared).

**`insertInvoiceRecord(parsedData, storeId, fileName, existingInvoiceId, sourceMeta)`** — the core writer, wrapped in a transaction with up to 4 retries on deadlock/lock-wait/dup-entry:

1. Insert `invoices` row (or reuse an item-less **ROS stub** — see §5.4) and
   UPDATE its header fields; stamps `source`, `imap_uid`, `imap_message_id`,
   `imap_filename` via `COALESCE` (first writer wins).
2. **Historical detection**: `invoiceDate < today-30d` OR year < 2024 →
   `isHistorical` (no price/stock mutation).
3. Items sorted by `item_code` (lock-ordering to avoid TiDB deadlocks). Per item:
   - Find product by `item_code`; if missing → `Product.inferCategoryAndShelfLifeAsync`
     + INSERT with `mongenie_id` from `utils/productUid.nextMongenieId` (P0001…)
     + mirror into `tomorrow_ai_product_master` as pending (`ml_group_id='0'`)
     via `utils/tomorrowAIProductSync.ensureProductInMaster` (item_type classified:
     PACKING_MATERIAL / SPECIAL_ORDER / DISPLAY).
   - **GST history** (`product_gst_history`): when item `gstRate` differs from the
     rate in effect before this invoice's date → INSERT history row effective
     `invoiceDate`; `products.gst_rate` only updated if this is the newest-dated
     rate.
   - **Non-historical only**: UPDATE product name/invoice_price/sale_price/grm_value
     (MRP = `roundUpToNearest5(ceil(rate*1.33))`; GRM = `rate*0.15`), fill
     category/shelf_life via COALESCE; on price change INSERT
     `product_price_changes`.
   - Collect `invoice_items` rows (incl. `taxable_value`, `gst_rate`,
     `gst_amount`, `discount`) and `stock_batches` rows.
4. `InvoiceItem.bulkCreate` + `StockBatch.bulkCreate` (chunked 500).
   Batch expiry = `invoiceDate + shelf_life_days` (IST), `2099-12-31` when
   shelf life is 0/NULL. Batch stores `invoice_price`=item.rate and
   `sale_price`=computed MRP — price snapshots preserved per batch.
5. Commit → `salesCache.invalidateDate(storeId, invoiceDate)` →
   `checkAndUpdateInvoiceStatus`: `JSON_SEARCH` ros_receipts.bills for the
   invoice number; if found → status='cleared' + `ros_receipt_cleared_items` row.
   Skipped when `BULK_QUIET=1` (bulk scripts; reconcile covers it).

Commit-time `ER_DUP_ENTRY` handling: `uq_invoices_store_number` → if existing
invoice has items = true duplicate (skip); if item-less stub → retry once as
"heal". Other dup keys (e.g. `products.item_code` race) → retry; the per-item
`SELECT … FOR UPDATE` then sees the winner's row.

### 5.3 Credit note (CRDR) pipeline (`controllers/creditNoteController.js`)

Endpoints (`routes/creditNotes.js`):

- `POST /upload` — Cloudinary upload (memory storage tee keeps `req.file.buffer`;
  Cloudinary failure is non-fatal) → `parsePdf({kind:'creditNote'})` on worker →
  `CreditNoteParser.validateParsedData` → per parsed credit-note entry:
  - Delete ROS stubs for same number (`reason='ROS RECEIPT'`) + their
    `ros_receipt_cleared_items` links.
  - Dedup: same number+date+return_date+same cloudinary_url → skip (split
    entries OK); different file → reject that entry only.
  - INSERT `credit_notes` (number, `date`, `return_date`, receiver, reason —
    'DEBIT NOTE' if debit else parsed reason default 'EXPIRED GOODS',
    gross/net values, `items` JSON, cloudinary refs, source/imap fields).
  - `checkAndUpdateCreditNoteStatus`: JSON_SEARCH ros bills → status='cleared'
    + cleared_items (ON DUP KEY UPDATE).
- After all entries: `salesCache.invalidateStore(storeId)` (CNs can retro-deduct
  any past date), then **auto-reconcile with returns**: for each stored CN with
  a returnDate, load pending `returns` for that store+date, match items by
  item_code + RTD (GRM=15.00, GVN=0.00) + quantity → `credit_status`='received'
  or 'alert'.
- `POST /parse`, `POST /parse-path` (parse stored file → `returnsController.processCreditNote`),
  `POST /store`, `GET /` (month or year; `?by=cn_date` groups by CN date vs
  return_date), `GET /missing-dates`, `GET /history`, `GET /:id`,
  `PATCH /:id/status`, `GET /from-ros-receipts`, `GET /in-ros`,
  `GET /not-in-ros`, `GET /total-return-charges` (Σ item.total×rtd%),
  `GET /returns-year-comparison` (MTD/YTD qty+loss, last 4 years, same-period end=today IST).

### 5.4 ROS receipt pipeline (`controllers/rosReceiptController.js`)

Endpoints (`routes/rosReceipts.js`): `POST /upload`, `POST /preview`,
`GET /`, `GET /:id`.

`uploadRosReceipt`:
1. Parse PDF (`kind:'rosReceipt'`) → receipt_number/date/received_from/
   total_amount/payment_method + `bills[]` ({doc_type: 'SR'|'CN', bill_number,
   bill_date, amount}).
2. Dedup on receipt_number+store → INSERT `ros_receipts` (bills as JSON,
   cloudinary + source/imap fields).
3. `processBillsAndUpdateStatuses(rosReceiptId, bills)` per bill:
   - Sanitize: bill_number ≤50 chars with ≥3 digits; amount must be finite,
     >0, <10M (else match by number only).
   - **SR** → invoices: try (a) number+amount(±0.01), (b) number only,
     (c) `LIKE %/serial` on trailing ≥4-digit serial. On hit → status='cleared'
     + cleared_items.
   - **CN** → credit_notes: number match, then serial-suffix LIKE.
   - No match → `fuzzyClearOrCreateBillDoc` (single transaction, FOR UPDATE):
     wrapped serials lose 1–3 digits in PDF extraction, so it looks for a doc
     whose number shares the same series head + serial differing by ≤3 digits
     (either direction), same date, amount within ₹1 (for CNs, amount =
     receivable = gross − Σ(total×rtd%)). Match → clear it; else auto-create a
     header-only invoice/CN stub (`status='cleared'`, reason 'ROS RECEIPT' for
     CNs) so the document counts in sales/returns even before its PDF arrives.
4. `reconcileClearedStatuses(storeId)` — indexes ALL bills across the store's
   ROS receipts (exact + `PREFIX:SERIAL` keys), then clears every still-pending
   invoice/CN whose number (or serial key) appears. Self-heals history.
5. `salesCache.invalidateStore(storeId)`.

The **bidirectional** design: invoices/CNs also check ROS receipts on insert
(`checkAndUpdate{Invoice,CreditNote}Status`), so upload order doesn't matter.

## 6. Sales & POS

### 6.1 `POST /api/sales` → `recordSale` (salesController.js)

- Body: `saleDate, items[], paymentType, totalAmount, productMRPTotal,
  decorationMRPTotal, productCostTotal, decorationCostTotal, totalCost,
  isHistorical`. `storeId` via `resolveStoreId(req, body.store_id)`.
- **Historical detection**: `isHistorical || saleDate < istToday()` → `hist`.
- Per item: `getDecorationForSale(productId, storeId)` first — decorations are
  separate (`decorations` table, `stock_quantity`), no batches; insufficient
  stock → 400. Regular products:
  - `batchId` given → validate that batch (qty + unexpired for non-hist;
    existence only for hist).
  - No `batchId` + non-hist → **FEFO**: `stock_batches WHERE product_id AND
    store_id AND quantity>0 AND expiry_date>saleDate ORDER BY expiry_date,
    invoice_date, id` — allocate across batches until qty covered; shortfall → 400.
  - No `batchId` + hist → pick earliest-expiring batch regardless of date.
- **Price/GST freeze**: per product, `unit_price` = latest `stock_batches.
  sale_price` with `invoice_date <= saleDate` (fallback `products.sale_price`);
  `gst_rate` = latest `product_gst_history.effective_date <= saleDate` (fallback
  `products.gst_rate`). Historical sales get the effective-MRP override.
- Transaction: INSERT `sales` (sale_date as IST datetime) → INSERT
  `sale_items` (item_type 'product'|'decoration', batch_id, qty, prices,
  gst_rate) → non-hist only: `UPDATE stock_batches SET quantity -= qty` and
  `UPDATE decorations SET stock_quantity -= qty`.
- Hist only: **returns adjustment** — for each allocated item, find same-day
  GRM/GVN `returns` rows and delete/reduce them by the sold qty (recording a
  past sale "consumes" the recorded returns).
- Note: stock deduction here is *additional* to FEFO validation; batch
  availability is also derived in queries as `sb.quantity − Σ sale_items −
  Σ returns` (see returnsController stockCheck).

### 6.2 `POST /api/add-sales/record` (routes/add-sales.js)

Manual/backdated sales entry: `GET /available-stock?date=` returns batches with
`sold_quantity` (from sale_items that date) and `grm_quantity` (returns that
date) netted out, flagging `is_grm_restored`. `POST /record` inserts sale +
items similarly (decoration stock checked against same-day sales).

### 6.3 Computed sales views (the "sales truth")

`computeSalesForDateUncached(date, storeId)` (salesController) — shared by
`GET /sales/:date` and `GET /sales/summary/:date`, memoized 30s via
`utils/salesCache` (`storeId:date` keys; writers invalidate):

- Invoices where `DATE(invoice_date)=date`; credit notes where
  `return_date >= date OR date = date`.
- Products map by name AND item_code → {category, mrp=sale_price, shelf_life}.
- **CN attribution**: each CN item gets `originalDate = item.returnDate (or CN
  return_date) − products.shelf_life_days` (item.sl is a line number, NOT shelf
  life). Only entries with `originalDate == date` deduct from that date.
- Per invoice item: skip if product missing or category='packing_material';
  `soldQty = qty − creditedQty`; unit price = `computeMrp(item.rate)` =
  `ceil(rate*1.33)` rounded up to nearest 5 — **MRP is always derived from the
  invoice line rate at sale time**, never the current product price.
- Unmatched CN items (credited but no invoice on original date) →
  `extraItems` valued at credited rate (fallback formula) and subtracted from
  gross → `netSales`.

Other endpoints: `/sales/analytics/:date` (vs same date last year — note this
one reads the `sales` table, not invoices), `/sales/monthly/:month` (+`-all`
year), `/sales/analytics/monthly/:month/:year` (current vs previous-year same
month vs last month + last-month MTD, growth %, top-10 items),
`/sales/ytd-mtd/:year`, `/sales/year-comparison/:year` (current + 3 prior years,
same-period end = today IST, Feb-29→Feb-28 clamp), `/sales/range/:s/:e`,
`/sales/summary-accurate/:month`, `/sales/summary-accurate-range/:s/:e`.
All net-sales math = `Σ computeMrp(rate)*qty − Σ credit_notes.gross_value`
excluding packing_material items.

### 6.4 Returns (`controllers/returnsController.js`)

- GRM (expired goods, RTD 15%): `GET /grm` lists batches expiring **today**
  (qty>0) + already-processed returns; `POST /grm` validates available =
  `sb.quantity − Σsale_items − Σreturns` for batch+store+product, INSERTs
  `returns` (type 'GRM', rtd 15.00, loss=qty×invoice_price×0.15,
  credit_status default 'pending').
- GVN (damaged on receipt, RTD 0%): `GET /gvn` lists today's received stock;
  `POST /gvn` same validation, loss=0.
- `GET /summary/:date`, `GET /details/:date`, `GET /by-expiry/:date`
  (GRM filtered by batch expiry_date = date), `GET /for-credit-note?date=`,
  `POST /credit-status` (bulk pending|received), `POST /process-credit-note`
  (manual match: item_code + RTD + date — GRM matches on expiry_date, GVN on
  return_date; perfect/quantity-mismatch tracking), `GET /pending?month=`,
  `GET /by-date?date=` (for historical sale editing).

## 7. Inventory / Stock

- `stock_batches(product_id, quantity, expiry_date, invoice_date,
  invoice_reference, invoice_price, sale_price, store_id)` — the FEFO unit.
- `StockBatch.getAvailableStock({date, productId, storeId, expired})`:
  effective expiry = `invoice_date + products.shelf_life_days` when shelf life
  is set (dynamic — overrides stored expiry_date), else stored expiry_date;
  filters `> referenceDate` (or `<=` when expired=true); returns batch + product
  fields with price fallbacks `COALESCE(sb.invoice_price, p.invoice_price)`.
- `getAggregatedAvailableStockByProduct`: per-product Σqty + MIN(next_expiry).
- Routes (`routes/stock.js`): `GET /` (batch detail or `?group=product`
  aggregate), `GET /aggregated`, `GET /items` (invoice_items history),
  `PUT /update`, `POST /add-batch`, `DELETE /batch/:id`, `POST /add-cake`
  (creates product via category/shelf-life inference + batch, expiry
  `date+shelf_life` or 2099-12-31).
- `stockController`: `updateStockQuantity`, `getLowStockAlerts`,
  `addStockBatch`, `deleteStockBatch`.
- `stock_adjustments` table exists (manual adjustments; purgeStore deletes via
  batch join).

## 8. Products, Decorations, Extra Products, Expenses

- `products`: item_code (unique per store via `uq_products_item_code`),
  mongenie_id (P####), name, hsn_code, invoice_price, sale_price, grm_value,
  gst_rate, category, shelf_life_days, is_active, image_url, store_id.
  `Product.inferCategoryAndShelfLifeAsync(itemCode)` infers category/shelf life
  from code patterns (`utils/productCategories`).
  - productsController: CRUD, `getMasterProducts` (products + unmapped
    invoice_items), `syncUnmappedProduct(s)` (map invoice items → products).
- `decorations`: separate sellable items (SKU/name, stock_quantity, prices) —
  used in POS as `item_type='decoration'` with no batches.
- `extra_products` + stock/sales endpoints (extraProductsController): a parallel
  simple product+stock+sale module (payment types cash/online/zomato/swiggy;
  customer types walk-in/delivery).
- `expenses`: monthly expense records by category (Expense model; summary
  endpoint).
- `productCategories`: static category list + admin add/rename.

## 9. Payments / Taxation / Reports / Analytics / Insights

- **Payments page** is backed by invoices endpoints (`GET /api/invoices?month`,
  `/:id`, `/:id/items`, `PATCH /:id/status`, `/packing-material-total`,
  `/from-ros-receipts`).
- **Taxation** (`taxationController`): period-based GST summary — buckets by
  GST rate for purchases (invoice_items), sales (sold items via
  `computePeriodSoldItems` with per-rate resolution honoring
  `product_gst_history` effective dates), and credit-note buckets; exports.
  `ensureTaxSchema` adds taxable_value/gst_rate/gst_amount/discount columns,
  `invoices.tax_summary`, `products.gst_rate`, `sale_items.gst_rate`,
  `product_gst_history` table.
- **Reports** (super_admin only): sales/product-sales/stock/expired-stock/
  returns reports over date ranges.
- **Analytics** (`/api/analytics`, super_admin+store_manager):
  `getOverallAnalytics` — cross-store rollup for admins.
- **Insights** (`insightsController.getMonthlyInsights`): per-month dashboard —
  invoice/CRDR-derived sales, packing costs, CN losses, MRP math.

## 10. Tomorrow AI pipeline

Separate forecasting stack — does NOT modify invoice/CRDR tables.

- `tomorrow_ai_product_master`: product_id, name, category, price, item_type
  (DISPLAY/PACKING_MATERIAL/SPECIAL_ORDER), `ml_group_id` ('0'=pending),
  mapping_status, active, store_id. Synced from products table via
  `ensureProductInMaster`; ML Groups UI serializes groups (001, 002…).
- `tomorrow_ai_daily_sales`: per (store_id, sale_date, ml_group_id) actuals —
  gross, CN deductions (same originalDate = return_date − shelf_life logic),
  net sales.
- `tomorrowAIController`:
  - `syncStoreSalesForDate(storeId, date)` — core per-store/day sync (used by
    job + manual).
  - `syncSalesToTomorrowAI`, `bulkHistoricalSyncForStore`,
    `fullHistoricalSync`, `runAllStoresSync`/`syncAllStoresHistorical` (with
    `allStoresSyncState` progress), `syncSingleDate`, `getDailySalesData`,
    `getSyncProgress`.
- `tomorrowAIProductController`: product master CRUD-ish — ML group
  assignment, item_type, aliases (`tomorrow_ai_product_aliases`), single-group
  creation, group delete/summary, validation report, approve/not-for-use,
  add-unmapped-item.
- `tomorrowAIEventController`: `tomorrow_ai_events` (global events —
  festivals/holidays with event_date, year, is_fixed_date, status) — next
  event, upcoming with days-away, event forecast (historical same-date sales),
  event pattern, CRUD + updateEventDates.
- `tomorrowAIFeaturesController`: feature generation — recent sales, rolling
  averages, historical same-date features, event features, week number,
  date-range helpers → `generateFeatures(ForDate)`, `getFeatureData`.
- `tomorrowAIModelController`: `trainModel`/`trainProductModel` (per ML group,
  date range), `generatePrediction`/`predictForProduct`, `getPredictions`.
- `rollForwardFixedEvents` job keeps fixed-date events rolling yearly.

## 11. Birthday / Anniversary + WhatsApp

- `birthday_customers` (public registration via `/api/birthdays/register`,
  rate-limited; manual add by store), WhatsApp template messaging via Meta
  Cloud API (`utils/whatsapp` — needs WHATSAPP_ACCESS_TOKEN +
  WHATSAPP_PHONE_NUMBER_ID; template with 3 params: name, occasion+date,
  store name).
- Per-store credits: `store_wa_credits` — 100 free/month (IST month rollover,
  lazy), admin top-ups, `consumeCredit` per send; `whatsapp_message_log` audit.
- `birthdayReminderJob` daily 09:00 IST → `processBirthdayReminders()`:
  day-before + day-of reminders, `reminder_sent_at` dedupe; also
  send-now/preview/history/bulk endpoints in birthdayController.
- Store-specific public form URL via `getFormUrl` (per-store token
  `newBirthdayToken`).

## 12. Store Setup & Multi-tenancy admin

- `stores` (store_code like R3309, name, status active/inactive, area/regional
  manager links, birthday token), `users` (role ENUM store_manager/
  area_manager/regional_manager/super_admin + legacy staff/admin mapped).
- `store_setups`: per-store onboarding — Gmail address + app password,
  `sender_email` + `extra_senders` JSON, `years` JSON, status
  (draft/pending_oauth/…), `run_kind` ('import' vs 'noninbox' backfill).
- `storeController`: store CRUD, WA credits get/add, store users list,
  assignUserToStore; delete → `purgeStoreData` (deletes every store_id row +
  child tables: sale_items, stock_adjustments, aliases, device_tokens).
- `storeStatus` cache (30s) enforces active/inactive at auth time.
- `presence_sessions`: heartbeat every ~30s (`POST /api/presence/heartbeat`),
  live window 90s — powers "who's online" (PresenceHeartbeat component).
- `device_tokens`: trusted-device PIN login (§4).

## 13. Frontend (`frontend/`)

- Next.js 15 App Router + React 18 + TS + Tailwind + Radix + TanStack Query +
  Recharts. `app/page.tsx`: login → `UserDashboard` (store_manager) or
  `StaffDashboard`/developer-page (super_admin), wrapped in `DateProvider`
  (business-date context) + `PresenceHeartbeat`.
- `lib/apiClient.ts`: fetch wrapper — base `NEXT_PUBLIC_API_URL`, Bearer token,
  no-store cache, FormData-aware, 3 retries, 401 → error.
- Pages (components/): sales-summary, record-sale (POS), edit-sales,
  todays-sales, todays-stock, stock-management, returns (newreturns),
  returns-summary, credit-notes(+details), payments, expenses-tracking,
  manage-products, master-products, ml-groups, manage-decorations,
  extra-products, insights, overall-analytics, taxation, upload-invoice,
  store-setup, store-credentials, manage-stores, manage-developers,
  manage-events, tomorrow-ai, birthday registration/anniversaries,
  developer-page, live-now-card, pull-to-refresh, page-loader.
- State: TanStack Query for server data; `usePersistedState` for UI state;
  `SaleContext`; `use-date-context` drives the shared business date.

## 14. Data flow cheat-sheet

```
Email (receipt*@mongini.in, per-store Gmail)
  └─ storeSetupWorker (historical, counting→processing tasks)
  └─ storeEmailSync.syncAllStores (hourly incremental, Message-ID dedupe,
       R-code PDF routing across stores)
       └─ POST /api/{invoices|credit-notes|ros-receipts}/upload  (JWT per store)
            └─ parsePool worker → invoiceParser / creditNoteParser / rosReceiptParser
            └─ Cloudinary (per-store folder monginis/stores/<id>/<type>/, 7-day cleanup)
            └─ DB writes + status reconciliation + salesCache invalidation
            └─ store_upload_log → hourly digest email (only when uploads>0)

POS: POST /api/sales → FEFO stock_batches → sales + sale_items (+decorations)
Returns: GRM(15%)/GVN(0%) → returns rows → credit_status vs credit_notes
Sales views: invoices − credit_notes(originalDate=return_date−shelf_life), MRP=ceil(rate*1.33)→nearest ₹5
Tomorrow AI: daily sync jobs → tomorrow_ai_daily_sales → features → model → predictions
```

## 15. Notable invariants & gotchas

- **MRP is derived, not stored**: `computeMrp(rate)=roundUpToNearest5(ceil(rate*1.33))`;
  products.sale_price and stock_batches.sale_price are snapshots of it.
- **Credit notes deduct from the ORIGINAL invoice date** (return_date −
  shelf_life_days), not the CN date — this is why `invalidateStore` (not
  per-date) is used on CN upload.
- **packing_material** category items are excluded from sales/analytics totals.
- **Historical invoices** (>30d or pre-2024): recorded but no price/stock writes.
- **Historical sales** (saleDate < today): effective-dated MRP/GST, no stock
  mutation, consumes same-day returns.
- Sessions die at **midnight IST** regardless of 365d JWT exp; upload workers
  mint fresh 6h JWTs per run for the same reason.
- TiDB optimistic transactions → deadlock/dup-entry retries are load-bearing.
- `store_id` scoping is enforced via `resolveStoreId` (admins may pass
  `?store_id=`/`body.store_id`; everyone else locked to token store).
