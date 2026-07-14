/**
 * main.js — Electron main process for Dr Wakeel Bacha POS
 * Storage: SQLite via better-sqlite3  (replaces JSON file storage)
 *
 * All DB calls are synchronous (better-sqlite3 is sync-by-design),
 * so we keep using ipcMain.handle (async from renderer's perspective
 * but returns instantly from our side — no threading complexity).
 */

'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs   = require('fs');

const DrWakeelDB                 = require('./database.js');
const { runMigrationIfNeeded }   = require('./migration.js');
const { runHotBackup }           = require('./backup.js');

// ── Globals ───────────────────────────────────────────────────────────────────
let db  = null;   // DrWakeelDB instance
let win = null;   // BrowserWindow

// ── DB path ───────────────────────────────────────────────────────────────────
function getDbPath() {
  return path.join(app.getPath('userData'), 'drwakeel_pos.db');
}

// ── Window ────────────────────────────────────────────────────────────────────
function createWindow() {
  win = new BrowserWindow({
    width:  1400,
    height: 900,
    minWidth:  1024,
    minHeight: 700,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
    },
  });

  win.loadFile(path.join(__dirname, 'DrWakeel_POS.html'));

  // Graceful close — give IPC a moment to finish any in-flight calls
  let closing = false;
  win.on('close', (e) => {
    if (closing) return;
    closing = true;
    e.preventDefault();
    setTimeout(() => win.close(), 150);
  });

  // win.webContents.openDevTools(); // Uncomment to debug
}

// ── App lifecycle ─────────────────────────────────────────────────────────────
app.whenReady().then(() => {
  // 1. Open / create database
  db = new DrWakeelDB(getDbPath()).open();

  // 2. Migrate from JSON if needed (one-time, idempotent)
  const migResult = runMigrationIfNeeded(db, app.getPath('userData'));
  if (migResult.error) {
    console.error('[App] Migration error (non-fatal, app will continue):', migResult.error);
  }

  // 3. Daily hot backup (non-blocking)
  runHotBackup(db.db, app.getPath('userData'))
    .then(r => { if (r.backed_up) console.log('[App] Daily backup:', r.dest); })
    .catch(e => console.warn('[App] Backup skipped:', e.message));

  // 4. Health check
  const health = db.healthCheck();
  console.log('[App] DB health:', health);

  // 5. Create UI
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (db) db.close();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (db) db.close();
});

// ─────────────────────────────────────────────────────────────────────────────
// IPC HANDLERS  (all synchronous under the hood — better-sqlite3 advantage)
// ─────────────────────────────────────────────────────────────────────────────

// ── Startup data: everything the renderer needs on first load ─────────────────
ipcMain.handle('db-load-all', () => {
  try {
    const medicines  = db.getMedicines();
    const sales      = db.getSales({ limit: 50000 }); // Bug 5 fix: was 2000 — too low for active pharmacies
    const stockLog   = db.getStockLog(500);
    const trashMeds  = db.getDeletedMedicines();
    const trashSales = db.getDeletedSales();
    const refunds    = db.getAllRefunds({ limit: 20000 });

    const settings = db.getSettings([
      'invoice_counter', 'pharmacy_name', 'pharmacy_address', 'pharmacy_phone',
      'backup_reminder_days', 'last_backup_date', 'last_reminder_dismissed',
    ]);

    return {
      ok: true,
      medicines,
      sales,
      stockLog,
      trash: { medicines: trashMeds, sales: trashSales },
      refunds,
      invoiceCounter:  parseInt(settings.invoice_counter  || '1000', 10),
      pharmacyName:    settings.pharmacy_name     || 'Dr Wakeel Bacha',
      pharmacyAddress: settings.pharmacy_address  || 'Thana, Malakand',
      pharmacyPhone:   settings.pharmacy_phone    || '+92 347 6748957',
      appSettings: {
        backupReminderDays:     parseInt(settings.backup_reminder_days || '1', 10),
        lastBackupDate:         settings.last_backup_date         || null,
        lastReminderDismissed:  settings.last_reminder_dismissed  || null,
      },
    };
  } catch(e) {
    console.error('[IPC] db-load-all failed:', e);
    return { ok: false, error: e.message };
  }
});

