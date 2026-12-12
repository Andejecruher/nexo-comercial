/**
 * Real-PostgreSQL suites connect from the host.
 *
 * `test:postgres` runs `postgres-global-setup.js` first: it creates a
 * disposable database, applies every migration and exports its URL through
 * `NEXO_POSTGRES_URL_FILE`. Reading that file here guarantees every suite uses
 * the freshly migrated database instead of the shared development one.
 *
 * Standalone runs (no global setup) keep the previous fallback to the
 * compose-mapped credentials; `backend/.env` uses the Docker hostname
 * `postgres`, which does not resolve outside the compose network.
 */
import { existsSync, readFileSync } from 'node:fs';

const urlFile = process.env.NEXO_POSTGRES_URL_FILE;
if (urlFile && existsSync(urlFile)) {
  const { testUrl } = JSON.parse(readFileSync(urlFile, 'utf8')) as { testUrl?: string };
  if (testUrl) process.env.DATABASE_URL = testUrl;
}

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgresql://nexo:secret@localhost:5432/nexocomercial';
}
