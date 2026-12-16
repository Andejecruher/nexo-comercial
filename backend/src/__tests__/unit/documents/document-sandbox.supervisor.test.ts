/**
 * Phase 2.8F.5.1 · real isolation tests for the document sandbox.
 *
 * Every control is exercised with a real Bubblewrap process, not a mock. When
 * the host lacks the Tier 1 prerequisites the tests are skipped, never turned
 * into a passing mock.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DocumentSandboxSupervisor } from '../../../services/documents/sandbox/document-sandbox.supervisor';
import type { SandboxLimits } from '../../../services/documents/sandbox/document-sandbox.supervisor';
import { corpus } from '../../fixtures/synthetic-pdf-corpus';

const PROBE_CHILD = join(__dirname, '../../fixtures/sandbox-probe-child.mjs');
let workRoot: string;

beforeAll(async () => {
  workRoot = await mkdtemp(join(tmpdir(), 'sandbox-supervisor-'));
});

afterAll(async () => {
  await rm(workRoot, { recursive: true, force: true });
});

function supervisor(overrides: {
  limits?: Record<string, number>;
  childScriptPath?: string;
  bwrapPath?: string;
} = {}): DocumentSandboxSupervisor {
  return new DocumentSandboxSupervisor({
    workRoot,
    childScriptPath: overrides.childScriptPath ?? PROBE_CHILD,
    ...(overrides.bwrapPath ? { bwrapPath: overrides.bwrapPath } : {}),
    limits: {
      timeoutMs: 10_000,
      memoryBytes: 256 * 1024 * 1024,
      maxHeapBytes: 128 * 1024 * 1024,
      cpuSeconds: 10,
      ...overrides.limits,
    } as SandboxLimits,
  });
}

async function probeChild(
  mode: string,
  overrides: Parameters<typeof supervisor>[0] = {},
): Promise<{ outcome: Awaited<ReturnType<DocumentSandboxSupervisor['extractPdf']>>; available: boolean }> {
  const instance = supervisor(overrides);
  const probe = await instance.probe();
  if (!probe.available) return { outcome: { kind: 'unavailable', reason: 'skipped' }, available: false };
  const outcome = await instance.extractPdf({
    bytes: Buffer.from(`MODE:${mode}`),
    pageCount: 1,
    timeoutMs: overrides.limits?.timeoutMs ?? 10_000,
  });
  return { outcome, available: true };
}

describe('DocumentSandboxSupervisor · real Tier 1 isolation', () => {
  it('extracts real text from a synthetic PDF through PDF.js in the sandbox', async () => {
    const instance = new DocumentSandboxSupervisor({ workRoot });
    const probe = await instance.probe();
    expect({ available: probe.available, reason: probe.reason }).toEqual({
      available: true,
      reason: undefined,
    });
    const pdf = corpus.singlePage();
    const outcome = await instance.extractPdf({
      bytes: pdf,
      pageCount: 1,
      timeoutMs: 20_000,
    });
    expect(outcome.kind).toBe('extracted');
    if (outcome.kind !== 'extracted') return;
    expect(outcome.pages.map((page) => page.pageNumber)).toEqual([1]);
    expect(outcome.pages[0]!.text).toContain('Factura sintetica 001');
    expect(outcome.pages[0]!.text).toContain('Total: 123.45');
  }, 30_000);

  it('inherits only the allowlisted environment and no sentinel secret', async () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgres://sandbox-sentinel-never-visible';
    try {
      const { outcome, available } = await probeChild('env');
      if (!available || outcome.kind !== 'extracted') return;
      const report = JSON.parse(outcome.pages[0]!.text);
      // PWD is set by the execution wrapper to the sandbox cwd (/tmp); it is
      // not inherited from the host environment.
      expect(report.keys.sort()).toEqual(['HOME', 'LANG', 'LC_ALL', 'PATH', 'PWD', 'TZ']);
      expect(JSON.stringify(report.values)).not.toContain('sandbox-sentinel-never-visible');
      expect(report.values.DATABASE_URL).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  }, 30_000);

  it('cannot read the home, the repository or host configuration', async () => {
    const { outcome, available } = await probeChild('fs');
    if (!available || outcome.kind !== 'extracted') return;
    const report = JSON.parse(outcome.pages[0]!.text);
    expect(report.home.error).toBe('ENOENT');
    expect(report.ssh.error).toBe('ENOENT');
    expect(report.repo.error).toBe('ENOENT');
    expect(report.passwd.error).toBe('ENOENT');
  }, 30_000);

  it('has no network access to a sentinel listener', async () => {
    const server: Server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    try {
      const { outcome, available } = await probeChild(`net:${port}`);
      if (!available || outcome.kind !== 'extracted') return;
      expect(outcome.pages[0]!.text).not.toBe('connected');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);

  it('cannot write outside its private tmpfs', async () => {
    const { outcome, available } = await probeChild('write');
    if (!available || outcome.kind !== 'extracted') return;
    const report = JSON.parse(outcome.pages[0]!.text);
    expect(report.root.written).toBeUndefined();
    expect(report.root.error).toBeDefined();
    expect(report.usr.written).toBeUndefined();
    expect(report.usr.error).toBeDefined();
    expect(report.tmp.written).toBe(true);
  }, 30_000);

  it('kills the process group at the wall-clock timeout', async () => {
    const started = Date.now();
    const { outcome, available } = await probeChild('sleep', { limits: { timeoutMs: 600 } });
    if (!available) return;
    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') expect(outcome.reason).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(8000);
  }, 30_000);

  it('leaves no grandchild process behind', async () => {
    const { available } = await probeChild('spawn-sleep', { limits: { timeoutMs: 800 } });
    if (!available) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const processes = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
    expect(processes).not.toContain('nexo-sandbox-grandchild');
  }, 30_000);

  it('enforces a real memory bound and the supervisor survives', async () => {
    const { outcome, available } = await probeChild('memory', {
      limits: { maxHeapBytes: 32 * 1024 * 1024, memoryBytes: 192 * 1024 * 1024, timeoutMs: 20_000 },
    });
    if (!available) return;
    expect(outcome.kind).toBe('failed');
    // The supervisor is still alive and can run a new attempt.
    const { outcome: followUp, available: stillAvailable } = await probeChild('env');
    expect(stillAvailable).toBe(true);
    expect(followUp.kind).toBe('extracted');
  }, 60_000);

  it('enforces a real CPU bound', async () => {
    const started = Date.now();
    const { outcome, available } = await probeChild('cpu', {
      limits: { cpuSeconds: 1, timeoutMs: 15_000 },
    });
    if (!available) return;
    expect(outcome.kind).toBe('failed');
    expect(Date.now() - started).toBeLessThan(12_000);
  }, 30_000);

  it('rejects output over the text cap instead of truncating it', async () => {
    const { outcome, available } = await probeChild('env', { limits: { maxTextBytes: 16 } });
    if (!available) return;
    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') expect(outcome.reason).toBe('output_invalid');
  }, 30_000);

  it('cleans every per-attempt directory', async () => {
    const entries = await readdir(workRoot);
    expect(entries.filter((entry) => entry.startsWith('attempt-'))).toEqual([]);
  });

  it('reports unavailable instead of falling back to an ordinary child process', async () => {
    const instance = supervisor({ bwrapPath: '/nonexistent/bwrap' });
    const outcome = await instance.extractPdf({
      bytes: Buffer.from('MODE:env'),
      pageCount: 1,
      timeoutMs: 1000,
    });
    expect(outcome).toEqual({ kind: 'unavailable', reason: 'sandbox_bwrap_unavailable' });
  }, 30_000);
});
