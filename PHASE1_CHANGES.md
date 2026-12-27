# Shri Balaji Billing Software — Changes Log (Setup Fix + Phase 1)

Is document me ab tak kiye gaye saare changes ki complete file-by-file list aur implementation details di gayi hain.

---

## 0. Workspace Build Fix (`@balaji/shared` Auto-Build)

- **[package.json](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/package.json)**
  - **Problem:** `npm i` ke baad `@balaji/shared/dist/index.js` compile nahi hota tha, jisse `npm run seed`, `npm run dev`, ya `npm test` par `MODULE_NOT_FOUND` error aata tha.
  - **Fix:** Root `package.json` ke `scripts` me `"predev"`, `"pretest"`, `"preseed"`, aur `"postinstall"` hooks add kiye jo `"npm run build:shared"` run karte hain.

---

## 1. Shared Package

- **[shared/src/types.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/shared/src/types.ts)**
  - `ShopSettingsDTO` interface me optional `backupCopyDir?: string` field add kiya gaya (extra backup copy folder path store karne ke liye).

---

## 2. Backend Core, Security, Validation, Idempotency & Backup

- **[backend/package.json](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/package.json)** & **[package-lock.json](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/package-lock.json)**
  - `express-rate-limit` (`^8.7.6`) install kiya gaya login rate-limiting ke liye.

- **[backend/src/lib/db.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/lib/db.ts)**
  - `resolveDbPath()` aur `getDataDir()` add/export kiye gaye (`file::memory:` aur `:memory:` support ke saath).
  - `node:sqlite` ko `process.getBuiltinModule('node:sqlite')` se load kiya gaya taaki Vitest, `tsx`, aur `tsc` teeno me cleanly chale.
  - `closeDb()` add kiya gaya jo shutdown par `PRAGMA wal_checkpoint(TRUNCATE)` run karke DB connection close karta hai.
  - `checkDbIntegrity()` add kiya gaya (`PRAGMA integrity_check`).
  - Schema updates:
    - `User` table me `mustChangePassword INTEGER NOT NULL DEFAULT 0` column add kiya (`ensureColumn` ke through existing DBs me bhi safely add hota hai).
    - `ShopSettings` table me `backupCopyDir TEXT NOT NULL DEFAULT ''` column add kiya.
    - Naya `IdempotencyKey` table (`key`, `userId`, `method`, `path`, `statusCode`, `responseJson`, `createdAt`) aur index `idx_idempotency_created` add kiya.

- **[backend/src/lib/auth.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/lib/auth.ts)**
  - Hardcoded JWT secret fallback hata diya gaya.
  - `getJwtSecret()`: Agar `JWT_SECRET` env variable missing hai, to 64-byte random hex secret generate karke DB folder ke paas `jwt.secret` file (mode `0o600`) me save karta hai aur reuse karta hai (in-memory DB ke liye process-level ephemeral secret use hota hai).
  - `requireAuth`:
    - `?token=` query-string auth hata diya gaya; ab sirf `Authorization: Bearer <token>` header accept hota hai.
    - Har request par DB se user record (`SELECT id, username, name, role, isActive, deletedAt, mustChangePassword FROM User WHERE id = ?`) load hota hai.
    - Agar user deleted ya inactive hai to `401` reject hota hai, aur `role` / `mustChangePassword` hamesha DB se liye jaate hain (token se nahi).
  - `resetAuthSecretCacheForTests()` helper add kiya gaya.

- **[backend/src/lib/validation.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/lib/validation.ts)** *(New File)*
  - `isValidDateString()` & `validDateStringSchema`: `YYYY-MM-DD` aur ISO date strings validate karta hai; invalid calendar dates (jaise `2026-02-30` ya `"Invalid Date"`) ko reject karta hai.
  - `parseQueryDateRange()`: Sabhi `from`/`to` query filters ko validate karke invalid date par HTTP `400` throw karta hai.
  - `positiveQtySchema` & `safeQtyToMilli()`: Positive quantity (max 3 decimals, `> 0`, `<= 1,000,000` units) validate karta hai aur `qtyToMilli` errors ko HTTP `400` me convert karta hai.
  - Paise & discount bounds: `MAX_PAISE` (`10_000_000_000`), `MIN_PAISE`, `nonNegativePaiseSchema`, `positivePaiseSchema`, `signedPaiseSchema`, `discPctBpsSchema` (`0..10000`), `gstPctBpsSchema` (`0..5000`).

