/**
 * Phase 2.8F.5.1/F.5.2 · trusted sandbox supervisor for the document runtime.
 *
 * The supervisor owns the attempt: it validates the input caps, spawns the
 * isolated child, bounds its lifetime and output, kills the whole process group
 * on timeout and validates every frame the child produced. It never passes a
 * tenant, principal, credential, URL or database handle to the child.
 *
 * Stages:
 *  - text: pinned PDF.js extracts native text only (no rendering).
 *  - ocr:  pinned PDF.js renders requested pages inside the sandbox, the
 *          authorized canvas produces the image and the pinned local Tesseract
 *          engine recognizes it. Only bounded text leaves the sandbox.
 *
 * Isolation tiers (see AI_ISOLATED_DOCUMENT_RUNTIME_DESIGN.md):
 *  - Tier 1 (this file): Bubblewrap namespaces + read-only minimal mounts +
 *    per-attempt tmpfs + allowlisted environment + rlimits; memory/PID/CPU via
 *    a transient systemd cgroup scope when the host delegates it, otherwise
 *    approximate rlimits. A development host passing Tier 1 is NOT production
 *    isolation approval.
 *  - Tier 2 (production): one container per job, owned by the deployment.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DOCUMENT_LIMITS,
} from '../document-processing.contract';
import {
  SANDBOX_PROTOCOL_VERSION,
  decodeSandboxOutput,
  encodeSandboxInput,
  type SandboxDecodedPage,
  type SandboxInputHeader,
} from './document-sandbox.protocol';
import {
  OCR_ENGINE_VERSION,
  OCR_LANGUAGE_PROFILES,
  OCR_RASTER_LIMITS,
  TESSDATA_FAST_REVISION,
  DEFAULT_OCR_LANGUAGE_PROFILE,
  isOcrLanguageProfile,
  type OcrLanguageProfileId,
} from './document-ocr.catalog';
import {
  decodeOcrOutput,
  encodeOcrInput,
  type OcrDecodedPage,
  type OcrInputHeader,
  type OcrMimeType,
} from './document-ocr.protocol';

export type SandboxMemoryLimitMode = 'cgroup_systemd' | 'rlimit_approximate';

export interface SandboxProbe {
  available: boolean;
  reason?: string;
  bwrap: boolean;
  nodeVersionCompatible: boolean;
  pdfjsAvailable: boolean;
  systemdCgroup: boolean;
  memoryLimitMode: SandboxMemoryLimitMode;
  nodeVersion: string;
  /** OCR stage assets: engine binary, language models and rasterizer. */
  ocrAvailable: boolean;
  ocrReason?: string;
  canvasAvailable: boolean;
}

export interface SandboxLimits {
  maxPages: number;
  maxTextBytes: number;
  timeoutMs: number;
  memoryBytes: number;
  maxHeapBytes: number;
  cpuSeconds: number;
  maxProcesses: number;
  maxOpenFiles: number;
  maxStderrBytes: number;
  maxFrameBytes: number;
  addressSpaceBytes: number;
}

export const DEFAULT_SANDBOX_LIMITS: SandboxLimits = {
  maxPages: DOCUMENT_LIMITS.maxPages,
  maxTextBytes: DOCUMENT_LIMITS.maxNormalizedTextBytes,
  timeoutMs: DOCUMENT_LIMITS.nativeTimeoutMs,
  memoryBytes: 512 * 1024 * 1024,
  maxHeapBytes: 192 * 1024 * 1024,
  cpuSeconds: 25,
  maxProcesses: 32,
  maxOpenFiles: 64,
  maxStderrBytes: 16 * 1024,
  maxFrameBytes: 1024 * 1024,
  // V8 reserves multiple GiB of virtual address space; RLIMIT_AS is only an
  // outer guard. The heap cap and the cgroup scope are the effective limits.
  addressSpaceBytes: 3 * 1024 * 1024 * 1024,
};

