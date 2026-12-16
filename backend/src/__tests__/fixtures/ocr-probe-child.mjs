/**
 * Synthetic child used ONLY by the OCR isolation tests. It runs inside the real
 * Bubblewrap sandbox built for the OCR stage and reports what it can observe
 * through the same framed protocol the OCR child uses.
 *
 * The payload starts with `MODE:<name>`; it is not a document and never touches
 * one. It exists to prove the boundary with real processes, not mocks.
 */
import { connect } from 'node:net';
import { readFileSync, writeFileSync } from 'node:fs';

const PROTOCOL_VERSION = 1;
const OUTPUT_MAGIC = 'NOO1';

function writeFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const header = Buffer.from(
    JSON.stringify({
      version: PROTOCOL_VERSION,
      kind: 'page',
      pageNumber: 1,
      textBytes: payload.length,
      engineId: 'tesseract',
      engineVersion: '5.5.0',
      languageProfile: 'spa+eng',
      traineddataRevision: '87416418657359cb625c412a48b6e1d6d41c29bd',
      quality: {
        charCount: text.length,
        wordCount: text.trim().length === 0 ? 0 : text.trim().split(/\s+/).length,
        meanConfidenceTimes100: 9000,
        hasText: text.trim().length > 0,
      },
      rasterization: null,
      warnings: [],
    }),
    'utf8',
  );
  const prefix = Buffer.alloc(8);
  prefix.write(OUTPUT_MAGIC, 0, 'latin1');
  prefix.writeUInt32BE(header.length, 4);
  const length = Buffer.alloc(8);
  length.writeBigUInt64BE(BigInt(payload.length));
  process.stdout.write(Buffer.concat([prefix, header, length, payload]));
}

async function readPayload() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  const headerLength = buffer.readUInt32BE(4);
  const payloadStart = 8 + headerLength + 8;
  return buffer.subarray(payloadStart).toString('utf8');
}

const mode = (await readPayload()).replace(/^MODE:/, '').trim();

if (mode === 'env') {
  writeFrame(JSON.stringify({ keys: Object.keys(process.env).sort(), values: process.env }));
} else if (mode === 'fs') {
  const read = (path) => {
    try {
      return { path, read: readFileSync(path, 'utf8').slice(0, 200) };
    } catch (error) {
      return { path, error: error.code };
    }
  };
  writeFrame(
    JSON.stringify({
      home: read('/home/andejecruher/.config'),
      ssh: read('/home/andejecruher/.ssh'),
      repo: read('/home/andejecruher/Documents'),
      passwd: read('/etc/passwd'),
      tessdata: (() => {
        try {
          readFileSync('/runtime/ocr/share/tessdata/spa.traineddata');
          return 'readable';
        } catch (error) {
          return error.code;
        }
      })(),
      writeRoot: (() => {
        try {
          writeFileSync('/runtime/ocr/nexo-probe', 'x');
          return 'written';
        } catch (error) {
          return error.code;
        }
      })(),
    }),
  );
} else if (mode.startsWith('net')) {
  const port = Number(mode.split(':')[1] ?? 1);
  const result = await new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port, timeout: 800 });
    socket.on('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve('timeout');
    });
    socket.on('error', (error) => resolve(error.code ?? 'error'));
  });
  writeFrame(result);
} else if (mode === 'spawn-sleep') {
  const { spawn } = await import('node:child_process');
  spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', 'nexo-ocr-grandchild'], {
    stdio: 'ignore',
  });
  setInterval(() => undefined, 1000);
} else if (mode === 'sleep') {
  setInterval(() => undefined, 1000);
} else if (mode === 'memory') {
  const held = [];
  for (;;) held.push(new Array(1_000_000).fill('sandbox-memory-probe'));
} else {
  writeFrame('echo');
}
