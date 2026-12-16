#!/usr/bin/env node
/**
 * Phase 2.8F.5.2 · builds the local document OCR runtime.
 *
 * BUILD-TIME ONLY. It is never invoked while a document is processed: the
 * supervisor mounts the resulting read-only tree inside the sandbox and the
 * child never downloads anything.
 *
 * It assembles, under `.document-runtime/` (gitignored):
 *
 *   canvas/            authorized @napi-rs/canvas package + its Linux binary
 *   ocr/bin/tesseract  pinned engine (OS package, no npm engine)
 *   ocr/lib/           libtesseract, libleptonica and the missing GIF runtime
 *   ocr/share/tessdata tessdata_fast spa/eng at a pinned revision + configs
 *
 * Every artifact is pinned by URL, size and SHA-256. A mismatch aborts the
 * build instead of producing an unverified runtime.
 *
 * Usage: node backend/scripts/prepare-document-ocr-runtime.mjs
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND = join(HERE, '..');
const RUNTIME = process.env.NEXO_DOCUMENT_RUNTIME_DIR ?? join(BACKEND, '.document-runtime');
const MIRROR = process.env.NEXO_APT_MIRROR ?? 'http://apt.pop-os.org/ubuntu';
const CACHE = join(RUNTIME, '.cache');

/** OS packages: the only engine distribution authorized in this environment. */
const DEB_ARTIFACTS = [
  { file: 'tesseract-ocr_5.5.0-1build1_amd64.deb', path: 'pool/universe/t/tesseract/tesseract-ocr_5.5.0-1build1_amd64.deb', sha256: 'b3c3dc68fdc96ddad655f523194bc2a84c243648cffb9dc6a734877acc31ede8', bytes: 331084 },
  { file: 'libtesseract5_5.5.0-1build1_amd64.deb', path: 'pool/universe/t/tesseract/libtesseract5_5.5.0-1build1_amd64.deb', sha256: '67a4c0589b2178ea82db69cb83d0fdcee21f3e509b52819fcc359d8461555d6d', bytes: 1382526 },
  { file: 'libleptonica6_1.86.0-1_amd64.deb', path: 'pool/universe/l/leptonlib/libleptonica6_1.86.0-1_amd64.deb', sha256: '02cf6d56ec1b2b906a4039e93119ba04a56098efb775ca7c5791528a41ec43f0', bytes: 1158536 },
  { file: 'libgif7_5.2.2-1ubuntu3.2_amd64.deb', path: 'pool/main/g/giflib/libgif7_5.2.2-1ubuntu3.2_amd64.deb', sha256: 'fce81875eaab4e01ca97ed7de1cc41e3ab589a09beb95b09c8ddd2caf2581284', bytes: 34680 },
];

const TESSDATA_REVISION = '87416418657359cb625c412a48b6e1d6d41c29bd';
const TESSDATA_BASE = `https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/${TESSDATA_REVISION}`;
const MODEL_ARTIFACTS = [
  { file: 'spa.traineddata', url: `${TESSDATA_BASE}/spa.traineddata`, sha256: '6f2e04d02774a18f01bed44b1111f2cd7f3ba7ac9dc4373cd3f898a40ea6b464', bytes: 2294433 },
  { file: 'eng.traineddata', url: `${TESSDATA_BASE}/eng.traineddata`, sha256: '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2', bytes: 4113088 },
];

const PINNED_ENGINE_VERSION = '5.5.0';

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

async function download(url, expectedSha, expectedBytes) {
  const name = new URL(url).pathname.split('/').pop();
  const cached = join(CACHE, name);
  if (existsSync(cached)) {
    const bytes = readFileSync(cached);
    if (sha256(bytes) === expectedSha && bytes.length === expectedBytes) return cached;
    rmSync(cached, { force: true });
  }
  console.log(`download ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`download failed ${response.status} for ${url}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length !== expectedBytes) {
    throw new Error(`size mismatch for ${url}: ${buffer.length} != ${expectedBytes}`);
  }
  if (sha256(buffer) !== expectedSha) throw new Error(`sha256 mismatch for ${url}`);
  writeFileSync(cached, buffer);
  return cached;
}

