/**
 * backup.js — Real daily hot-backup implementation for Dr Wakeel Bacha POS
 *
 * Replaces the previous no-op stub (`runHotBackup: async () => {}`), which
 * silently did nothing on every startup call from main.js while still
 * logging as if a backup pipeline existed.
 *
 * Strategy:
 *   - Uses SQLite's `VACUUM INTO` to produce a single, consistent,
 *     defragmented copy of the live database — safe to run even while
 *     the app is using WAL mode, since VACUUM INTO reads a transactionally
 *     consistent snapshot.
 *   - Writes at most one backup per calendar day (idempotent — safe to
 *     call on every app startup and/or from a manual "Backup Now" button
 *     without creating duplicate files).
 *   - Prunes old backups, keeping the most recent MAX_BACKUPS files, so
 *     disk usage doesn't grow unbounded over the years.
 */

'use strict';

const fs   = require('fs');
const path = require('path');

const MAX_BACKUPS = 30; // keep the last 30 daily backups (~1 month)

function todayStamp() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * @param {import('better-sqlite3').Database} sqliteDb — the open, live DB handle
 * @param {string} userDataDir — app.getPath('userData')
 * @param {object} [opts]
 * @param {boolean} [opts.force] — if true, creates a new backup even if
 *                                  one already exists for today (used by
 *                                  a manual "Backup Now" button so it
 *                                  always does something visible).
 * @returns {Promise<{backed_up: boolean, dest?: string, reason?: string, error?: string}>}
 */
async function runHotBackup(sqliteDb, userDataDir, opts = {}) {
  try {
    if (!sqliteDb) return { backed_up: false, reason: 'no-db-handle' };

    const dir = path.join(userDataDir, 'backups');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const stamp = todayStamp();
    let dest = path.join(dir, `drwakeel_pos_${stamp}.db`);

    if (fs.existsSync(dest)) {
      if (!opts.force) {
        return { backed_up: false, reason: 'already-backed-up-today', dest };
      }
      // Manual "Backup Now" was pressed after an automatic backup already
      // ran today — write a second, time-stamped copy instead of skipping.
      const timeStamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
      dest = path.join(dir, `drwakeel_pos_${stamp}_${timeStamp}.db`);
    }

    // VACUUM INTO produces a clean, consistent single-file snapshot,
    // including data still sitting in the WAL file, without blocking
    // concurrent readers/writers on the live database.
    sqliteDb.prepare('VACUUM INTO ?').run(dest);

    // Prune old backups beyond MAX_BACKUPS, oldest first.
    const files = fs.readdirSync(dir)
      .filter(f => f.startsWith('drwakeel_pos_') && f.endsWith('.db'))
      .sort(); // filenames are date-prefixed, so lexical sort == chronological
    while (files.length > MAX_BACKUPS) {
      const oldest = files.shift();
      try { fs.unlinkSync(path.join(dir, oldest)); }
      catch (e) { console.warn('[Backup] Could not prune old backup:', oldest, e.message); }
    }

    return { backed_up: true, dest };
  } catch (e) {
    console.error('[Backup] runHotBackup failed:', e);
    return { backed_up: false, error: e.message };
  }
}

module.exports = { runHotBackup };
