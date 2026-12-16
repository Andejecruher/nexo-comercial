import { isIP } from 'node:net';
import {
  classifyIpv4,
  classifyIpv6,
  isBlockedHostname,
  normalizeHost,
} from '../../services/external/address.policy';

/**
 * Literal URL safety for external AI tools (Phase 2.8B).
 *
 * This validates the literal host only: DNS resolution and the effective
 * connection target can still differ (DNS rebinding). The connect-time,
 * resolve-and-pin destination guard is `resolveAndPinDestination` in
 * `services/external/destination.resolver.ts` (Phase 2.8F.3). External tools
 * remain blocked and additionally require the explicit allowlist, HTTPS, no
 * redirects and a bounded response.
 */
export function assertSafeExternalUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Only http/https URLs are allowed');
  }

  const host = normalizeHost(url.hostname);
  if (isBlockedHostname(host)) {
    throw new Error('Blocked hostname by SSRF policy');
  }

  const version = isIP(host);
  if (version === 4 && classifyIpv4(host) !== 'public') {
    throw new Error('Blocked private IPv4 by SSRF policy');
  }
  if (version === 6 && classifyIpv6(host) !== 'public') {
    throw new Error('Blocked private IPv6 by SSRF policy');
  }

  return url;
}