/** OCR-specific bounds. Memory and CPU are larger because a rasterizer and the
 * native OCR engine run together; every other cap stays the same. */
export const DEFAULT_OCR_SANDBOX_LIMITS: SandboxLimits = {
  ...DEFAULT_SANDBOX_LIMITS,
  timeoutMs: DOCUMENT_LIMITS.ocrTimeoutMs,
  memoryBytes: 768 * 1024 * 1024,
  maxHeapBytes: 256 * 1024 * 1024,
  cpuSeconds: 110,
  maxProcesses: 48,
  maxFrameBytes: OCR_RASTER_LIMITS.maxTextBytes,
  // The rasterizer (Skia native addon) reserves more virtual address space than
  // the text-only child. RLIMIT_AS stays an outer guard; the cgroup MemoryMax
  // and the V8 heap cap are the effective limits.
  addressSpaceBytes: 6 * 1024 * 1024 * 1024,
};

export interface SandboxConfig {
  bwrapPath: string;
  systemdRunPath: string;
  nodePath: string;
  pdfjsDir: string;
  childScriptPath: string;
  workRoot: string;
  limits: SandboxLimits;
  ocrLimits: SandboxLimits;
  /** Build-time document runtime: canvas/ and ocr/ subtrees. */
  documentRuntimeDir: string;
  ocrChildScriptPath: string;
  canvasDir: string;
  ocrRuntimeDir: string;
}

export interface SandboxExtractionInput {
  bytes: Buffer;
  pageCount: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export type SandboxExtractionOutcome =
  | {
      kind: 'extracted';
      pages: SandboxDecodedPage[];
      evidence: { memoryLimitMode: SandboxMemoryLimitMode; nodeVersion: string };
    }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'failed'; reason: string; retryable: boolean; started: boolean };

export interface SandboxOcrInput {
  bytes: Buffer;
  mimeType: string;
  pageCount: number;
  pageNumbers: number[];
  languageProfile?: OcrLanguageProfileId;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface SandboxOcrEvidence {
  memoryLimitMode: SandboxMemoryLimitMode;
  nodeVersion: string;
  engineVersion: string;
  languageProfile: OcrLanguageProfileId;
  traineddataRevision: string;
}

export type SandboxOcrOutcome =
  | {
      kind: 'extracted';
      pages: OcrDecodedPage[];
      skipped: Array<{ pageNumber: number; reason: string }>;
      evidence: SandboxOcrEvidence;
    }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'failed'; reason: string; retryable: boolean; started: boolean };

const ALLOWED_ENV = {
  LANG: 'C',
  LC_ALL: 'C',
  TZ: 'UTC',
  PATH: '/usr/bin:/bin',
  HOME: '/tmp',
} as const;

const MIN_NODE = { major: 22, minor: 13 };

/**
 * Environment for the *wrapper*. In cgroup mode systemd-run needs the user bus,
 * but Bubblewrap runs with `--clearenv`, so the document child still receives
 * only ALLOWED_ENV.
 */
function wrapperEnv(mode: SandboxMemoryLimitMode): NodeJS.ProcessEnv {
  if (mode !== 'cgroup_systemd') return ALLOWED_ENV;
  return {
    ...ALLOWED_ENV,
    ...(process.env.DBUS_SESSION_BUS_ADDRESS
      ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
      : {}),
    ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {}),
  };
}

function nodeVersionCompatible(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map((part) => Number.parseInt(part, 10));
  if (major >= 24) return true;
  return major === MIN_NODE.major && minor >= MIN_NODE.minor;
}

function killGroup(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // already gone
    }
  }
}

interface SandboxStage {
  kind: 'text' | 'ocr';
  limits: SandboxLimits;
  childScriptPath: string;
  nodeScript: string;
  mountRuntime: boolean;
}

export class DocumentSandboxSupervisor {
  private readonly config: SandboxConfig;
  private probeResult?: Promise<SandboxProbe>;

