/**
 * preload.js — IPC bridge for Dr Wakeel Bacha POS (SQLite edition)
 *
 * Exposes window.posDB to the renderer (DrWakeel_POS.html).
 * All calls are async (ipcRenderer.invoke) — better-sqlite3 is sync
 * on the main side but we always keep the renderer non-blocking.
 *
 * The old window.electronDiskAPI is also shimmed here so the HTML's
 * legacy hasElectronBridge() check still passes without errors.
 */

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// ── Primary SQLite API (used by the updated renderer code) ───────────────────
contextBridge.exposeInMainWorld('posDB', {

  // ── Startup ─────────────────────────────────────────────────────────────
  loadAll:        ()           => ipcRenderer.invoke('db-load-all'),

  // ── Medicines ───────────────────────────────────────────────────────────
  addMedicine:    (m)          => ipcRenderer.invoke('db-add-medicine',            m),
  updateMedicine: (id, data)   => ipcRenderer.invoke('db-update-medicine',         { id, data }),
  updateStock:    (id, stock)  => ipcRenderer.invoke('db-update-stock',            { id, stock }),
  restock:        (medId, qty, newPurchasePrice, logEntry) => ipcRenderer.invoke('db-restock', { medId, qty, newPurchasePrice, logEntry }),
  deleteMedicine: (id)         => ipcRenderer.invoke('db-delete-medicine',         id),
  restoreMedicine:(id)         => ipcRenderer.invoke('db-restore-medicine',        id),
  permDeleteMed:  (id)         => ipcRenderer.invoke('db-permanent-delete-medicine', id),
  searchMeds:     (q)          => ipcRenderer.invoke('db-search-medicines',        q),

  // ── Sales ────────────────────────────────────────────────────────────────
  addSale:        (saleData)   => ipcRenderer.invoke('db-add-sale',                saleData),
  deleteSale:     (invoice)    => ipcRenderer.invoke('db-delete-sale',             invoice),
  restoreSale:    (invoice)    => ipcRenderer.invoke('db-restore-sale',            invoice),
  permDeleteSale: (invoice)    => ipcRenderer.invoke('db-permanent-delete-sale',   invoice),
  getSales:       (opts)       => ipcRenderer.invoke('db-get-sales',               opts),
  trashAllSales:  ()           => ipcRenderer.invoke('db-trash-all-sales'),
  refundSale:     (payload)    => ipcRenderer.invoke('db-refund-sale',             payload),
  getRefunds:     (invoice)    => ipcRenderer.invoke('db-get-refunds',             invoice),
  getAllRefunds:  (opts)       => ipcRenderer.invoke('db-get-all-refunds',         opts),

  // ── Stock log ────────────────────────────────────────────────────────────
  addStockLog:    (entry)      => ipcRenderer.invoke('db-add-stock-log',           entry),
  getStockLog:    (limit)      => ipcRenderer.invoke('db-get-stock-log',           limit),

  // ── Settings ─────────────────────────────────────────────────────────────
  setSettings:    (obj)        => ipcRenderer.invoke('db-set-settings',            obj),
  getSetting:     (key)        => ipcRenderer.invoke('db-get-setting',             key),
  nextInvoice:    ()           => ipcRenderer.invoke('db-next-invoice'),

  // ── Utility ──────────────────────────────────────────────────────────────
  healthCheck:    ()           => ipcRenderer.invoke('db-health-check'),
  getDbPath:      ()           => ipcRenderer.invoke('db-get-path'),
  factoryReset:   ()           => ipcRenderer.invoke('db-factory-reset'),
  exportJSON:     ()           => ipcRenderer.invoke('db-export-json'),
  backupNow:      ()           => ipcRenderer.invoke('db-backup-now'),

  // ── Advanced Sales Reports ───────────────────────────────────────────────
  getSalesStats:    (opts)     => ipcRenderer.invoke('db-sales-stats',    opts),
  getTopMedicines:  (opts)     => ipcRenderer.invoke('db-top-medicines',  opts),
  getDailySales:    (opts)     => ipcRenderer.invoke('db-daily-sales',    opts),
  getMonthlySales:  (opts)     => ipcRenderer.invoke('db-monthly-sales',  opts),
});

// ── Legacy shim — keeps hasElectronBridge() returning true ───────────────────
// The old JSON storage API is gone; these are harmless no-ops / redirects
// so any remaining old code path doesn't throw.
contextBridge.exposeInMainWorld('electronDiskAPI', {
  saveToDisk:   ()  => Promise.resolve(true),   // no-op; SQLite handles saves
  loadFromDisk: ()  => null,                    // signal "no JSON data" so renderer falls through
  clearDisk:    ()  => Promise.resolve(true),
  getDataPath:  ()  => ipcRenderer.invoke('db-get-path'),
});
