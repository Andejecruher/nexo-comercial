/**
 * Safe tenant branding projection.
 *
 * Branding comes from persisted TenantBranding data, which is operator input.
 * Nothing here is trusted: colors must be opaque hex, the logo must be an HTTP
 * URL or a site-relative path, and the display name is stripped of control
 * characters and length-capped. No CSS, HTML or script is ever derived from it.
 */

export const DEFAULT_PRIMARY_COLOR = '#2563EB';
export const DEFAULT_SECONDARY_COLOR = '#0F172A';

export interface TenantBrandingInput {
  primaryColor?: string;
  secondaryColor?: string;
  logoUrl?: string;
  tenantName?: string;
}

export interface SafeTenantBranding {
  primaryColor: string;
  secondaryColor: string;
  logoUrl: string | undefined;
  tenantName: string | undefined;
}

const HEX_COLOR = /^#[\da-f]{6}$/i;
const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f]/;
const MAX_TENANT_NAME = 120;

/** Returns the value only when it is an opaque `#rrggbb` color. */
export function safeColor(value: string | undefined, fallback: string): string {
  return value !== undefined && HEX_COLOR.test(value) ? value : fallback;
}

/**
 * Only absolute http(s) URLs and same-site paths are accepted. Protocol-relative
 * URLs (`//host`), `javascript:`, `data:` and anything with control characters or
 * whitespace are rejected so a stored logo can never become an injection vector.
 */
export function safeLogoSrc(value: string | undefined): string | undefined {
  const raw = value?.trim();
  if (!raw || CONTROL_OR_SPACE.test(raw)) return undefined;
  if (raw.startsWith('//')) return undefined;
  if (raw.startsWith('/')) return raw;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Plain-text tenant name: control characters removed, trimmed and bounded. */
export function safeTenantName(value: string | undefined): string | undefined {
  const cleaned = value?.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, MAX_TENANT_NAME);
}

export function normalizeTenantBranding(input: TenantBrandingInput): SafeTenantBranding {
  return {
    primaryColor: safeColor(input.primaryColor, DEFAULT_PRIMARY_COLOR),
    secondaryColor: safeColor(input.secondaryColor, DEFAULT_SECONDARY_COLOR),
    logoUrl: safeLogoSrc(input.logoUrl),
    tenantName: safeTenantName(input.tenantName),
  };
}

/** Initials used when no logo exists; never empty. */
export function tenantInitials(name: string | undefined): string {
  const safe = safeTenantName(name) ?? 'Nexo Comercial';
  const words = safe.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'NC';
  return words
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join('');
}