function extractDeb(deb, target) {
  mkdirSync(target, { recursive: true });
  execFileSync('dpkg-deb', ['-x', deb, target], { stdio: 'inherit' });
}

async function buildOcrRuntime() {
  const ocr = join(RUNTIME, 'ocr');
  rmSync(ocr, { recursive: true, force: true });
  const extraction = join(RUNTIME, '.deb-extract');
  rmSync(extraction, { recursive: true, force: true });
  mkdirSync(join(ocr, 'bin'), { recursive: true });
  mkdirSync(join(ocr, 'lib'), { recursive: true });
  mkdirSync(join(ocr, 'share', 'tessdata'), { recursive: true });

  for (const artifact of DEB_ARTIFACTS) {
    const deb = await download(`${MIRROR}/${artifact.path}`, artifact.sha256, artifact.bytes);
    extractDeb(deb, extraction);
  }

  copyFileSync(join(extraction, 'usr/bin/tesseract'), join(ocr, 'bin/tesseract'));
  const libSource = join(extraction, 'usr/lib/x86_64-linux-gnu');
  for (const [source, target] of [
    ['libtesseract.so.5.0.5', 'libtesseract.so.5'],
    ['libleptonica.so.6.0.0', 'libleptonica.so.6'],
  ]) {
    copyFileSync(join(libSource, source), join(ocr, 'lib', target));
  }
  for (const entry of ['libgif.so.7', 'libgif.so.7.1.1']) {
    if (existsSync(join(libSource, entry))) copyFileSync(join(libSource, entry), join(ocr, 'lib', entry));
  }

  cpSync(join(extraction, 'usr/share/tesseract-ocr/5/tessdata/configs'), join(ocr, 'share/tessdata/configs'), { recursive: true });
  const tessconfigs = join(extraction, 'usr/share/tesseract-ocr/5/tessdata/tessconfigs');
  if (existsSync(tessconfigs)) cpSync(tessconfigs, join(ocr, 'share/tessdata/tessconfigs'), { recursive: true });

  for (const model of MODEL_ARTIFACTS) {
    const file = await download(model.url, model.sha256, model.bytes);
    copyFileSync(file, join(ocr, 'share/tessdata', model.file));
  }

  rmSync(extraction, { recursive: true, force: true });

  // Reproducible proof: the assembled engine must report the pinned version.
  const output = execFileSync(join(ocr, 'bin/tesseract'), ['--version'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      LD_LIBRARY_PATH: join(ocr, 'lib'),
      TESSDATA_PREFIX: join(ocr, 'share/tessdata'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const match = /tesseract\s+(\d+\.\d+\.\d+)/.exec(output);
  if (!match || match[1] !== PINNED_ENGINE_VERSION) {
    throw new Error(`unexpected tesseract version: ${output.split('\n')[0]}`);
  }
  console.log(`tesseract ${match[1]} verified`);
}

function buildCanvasRuntime() {
  const require = createRequire(join(BACKEND, 'package.json'));
  const canvasPackage = dirname(require.resolve('@napi-rs/canvas/package.json'));
  const canvas = join(RUNTIME, 'canvas');
  rmSync(canvas, { recursive: true, force: true });
  mkdirSync(canvas, { recursive: true });
  cpSync(canvasPackage, canvas, { recursive: true });
  const canvasRequire = createRequire(join(canvasPackage, 'package.json'));
  const platformPackage = dirname(
    canvasRequire.resolve('@napi-rs/canvas-linux-x64-gnu/package.json'),
  );
  const target = join(canvas, 'node_modules/@napi-rs/canvas-linux-x64-gnu');
  mkdirSync(target, { recursive: true });
  cpSync(platformPackage, target, { recursive: true });
  console.log('canvas runtime staged');
}

async function main() {
  if (process.env.NODE_ENV === 'production' && process.env.NEXO_ALLOW_RUNTIME_BUILD !== '1') {
    throw new Error('refusing to build the document OCR runtime in production without NEXO_ALLOW_RUNTIME_BUILD=1');
  }
  mkdirSync(CACHE, { recursive: true });
  buildCanvasRuntime();
  await buildOcrRuntime();
  console.log(`document OCR runtime ready at ${RUNTIME}`);
}

await main();