// ── Medicines ─────────────────────────────────────────────────────────────────
ipcMain.handle('db-add-medicine', (_, m) => {
  try   { return { ok: true,  medicine: db.addMedicine(m) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-update-medicine', (_, { id, data }) => {
  try   { return { ok: true,  medicine: db.updateMedicine(id, data) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-update-stock', (_, { id, stock }) => {
  try   { db.updateStock(id, stock); return { ok: true }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-delete-medicine', (_, id) => {
  try   { db.softDeleteMedicine(id); return { ok: true }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-restore-medicine', (_, id) => {
  try   { db.restoreMedicine(id); return { ok: true }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-permanent-delete-medicine', (_, id) => {
  try   { db.permanentDeleteMedicine(id); return { ok: true }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-search-medicines', (_, q) => {
  try   { return { ok: true, medicines: db.searchMedicines(q) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

// Atomic restock: stock + optional purchase-price update + stock-log entry,
// all in one transaction (replaces 3 separate sequential IPC calls that
// could partially fail and desync the DB from the renderer's in-memory model).
ipcMain.handle('db-restock', (_, { medId, qty, newPurchasePrice, logEntry }) => {
  try   { return { ok: true, medicine: db.restock(medId, qty, newPurchasePrice, logEntry || {}) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

// ── Sales ─────────────────────────────────────────────────────────────────────
ipcMain.handle('db-add-sale', (_, saleData) => {
  try   { return db.addSale(saleData); } // addSale now returns {ok,sale} directly
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-delete-sale', (_, invoice) => {
  try   { db.softDeleteSale(invoice); return { ok: true }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-restore-sale', (_, invoice) => {
  try   { db.restoreSale(invoice); return { ok: true }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-permanent-delete-sale', (_, invoice) => {
  try   { db.permanentDeleteSale(invoice); return { ok: true }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-refund-sale', (_, payload) => {
  try   { return db.refundSale(payload || {}); } // returns {ok, sale} or {ok:false, error}
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-get-refunds', (_, invoice) => {
  try   { return { ok: true, refunds: db.getRefunds(invoice) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-get-all-refunds', (_, opts) => {
  try   { return { ok: true, refunds: db.getAllRefunds(opts || {}) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

// Get paginated sales (for reports / date filtering)
ipcMain.handle('db-get-sales', (_, opts) => {
  try   { return { ok: true, sales: db.getSales(opts || {}) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

// Bulk trash all current sales (used by "Clear All Sales History" button)
ipcMain.handle('db-trash-all-sales', () => {
  try {
    const sales = db.getSales({ limit: 999999 });
    for (const s of sales) db.softDeleteSale(s.invoice);
    db.clearSaleLogs();
    return { ok: true, count: sales.length };
  } catch(e) { return { ok: false, error: e.message }; }
});

// ── Stock log ─────────────────────────────────────────────────────────────────
ipcMain.handle('db-add-stock-log', (_, entry) => {
  try   { db.addStockLog(entry); return { ok: true }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-get-stock-log', (_, limit) => {
  try   { return { ok: true, log: db.getStockLog(limit || 200) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

// ── Settings ──────────────────────────────────────────────────────────────────
ipcMain.handle('db-set-settings', (_, obj) => {
  try   { db.setSettings(obj); return { ok: true }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-get-setting', (_, key) => {
  try   { return { ok: true, value: db.getSetting(key) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

// Invoice counter — increment and persist atomically
ipcMain.handle('db-next-invoice', () => {
  try {
    const cur = parseInt(db.getSetting('invoice_counter') || '1000', 10);
    const next = cur + 1;
    db.setSetting('invoice_counter', String(next));
    return { ok: true, counter: next };
  } catch(e) { return { ok: false, error: e.message }; }
});

// ── Utility / admin ───────────────────────────────────────────────────────────
ipcMain.handle('db-health-check', () => {
  try   { return { ok: true, health: db.healthCheck() }; }
  catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('db-get-path', () => getDbPath());

ipcMain.handle('db-factory-reset', () => {
  try {
    // Drop and recreate all tables
    db.db.exec(`
      DELETE FROM refund_items;
      DELETE FROM refunds;
      DELETE FROM sale_items;
      DELETE FROM sales;
      DELETE FROM medicines;
      DELETE FROM stock_log;
      DELETE FROM settings;
      DELETE FROM sqlite_sequence;
    `);
    return { ok: true };
  } catch(e) { return { ok: false, error: e.message }; }
});

// Export all data as JSON (for manual backup download)
ipcMain.handle('db-export-json', () => {
  try {
    const medicines  = db.getMedicines();
    const sales      = db.getSales({ limit: 999999 });
    const stockLog   = db.getStockLog(999999);
    const trashMeds  = db.getDeletedMedicines();
    const trashSales = db.getDeletedSales();
    const settings   = db.getSettings([
      'invoice_counter', 'pharmacy_name', 'pharmacy_address', 'pharmacy_phone',
    ]);

    return {
      ok: true,
      data: {
        version:         'drwakeel_pos_sqlite_v1',
        exportedAt:      new Date().toISOString(),
        medicines,
        sales,
        stockLog,
        trash:           { medicines: trashMeds, sales: trashSales },
        invoiceCounter:  parseInt(settings.invoice_counter || '1000', 10),
        pharmacyName:    settings.pharmacy_name    || '',
        pharmacyAddress: settings.pharmacy_address || '',
        pharmacyPhone:   settings.pharmacy_phone   || '',
        medicineCount:   medicines.length,
        salesCount:      sales.length,
      },
    };
  } catch(e) { return { ok: false, error: e.message }; }
});

// Manual backup trigger from renderer — force:true so pressing the button
// always produces a fresh backup file, even if the automatic daily one
// already ran earlier today.
ipcMain.handle('db-backup-now', async () => {
  try {
    const result = await runHotBackup(db.db, app.getPath('userData'), { force: true });
    return { ok: true, ...result };
  } catch(e) { return { ok: false, error: e.message }; }
});

// ── Advanced Sales Reports ────────────────────────────────────────────────────

// Aggregate stats for a date range (fast SQL aggregates, no full row scan)
ipcMain.handle('db-sales-stats', (_, opts) => {
  try   { return { ok: true, stats: db.getSalesStats(opts || {}) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

// Top selling medicines in a date range
ipcMain.handle('db-top-medicines', (_, opts) => {
  try   { return { ok: true, medicines: db.getTopSellingMedicines(opts || {}) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

// Daily revenue breakdown
ipcMain.handle('db-daily-sales', (_, opts) => {
  try   { return { ok: true, daily: db.getDailySales(opts || {}) }; }
  catch(e) { return { ok: false, error: e.message }; }
});

// Monthly revenue breakdown
ipcMain.handle('db-monthly-sales', (_, opts) => {
  try   { return { ok: true, monthly: db.getMonthlySales(opts || {}) }; }
  catch(e) { return { ok: false, error: e.message }; }
});
