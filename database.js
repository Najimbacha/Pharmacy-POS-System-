/**
 * database.js — SQLite database layer for Dr Wakeel Bacha POS
 * Uses better-sqlite3 (synchronous, no async overhead, perfect for Electron main process)
 */

'use strict';

const path   = require('path');
const fs     = require('fs');

let Database;
try {
  Database = require('better-sqlite3');
} catch(e) {
  console.error('[DB] better-sqlite3 not found. Run: npm install better-sqlite3');
  throw e;
}

// ─── Schema version — bump this to trigger future migrations ──────────────────
const SCHEMA_VERSION = 1;

// Rounds to 2 decimal places, avoiding floating-point drift (e.g. 19.999999).
function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

class DrWakeelDB {
  constructor(dbPath) {
    this.dbPath  = dbPath;
    this.db      = null;
    this._ready  = false;
  }

  // ── Open / create / upgrade ────────────────────────────────────────────────
  open() {
    const isNew = !fs.existsSync(this.dbPath);

    this.db = new Database(this.dbPath, {
      // WAL mode: concurrent reads, no blocking writes, safe on power loss
      // verbose: console.log  // uncomment to log every SQL statement
    });

    // Performance pragmas — all safe for local single-user desktop app
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous  = NORMAL');
    this.db.pragma('cache_size   = -16000');   // ~16 MB cache
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('temp_store   = MEMORY');

    this._createSchema();
    this._migrateColumns();
    this._createIndexes();

    if (isNew) {
      console.log('[DB] New database created:', this.dbPath);
    } else {
      console.log('[DB] Opened existing database:', this.dbPath);
    }

    this._ready = true;
    return this;
  }

  close() {
    if (this.db) {
      this.db.close();
      this.db    = null;
      this._ready = false;
    }
  }

