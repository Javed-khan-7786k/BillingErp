# SHRI BALAJI — Challan & Billing Software (Marg / Tally Style)

Production-grade offline-first Challan & Billing system for Indian trading and wholesale shops.
**Stack:** C++17 Win32 + CEF | React + Vite + Tailwind | Node.js + Express + Built-in SQLite (`node:sqlite`)

---

## Folder Structure

```
BILLING SOFTWARE/
├── shared/          # Pure TypeScript paise math, GST split, round-off, Indian words, FY helpers
├── backend/         # Express + TypeScript + node:sqlite (WAL) + PDFKit + ESC/P engine + Vitest
├── frontend/        # React + TypeScript + Tailwind CSS (Vite) + English/Hindi i18n
└── native-cef/      # C++17 Win32 + CEF native desktop host + winspool.drv RAW ESC/P printer bridge
```

---

## Quick Start (Zero External DB / Zero Prisma)

1. **Install dependencies & build**:
   ```bash
   npm install
   npm run build
   ```
2. **Run backend & frontend together** (one command; auto-creates `backend/data/balaji-billing.db` and seeds Challan `A000696` on first start):
   ```bash
   npm run dev             # Starts Backend (:4000) + Frontend (:5173)
   ```
   Login: `owner / owner123` (Owner) or `operator / oper123` (Operator).

3. **Run unit tests**:
   ```bash
   npm test
   ```

---

## Building the C++ Win32 + CEF Desktop App

1. **Fetch CEF Windows x64 SDK**:
   ```bash
   npm run cef:fetch
   ```
2. **Compile C++ Win32 + CEF binary** (from Developer PowerShell for VS / MSVC):
   ```bash
   npm run build
   npm run cef:configure
   npm run cef:build
   ```
3. **Launch**:
   - Production: `native-cef\build\Release\ShriBalajiBilling.exe`
   - Dev mode (`:5173`): `native-cef\build\Release\ShriBalajiBilling.exe --dev`

---

## Keyboard Shortcuts

| Key | Action |
|---|---|
| `Enter` | Move to next cell (adds new row at end of grid) |
| `F2` | Insert new item row |
| `F5` | Save Challan |
| `F9` | Save Challan & open Print Preview |
| `Ctrl + K` | Open searchable command palette |
| `Ctrl + /` | Open contextual shortcut help |
| `Ctrl + F` | Focus the current page search field, where available |
| `Ctrl + S` | Use the current screen's normal save action, where available |
| `Escape` | Close the active dialog, command palette, or help overlay |
| `F2` | Add a new record on master/list screens; adds an item row in Challan Entry |
| `Arrow Up/Down`, `Enter` | Navigate and open selected rows on supported lists |

---

## Backup & Restore

- **Automatic backups:** Timestamped `VACUUM INTO` backups (`backup-YYYYMMDD-HHmmss.db`) are saved in `<dataDir>/backups/` on startup (if the last backup is over 12 hours old) and on graceful shutdown. The last 30 backups are retained automatically.
- **Manual backup & extra copy:** Owners can run, list, and download backups from **Settings → Database Backup & Extra Copy**, and configure an optional extra copy directory (for example, a USB pen drive).
- **Restore procedure:**
  1. Stop the Shri Balaji Billing application (and ensure no `node.exe` backend process is running).
  2. Locate your live database folder:
     - Desktop app: `%LOCALAPPDATA%\ShriBalajiBilling\`
     - Development server: `backend\data\`
  3. Rename or move the existing `balaji-billing.db` (and any `balaji-billing.db-wal` / `balaji-billing.db-shm` files) to a safe temporary folder.
  4. Copy the chosen `backups\backup-YYYYMMDD-HHmmss.db` file into the data folder and rename it to `balaji-billing.db`.
  5. Start the application and verify your recent bills/ledgers. Startup automatically runs `PRAGMA integrity_check`.
