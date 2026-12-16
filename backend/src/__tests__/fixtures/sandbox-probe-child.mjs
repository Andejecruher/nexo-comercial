/**
 * Synthetic child used ONLY by the sandbox isolation tests. It runs inside the
 * real Bubblewrap sandbox and reports what it can observe through the same
 * framed protocol the parser uses. It never touches a real document.
 *
 * The "document" payload starts with `MODE:<name>` so one file can exercise
 * several controls without weakening the supervisor's fixed command line.
 */
import { connect } from 'node:net';
import { readFileSync, writeFileSync } from 'node:fs';

const PROTOCOL_VERSION = 1;
const OUTPUT_MAGIC = 'NDO1';

function writeFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const header = Buffer.from(
    JSON.stringify({
      version: PROTOCOL_VERSION,
      kind: 'page',
      pageNumber: 1,
      textBytes: payload.length,
      extractorId: 'pdfjs',
      extractorVersion: '6.5.438',
      warnings: [],
      quality: { charCount: text.length, itemCount: 1, hasText: text.trim().length > 0 },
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
} else if (mode === 'write') {
  const attempt = (path) => {
    try {
      writeFileSync(path, 'sandbox-write-probe');
      return { path, written: true };
    } catch (error) {
      return { path, error: error.code };
    }
  };
  writeFrame(
    JSON.stringify({
      root: attempt('/nexo-sandbox-probe'),
      usr: attempt('/usr/nexo-sandbox-probe'),
      tmp: attempt('/tmp/nexo-sandbox-probe'),
    }),
  );
} else if (mode === 'memory') {
  const held = [];
  for (;;) held.push(new Array(1_000_000).fill('sandbox-memory-probe'));
} else if (mode === 'cpu') {
  for (;;) {
    // Busy loop bounded by RLIMIT_CPU.
  }
} else if (mode === 'sleep') {
  setInterval(() => undefined, 1000);
} else if (mode === 'spawn-sleep') {
  const { spawn } = await import('node:child_process');
  spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', 'nexo-sandbox-grandchild'], {
    stdio: 'ignore',
  });
  setInterval(() => undefined, 1000);
} else {
  writeFrame('echo');
}