  constructor(config: Partial<SandboxConfig> = {}) {
    const requestedNode = config.nodePath ?? process.execPath;
    let nodePath = requestedNode;
    try {
      nodePath = realpathSync(requestedNode);
    } catch {
      // Keep the requested path; the probe reports the incompatibility.
    }
    const documentRuntimeDir =
      config.documentRuntimeDir ?? join(__dirname, '..', '..', '..', '..', '.document-runtime');
    this.config = {
      bwrapPath: config.bwrapPath ?? '/usr/bin/bwrap',
      systemdRunPath: config.systemdRunPath ?? '/usr/bin/systemd-run',
      nodePath,
      pdfjsDir: config.pdfjsDir ?? resolvePdfjsDir(),
      childScriptPath: config.childScriptPath ?? join(__dirname, 'pdf-parser-child.mjs'),
      workRoot: config.workRoot ?? join(tmpdir(), 'nexo-document-sandbox'),
      limits: { ...DEFAULT_SANDBOX_LIMITS, ...config.limits },
      ocrLimits: { ...DEFAULT_OCR_SANDBOX_LIMITS, ...config.ocrLimits },
      documentRuntimeDir,
      ocrChildScriptPath: config.ocrChildScriptPath ?? join(__dirname, 'ocr-child.mjs'),
      canvasDir: config.canvasDir ?? join(documentRuntimeDir, 'canvas'),
      ocrRuntimeDir: config.ocrRuntimeDir ?? join(documentRuntimeDir, 'ocr'),
    };
  }

  probe(): Promise<SandboxProbe> {
    this.probeResult ??= this.probeOnce();
    return this.probeResult;
  }

  private async probeOnce(): Promise<SandboxProbe> {
    const nodeVersion = process.versions.node;
    const tesseract = join(this.config.ocrRuntimeDir, 'bin', 'tesseract');
    const tessdata = join(this.config.ocrRuntimeDir, 'share', 'tessdata');
    const canvasAvailable = existsSync(join(this.config.canvasDir, 'index.js'));
    const ocrAssetsPresent =
      existsSync(tesseract) &&
      canvasAvailable &&
      existsSync(this.config.ocrChildScriptPath) &&
      Object.values(OCR_LANGUAGE_PROFILES).every((profile) =>
        profile.models.every((model) => existsSync(join(tessdata, model.file))),
      );
    const base: SandboxProbe = {
      available: false,
      bwrap: existsSync(this.config.bwrapPath),
      nodeVersionCompatible: nodeVersionCompatible(nodeVersion),
      pdfjsAvailable: existsSync(join(this.config.pdfjsDir, 'legacy', 'build', 'pdf.mjs')),
      systemdCgroup: false,
      memoryLimitMode: 'rlimit_approximate',
      nodeVersion,
      ocrAvailable: false,
      canvasAvailable,
    };
    if (!base.bwrap) return { ...base, reason: 'sandbox_bwrap_unavailable' };
    if (!base.nodeVersionCompatible) return { ...base, reason: 'sandbox_runtime_incompatible' };
    if (!base.pdfjsAvailable) return { ...base, reason: 'sandbox_parser_unavailable' };

    const systemdCgroup = await this.probeSystemdCgroup();
    const namespaceOk = await this.probeNamespaces();
    if (!namespaceOk) {
      return { ...base, systemdCgroup, reason: 'sandbox_namespace_unavailable' };
    }
    return {
      ...base,
      available: true,
      systemdCgroup,
      memoryLimitMode: systemdCgroup ? 'cgroup_systemd' : 'rlimit_approximate',
      ocrAvailable: ocrAssetsPresent,
      ...(ocrAssetsPresent
        ? {}
        : { ocrReason: !canvasAvailable ? 'sandbox_rasterizer_unavailable' : 'sandbox_ocr_unavailable' }),
    };
  }