- **[backend/src/lib/idempotency.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/lib/idempotency.ts)** *(New File)*
  - `extractIdempotencyKey()`: `Idempotency-Key` header read & validate karta hai (max 128 chars).
  - `cleanupExpiredIdempotencyKeys()`: 24 ghante se purani keys automatically delete karta hai.
  - `runIdempotentTx()`: Same `withTx` (`BEGIN IMMEDIATE`) transaction me key check aur response save karta hai; repeat request par duplicate write kiye bina original response return karta hai.

- **[backend/src/lib/backup.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/lib/backup.ts)** *(New File)*
  - `createBackup()`: `VACUUM INTO` se `<dataDir>/backups/backup-YYYYMMDD-HHmmss.db` file banata hai.
  - `pruneOldBackups()`: Last 30 backups rakhta hai, usse purane delete karta hai.
  - Extra copy folder: Agar `ShopSettings.backupCopyDir` configured hai to wahan bhi backup file copy karta hai (fail hone par primary backup ko fail nahi karta, warning return/log karta hai).
  - `runStartupBackupAndIntegrityCheck()`: Server startup par `PRAGMA integrity_check` chalata hai (agar `"ok"` na ho to loud `console.error` log karta hai) aur agar last backup 12 ghante se purana hai (ya koi backup nahi hai) to auto-backup banata hai.
  - `listBackups()` aur `resolveSafeBackupFilePath()` (strict filename regex + path traversal protection).

- **[backend/src/lib/seed.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/lib/seed.ts)**
  - Seeded default users (`owner` aur `operator`) ko `mustChangePassword = 1` ke saath insert kiya gaya taaki first login par password change mandatory ho.

- **[backend/src/services/billing.service.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/services/billing.service.ts)**
  - `mapSettingsRow()` me `backupCopyDir` map kiya.
  - `createChallanTx()` aur `convertChallansToInvoiceTx()` ko `runIdempotentTx` me wrap kiya (`idempotencyKey` support ke saath).
  - `billDate` aur `calculateBill()` (`qtyToMilli`) errors ko HTTP `400` par map kiya.

---

## 3. Backend Routes, Error Handler & Graceful Shutdown

- **[backend/src/app.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/app.ts)**
  - `/api/backup` route mount kiya.
  - Localhost-only `POST /api/internal/shutdown` endpoint add kiya jo `x-internal-shutdown-token` ko `crypto.timingSafeEqual` se verify karta hai.
  - Central error handler update kiya:
    - `ZodError` -> HTTP `400` (`details` ke saath)
    - `RangeError` (invalid dates) -> HTTP `400`
    - SQLite `UNIQUE constraint failed` -> HTTP `409` friendly message (`Username already exists`, etc.)
    - `Invalid qty` errors -> HTTP `400`
    - `status >= 500` -> Real error ko unique `errorId` ke saath server log me print karta hai aur client ko sirf `{ error: "Internal server error", errorId }` bhejta hai.

- **[backend/src/index.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/index.ts)**
  - Server ko `HOST` env (default `'127.0.0.1'`) par bind kiya (`app.listen(port, host)`).
  - Startup par `runStartupBackupAndIntegrityCheck()` call kiya.
  - `SIGTERM`, `SIGINT`, aur `/api/internal/shutdown` par graceful shutdown handler add kiya: new requests accept karna band karta hai (`server.close`), shutdown backup banata hai, `closeDb()` (`wal_checkpoint(TRUNCATE)` + close) run karta hai, aur exit karta hai.

