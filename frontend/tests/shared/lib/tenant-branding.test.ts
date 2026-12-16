import { describe, expect, it } from 'vitest';
import {
  normalizeTenantBranding,
  safeColor,
  safeLogoSrc,
  safeTenantName,
  tenantInitials,
} from '@/lib/shared/tenant-branding';

describe('safeColor', () => {
  it('accepts opaque hex colors and rejects everything else', () => {
    expect(safeColor('#2563EB', '#000000')).toBe('#2563EB');
    expect(safeColor('red; background:url(x)', '#000000')).toBe('#000000');
    expect(safeColor('#fff', '#000000')).toBe('#000000');
    expect(safeColor(undefined, '#000000')).toBe('#000000');
  });
});

describe('safeLogoSrc', () => {
  it('accepts http(s) and site-relative URLs', () => {
    expect(safeLogoSrc('https://static.example.test/logo.webp')).toBe(
      'https://static.example.test/logo.webp',
    );
    expect(safeLogoSrc('/tenants/a/branding/logo.webp')).toBe('/tenants/a/branding/logo.webp');
  });

  it('rejects scriptable, protocol-relative and data URLs', () => {
    expect(safeLogoSrc('javascript:alert(1)')).toBeUndefined();
    expect(safeLogoSrc('//evil.example.test/logo.webp')).toBeUndefined();
    expect(safeLogoSrc('data:image/svg+xml,<svg onload=alert(1)>')).toBeUndefined();
    expect(safeLogoSrc('https://example.test/a b.webp')).toBeUndefined();
    expect(safeLogoSrc(undefined)).toBeUndefined();
  });
});

describe('safeTenantName and tenantInitials', () => {
  it('strips control characters and bounds length', () => {
    expect(safeTenantName('  Acme\u0000 Corp\u001f ')).toBe('Acme  Corp');
    expect(safeTenantName(`${'x'.repeat(200)}`)?.length).toBe(120);
    expect(safeTenantName('   ')).toBeUndefined();
  });

  it('always produces initials', () => {
    expect(tenantInitials('Nexo Comercial')).toBe('NC');
    expect(tenantInitials('acme')).toBe('A');
    expect(tenantInitials(undefined)).toBe('NC');
  });
});

describe('normalizeTenantBranding', () => {
  it('falls back safely for hostile input', () => {
    const branding = normalizeTenantBranding({
      primaryColor: 'expression(alert(1))',
      secondaryColor: '#0F172A',
      logoUrl: 'javascript:alert(1)',
      tenantName: ' Evil\u0007 Co ',
    });
    expect(branding.primaryColor).toBe('#2563EB');
    expect(branding.secondaryColor).toBe('#0F172A');
    expect(branding.logoUrl).toBeUndefined();
    expect(branding.tenantName).not.toContain('\u0007');
  });
});