  private probeSystemdCgroup(): Promise<boolean> {
    if (!existsSync(this.config.systemdRunPath)) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const args = [
        '--user',
        '--scope',
        '--quiet',
        '--collect',
        '-p',
        'MemoryMax=64M',
        '-p',
        'TasksMax=16',
        '/bin/true',
      ];
      const child = spawn(this.config.systemdRunPath, args, {
        stdio: 'ignore',
        // systemd-run needs the user bus; the sandboxed child still gets a
        // cleared environment plus the explicit allowlist inside Bubblewrap.
        env: process.env,
        detached: true,
        timeout: 5000,
      });
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0));
    });
  }

  private probeNamespaces(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const args = this.namespaceArgs({
        mountRuntime: false,
        childScriptPath: this.config.childScriptPath,
        nodeScript: '/runtime/parser.mjs',
      });
      args.push(this.sandboxNodePath(), '-e', 'process.exit(0)');
      const child = spawn(this.config.bwrapPath, args, {
        stdio: 'ignore',
        env: ALLOWED_ENV,
        detached: true,
        timeout: 5000,
      });
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0));
    });
  }

  private mountArgs(stage: {
    mountRuntime: boolean;
    childScriptPath: string;
    nodeScript: string;
  }): string[] {
    const args: string[] = [];
    const bind = (source: string, target = source): void => {
      if (!existsSync(source)) return;
      args.push('--ro-bind', source, target);
    };
    for (const path of ['/usr', '/bin', '/sbin', '/lib', '/lib64']) bind(path);
    // The Node runtime may live outside /usr (for example a version manager
    // under the user's home). Only its installation directory is mounted; the
    // rest of the home directory, configuration and credentials stay absent.
    const nodeRuntime = this.nodeRuntimeMount();
    if (nodeRuntime) args.push('--ro-bind', nodeRuntime.source, nodeRuntime.target);
    bind(this.config.pdfjsDir, '/runtime/pdfjs');
    if (stage.mountRuntime) {
      bind(this.config.canvasDir, '/runtime/canvas');
      // PDF.js resolves its optional canvas peer by package name; the same
      // read-only tree is exposed where Node's resolver looks, so rendering
      // gets the real DOMMatrix/Path2D instead of a partial polyfill.
      bind(this.config.canvasDir, '/runtime/node_modules/@napi-rs/canvas');
      bind(this.config.ocrRuntimeDir, '/runtime/ocr');
    }
    bind(stage.childScriptPath, stage.nodeScript);
    args.push('--tmpfs', '/tmp');
    args.push('--dev', '/dev');
    args.push('--proc', '/proc');
    // Everything outside the explicit binds is an empty private root; make it
    // read-only so a child cannot even stage a file there.
    args.push('--remount-ro', '/');
    args.push('--chdir', '/tmp');
    return args;
  }

  private nodeRuntimeMount(): { source: string; target: string } | undefined {
    const real = this.config.nodePath;
    if (real.startsWith('/usr/') || real.startsWith('/bin/')) {
      return undefined;
    }
    const root = dirname(dirname(real));
    if (!existsSync(join(root, 'bin'))) return undefined;
    return { source: root, target: '/runtime/node' };
  }

  private sandboxNodePath(): string {
    const runtime = this.nodeRuntimeMount();
    return runtime ? '/runtime/node/bin/node' : this.config.nodePath;
  }

  private namespaceArgs(stage: {
    mountRuntime: boolean;
    childScriptPath: string;
    nodeScript: string;
  }): string[] {
    const args = [
      '--unshare-all',
      '--die-with-parent',
      '--new-session',
      '--cap-drop',
      'ALL',
      '--clearenv',
    ];
    for (const [key, value] of Object.entries(ALLOWED_ENV)) {
      args.push('--setenv', key, value);
    }
    args.push(...this.mountArgs(stage));
    return args;
  }

  private commandArgs(stage: SandboxStage, memoryMode: SandboxMemoryLimitMode): string[] {
    const limits = stage.limits;
    const nodeCommand = [
      this.sandboxNodePath(),
      `--max-old-space-size=${Math.floor(limits.maxHeapBytes / (1024 * 1024))}`,
      stage.nodeScript,
    ];
    const bwrapArgs = this.namespaceArgs(stage);
    bwrapArgs.push(
      '/usr/bin/prlimit',
      `--nofile=${limits.maxOpenFiles}`,
      `--cpu=${limits.cpuSeconds}`,
      `--as=${limits.addressSpaceBytes}`,
      '--',
      ...nodeCommand,
    );
    if (memoryMode === 'cgroup_systemd') {
      return [
        this.config.systemdRunPath,
        '--user',
        '--scope',
        '--quiet',
        '--collect',
        '-p',
        `MemoryMax=${limits.memoryBytes}`,
        '-p',
        'MemorySwapMax=0',
        '-p',
        `TasksMax=${limits.maxProcesses}`,
        '-p',
        'CPUQuota=100%',
        this.config.bwrapPath,
        ...bwrapArgs,
      ];
    }
    return [this.config.bwrapPath, ...bwrapArgs];
  }

  async extractPdf(input: SandboxExtractionInput): Promise<SandboxExtractionOutcome> {
    const probe = await this.probe();
    if (!probe.available) return { kind: 'unavailable', reason: probe.reason ?? 'sandbox_unavailable' };
    if (
      !Number.isInteger(input.pageCount) ||
      input.pageCount < 1 ||
      input.pageCount > this.config.limits.maxPages
    ) {
      return { kind: 'failed', reason: 'pdf_page_limit_exceeded', retryable: false, started: false };
    }
    if (input.bytes.length === 0 || input.bytes.length > DOCUMENT_LIMITS.maxPdfBytes) {
      return { kind: 'failed', reason: 'input_too_large', retryable: false, started: false };
    }
    if (input.signal?.aborted) {
      return { kind: 'failed', reason: 'aborted', retryable: true, started: false };
    }

    const limits: SandboxLimits = {
      ...this.config.limits,
      timeoutMs: Math.min(input.timeoutMs, this.config.limits.timeoutMs),
      maxPages: Math.min(this.config.limits.maxPages, input.pageCount),
    };
    const header: SandboxInputHeader = {
      version: SANDBOX_PROTOCOL_VERSION,
      mimeType: 'application/pdf',
      pageCount: input.pageCount,
      maxPages: limits.maxPages,
      maxTextBytes: limits.maxTextBytes,
      timeoutMs: limits.timeoutMs,
      sha256: createHash('sha256').update(input.bytes).digest('hex'),
    };
    const framed = encodeSandboxInput(header, input.bytes);
    const result = await this.runSandboxed({
      stage: {
        kind: 'text',
        limits,
        childScriptPath: this.config.childScriptPath,
        nodeScript: '/runtime/parser.mjs',
        mountRuntime: false,
      },
      framed,
      probe,
      timeoutMs: limits.timeoutMs,
      maxStdout: limits.maxTextBytes + 128 * 1024,
      signal: input.signal,
      decode: (stdout) =>
        decodeSandboxOutput(stdout, {
          pageCount: input.pageCount,
          maxTextBytes: limits.maxTextBytes,
          maxFrameBytes: limits.maxFrameBytes,
          maxFrames: input.pageCount + 1,
        }),
      toOutcome: (decoded) => {
        if (decoded.errorCode) {
          return mapChildError(decoded.errorCode);
        }
        if (decoded.pages.length === 0) {
          return { kind: 'failed', reason: 'output_invalid', retryable: false };
        }
        return {
          kind: 'extracted',
          value: {
            pages: decoded.pages,
            evidence: { memoryLimitMode: probe.memoryLimitMode, nodeVersion: probe.nodeVersion },
          },
        };
      },
    });
    if (result.kind === 'extracted') return { kind: 'extracted', ...result.value };
    return result;
  }

  async ocrDocument(input: SandboxOcrInput): Promise<SandboxOcrOutcome> {
    const probe = await this.probe();
    if (!probe.available) return { kind: 'unavailable', reason: probe.reason ?? 'sandbox_unavailable' };
    if (!probe.ocrAvailable) return { kind: 'unavailable', reason: probe.ocrReason ?? 'sandbox_ocr_unavailable' };
    if (!['application/pdf', 'image/png', 'image/jpeg', 'image/webp'].includes(input.mimeType)) {
      return { kind: 'failed', reason: 'ocr_mime_unsupported', retryable: false, started: false };
    }
    const isPdf = input.mimeType === 'application/pdf';
    if (
      !Number.isInteger(input.pageCount) ||
      input.pageCount < 1 ||
      input.pageCount > this.config.ocrLimits.maxPages
    ) {
      return { kind: 'failed', reason: 'pdf_page_limit_exceeded', retryable: false, started: false };
    }
    if (
      !Array.isArray(input.pageNumbers) ||
      input.pageNumbers.length < 1 ||
      input.pageNumbers.some(
        (page) => !Number.isInteger(page) || page < 1 || page > input.pageCount,
      )
    ) {
      return { kind: 'failed', reason: 'ocr_page_numbers_invalid', retryable: false, started: false };
    }
    if (!isPdf && input.pageCount !== 1) {
      return { kind: 'failed', reason: 'ocr_page_numbers_invalid', retryable: false, started: false };
    }
    const maxBytes = isPdf ? DOCUMENT_LIMITS.maxPdfBytes : DOCUMENT_LIMITS.maxImageBytes;
    if (input.bytes.length === 0 || input.bytes.length > maxBytes) {
      return { kind: 'failed', reason: 'input_too_large', retryable: false, started: false };
    }
    if (input.signal?.aborted) {
      return { kind: 'failed', reason: 'aborted', retryable: true, started: false };
    }
    const languageProfile = input.languageProfile ?? DEFAULT_OCR_LANGUAGE_PROFILE;
    if (!isOcrLanguageProfile(languageProfile)) {
      return { kind: 'failed', reason: 'ocr_language_invalid', retryable: false, started: false };
    }

    const limits: SandboxLimits = {
      ...this.config.ocrLimits,
      timeoutMs: Math.min(input.timeoutMs, this.config.ocrLimits.timeoutMs),
      maxPages: Math.min(this.config.ocrLimits.maxPages, input.pageCount),
    };
    const header: OcrInputHeader = {
      version: 1,
      mimeType: input.mimeType as OcrMimeType,
      pageCount: input.pageCount,
      pageNumbers: [...input.pageNumbers].sort((left, right) => left - right),
      languageProfile,
      dpi: OCR_RASTER_LIMITS.requestedDpi,
      maxPixels: OCR_RASTER_LIMITS.maxPixelsPerPage,
      maxDimension: Math.min(OCR_RASTER_LIMITS.maxWidth, OCR_RASTER_LIMITS.maxHeight),
      maxTextBytes: limits.maxTextBytes,
      timeoutMs: limits.timeoutMs,
      sha256: createHash('sha256').update(input.bytes).digest('hex'),
    };
    const framed = encodeOcrInput(header, input.bytes);
    const result = await this.runSandboxed({
      stage: {
        kind: 'ocr',
        limits,
        childScriptPath: this.config.ocrChildScriptPath,
        nodeScript: '/runtime/ocr.mjs',
        mountRuntime: true,
      },
      framed,
      probe,
      timeoutMs: limits.timeoutMs,
      maxStdout: limits.maxTextBytes + 256 * 1024,
      signal: input.signal,
      decode: (stdout) =>
        decodeOcrOutput(stdout, {
          pageNumbers: header.pageNumbers,
          maxTextBytes: limits.maxTextBytes,
          maxFrameBytes: limits.maxFrameBytes,
          maxFrames: header.pageNumbers.length + 1,
          expectsRasterization: isPdf,
        }),
      toOutcome: (decoded) => {
        if (decoded.errorCode) return mapOcrChildError(decoded.errorCode);
        if (decoded.pages.length === 0 && decoded.skipped.length === 0) {
          return { kind: 'failed', reason: 'output_invalid', retryable: false };
        }
        return {
          kind: 'extracted',
          value: {
            pages: decoded.pages,
            skipped: decoded.skipped,
            evidence: {
              memoryLimitMode: probe.memoryLimitMode,
              nodeVersion: probe.nodeVersion,
              engineVersion: OCR_ENGINE_VERSION,
              languageProfile,
              traineddataRevision: TESSDATA_FAST_REVISION,
            },
          },
        };
      },
    });
    if (result.kind === 'extracted') return { kind: 'extracted', ...result.value };
    return result;
  }

  private async runSandboxed<TDecoded, TExtracted>(input: {
    stage: SandboxStage;
    framed: Buffer;
    probe: SandboxProbe;
    timeoutMs: number;
    maxStdout: number;
    signal?: AbortSignal;
    decode: (stdout: Buffer) => TDecoded;
    toOutcome: (
      decoded: TDecoded,
    ) =>
      | { kind: 'extracted'; value: TExtracted }
      | { kind: 'unavailable'; reason: string }
      | { kind: 'failed'; reason: string; retryable: boolean };
  }): Promise<
    | { kind: 'extracted'; value: TExtracted }
    | { kind: 'unavailable'; reason: string; started: boolean }
    | { kind: 'failed'; reason: string; retryable: boolean; started: boolean }
  > {
    // Per-attempt scratch directory, created 0700 and always removed. The child
    // itself gets a private tmpfs, so it cannot see this path or another attempt.
    await mkdir(this.config.workRoot, { recursive: true, mode: 0o700 });
    const attemptDir = await mkdtemp(join(this.config.workRoot, 'attempt-'));
    try {
      const args = this.commandArgs(input.stage, input.probe.memoryLimitMode);
      return await new Promise((resolve) => {
        const child = spawn(args[0]!, args.slice(1), {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: wrapperEnv(input.probe.memoryLimitMode),
          detached: true,
        });
        let started = false;
        let timedOut = false;
        let aborted = false;
        let outputOverflow = false;
        const stdout: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        const limits = input.stage.limits;

        started = child.pid !== undefined;
        const timer = setTimeout(() => {
          timedOut = true;
          killGroup(child);
        }, input.timeoutMs);
        timer.unref?.();
        const onAbort = (): void => {
          aborted = true;
          killGroup(child);
        };
        input.signal?.addEventListener('abort', onAbort, { once: true });

        child.stdout?.on('data', (chunk: Buffer) => {
          stdoutBytes += chunk.length;
          if (stdoutBytes > input.maxStdout) {
            outputOverflow = true;
            killGroup(child);
            return;
          }
          stdout.push(chunk);
        });
        child.stderr?.on('data', (chunk: Buffer) => {
          if (stderrBytes >= limits.maxStderrBytes) return;
          const room = limits.maxStderrBytes - stderrBytes;
          stderrBytes += Math.min(chunk.length, room);
        });
        child.on('error', () => {
          // Spawn failure is classified below, after close.
        });
        child.stdin?.on('error', () => undefined);
        child.stdin?.end(input.framed);

        child.on('close', (code) => {
          clearTimeout(timer);
          input.signal?.removeEventListener('abort', onAbort);
          if (aborted) {
            resolve({ kind: 'failed', reason: 'aborted', retryable: true, started });
            return;
          }
          if (timedOut) {
            resolve({ kind: 'failed', reason: 'timeout', retryable: true, started });
            return;
          }
          if (outputOverflow) {
            resolve({ kind: 'failed', reason: 'output_limit_exceeded', retryable: false, started });
            return;
          }
          if (code !== 0 && stdoutBytes === 0) {
            resolve({ kind: 'failed', reason: 'sandbox_crashed', retryable: true, started });
            return;
          }
          let decoded: TDecoded;
          try {
            decoded = input.decode(Buffer.concat(stdout));
          } catch {
            resolve({ kind: 'failed', reason: 'output_invalid', retryable: false, started });
            return;
          }
          const outcome = input.toOutcome(decoded);
          resolve(outcome.kind === 'extracted' ? outcome : { ...outcome, started });
        });
      });
    } finally {
      await rm(attemptDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

function mapChildError(
  code: string,
): { kind: 'failed'; reason: string; retryable: boolean } | { kind: 'unavailable'; reason: string } {
  switch (code) {
    case 'parser_unavailable':
    case 'parser_initialization_failed':
      return { kind: 'unavailable', reason: 'sandbox_parser_unavailable' };
    case 'pdf_encrypted':
    case 'pdf_invalid':
    case 'pdf_parse_failed':
    case 'pdf_no_pages':
    case 'pdf_page_limit_exceeded':
    case 'pdf_page_count_mismatch':
    case 'output_text_limit_exceeded':
    case 'input_digest_mismatch':
      return { kind: 'failed', reason: code, retryable: false };
    case 'input_magic_invalid':
    case 'input_header_invalid':
    case 'input_version_unsupported':
    case 'input_mime_invalid':
    case 'input_page_count_invalid':
    case 'input_text_limit_invalid':
    case 'input_digest_invalid':
    case 'input_header_not_json':
    case 'input_payload_length_invalid':
    case 'input_truncated':
    case 'input_too_large':
      return { kind: 'failed', reason: code, retryable: false };
    default:
      return { kind: 'failed', reason: 'parser_failure', retryable: true };
  }
}

function mapOcrChildError(
  code: string,
): { kind: 'failed'; reason: string; retryable: boolean } | { kind: 'unavailable'; reason: string } {
  switch (code) {
    case 'parser_unavailable':
    case 'rasterizer_unavailable':
    case 'ocr_engine_unavailable':
      return { kind: 'unavailable', reason: `sandbox_${code}` };
    case 'pdf_encrypted':
    case 'pdf_invalid':
    case 'pdf_parse_failed':
    case 'pdf_page_count_mismatch':
    case 'input_magic_invalid':
    case 'input_header_invalid':
    case 'input_version_unsupported':
    case 'input_mime_invalid':
    case 'input_page_count_invalid':
    case 'input_page_numbers_invalid':
    case 'input_language_invalid':
    case 'input_dpi_invalid':
    case 'input_pixel_limit_invalid':
    case 'input_dimension_limit_invalid':
    case 'input_text_limit_invalid':
    case 'input_digest_invalid':
    case 'input_header_not_json':
    case 'input_payload_length_invalid':
    case 'input_truncated':
    case 'input_too_large':
    case 'input_digest_mismatch':
    case 'ocr_tsv_header_invalid':
    case 'ocr_tsv_row_invalid':
    case 'ocr_tsv_page_invalid':
    case 'ocr_tsv_word_invalid':
    case 'ocr_tsv_empty':
    case 'ocr_engine_output_limit':
    case 'output_text_limit_exceeded':
    case 'raster_output_too_large':
      return { kind: 'failed', reason: code, retryable: false };
    case 'ocr_engine_failed':
      return { kind: 'failed', reason: 'ocr_engine_failed', retryable: true };
    default:
      return { kind: 'failed', reason: 'ocr_failure', retryable: true };
  }
}

function resolvePdfjsDir(): string {
  try {
    return dirname(require.resolve('pdfjs-dist/package.json'));
  } catch {
    return '/nonexistent/pdfjs-dist';
  }
}