- **[backend/src/routes/auth.routes.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/routes/auth.routes.ts)**
  - `POST /api/auth/login` par `express-rate-limit` lagaya (10 attempts / 15 min per IP + username).
  - Failed logins ko bhi `AuditLog` me record kiya (`USER_NOT_FOUND`, `INACTIVE_OR_DELETED`, `INVALID_PASSWORD`).
  - Naye aur updated passwords ke liye minimum length `8` enforce ki (existing seeded users abhi bhi login kar sakte hain).
  - `POST /api/auth/change-password` add kiya (`currentPassword` verify karta hai, min 8 chars check karta hai, `mustChangePassword = 0` set karta hai, aur `AuditLog` likhta hai).
  - `PATCH /api/auth/users/:id` me last active `OWNER` ko deactivate ya demote karne se roka (`400` error).

- **[backend/src/routes/backup.routes.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/routes/backup.routes.ts)** *(New File)*
  - OWNER-only endpoints: `GET /api/backup/list`, `POST /api/backup/run`, `GET /api/backup/:file/download`.

- **[backend/src/routes/challan.routes.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/routes/challan.routes.ts)**
  - `validDateStringSchema`, `parseQueryDateRange`, `positiveQtySchema`, aur paise/discount bounds lagaye.
  - `POST /api/challans` par `Idempotency-Key` support add kiya.
  - `POST /api/challans/:id/cancel` ko `requireRole('OWNER')` kiya.

- **[backend/src/routes/invoice.routes.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/routes/invoice.routes.ts)**
  - `parseQueryDateRange`, `validDateStringSchema`, aur paise bounds lagaye.
  - `POST /api/invoices/convert` par `Idempotency-Key` support add kiya.
  - `POST /api/invoices/:id/cancel` ko `requireRole('OWNER')` kiya.

- **[backend/src/routes/payment.routes.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/routes/payment.routes.ts)**
  - `parseQueryDateRange`, `validDateStringSchema`, aur `positivePaiseSchema` lagaye.
  - `POST /api/payments` ko `runIdempotentTx` + `Idempotency-Key` ke saath update kiya.
  - `POST /api/payments/:id/cancel` ko `requireRole('OWNER')` kiya.

- **[backend/src/routes/party.routes.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/routes/party.routes.ts)**
  - `parseQueryDateRange` aur paise bounds lagaye.
  - `DELETE /api/parties/:id` ko `requireRole('OWNER')` kiya.

- **[backend/src/routes/item.routes.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/routes/item.routes.ts)**
  - Paise, GST, aur stock quantity bounds lagaye.
  - `DELETE /api/items/:id` ko `requireRole('OWNER')` kiya.

- **[backend/src/routes/stock.routes.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/routes/stock.routes.ts)**
  - `positiveQtySchema` aur `safeQtyToMilli` use kiya (invalid quantity par HTTP `400`).
  - `POST /api/stock/adjust` ko `requireRole('OWNER')` kiya.

- **[backend/src/routes/report.routes.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/routes/report.routes.ts)**
  - Date filtering ke liye `parseQueryDateRange` use kiya (invalid dates par `400`).

- **[backend/src/routes/settings.routes.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/routes/settings.routes.ts)**
  - `PUT /api/settings` me `backupCopyDir` save karne ka support add kiya.

---

## 4. Native CEF C++ Host

- **[native-cef/src/backend_launcher.h](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/native-cef/src/backend_launcher.h)** & **[native-cef/src/backend_launcher.cpp](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/native-cef/src/backend_launcher.cpp)**
  - Har launch par random hex `INTERNAL_SHUTDOWN_TOKEN` generate karke backend process ko env me pass kiya (alongside `HOST=127.0.0.1`).
  - `Stop()` me `TerminateProcess` se pehle Winsock ke zariye `POST http://127.0.0.1:<port>/api/internal/shutdown` call karke up to 5 seconds graceful exit ka wait kiya.

---

## 5. Frontend Changes

- **[frontend/src/lib/api.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/lib/api.ts)**
  - `getApiUrlWithToken()` remove kiya gaya (ab saare authenticated downloads `apiFetchBlob` + `Authorization: Bearer` use karte hain).

- **[frontend/src/context/AuthContext.tsx](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/context/AuthContext.tsx)** & **[frontend/src/App.tsx](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/App.tsx)**
  - `AuthUser` me `mustChangePassword` aur `changePassword()` method add kiya.
  - Agar `user.mustChangePassword` true ho to `ForceChangePasswordView` screen show hoti hai jab tak user apna default password change na kar le.

