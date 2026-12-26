import type { Prisma } from '@prisma/client';

const REDACTED = '[Redactado]';
const TRUNCATED = '… [Truncado]';
const MAX_SCAN_CHARS = 128 * 1024;
const MAX_JSON_NODES = 160;
const MAX_JSON_DEPTH = 6;

const credentialFields = [
  'authorization',
  'proxy authorization',
  'authorization header',
  'auth',
  'cookie',
  'set cookie',
  'api key',
  'x api key',
  'access key',
  'app key',
  'private key',
  'signing key',
  'password',
  'passwd',
  'token',
  'access token',
  'refresh token',
  'bearer token',
  'id token',
  'verify token',
  'secret',
  'client secret',
  'secret key',
  'app secret',
  'credentials',
  'signature',
  'headers',
  'request headers',
  'response headers',
  'http headers',
  'external headers',
  'external auth env key',
  'communication line',
  'communication line credentials',
  'whatsapp app secret',
  'whatsapp access token',
  'whatsapp business account id',
  'whatsapp app id',
  'whatsapp phone number id',
];
const normalize = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, '');
const credentialKeys = new Set(credentialFields.map(normalize));
function isCredentialKey(key: string): boolean {
  const canonical = normalize(key);
  return (
    credentialKeys.has(canonical) ||
    /auth(?:orization)?$|(?:password|secret|apikey|token|credentials|headers)$/.test(canonical)
  );
}
const fieldPattern = credentialFields.map((key) => key.replaceAll(' ', '[ ._-]*')).join('|');
const labeledCredential = new RegExp(
  String.raw`\b(?:[a-z0-9_-]{1,60}[_-])?(?:${fieldPattern})(?:["']|\\["'])?[ \t]*[:=]\s*[^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*`,
  'gi',
);
const taggedCredential = new RegExp(
  String.raw`<(${fieldPattern})(?:\s+[^>]*)?>[\s\S]*?(?:<\/\1\s*>|$)`,
  'gi',
);
const url = /(?:[a-z][a-z0-9+.-]*:\/\/|(?<![:\w])\/\/)[^\s<>"'`\\]+/gi;
const escapedUrl = /https?:(?:\\\/){2}[^\s<>"'`]+|https?%3A%2F%2F[^\s<>"'`]+/gi;
const inlineData = /\bdata:[-a-z0-9.+/;=]*,[^\s<>"'`\\]+/gi;
const recognizedCredential =
  /\bBearer[ \t]+[A-Za-z0-9+/_=.-]+|\bBasic[ \t]+[A-Za-z0-9+/]{8,}={0,2}|\b(?:sk-[a-z0-9_-]+|nvapi-[a-z0-9_-]+|gh[pousr]_[a-z0-9_]+|github_pat_[a-z0-9_]+|xox[a-z]-[a-z0-9-]+|eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+)\b/gi;
const privateKey =
  /-----BEGIN [^\r\n-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n-]*PRIVATE KEY-----|$)/gi;

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  const budget = maxBytes - Buffer.byteLength(TRUNCATED);
  if (budget <= 0) return '';
  const bytes = Buffer.from(text);
  let end = budget;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.toString('utf8', 0, end) + TRUNCATED;
}

export function redactTraceText(
  value: string,
  maxBytes = 8192,
  secrets: readonly string[] = [],
): string {
  return redactText(value, maxBytes, secrets, (parsed) =>
    redactTraceJson(parsed, maxBytes, secrets),
  );
}

function redactText(
  value: string,
  maxBytes: number,
  secrets: readonly string[],
  redactEmbedded: (parsed: unknown) => Prisma.JsonValue,
): string {
  if (/^\s*[[{]/.test(value.slice(0, MAX_SCAN_CHARS))) {
    if (value.length > MAX_SCAN_CHARS) return truncateUtf8(TRUNCATED, maxBytes);
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      // Puede ser texto con sintaxis JSON incompleta.
      return redactFreeText(value, maxBytes, secrets);
    }
    const safe = JSON.stringify(redactEmbedded(parsed));
    try {
      if (safe !== JSON.stringify(parsed)) return truncateUtf8(safe, maxBytes);
    } catch {
      // No volver al texto original si su profundidad impide serializarlo.
      return truncateUtf8(safe, maxBytes);
    }
  }
  return redactFreeText(value, maxBytes, secrets);
}

function redactFreeText(value: string, maxBytes: number, secrets: readonly string[]): string {
  // No se conserva una línea incompleta: podría contener solamente un prefijo de un secreto.
  const oversized = value.length > MAX_SCAN_CHARS;
  let safe = oversized
    ? value.slice(0, Math.max(0, value.lastIndexOf('\n', MAX_SCAN_CHARS)))
    : value;
  // Los valores conocidos también se ocultan si el proveedor los refleja sin una etiqueta.
  for (const secret of secrets) {
    if (secret) safe = safe.replaceAll(secret, REDACTED);
  }
  safe = safe
    .replace(privateKey, REDACTED)
    .replace(inlineData, REDACTED)
    .replace(escapedUrl, REDACTED)
    // Los parámetros y fragmentos pueden llevar firmas con nombres arbitrarios.
    .replace(url, (match) =>
      match.split(/[?#]/, 1)[0]!.replace(/^([a-z][a-z0-9+.-]*:)?\/\/[^/]*@/i, '$1//'),
    )
    .replace(taggedCredential, REDACTED)
    .replace(labeledCredential, REDACTED)
    .replace(recognizedCredential, REDACTED);
  return truncateUtf8(oversized ? safe + TRUNCATED : safe, maxBytes);
}

export function redactTraceJson(
  value: unknown,
  maxBytes = 8192,
  secrets: readonly string[] = [],
): Prisma.JsonValue {
  let remaining = maxBytes;
  let nodes = MAX_JSON_NODES;
  const visit = (entry: unknown, depth: number): Prisma.JsonValue => {
    nodes--;
    if (depth > MAX_JSON_DEPTH || nodes < 0 || remaining < 32) return TRUNCATED;
    if (typeof entry === 'string') {
      // Budget string escapes as actually serialized, not just as decoded text.
      const safe = redactText(entry, Math.min(2048, Math.floor(remaining / 6)), secrets, (parsed) =>
        visit(parsed, depth + 1),
      );
      remaining -= Buffer.byteLength(JSON.stringify(safe)) + 1;
      return safe;
    }
    remaining -= 8;
    if (typeof entry === 'boolean' || (typeof entry === 'number' && Number.isFinite(entry))) {
      remaining -= Buffer.byteLength(String(entry));
      return entry;
    }
    if (Array.isArray(entry)) {
      if (typeof entry[0] === 'string' && isCredentialKey(entry[0])) return REDACTED;
      const items: Prisma.JsonArray = [];
      for (const item of entry) {
        if (nodes <= 0 || remaining < 32) {
          items.push(TRUNCATED);
          break;
        }
        items.push(visit(item, depth + 1));
      }
      return items;
    }
    if (entry && typeof entry === 'object') {
      const object = entry as Record<string, unknown>;
      if (
        [object.name, object.key].some((key) => typeof key === 'string' && isCredentialKey(key))
      ) {
        return REDACTED;
      }
      const fields: Array<[string, Prisma.JsonValue]> = [];
      for (const [key, nested] of Object.entries(object)) {
        if (nodes-- <= 0 || remaining < 32) {
          fields.push(['…', TRUNCATED]);
          break;
        }
        if (
          isCredentialKey(key) ||
          key.length > 120 ||
          redactFreeText(key, 512, secrets) !== key ||
          key === '__proto__' ||
          key === 'constructor' ||
          key === 'prototype'
        )
          continue;
        remaining -= Buffer.byteLength(JSON.stringify(key)) + 2;
        fields.push([key, visit(nested, depth + 1)]);
      }
      return Object.fromEntries(fields);
    }
    return null;
  };
  const result = visit(value, 0);
  return Buffer.byteLength(JSON.stringify(result)) <= maxBytes ? result : TRUNCATED;
}
