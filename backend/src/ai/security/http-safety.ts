import { isIP } from 'node:net';

/**
 * Literal URL safety for external AI tools (Phase 2.8B).
 *
 * This is a first line of defence, not a complete SSRF protection. It validates
 * the literal host only: DNS resolution and the effective connection target can
 * still differ (DNS rebinding). Full destination control belongs to Phase 2.8F.
 * Until then external tools additionally require an explicit allowlist, HTTPS,
 * no redirects and a bounded response.
 */
const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '::',
  '169.254.169.254',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'instance-data.ec2.internal',
]);

const BLOCKED_HOST_SUFFIXES = ['.local', '.internal', '.localhost', '.home.arpa'];

function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase();
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
}

function isPrivateIPv4(host: string): boolean {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return false;
  }

  const [a, b] = host.split('.').map(Number);
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 192 && b === 0) return true; // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateIPv6(host: string): boolean {
  const normalized = normalizeHost(host);
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (/^fe[89ab]/.test(normalized)) return true; // link-local fe80::/10

  // IPv4-mapped address (::ffff:7f00:1) must inherit the IPv4 policy.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (mapped) {
    const high = parseInt(mapped[1], 16);
    const low = parseInt(mapped[2], 16);
    return isPrivateIPv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return false;
}

export function assertSafeExternalUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Only http/https URLs are allowed');
  }

  const host = normalizeHost(url.hostname);
  if (BLOCKED_HOSTNAMES.has(host)) {
    throw new Error('Blocked hostname by SSRF policy');
  }
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new Error('Blocked internal hostname by SSRF policy');
  }

  const version = isIP(host);
  if (version === 4 && isPrivateIPv4(host)) {
    throw new Error('Blocked private IPv4 by SSRF policy');
  }
  if (version === 6 && isPrivateIPv6(host)) {
    throw new Error('Blocked private IPv6 by SSRF policy');
  }

  return url;
}