- **[frontend/src/pages/SettingsPage.tsx](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/pages/SettingsPage.tsx)**
  - Sabhi users ke liye **Change Password** card add kiya.
  - OWNER-only **Database Backup & Extra Copy** section add kiya (Run Backup Now, backup list, `apiFetchBlob` download, aur extra copy folder path).
  - User management table me role switch (`OWNER`/`OPERATOR`) aur Active/Disabled toggle add kiya, aur naye user ke password par `minLength={8}` lagaya.

- **[frontend/src/pages/ChallanEntryPage.tsx](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/pages/ChallanEntryPage.tsx)**
  - Har form submission attempt ke liye `Idempotency-Key` (`submitKeyRef`) bheja gaya aur saving ke dauran Save / F5 / F9 disabled rakhe.

- **[frontend/src/pages/ChallanListPage.tsx](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/pages/ChallanListPage.tsx)**
  - Invoice conversion par `Idempotency-Key` (`convertKeyRef`) bheja gaya.
  - Operator ke liye Challan Cancel button disable kiya gaya (`Owner permission required` tooltip ke saath).

- **[frontend/src/pages/InvoiceListPage.tsx](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/pages/InvoiceListPage.tsx)**
  - Operator ke liye Invoice Cancel button disable kiya gaya (`Owner permission required` tooltip ke saath).

- **[frontend/src/pages/PartyPage.tsx](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/pages/PartyPage.tsx)**
  - Operator ke liye Party Delete button disable kiya gaya (`Owner permission required` tooltip ke saath).

- **[frontend/src/pages/ItemPage.tsx](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/pages/ItemPage.tsx)**
  - Operator ke liye Item Delete button disable kiya gaya (`Owner permission required` tooltip ke saath).

- **[frontend/src/pages/StockPage.tsx](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/pages/StockPage.tsx)**
  - Operator ke liye Stock Entry / Adjust button disable kiya gaya aur visible `Owner permission required` message dikhaya gaya.

- **[frontend/src/pages/LedgerPage.tsx](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/pages/LedgerPage.tsx)**
  - Payment/Receipt submit par `Idempotency-Key` (`payKeyRef`) aur in-flight save disable lagaya.
  - Operator ke liye Payment Voucher Cancel button disable kiya gaya (`Owner permission required` tooltip ke saath).

- **[frontend/src/i18n/translations.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/frontend/src/i18n/translations.ts)**
  - English aur Hindi dono me `ownerOnly`, Change Password, aur Backup UI strings add ki gayi.

---

## 6. Tests & Documentation

- **[backend/src/__tests__/phase1.test.ts](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/backend/src/__tests__/phase1.test.ts)** *(New File)*
  - 8 isolated SQLite integration tests likhe gaye jo verify karte hain:
    1. JWT secret auto-generation & persistence + `?token=` rejection + DB user/role check
    2. Login rate limiter (`429`) + failed login `AuditLog` + min 8-char password & `change-password`
    3. Last active `OWNER` deactivation/demotion protection
    4. OWNER-only vs OPERATOR role permissions
    5. Date/quantity/paise validation (`400`, never `500`) & `UNIQUE` conflict (`409`)
    6. `Idempotency-Key` replay safety on challan, payment, aur invoice convert
    7. `VACUUM INTO` backups, extra copy dir, 30-backup retention, path traversal check, OWNER-only backup API, aur `PRAGMA integrity_check`
    8. `/api/internal/shutdown` token guard aur `500` error masking with `errorId`

- **[README.md](file:///e:/BILLING%20SOFTWAREabhi%20karunggaa/README.md)**
  - Automatic/manual backups aur step-by-step DB restore procedure document kiya gaya.

---

## 7. Build & Test Verification Status

- `npm.cmd run build` (`@balaji/shared`, `@balaji/backend`, `@balaji/frontend`): **Passed**
- `npm.cmd test` (`backend` Vitest — `money.test.ts` 7, `print.test.ts` 3, `phase1.test.ts` 8): **18 / 18 Passed**
- `npm.cmd test --workspace=frontend` (`keyboard.test.ts` 2): **2 / 2 Passed**
- `native-cef` C++ compilation (`npm run cef:build`): **Not run in this step**
