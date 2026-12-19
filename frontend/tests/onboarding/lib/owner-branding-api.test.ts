import { normalizeHexColor, ownerLogoError } from '@/lib/shared/tenant/owner-branding-api';
import { describe, expect, it } from 'vitest';

function file(name: string, type: string, contents: BlobPart = 'x'): File {
  return new File([contents], name, { type });
}

describe('normalizeHexColor', () => {
  it('accepts with or without #, expands shorthand and uppercases', () => {
    expect(normalizeHexColor('2563eb')).toBe('#2563EB');
    expect(normalizeHexColor('#2563EB')).toBe('#2563EB');
    expect(normalizeHexColor('  #fff ')).toBe('#FFFFFF');
  });

  it('rejects anything that is not a HEX color', () => {
    for (const invalid of ['red', '#12345', '#GGGGGG', '', 'url(x)']) {
      expect(normalizeHexColor(invalid)).toBeUndefined();
    }
  });
});

describe('ownerLogoError', () => {
  it('accepts PNG, JPEG, SVG and WebP up to 2 MB', () => {
    expect(ownerLogoError(file('logo.png', 'image/png'))).toBeUndefined();
    expect(ownerLogoError(file('logo.jpg', 'image/jpeg'))).toBeUndefined();
    expect(ownerLogoError(file('logo.svg', 'image/svg+xml'))).toBeUndefined();
    expect(ownerLogoError(file('logo.webp', 'image/webp'))).toBeUndefined();
  });

  it('falls back to the extension when the browser reports no MIME type', () => {
    expect(ownerLogoError(file('logo.svg', ''))).toBeUndefined();
  });

  it('rejects unsupported formats, empty files and files over 2 MB', () => {
    expect(ownerLogoError(file('logo.gif', 'image/gif'))).toMatch(/PNG, JPEG, SVG o WebP/);
    expect(ownerLogoError(file('logo.png', 'image/png', ''))).toMatch(/2 MB/);
    expect(
      ownerLogoError(file('logo.png', 'image/png', new Uint8Array(2 * 1024 * 1024 + 1))),
    ).toMatch(/2 MB/);
  });
});