  // ── DDL ───────────────────────────────────────────────────────────────────
  _createSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_version (
        version INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS medicines (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        name          TEXT    NOT NULL,
        generic       TEXT    DEFAULT '',
        category      TEXT    DEFAULT '',
        supplier      TEXT    DEFAULT '',
        purchase_price REAL   DEFAULT 0,
        sale_price    REAL    DEFAULT 0,
        stock         INTEGER DEFAULT 0,
        min_stock     INTEGER DEFAULT 10,
        expiry        TEXT    DEFAULT '',
        barcode       TEXT    DEFAULT '',
        is_deleted    INTEGER DEFAULT 0,
        deleted_at    TEXT    DEFAULT NULL,
        created_at    TEXT    DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS sales (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice         TEXT    NOT NULL UNIQUE,
        patient_name    TEXT    DEFAULT '',
        patient_age     TEXT    DEFAULT '',
        patient_gender  TEXT    DEFAULT '',
        phone           TEXT    DEFAULT '',
        doctor          TEXT    DEFAULT '',
        date            TEXT    NOT NULL,
        time            TEXT    NOT NULL,
        subtotal        REAL    DEFAULT 0,
        discount        REAL    DEFAULT 0,
        doctor_fees     REAL    DEFAULT 0,
        total           REAL    DEFAULT 0,
        cash            REAL    DEFAULT 0,
        change_due      REAL    DEFAULT 0,
        profit          REAL    DEFAULT 0,
        payment_method  TEXT    DEFAULT 'Cash',
        note            TEXT    DEFAULT '',
        is_deleted      INTEGER DEFAULT 0,
        deleted_at      TEXT    DEFAULT NULL,
        refunded_amount REAL    DEFAULT 0,
        refund_status   TEXT    DEFAULT 'none',
        refunded_at     TEXT    DEFAULT NULL,
        created_at      TEXT    DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS sale_items (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        sale_id     INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        medicine_id INTEGER,
        med_name    TEXT    NOT NULL,
        generic     TEXT    DEFAULT '',
        qty         INTEGER NOT NULL DEFAULT 1,
        unit_price  REAL    NOT NULL DEFAULT 0,
        discount    REAL    NOT NULL DEFAULT 0,
        line_total  REAL    NOT NULL DEFAULT 0,
        refunded_qty INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS refunds (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice     TEXT    NOT NULL,
        date        TEXT    NOT NULL,
        time        TEXT    NOT NULL,
        type        TEXT    NOT NULL DEFAULT 'partial', -- 'full' | 'partial'
        amount      REAL    NOT NULL DEFAULT 0,
        reason      TEXT    DEFAULT '',
        by          TEXT    DEFAULT 'POS',
        created_at  TEXT    DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS refund_items (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        refund_id     INTEGER NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
        sale_item_id  INTEGER,
        medicine_id   INTEGER,
        med_name      TEXT    NOT NULL DEFAULT '',
        qty           INTEGER NOT NULL DEFAULT 0,
        line_amount   REAL    NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS stock_log (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        date      TEXT    NOT NULL,
        time      TEXT    NOT NULL,
        med_id    INTEGER,
        med_name  TEXT    NOT NULL,
        type      TEXT    NOT NULL,
        qty       INTEGER NOT NULL DEFAULT 0,
        by        TEXT    DEFAULT 'System',
        created_at TEXT   DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY,
        value TEXT
      );
    `);

    // Seed schema version if missing
    const row = this.db.prepare('SELECT version FROM schema_version LIMIT 1').get();
    if (!row) {
      this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(SCHEMA_VERSION);
    }
  }

  // Adds any columns that don't exist yet on an already-created database.
  // Safe to run every startup: only adds missing columns, never drops or
  // rewrites existing data. Needed because CREATE TABLE IF NOT EXISTS does
  // nothing once the table already exists on disk from an older version.
  _migrateColumns() {
    const addColumnIfMissing = (table, column, ddl) => {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
      if (!cols.includes(column)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
        console.log(`[DB] Migrated: added ${table}.${column}`);
      }
    };

    addColumnIfMissing('sales', 'phone',      "phone TEXT DEFAULT ''");
    addColumnIfMissing('sales', 'doctor',     "doctor TEXT DEFAULT ''");
    addColumnIfMissing('sales', 'cash',       'cash REAL DEFAULT 0');
    addColumnIfMissing('sales', 'change_due', 'change_due REAL DEFAULT 0');
    addColumnIfMissing('sales', 'profit',     'profit REAL DEFAULT 0');
    addColumnIfMissing('sales', 'doctor_fees', 'doctor_fees REAL DEFAULT 0');

    addColumnIfMissing('sale_items', 'generic',  "generic TEXT DEFAULT ''");
    addColumnIfMissing('sale_items', 'discount', 'discount REAL DEFAULT 0');
    addColumnIfMissing('sale_items', 'refunded_qty', 'refunded_qty INTEGER DEFAULT 0');

    addColumnIfMissing('sales', 'refunded_amount', 'refunded_amount REAL DEFAULT 0');
    addColumnIfMissing('sales', 'refund_status',   "refund_status TEXT DEFAULT 'none'");
    addColumnIfMissing('sales', 'refunded_at',     'refunded_at TEXT DEFAULT NULL');
  }

  _createIndexes() {
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_medicines_name       ON medicines(name);
      CREATE INDEX IF NOT EXISTS idx_medicines_deleted    ON medicines(is_deleted);
      CREATE INDEX IF NOT EXISTS idx_sales_date          ON sales(date);
      CREATE INDEX IF NOT EXISTS idx_sales_invoice       ON sales(invoice);
      CREATE INDEX IF NOT EXISTS idx_sales_deleted       ON sales(is_deleted);
      CREATE INDEX IF NOT EXISTS idx_sale_items_sale_id  ON sale_items(sale_id);
      CREATE INDEX IF NOT EXISTS idx_stock_log_med_id    ON stock_log(med_id);
      CREATE INDEX IF NOT EXISTS idx_stock_log_date      ON stock_log(date);
    `);
  }

  // ── Health check ─────────────────────────────────────────────────────────
  healthCheck() {
    try {
      const integrityResult = this.db.pragma('integrity_check');
      const ok = integrityResult && integrityResult[0] &&
                 integrityResult[0].integrity_check === 'ok';
      const medCount  = this.db.prepare('SELECT COUNT(*) as c FROM medicines WHERE is_deleted=0').get().c;
      const saleCount = this.db.prepare('SELECT COUNT(*) as c FROM sales    WHERE is_deleted=0').get().c;
      const dbSizeKB  = Math.round(fs.statSync(this.dbPath).size / 1024);
      return { ok, integrityResult, medCount, saleCount, dbSizeKB };
    } catch(e) {
      return { ok: false, error: e.message };
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // MEDICINES
  // ─────────────────────────────────────────────────────────────────────────

  getMedicines() {
    return this.db.prepare(`
      SELECT * FROM medicines WHERE is_deleted = 0 ORDER BY name ASC
    `).all().map(this._rowToMed);
  }

  getMedicineById(id) {
    const row = this.db.prepare('SELECT * FROM medicines WHERE id = ?').get(id);
    return row ? this._rowToMed(row) : null;
  }

  searchMedicines(q) {
    const like = `%${q}%`;
    return this.db.prepare(`
      SELECT * FROM medicines
      WHERE is_deleted = 0
        AND (name LIKE ? OR generic LIKE ? OR category LIKE ? OR barcode LIKE ?)
      ORDER BY name ASC LIMIT 50
    `).all(like, like, like, like).map(this._rowToMed);
  }

  addMedicine(m) {
    const stmt = this.db.prepare(`
      INSERT INTO medicines
        (name, generic, category, supplier, purchase_price, sale_price,
         stock, min_stock, expiry, barcode)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `);
    const info = this.db.transaction(() => {
      const r = stmt.run(
        m.name      || '',
        m.generic   || '',
        m.category  || '',
        m.supplier  || '',
        m.purchasePrice || 0,
        m.salePrice     || 0,
        m.stock         || 0,
        m.minStock      || 10,
        m.expiry        || '',
        m.barcode       || ''
      );
      return r;
    })();
    return this.getMedicineById(info.lastInsertRowid);
  }

  updateMedicine(id, m) {
    this.db.transaction(() => {
      this.db.prepare(`
        UPDATE medicines SET
          name           = ?,
          generic        = ?,
          category       = ?,
          supplier       = ?,
          purchase_price = ?,
          sale_price     = ?,
          stock          = ?,
          min_stock      = ?,
          expiry         = ?,
          barcode        = ?
        WHERE id = ?
      `).run(
        m.name      || '',
        m.generic   || '',
        m.category  || '',
        m.supplier  || '',
        m.purchasePrice ?? 0,
        m.salePrice     ?? 0,
        m.stock         ?? 0,
        m.minStock      ?? 10,
        m.expiry        || '',
        m.barcode       || '',
        id
      );
    })();
    return this.getMedicineById(id);
  }

  updateStock(id, newStock) {
    this.db.prepare('UPDATE medicines SET stock = ? WHERE id = ?').run(newStock, id);
  }

  /**
   * restock(medId, qty, newPurchasePrice, logEntry)
   * Atomically: increments stock, optionally updates purchase price, and
   * writes a RESTOCK stock_log entry — all inside a single transaction.
   *
   * Replaces the previous renderer-side pattern of three separate awaited
   * IPC calls (updateStock, then updateMedicine, then addStockLog), which
   * could leave the database and in-memory UI state out of sync if the
   * second or third call failed after the first had already committed.
   *
   * @param {number} medId
   * @param {number} qty                — units added (must be > 0)
   * @param {number} newPurchasePrice   — pass 0/undefined to leave price unchanged
   * @param {{date:string, time:string, medName:string, by?:string}} logEntry
   * @returns {object} the updated medicine (via _rowToMed), or throws on failure
   */
  restock(medId, qty, newPurchasePrice, logEntry) {
    qty = Number(qty) || 0;
    if (qty <= 0) throw new Error('Restock quantity must be greater than zero');

    const med = this.getMedicineById(medId);
    if (!med) throw new Error('Medicine not found');

    const tx = this.db.transaction(() => {
      this.db.prepare('UPDATE medicines SET stock = stock + ? WHERE id = ?').run(qty, medId);

      if (newPurchasePrice && Number(newPurchasePrice) > 0) {
        this.db.prepare('UPDATE medicines SET purchase_price = ? WHERE id = ?')
          .run(Number(newPurchasePrice), medId);
      }

      this.db.prepare(`
        INSERT INTO stock_log (date, time, med_id, med_name, type, qty, by)
        VALUES (?,?,?,?,?,?,?)
      `).run(
        logEntry.date || '',
        logEntry.time || '',
        medId,
        logEntry.medName || med.name,
        'RESTOCK',
        qty,
        logEntry.by || 'Manual'
      );
    });

    tx(); // if any statement inside throws, the whole transaction rolls back
    return this.getMedicineById(medId);
  }

  softDeleteMedicine(id) {
    this.db.prepare(`
      UPDATE medicines SET is_deleted = 1, deleted_at = datetime('now') WHERE id = ?
    `).run(id);
  }

  restoreMedicine(id) {
    this.db.prepare(`
      UPDATE medicines SET is_deleted = 0, deleted_at = NULL WHERE id = ?
    `).run(id);
  }

  permanentDeleteMedicine(id) {
    this.db.prepare('DELETE FROM medicines WHERE id = ?').run(id);
  }

  getDeletedMedicines() {
    return this.db.prepare(`
      SELECT * FROM medicines WHERE is_deleted = 1 ORDER BY deleted_at DESC
    `).all().map(this._rowToMed);
  }

  _rowToMed(row) {
    return {
      id:            row.id,
      name:          row.name          || '',
      generic:       row.generic       || '',
      category:      row.category      || '',
      supplier:      row.supplier      || '',
      purchasePrice: row.purchase_price || 0,
      salePrice:     row.sale_price     || 0,
      stock:         row.stock          ?? 0,
      minStock:      row.min_stock      ?? 10,
      expiry:        row.expiry         || '',
      barcode:       row.barcode        || '',
      isDeleted:     !!row.is_deleted,
      deletedAt:     row.deleted_at     || null,
      createdAt:     row.created_at     || null,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // SALES
  // ─────────────────────────────────────────────────────────────────────────

  // Batch-loads sale_items for many sales in one (or a few chunked) queries,
  // instead of one query per sale. SQLite caps bound variables at 999 by
  // default, so IDs are chunked to stay under that limit.
  _itemsForSaleIds(saleIds) {
    const itemsBySale = new Map();
    if (!saleIds.length) return itemsBySale;

    const CHUNK = 900;
    for (let i = 0; i < saleIds.length; i += CHUNK) {
      const chunk = saleIds.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = this.db.prepare(`
        SELECT * FROM sale_items WHERE sale_id IN (${placeholders}) ORDER BY id ASC
      `).all(...chunk);
      for (const row of rows) {
        if (!itemsBySale.has(row.sale_id)) itemsBySale.set(row.sale_id, []);
        itemsBySale.get(row.sale_id).push({
          id:        row.id, // sale_items.id — needed to target item-level refunds
          medId:     row.medicine_id || null,
          medName:   row.med_name    || '',
          generic:   row.generic     || '',
          qty:       row.qty,
          unitPrice: row.unit_price,
          discount:  row.discount    || 0,
          lineTotal: row.line_total,
          refundedQty: row.refunded_qty || 0,
          // legacy aliases — receipt rendering (buildReceiptHTML) reads these
          name:  row.med_name   || '',
          rate:  row.unit_price,
          total: row.line_total,
        });
      }
    }
    return itemsBySale;
  }

  // Maps a raw `sales` row to the app shape using a pre-fetched items map
  // (avoids the per-row sale_items query that _rowToSale() does).
  _rowToSaleWithItems(row, itemsBySale) {
    return {
      id:            row.id,
      invoice:       row.invoice        || '',
      patientName:   row.patient_name   || '',
      patient:       row.patient_name   || '', // legacy alias
      customer:      row.patient_name   || '', // legacy alias: receipt/modal/CSV read s.customer
      patientAge:    row.patient_age    || '',
      patientGender: row.patient_gender || '',
      phone:         row.phone          || '',
      doctor:        row.doctor         || '',
      date:          row.date           || '',
      time:          row.time           || '',
      subtotal:      row.subtotal       || 0,
      discount:      row.discount       || 0,
      doctorFees:    row.doctor_fees    || 0,
      total:         row.total          || 0,
      cash:          row.cash           || 0,
      change:        row.change_due     || 0,
      profit:        row.profit         || 0,
      paymentMethod: row.payment_method || 'Cash',
      note:          row.note           || '',
      items:         itemsBySale.get(row.id) || [],
      isDeleted:  !!row.is_deleted,
      deletedAt:     row.deleted_at     || null,
      refundedAmount: row.refunded_amount || 0,
      refundStatus:   row.refund_status   || 'none',
      refundedAt:     row.refunded_at     || null,
    };
  }

  getSales({ limit = 10000, dateFrom, dateTo, deleted = false } = {}) { // raised default from 500
    let where = deleted ? 'is_deleted = 1' : 'is_deleted = 0';
    const params = [];
    if (dateFrom) { where += ' AND date >= ?'; params.push(dateFrom); }
    if (dateTo)   { where += ' AND date <= ?'; params.push(dateTo);   }
    const rows = this.db.prepare(`
      SELECT * FROM sales WHERE ${where}
      ORDER BY date DESC, time DESC LIMIT ?
    `).all(...params, limit);

    // Batched: 1 query for sales + 1-2 queries for all their items,
    // instead of 1 query per sale (was the main startup/Sales-tab bottleneck).
    const itemsBySale = this._itemsForSaleIds(rows.map(r => r.id));
    return rows.map(r => this._rowToSaleWithItems(r, itemsBySale));
  }

  getSaleByInvoice(invoice) {
    const row = this.db.prepare('SELECT * FROM sales WHERE invoice = ?').get(invoice);
    return row ? this._rowToSale(row) : null;
  }

  addSale(saleData) {
    // saleData: { invoice (optional), patientName, patientAge, patientGender, phone, doctor,
    //             date, time, subtotal, discount, total, cash, change, profit,
    //             paymentMethod, note, items[] }
    // items:    { medId, medName, generic, qty, unitPrice, discount, lineTotal }
    // If invoice is null/falsy, one is auto-generated atomically from the counter.
    if (!saleData.invoice) {
      const cur = parseInt(this.getSetting('invoice_counter') || '1000', 10);
      const next = cur + 1;
      this.setSetting('invoice_counter', String(next));
      saleData = { ...saleData, invoice: 'INV-' + String(next).padStart(7,'0') };
    }
    const insertSale = this.db.prepare(`
      INSERT INTO sales
        (invoice, patient_name, patient_age, patient_gender, phone, doctor,
         date, time, subtotal, discount, doctor_fees, total, cash, change_due, profit, payment_method, note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const insertItem = this.db.prepare(`
      INSERT INTO sale_items (sale_id, medicine_id, med_name, generic, qty, unit_price, discount, line_total)
      VALUES (?,?,?,?,?,?,?,?)
    `);
    const deductStock = this.db.prepare(`
      UPDATE medicines SET stock = MAX(0, stock - ?) WHERE id = ?
    `);
    const addStockLog = this.db.prepare(`
      INSERT INTO stock_log (date, time, med_id, med_name, type, qty, by)
      VALUES (?,?,?,?,?,?,?)
    `);

    this.db.transaction(() => {
      const info = insertSale.run(
        saleData.invoice        || '',
        saleData.patientName    || '',
        saleData.patientAge     || '',
        saleData.patientGender  || '',
        saleData.phone          || '',
        saleData.doctor         || '',
        saleData.date           || '',
        saleData.time           || '',
        saleData.subtotal       || 0,
        saleData.discount       || 0,
        saleData.doctorFees     || 0,
        saleData.total          || 0,
        saleData.cash           || 0,
        saleData.change         || 0,
        saleData.profit         || 0,
        saleData.paymentMethod  || 'Cash',
        saleData.note           || ''
      );
      const saleId = info.lastInsertRowid;

      for (const item of (saleData.items || [])) {
        insertItem.run(
          saleId,
          item.medId     || null,
          item.medName   || item.name || '',
          item.generic   || '',
          item.qty       || 1,
          item.unitPrice || item.rate || 0,
          item.discount  || 0,
          item.lineTotal || item.total || 0
        );
        if (item.medId) {
          deductStock.run(item.qty, item.medId);
          addStockLog.run(
            saleData.date, saleData.time,
            item.medId, item.medName,
            'SALE', -(item.qty), 'POS'
          );
        }
      }
    })();

    const saved = this.getSaleByInvoice(saleData.invoice);
    return { ok: true, sale: saved };
  }

  softDeleteSale(invoice) {
    this.db.prepare(`
      UPDATE sales SET is_deleted = 1, deleted_at = datetime('now') WHERE invoice = ?
    `).run(invoice);
  }

  restoreSale(invoice) {
    this.db.prepare(`
      UPDATE sales SET is_deleted = 0, deleted_at = NULL WHERE invoice = ?
    `).run(invoice);
  }

  permanentDeleteSale(invoice) {
    // sale_items cascade-delete automatically via FK ON DELETE CASCADE.
    // refunds/refund_items reference the invoice by text (not FK), so
    // clean those up explicitly to avoid orphaned audit records.
    const refundIds = this.db.prepare('SELECT id FROM refunds WHERE invoice = ?').all(invoice).map(r => r.id);
    if (refundIds.length) {
      const placeholders = refundIds.map(() => '?').join(',');
      this.db.prepare(`DELETE FROM refund_items WHERE refund_id IN (${placeholders})`).run(...refundIds);
      this.db.prepare('DELETE FROM refunds WHERE invoice = ?').run(invoice);
    }
    this.db.prepare('DELETE FROM sales WHERE invoice = ?').run(invoice);
  }

  getDeletedSales() {
    const rows = this.db.prepare(`
      SELECT * FROM sales WHERE is_deleted = 1 ORDER BY deleted_at DESC
    `).all();
    const itemsBySale = this._itemsForSaleIds(rows.map(r => r.id));
    return rows.map(r => this._rowToSaleWithItems(r, itemsBySale));
  }

  _rowToSale(row) {
    const items = this.db.prepare(`
      SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id ASC
    `).all(row.id).map(i => ({
      id:        i.id,
      medId:     i.medicine_id || null,
      medName:   i.med_name    || '',
      generic:   i.generic     || '',
      qty:       i.qty,
      unitPrice: i.unit_price,
      discount:  i.discount    || 0,
      lineTotal: i.line_total,
      refundedQty: i.refunded_qty || 0,
      // legacy aliases — receipt rendering (buildReceiptHTML) reads these
      name:  i.med_name  || '',
      rate:  i.unit_price,
      total: i.line_total,
    }));

    return {
      id:            row.id,
      invoice:       row.invoice        || '',
      patientName:   row.patient_name   || '',
      patient:       row.patient_name   || '', // legacy alias
      customer:      row.patient_name   || '', // legacy alias: receipt/modal/CSV read s.customer
      patientAge:    row.patient_age    || '',
      patientGender: row.patient_gender || '',
      phone:         row.phone          || '',
      doctor:        row.doctor         || '',
      date:          row.date           || '',
      time:          row.time           || '',
      subtotal:      row.subtotal       || 0,
      discount:      row.discount       || 0,
      doctorFees:    row.doctor_fees    || 0,
      total:         row.total          || 0,
      cash:          row.cash           || 0,
      change:        row.change_due     || 0,
      profit:        row.profit         || 0,
      paymentMethod: row.payment_method || 'Cash',
      note:          row.note           || '',
      items,
      isDeleted:  !!row.is_deleted,
      deletedAt:     row.deleted_at     || null,
      refundedAmount: row.refunded_amount || 0,
      refundStatus:   row.refund_status   || 'none',
      refundedAt:     row.refunded_at     || null,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // REFUNDS
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * refundSale({ invoice, items, fullInvoice, reason, by })
   *  - invoice:     invoice number (required)
   *  - fullInvoice: true  -> refund every remaining unit of every item, plus
   *                          the full remaining balance (incl. doctor fees)
   *  - items:       [{ saleItemId, qty }] -> used when fullInvoice is false;
   *                  qty is how many units of that line to refund now
   *  - reason:      free-text reason (optional)
   *  - by:          who processed it (optional, defaults to 'POS')
   *
   * Always restocks medicines for the refunded quantities and logs a
   * REFUND entry in stock_log. Returns { ok, sale, error? }.
   */
  refundSale({ invoice, items = [], fullInvoice = false, reason = '', by = 'POS' } = {}) {
    const sale = this.db.prepare('SELECT * FROM sales WHERE invoice = ?').get(invoice);
    if (!sale) return { ok: false, error: 'Sale not found' };
    if (sale.is_deleted) return { ok: false, error: 'Cannot refund a deleted sale' };

    const remainingBalance = Math.max(0, roundMoney(sale.total - (sale.refunded_amount || 0)));
    if (remainingBalance <= 0) return { ok: false, error: 'This invoice is already fully refunded' };

    const saleItems = this.db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(sale.id);

    // Work out which lines/quantities are being refunded this time.
    let targets = [];
    if (fullInvoice) {
      targets = saleItems
        .map(si => ({ row: si, qty: si.qty - (si.refunded_qty || 0) }))
        .filter(t => t.qty > 0);
    } else {
      for (const req of items) {
        const row = saleItems.find(si => si.id === req.saleItemId);
        if (!row) continue;
        const remainingQty = row.qty - (row.refunded_qty || 0);
        const qty = Math.min(Math.max(0, parseInt(req.qty, 10) || 0), remainingQty);
        if (qty > 0) targets.push({ row, qty });
      }
      if (!targets.length) return { ok: false, error: 'No valid items/quantities to refund' };
    }

    // Compute the refund amount.
    // Ratio applies each line's share of the invoice-level discount so a
    // partial refund is proportionally fair to the customer.
    const ratio = sale.subtotal > 0 ? (sale.subtotal - sale.discount) / sale.subtotal : 1;
    let amount;
    if (fullInvoice) {
      // Refund the exact remaining balance (covers items + doctor fees +
      // any rounding), rather than recomputing from line items.
      amount = remainingBalance;
    } else {
      amount = roundMoney(targets.reduce((sum, t) => {
        const unitNet = t.row.qty > 0 ? t.row.line_total / t.row.qty : 0;
        return sum + unitNet * ratio * t.qty;
      }, 0));
      amount = Math.min(amount, remainingBalance);
    }

    const updateItemRefundedQty = this.db.prepare(`
      UPDATE sale_items SET refunded_qty = refunded_qty + ? WHERE id = ?
    `);
    const restock = this.db.prepare(`
      UPDATE medicines SET stock = stock + ? WHERE id = ?
    `);
    const addStockLog = this.db.prepare(`
      INSERT INTO stock_log (date, time, med_id, med_name, type, qty, by)
      VALUES (?,?,?,?,?,?,?)
    `);
    const insertRefund = this.db.prepare(`
      INSERT INTO refunds (invoice, date, time, type, amount, reason, by)
      VALUES (?,?,?,?,?,?,?)
    `);
    const insertRefundItem = this.db.prepare(`
      INSERT INTO refund_items (refund_id, sale_item_id, medicine_id, med_name, qty, line_amount)
      VALUES (?,?,?,?,?,?)
    `);
    const updateSale = this.db.prepare(`
      UPDATE sales SET refunded_amount = ?, refund_status = ?, refunded_at = datetime('now') WHERE id = ?
    `);

    const now = new Date();
    const dateStr = now.toISOString().slice(0, 10);
    const timeStr = now.toTimeString().slice(0, 8);

    let createdRefund = null;
    this.db.transaction(() => {
      const refundInfo = insertRefund.run(
        invoice, dateStr, timeStr, fullInvoice ? 'full' : 'partial', amount, reason || '', by || 'POS'
      );
      const refundId = refundInfo.lastInsertRowid;
      const refundItemsOut = [];

      for (const t of targets) {
        updateItemRefundedQty.run(t.qty, t.row.id);
        if (t.row.medicine_id) {
          restock.run(t.qty, t.row.medicine_id);
          addStockLog.run(dateStr, timeStr, t.row.medicine_id, t.row.med_name, 'REFUND', t.qty, by || 'POS');
        }
        const unitNet = t.row.qty > 0 ? t.row.line_total / t.row.qty : 0;
        const lineAmount = fullInvoice
          ? roundMoney(unitNet * t.qty) // informational only for full refunds
          : roundMoney(unitNet * ratio * t.qty);
        insertRefundItem.run(refundId, t.row.id, t.row.medicine_id, t.row.med_name, t.qty, lineAmount);
        refundItemsOut.push({ medId: t.row.medicine_id, medName: t.row.med_name, qty: t.qty, amount: lineAmount });
      }

      const newRefundedAmount = Math.min(sale.total, roundMoney((sale.refunded_amount || 0) + amount));
      const newStatus = newRefundedAmount >= sale.total - 0.01 ? 'full' : (newRefundedAmount > 0 ? 'partial' : 'none');
      updateSale.run(newRefundedAmount, newStatus, sale.id);

      createdRefund = {
        id: refundId, invoice, date: dateStr, time: timeStr,
        type: fullInvoice ? 'full' : 'partial', amount, reason: reason || '', by: by || 'POS',
        items: refundItemsOut,
      };
    })();

    return { ok: true, sale: this.getSaleByInvoice(invoice), refund: createdRefund };
  }

  // Shared mapper: attaches refund_items to their parent refunds rows.
  _mapRefundRows(refunds) {
    if (!refunds.length) return [];
    const ids = refunds.map(r => r.id);
    const placeholders = ids.map(() => '?').join(',');
    const items = this.db.prepare(`
      SELECT * FROM refund_items WHERE refund_id IN (${placeholders})
    `).all(...ids);
    const itemsByRefund = new Map();
    for (const it of items) {
      if (!itemsByRefund.has(it.refund_id)) itemsByRefund.set(it.refund_id, []);
      itemsByRefund.get(it.refund_id).push({
        medId: it.medicine_id, medName: it.med_name, qty: it.qty, amount: it.line_amount,
      });
    }
    return refunds.map(r => ({
      id: r.id, invoice: r.invoice, date: r.date, time: r.time, type: r.type,
      amount: r.amount, reason: r.reason || '', by: r.by || 'POS',
      items: itemsByRefund.get(r.id) || [],
    }));
  }

  getRefunds(invoice) {
    const refunds = this.db.prepare(`
      SELECT * FROM refunds WHERE invoice = ? ORDER BY id DESC
    `).all(invoice);
    return this._mapRefundRows(refunds);
  }

  /**
   * getAllRefunds({ dateFrom, dateTo, limit })
   * Returns every refund event (across all invoices), newest first.
   * Used to cache refunds client-side so they can be filtered by the
   * date the REFUND happened, independent of when the original sale was.
   */
  getAllRefunds({ dateFrom, dateTo, limit = 5000 } = {}) {
    let where = '1=1';
    const params = [];
    if (dateFrom) { where += ' AND date >= ?'; params.push(dateFrom); }
    if (dateTo)   { where += ' AND date <= ?'; params.push(dateTo);   }
    const refunds = this.db.prepare(`
      SELECT * FROM refunds WHERE ${where} ORDER BY id DESC LIMIT ?
    `).all(...params, limit);
    return this._mapRefundRows(refunds);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STOCK LOG
  // ─────────────────────────────────────────────────────────────────────────

  addStockLog(entry) {
    this.db.prepare(`
      INSERT INTO stock_log (date, time, med_id, med_name, type, qty, by)
      VALUES (?,?,?,?,?,?,?)
    `).run(
      entry.date    || '',
      entry.time    || '',
      entry.medId   || null,
      entry.medName || '',
      entry.type    || 'EDIT',
      entry.qty     || 0,
      entry.by      || 'System'
    );
  }

  getStockLog(limit = 200) {
    return this.db.prepare(`
      SELECT * FROM stock_log ORDER BY id DESC LIMIT ?
    `).all(limit).map(r => ({
      id:      r.id,
      date:    r.date,
      time:    r.time,
      medId:   r.med_id,
      medName: r.med_name,
      type:    r.type,
      qty:     r.qty,
      by:      r.by,
    }));
  }

  clearSaleLogs() {
    this.db.prepare(`DELETE FROM stock_log WHERE type = 'SALE'`).run();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // SETTINGS
  // ─────────────────────────────────────────────────────────────────────────

  getSetting(key) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : null;
  }

  setSetting(key, value) {
    this.db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value == null ? null : String(value));
  }

  getSettings(keys) {
    const all = {};
    for (const key of keys) {
      const v = this.getSetting(key);
      all[key] = v;
    }
    return all;
  }

  setSettings(obj) {
    const stmt = this.db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    this.db.transaction(() => {
      for (const [key, value] of Object.entries(obj)) {
        stmt.run(key, value == null ? null : String(value));
      }
    })();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STATS (fast aggregates — never load all rows to count)
  // ─────────────────────────────────────────────────────────────────────────

  getStats() {
    const medCount   = this.db.prepare('SELECT COUNT(*) as c FROM medicines WHERE is_deleted=0').get().c;
    const saleCount  = this.db.prepare('SELECT COUNT(*) as c FROM sales    WHERE is_deleted=0').get().c;
    // Local calendar date — must match the date format the renderer writes
    // into sales.date (also local, see DrWakeel_POS.html's todayStr()).
    // Using toISOString() here would mismatch by a day in timezones ahead
    // of UTC (e.g. Pakistan) and silently return 0 for "today's revenue".
    const now = new Date();
    const localToday = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
    const todayRev   = this.db.prepare(`
      SELECT COALESCE(SUM(total - refunded_amount),0) as r FROM sales WHERE is_deleted=0 AND date=?
    `).get(localToday).r;
    const totalRev   = this.db.prepare(`
      SELECT COALESCE(SUM(total - refunded_amount),0) as r FROM sales WHERE is_deleted=0
    `).get().r;
    return { medCount, saleCount, todayRev, totalRev };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // ADVANCED SALES REPORTS
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * getSalesStats({ dateFrom, dateTo })
   * Returns aggregate stats for a date range without loading all rows.
   * Uses indexes on sales.date for fast execution.
   */
  getSalesStats({ dateFrom, dateTo } = {}) {
    let where = 'is_deleted = 0';
    const params = [];
    if (dateFrom) { where += ' AND date >= ?'; params.push(dateFrom); }
    if (dateTo)   { where += ' AND date <= ?'; params.push(dateTo);   }

    const stats = this.db.prepare(`
      SELECT
        COUNT(*)          AS tx_count,
        COALESCE(SUM(total - refunded_amount), 0) AS total_rev,
        COALESCE(SUM(discount),0) AS total_disc,
        COALESCE(SUM(subtotal),0) AS total_sub,
        COALESCE(SUM(refunded_amount),0) AS total_refunded,
        COALESCE(AVG(total - refunded_amount), 0) AS avg_sale,
        COALESCE(MAX(total),   0) AS max_sale,
        COALESCE(MIN(CASE WHEN total > 0 THEN total END), 0) AS min_sale
      FROM sales WHERE ${where}
    `).get(...params);

    // Total items sold requires joining sale_items (net of refunded quantities)
    let itemWhere = 'si.sale_id IN (SELECT id FROM sales WHERE ' + where + ')';
    const itemCount = this.db.prepare(`
      SELECT COALESCE(SUM(si.qty - si.refunded_qty), 0) AS total_qty
      FROM sale_items si
      WHERE ${itemWhere}
    `).get(...params).total_qty;

    return { ...stats, total_items: itemCount };
  }

  /**
   * getTopSellingMedicines({ dateFrom, dateTo, limit })
   * Returns top N medicines by quantity sold in the given range.
   */
  getTopSellingMedicines({ dateFrom, dateTo, limit = 10 } = {}) {
    let saleWhere = 'is_deleted = 0';
    const params = [];
    if (dateFrom) { saleWhere += ' AND date >= ?'; params.push(dateFrom); }
    if (dateTo)   { saleWhere += ' AND date <= ?'; params.push(dateTo);   }

    return this.db.prepare(`
      SELECT si.med_name, SUM(si.qty - si.refunded_qty) AS total_qty, SUM(si.line_total) AS total_rev
      FROM sale_items si
      WHERE si.sale_id IN (SELECT id FROM sales WHERE ${saleWhere})
      GROUP BY si.med_name
      ORDER BY total_qty DESC
      LIMIT ?
    `).all(...params, limit);
  }

  /**
   * getDailySales({ dateFrom, dateTo })
   * Returns per-day revenue — uses index on sales.date.
   */
  getDailySales({ dateFrom, dateTo } = {}) {
    let where = 'is_deleted = 0';
    const params = [];
    if (dateFrom) { where += ' AND date >= ?'; params.push(dateFrom); }
    if (dateTo)   { where += ' AND date <= ?'; params.push(dateTo);   }
    return this.db.prepare(`
      SELECT date, COUNT(*) AS tx_count, COALESCE(SUM(total - refunded_amount),0) AS revenue
      FROM sales WHERE ${where}
      GROUP BY date ORDER BY date ASC
    `).all(...params);
  }

  /**
   * getMonthlySales({ dateFrom, dateTo })
   * Returns per-month revenue.
   */
  getMonthlySales({ dateFrom, dateTo } = {}) {
    let where = 'is_deleted = 0';
    const params = [];
    if (dateFrom) { where += ' AND date >= ?'; params.push(dateFrom); }
    if (dateTo)   { where += ' AND date <= ?'; params.push(dateTo);   }
    return this.db.prepare(`
      SELECT substr(date,1,7) AS month,
             COUNT(*) AS tx_count,
             COALESCE(SUM(total - refunded_amount),0) AS revenue
      FROM sales WHERE ${where}
      GROUP BY month ORDER BY month ASC
    `).all(...params);
  }

  importMedicinesBulk(medicines) {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO medicines
        (id, name, generic, category, supplier,
         purchase_price, sale_price, stock, min_stock, expiry, barcode,
         is_deleted, deleted_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    this.db.transaction(() => {
      for (const m of medicines) {
        stmt.run(
          m.id            || null,
          m.name          || '',
          m.generic       || '',
          m.category      || '',
          m.supplier      || '',
          m.purchasePrice || 0,
          m.salePrice     || 0,
          m.stock         || 0,
          m.minStock      || 10,
          m.expiry        || '',
          m.barcode       || '',
          m.isDeleted     ? 1 : 0,
          m.deletedAt     || null
        );
      }
    })();
  }

  importSalesBulk(sales) {
    const stmtSale = this.db.prepare(`
      INSERT OR IGNORE INTO sales
        (invoice, patient_name, patient_age, patient_gender, phone, doctor,
         date, time, subtotal, discount, total, cash, change_due, profit, payment_method, note,
         is_deleted, deleted_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const stmtItem = this.db.prepare(`
      INSERT INTO sale_items (sale_id, medicine_id, med_name, generic, qty, unit_price, discount, line_total)
      VALUES (?,?,?,?,?,?,?,?)
    `);
    this.db.transaction(() => {
      for (const s of sales) {
        const info = stmtSale.run(
          s.invoice       || '',
          s.patientName   || s.patient || s.customer || '',
          s.patientAge    || '',
          s.patientGender || '',
          s.phone         || '',
          s.doctor        || '',
          s.date          || '',
          s.time          || '',
          s.subtotal      || 0,
          s.discount      || 0,
          s.total         || 0,
          s.cash          || 0,
          s.change        || 0,
          s.profit        || 0,
          s.paymentMethod || 'Cash',
          s.note          || '',
          s.isDeleted     ? 1 : 0,
          s.deletedAt     || null
        );
        if (info.lastInsertRowid && s.items && s.items.length) {
          for (const item of s.items) {
            stmtItem.run(
              info.lastInsertRowid,
              item.medId     || null,
              item.medName   || item.name || '',
              item.generic   || '',
              item.qty       || 1,
              item.unitPrice || item.price || item.rate || 0,
              item.discount  || 0,
              item.lineTotal || item.total || (item.qty * (item.unitPrice || item.price || item.rate || 0))
            );
          }
        }
      }
    })();
  }

  importStockLogBulk(entries) {
    const stmt = this.db.prepare(`
      INSERT INTO stock_log (date, time, med_id, med_name, type, qty, by)
      VALUES (?,?,?,?,?,?,?)
    `);
    this.db.transaction(() => {
      for (const e of entries) {
        stmt.run(e.date||'', e.time||'', e.medId||null, e.medName||'', e.type||'', e.qty||0, e.by||'System');
      }
    })();
  }

  // Highest medicine id (for restoring autoincrement state after migration)
  resetAutoincrement() {
    const maxMed  = this.db.prepare('SELECT MAX(id) as m FROM medicines').get().m || 0;
    const maxSale = this.db.prepare('SELECT MAX(id) as m FROM sales').get().m     || 0;
    if (maxMed  > 0) this.db.prepare('INSERT OR REPLACE INTO sqlite_sequence (name,seq) VALUES (?,?)').run('medicines', maxMed);
    if (maxSale > 0) this.db.prepare('INSERT OR REPLACE INTO sqlite_sequence (name,seq) VALUES (?,?)').run('sales',     maxSale);
  }
}

module.exports = DrWakeelDB;
