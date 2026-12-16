import { isIP } from 'node:net';

/**
 * Phase 2.8F.3 - shared destination address policy.
 *
 * One closed classification is used by the literal-URL guard and by the
 * connect-time resolver. "Private" means: loopback, link-local, unique-local,
 * carrier-grade NAT, multicast, documentation, benchmarking, unspecified or
 * otherwise reserved. Any such address is refused; there is no allow-private
 * flag.
 */
export const BLOCKED_HOSTNAMES: ReadonlySet<string> = new Set([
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

export const BLOCKED_HOST_SUFFIXES: readonly string[] = [
  '.local',
  '.internal',
  '.localhost',
  '.home.arpa',
];

export function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase();
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
}

/** Expands a syntactically valid IPv6 literal into eight 16-bit groups. */
function expandIpv6(address: string): number[] | null {
  const bare = address.split('%')[0]!.toLowerCase();
  if (isIP(bare) !== 6) return null;
  const halves = bare.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (part === '') return [];
    const out: number[] = [];
    for (const token of part.split(':')) {
      if (token === '') return null;
      if (token.includes('.')) {
        // Trailing dotted IPv4 inside an IPv6 literal.
        const octets = token.split('.').map(Number);
        if (
          octets.length !== 4 ||
          octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
        ) {
          return null;
        }
        out.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(parseInt(token, 16));
    }
    return out;
  };
  const head = parse(halves[0]!);
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = parse(halves[1]!);
  if (!tail) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function isPrivateOctets(a: number, b: number, c: number): boolean {
  if (a === 0) return true; // unspecified / "this network"
  if (a === 10) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // documentation TEST-NET-1
  if (a === 192 && b === 168) return true; // private
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // documentation TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // documentation TEST-NET-3
  if (a >= 224) return true; // multicast / reserved / broadcast
  return false;
}

/**
 * Classifies a dotted-quad IPv4 address. Malformed input is `invalid`, never
 * `public`: a parse failure must fail closed.
 */
export function classifyIpv4(address: string): 'public' | 'private' | 'invalid' {
  const parts = address.split('.');
  if (parts.length !== 4) return 'invalid';
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return 'invalid';
  }
  const [a, b, c] = octets as [number, number, number, number];
  if (isPrivateOctets(a, b, c)) return 'private';
  return 'public';
}

export function classifyIpv6(address: string): 'public' | 'private' | 'invalid' {
  const groups = expandIpv6(address);
  if (!groups) return 'invalid';

  const allZero = groups.every((group) => group === 0);
  if (allZero) return 'private'; // ::
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) {
    return 'private'; // ::1
  }

  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d).
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const a = groups[6]! >> 8;
    const b = groups[6]! & 0xff;
    const c = groups[7]! >> 8;
    const d = groups[7]! & 0xff;
    return classifyIpv4(`${a}.${b}.${c}.${d}`) === 'public' ? 'public' : 'private';
  }
  if (groups.slice(0, 6).every((group) => group === 0)) {
    const a = groups[6]! >> 8;
    const b = groups[6]! & 0xff;
    const c = groups[7]! >> 8;
    const d = groups[7]! & 0xff;
    return classifyIpv4(`${a}.${b}.${c}.${d}`) === 'public' ? 'public' : 'private';
  }

  // NAT64 well-known prefix 64:ff9b::/96 embeds an IPv4 destination.
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) {
    const a = groups[6]! >> 8;
    const b = groups[6]! & 0xff;
    const c = groups[7]! >> 8;
    const d = groups[7]! & 0xff;
    return classifyIpv4(`${a}.${b}.${c}.${d}`) === 'public' ? 'public' : 'private';
  }

  if ((groups[0]! & 0xfe00) === 0xfc00) return 'private'; // unique local fc00::/7
  if ((groups[0]! & 0xffc0) === 0xfe80) return 'private'; // link-local fe80::/10
  if ((groups[0]! & 0xff00) === 0xff00) return 'private'; // multicast ff00::/8
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return 'private'; // documentation
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
    return 'private'; // discard-only 100::/64
  }
  return 'public';
}

/** Classifies any IP literal; non-IP input is `invalid`. */
export function classifyIp(address: string): 'public' | 'private' | 'invalid' {
  const bare = address.split('%')[0]!;
  const version = isIP(bare);
  if (version === 4) return classifyIpv4(bare);
  if (version === 6) return classifyIpv6(bare);
  return 'invalid';
}

export function isBlockedHostname(host: string): boolean {
  const normalized = normalizeHost(host);
  if (BLOCKED_HOSTNAMES.has(normalized)) return true;
  return BLOCKED_HOST_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}
