import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

let loaded = false;

/**
 * Loads environment variables without overriding variables already set in process.env.
 * Priority (highest to lowest):
 *   1. Existing process.env (shell / tests / desktop host)
 *   2. Workspace root .env
 *   3. backend/.env (fallback for missing keys)
 */
export function loadAppEnv(): void {
  if (loaded) return;
  loaded = true;

  const candidates = [
    path.resolve(__dirname, '../../../.env'),
    path.resolve(__dirname, '../../.env'),
    path.resolve(process.cwd(), '.env'),
  ];

  const seen = new Set<string>();
  for (const file of candidates) {
    const normalized = path.resolve(file);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (fs.existsSync(normalized)) {
      dotenv.config({ path: normalized, override: false });
    }
  }
}

loadAppEnv();
