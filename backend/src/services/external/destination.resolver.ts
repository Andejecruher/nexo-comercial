import { lookup as nodeLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { classifyIp, isBlockedHostname, normalizeHost } from './address.policy';

/**
 * Phase 2.8F.3 - connect-time destination guard.
 *
 * Resolution and connection must use the SAME addresses. This module resolves
 * every address for a host, refuses the destination when ANY resolved address
 * is private/reserved/invalid, and returns one pinned address that the
 * controlled transport passes to `https.request({ lookup })`. A second DNS
 * lookup is never performed, so a resolver cannot return a public address at
 * validation time and a private one at connect time (DNS rebinding).
 */
export interface DnsLookupAddress {
  readonly address: string;
  readonly family: number;
}

export type DnsLookup = (hostname: string) => Promise<readonly DnsLookupAddress[]>;

export const DEFAULT_DNS_LOOKUP: DnsLookup = async (hostname) =>
  nodeLookup(hostname, { all: true, verbatim: true });

export type DestinationPolicyErrorCode =
  | 'invalid_url'
  | 'https_required'
  | 'credentials_in_url'
  | 'port_not_allowed'
  | 'blocked_hostname'
  | 'blocked_address'
  | 'invalid_address'
  | 'no_addresses';

export class DestinationPolicyError extends Error {
  constructor(
    readonly code: DestinationPolicyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DestinationPolicyError';
  }
}

export interface PinnedDestination {
  readonly url: URL;
  readonly hostname: string;
  readonly port: number;
  /** Every resolved address; all were classified public. */
  readonly addresses: readonly string[];
  /** The exact address the transport must connect to. */
  readonly pinnedAddress: string;
}

/**
 * Validates a server-resolved destination URL and pins its connect address.
 * Never accepts model input: callers pass a catalogue destination policy.
 */
export async function resolveAndPinDestination(
  rawUrl: string,
  lookup: DnsLookup = DEFAULT_DNS_LOOKUP,
): Promise<PinnedDestination> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new DestinationPolicyError('invalid_url', 'Destination is not a valid URL');
  }
  if (url.protocol !== 'https:') {
    throw new DestinationPolicyError('https_required', 'Only https destinations are allowed');
  }
  if (url.username !== '' || url.password !== '') {
    throw new DestinationPolicyError('credentials_in_url', 'Destination URL must not embed credentials');
  }
  if (url.port !== '' && url.port !== '443') {
    throw new DestinationPolicyError('port_not_allowed', 'Only the default HTTPS port is allowed');
  }

  const host = normalizeHost(url.hostname).replace(/\.+$/, '');
  if (host === '') {
    throw new DestinationPolicyError('blocked_hostname', 'Destination hostname is blocked by policy');
  }

  let addresses: string[];
  if (isIP(host) !== 0) {
    addresses = [host];
  } else {
    if (isBlockedHostname(host)) {
      throw new DestinationPolicyError('blocked_hostname', 'Destination hostname is blocked by policy');
    }
    let resolved: readonly DnsLookupAddress[];
    try {
      resolved = await lookup(host);
    } catch {
      throw new DestinationPolicyError('no_addresses', 'Destination hostname did not resolve');
    }
    if (resolved.length === 0) {
      throw new DestinationPolicyError('no_addresses', 'Destination hostname did not resolve');
    }
    addresses = resolved.map((entry) => entry.address);
  }

  for (const address of addresses) {
    const classification = classifyIp(address);
    if (classification === 'invalid') {
      throw new DestinationPolicyError('invalid_address', 'Destination resolved to an invalid address');
    }
    if (classification !== 'public') {
      throw new DestinationPolicyError(
        'blocked_address',
        'Destination resolved to a private or reserved address',
      );
    }
  }

  return Object.freeze({
    url,
    hostname: host,
    port: url.port === '' ? 443 : Number(url.port),
    addresses: Object.freeze([...addresses]),
    pinnedAddress: addresses[0]!,
  });
}
