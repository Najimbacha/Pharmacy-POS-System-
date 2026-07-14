# Dr Wakeel Bacha POS — SQLite Edition

## What changed

Storage has been fully migrated from a single JSON file to a local **SQLite database** using `better-sqlite3`.

| Before | After |
|--------|-------|
| `drwakeel_pos_data.json` | `drwakeel_pos.db` (SQLite) |
| JSON.parse / JSON.stringify | better-sqlite3 (synchronous, native) |
| Entire DB written on every save | Per-operation writes (INSERT / UPDATE) |
| Checksum envelope in localStorage | WAL journal — SQLite's built-in integrity |
| Manual debounce timer | Transactions per operation |

---

## First-time setup

```bash
# 1. Install dependencies (includes better-sqlite3 native module)
npm install

# 2. Rebuild better-sqlite3 for your Electron version
npm run rebuild

# 3. Start the app
npm start
```

> **Why `npm run rebuild`?**
> `better-sqlite3` is a native Node addon — it must be compiled against the
> exact Electron version you're using. The rebuild step does this automatically.

---

## Database location

The database file is created automatically on first launch:

| OS | Path |
|----|------|
| Windows | `C:\Users\<you>\AppData\Roaming\DrWakeelPOS\drwakeel_pos.db` |
| macOS | `~/Library/Application Support/DrWakeelPOS/drwakeel_pos.db` |
| Linux | `~/.config/DrWakeelPOS/drwakeel_pos.db` |

The exact path is shown on the **Backup** tab inside the app.

---

## Automatic migration from old JSON

On the very first launch after upgrading, if `drwakeel_pos_data.json` exists in
the same userData folder, the app will:

1. Parse the JSON file
2. Import all medicines, sales, stock log, and settings into SQLite
3. Verify the import counts match
4. Create a backup copy: `drwakeel_pos_data_backup.json`
5. Mark migration as done (never repeats)

The original `drwakeel_pos_data.json` is **never deleted automatically**.

---

## Daily backup

Every day on first launch, a copy of the database is saved to:

```
<userData>/backup/YYYY-MM-DD-drwakeel_pos.db
```

These are standard SQLite files — open them with any SQLite viewer
(DB Browser for SQLite, DBeaver, etc.) to inspect or recover data.

You can also export a `.json` backup from the **Backup** tab inside the app.

---

## Building for distribution

```bash
# Windows installer (.exe)
npm run build-win

# macOS disk image (.dmg)
npm run build-mac

# Linux AppImage
npm run build-linux
```

> **Important for builds:** `electron-builder` must include `node_modules` in
> the ASAR archive for `better-sqlite3` to work. The `package.json` `build.files`
> array is already configured for this.

---

## Database schema

```sql
medicines   — all medicine records (soft-delete via is_deleted flag)
sales       — completed sales, with patient info
sale_items  — line items per sale (FK → sales)
stock_log   — all stock movements (SALE, RESTOCK, EDIT)
settings    — key/value store (pharmacy name, invoice counter, etc.)
```

Indexes on `medicines(name)`, `patients(name)`, `sales(created_at)`, `sales(invoice)`.

---

## Capacity

Tested design supports:
- **100,000+** medicine records
- **100,000+** sales records
- **10,000+** medicines in active inventory

SQLite with WAL mode handles this comfortably on any modern PC.

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| `Cannot find module 'better-sqlite3'` | Run `npm install` then `npm run rebuild` |
| App crashes on startup | Delete `drwakeel_pos.db` to start fresh (data will be re-seeded with demo medicines) |
| Migration didn't run | Check that `drwakeel_pos_data.json` is in the correct userData folder |
| Build fails | Make sure `electron-rebuild` is installed: `npm install --save-dev electron-rebuild` |
