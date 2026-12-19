#!/usr/bin/env node
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { Storage } from '@google-cloud/storage';
import { createHash } from 'node:crypto';
import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

/**
 * Moves tenant branding logos from local disk to the public GCS bucket.
 *
 * Tenant logos now always live in GCS under `{tenantId}/branding/<assetId>.webp`.
 * Old rows may still point to `tenants/<tenantId>/branding/<assetId>.webp`, the
 * key used by the former local-disk driver (files at
 * `<dir>/tenants/<tenantId>/branding/<assetId>.webp`).
 *
 * Dry run by default: it never writes to GCS nor changes the database unless
 * `--apply` is passed. The database update is a compare-and-swap on the exact
 * old key, so a concurrent branding save is never overwritten. Re-runnable.
 */

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const CURRENT_KEY = new RegExp(`^(${UUID})/branding/(${UUID})\\.webp$`, 'i');
const LEGACY_KEY = new RegExp(`^tenants/(${UUID})/branding/(${UUID})\\.webp$`, 'i');

const args = process.argv.slice(2);
const known = args.every(
  (arg) =>
    ['--apply', '--delete-local', '--delete-orphans'].includes(arg) || arg.startsWith('--dir='),
);
const apply = args.includes('--apply');
const deleteLocal = args.includes('--delete-local');
const deleteOrphans = args.includes('--delete-orphans');
const localRoot = path.resolve(
  args.find((arg) => arg.startsWith('--dir='))?.slice(6) ||
    process.env.TENANT_LOGO_LOCAL_DIR ||
    'storage/tenants',
);
const bucketName = process.env.GCS_PUBLIC_BUCKET || 'voz_ciudadana_public';
const USAGE =
  'Uso: node scripts/migrations/tenant-branding-local-to-gcs.mjs [--dir=storage/tenants] [--apply] [--delete-local] [--delete-orphans]';

/** Legacy keys map deterministically to the GCS object name. */
function normalizeKey(key) {
  const legacy = LEGACY_KEY.exec(key);
  if (legacy) return `${legacy[1]}/branding/${legacy[2]}.webp`;
  if (CURRENT_KEY.test(key)) return key;
  return null;
}

function md5Base64(contents) {
  return createHash('md5').update(contents).digest('base64');
}

async function listLocalLogos(root) {
  const found = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.endsWith('.webp')) found.push(full);
    }
  }
  await walk(root);
  return found;
}

async function main() {
  if (!known) throw new Error(USAGE);
  if (!process.env.DATABASE_URL) throw new Error('Falta DATABASE_URL');
  const bucket = new Storage().bucket(bucketName); // GOOGLE_APPLICATION_CREDENTIALS / ADC
  const prisma = new PrismaClient();
  const summary = {
    inspected: 0,
    alreadyMigrated: 0,
    uploaded: 0,
    updated: 0,
    missingSource: 0,
    conflicts: 0,
    invalid: 0,
    orphansFound: 0,
    orphansDeleted: 0,
    failed: 0,
  };

  try {
    const rows = await prisma.tenantBranding.findMany({
      where: { logoStorageKey: { not: null } },
      select: { tenantId: true, logoStorageKey: true },
      orderBy: { tenantId: 'asc' },
    });

    // Every local path a row could legitimately reference, for orphan detection.
    const referenced = new Set();
    for (const row of rows) {
      const key = row.logoStorageKey;
      referenced.add(path.join(localRoot, key));
      const normalized = normalizeKey(key);
      if (normalized) {
        referenced.add(path.join(localRoot, normalized));
        referenced.add(path.join(localRoot, 'tenants', normalized));
      }
    }

    for (const row of rows) {
      summary.inspected++;
      const key = row.logoStorageKey;
      const target = normalizeKey(key);
      if (!target) {
        summary.invalid++;
        console.error(`[INVALID] tenant=${row.tenantId} key=${key}`);
        continue;
      }

      const targetFile = bucket.file(target);
      const [exists] = await targetFile.exists();
      if (key === target && exists) {
        summary.alreadyMigrated++;
        continue;
      }

      const sourcePath = path.join(localRoot, key);
      let contents;
      try {
        contents = await readFile(sourcePath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        summary.missingSource++;
        console.error(`[MISSING_SOURCE] tenant=${row.tenantId} key=${key}`);
        continue;
      }
      if (contents.byteLength === 0) {
        summary.failed++;
        console.error(`[EMPTY_SOURCE] tenant=${row.tenantId} key=${key}`);
        continue;
      }

      if (exists) {
        const [remote] = await targetFile.getMetadata();
        if (remote.md5Hash !== md5Base64(contents) || Number(remote.size) !== contents.byteLength) {
          summary.conflicts++;
          console.error(`[CONFLICT] tenant=${row.tenantId} target=${target}`);
          continue;
        }
      }

      if (!apply) {
        summary.uploaded++;
        continue;
      }

      if (!exists) {
        await targetFile.save(contents, {
          resumable: false,
          validation: 'crc32c',
          preconditionOpts: { ifGenerationMatch: 0 },
          metadata: {
            contentType: 'image/webp',
            cacheControl: 'public, max-age=31536000, immutable',
          },
        });
        summary.uploaded++;
      }

      // Compare-and-swap: only this exact old key is replaced.
      const updated = await prisma.tenantBranding.updateMany({
        where: { tenantId: row.tenantId, logoStorageKey: key },
        data: { logoStorageKey: target },
      });
      if (updated.count !== 1) {
        summary.conflicts++;
        console.error(`[CAS_MISS] tenant=${row.tenantId} key=${key}`);
        continue;
      }
      summary.updated++;

      if (deleteLocal) {
        await unlink(sourcePath).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
    }

    const localFiles = await listLocalLogos(localRoot);
    for (const file of localFiles) {
      if (referenced.has(file)) continue;
      summary.orphansFound++;
      console.log(`[ORPHAN] ${path.relative(localRoot, file)}`);
      if (apply && deleteOrphans) {
        const info = await stat(file);
        if (info.isFile()) {
          await unlink(file);
          summary.orphansDeleted++;
        }
      }
    }
  } finally {
    await prisma.$disconnect();
  }

  console.log(JSON.stringify({ bucket: bucketName, dir: localRoot, apply, ...summary }));
  if (!apply && (summary.uploaded > 0 || summary.orphansFound > 0)) {
    console.log('Dry run: repetí con --apply (y opcionalmente --delete-local / --delete-orphans).');
  }
  if (summary.failed > 0 || summary.conflicts > 0 || summary.invalid > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
