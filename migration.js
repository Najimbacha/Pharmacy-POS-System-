/**
 * migration.js — One-time migration from drwakeel_pos_data.json → SQLite
 *
 * Called by main.js on startup.
 * If the JSON file exists AND the medicines table is empty, it imports
 * everything, creates a backup .json, and marks migration as done in settings.
 * The original JSON is NEVER deleted.
 */

'use strict';

const fs   = require('fs');
const path = require('path');

/**
 * @param {DrWakeelDB} db        — already-open database instance
 * @param {string}     userDataDir — app.getPath('userData')
 * @returns {{ migrated: boolean, error?: string, counts?: object }}
 */
function runMigrationIfNeeded(db, userDataDir) {
  const jsonPath   = path.join(userDataDir, 'drwakeel_pos_data.json');
  const backupPath = path.join(userDataDir, 'drwakeel_pos_data_backup.json');

  // Already migrated?
  if (db.getSetting('migration_done') === '1') {
    console.log('[Migration] Already completed, skipping.');
    return { migrated: false };
  }

  // No JSON file → first fresh install, nothing to migrate
  if (!fs.existsSync(jsonPath)) {
    console.log('[Migration] No legacy JSON found, nothing to migrate.');
    db.setSetting('migration_done', '1');
    return { migrated: false };
  }

  console.log('[Migration] Found legacy JSON, starting import…');

  try {
    // ── Parse the JSON ──────────────────────────────────────────────────
    const raw = fs.readFileSync(jsonPath, 'utf8');
    let envelope;
    try {
      envelope = JSON.parse(raw);
    } catch(e) {
      throw new Error('JSON parse error: ' + e.message);
    }

    // The file may be a bare DB object OR wrapped in the integrity envelope
    let data;
    if (envelope && typeof envelope.payload === 'string') {
      // Integrity-wrapped format
      data = JSON.parse(envelope.payload);
    } else if (envelope && Array.isArray(envelope.medicines)) {
      // Raw DB object (older saves)
      data = envelope;
    } else {
      throw new Error('Unrecognised JSON format — no medicines array found.');
    }

    const medicines  = Array.isArray(data.medicines)        ? data.medicines        : [];
    const sales      = Array.isArray(data.sales)            ? data.sales            : [];
    const stockLog   = Array.isArray(data.stockLog)         ? data.stockLog         : [];
    const trashMeds  = data.trash && Array.isArray(data.trash.medicines) ? data.trash.medicines : [];
    const trashSales = data.trash && Array.isArray(data.trash.sales)     ? data.trash.sales     : [];

    // ── Import active medicines ──────────────────────────────────────────
    db.importMedicinesBulk(medicines.map(m => ({ ...m, isDeleted: false })));

    // ── Import soft-deleted (trash) medicines ────────────────────────────
    db.importMedicinesBulk(trashMeds.map(m => ({
      ...m,
      isDeleted: true,
      deletedAt: m.deletedAt || new Date().toISOString(),
    })));

    // ── Import active sales ──────────────────────────────────────────────
    // JSON sale shape: { invoice, patient, patientAge, patientGender, date, time,
    //                    subtotal, discount, total, paymentMethod, note, items[] }
    // items: { medId, medName, qty, unitPrice, lineTotal }
    db.importSalesBulk(sales.map(s => ({ ...s, isDeleted: false })));

    // ── Import trash sales ───────────────────────────────────────────────
    db.importSalesBulk(trashSales.map(s => ({
      ...s,
      isDeleted: true,
      deletedAt: s.deletedAt || new Date().toISOString(),
    })));

    // ── Import stock log ─────────────────────────────────────────────────
    if (stockLog.length) {
      db.importStockLogBulk(stockLog);
    }

    // ── Reset autoincrement sequences so new rows don't collide ─────────
    db.resetAutoincrement();

    // ── Migrate settings ─────────────────────────────────────────────────
    const settingsToMigrate = {};
    if (data.invoiceCounter)   settingsToMigrate.invoice_counter   = String(data.invoiceCounter);
    if (data.pharmacyName)     settingsToMigrate.pharmacy_name     = data.pharmacyName;
    if (data.pharmacyAddress)  settingsToMigrate.pharmacy_address  = data.pharmacyAddress;
    if (data.pharmacyPhone)    settingsToMigrate.pharmacy_phone    = data.pharmacyPhone;
    if (Object.keys(settingsToMigrate).length) {
      db.setSettings(settingsToMigrate);
    }

    // ── Verify import ─────────────────────────────────────────────────────
    const dbMedCount  = db.db.prepare('SELECT COUNT(*) as c FROM medicines').get().c;
    const dbSaleCount = db.db.prepare('SELECT COUNT(*) as c FROM sales').get().c;
    const srcMedCount  = medicines.length + trashMeds.length;
    const srcSaleCount = sales.length     + trashSales.length;

    if (dbMedCount < srcMedCount || dbSaleCount < srcSaleCount) {
      throw new Error(
        `Import count mismatch: medicines ${dbMedCount}/${srcMedCount}, ` +
        `sales ${dbSaleCount}/${srcSaleCount}`
      );
    }

    // ── Create backup copy of original JSON (never delete original) ───────
    try {
      fs.copyFileSync(jsonPath, backupPath);
      console.log('[Migration] Backup created:', backupPath);
    } catch(e) {
      console.warn('[Migration] Could not create backup (non-fatal):', e.message);
    }

    // ── Mark done ─────────────────────────────────────────────────────────
    db.setSetting('migration_done', '1');
    db.setSetting('migration_date', new Date().toISOString());

    const counts = { medicines: dbMedCount, sales: dbSaleCount };
    console.log(`[Migration] Success — imported ${dbMedCount} medicines, ${dbSaleCount} sales.`);
    return { migrated: true, counts };

  } catch(e) {
    console.error('[Migration] FAILED:', e);
    return { migrated: false, error: e.message };
  }
}

module.exports = { runMigrationIfNeeded };
