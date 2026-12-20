import sharp from 'sharp';
import {
  TENANT_LOGO_MAX_BYTES,
  TENANT_LOGO_OUTPUT_MAX_DIMENSION,
  processTenantLogo,
} from '../../services/tenants/tenant-logo.image';
import type { MultipartFilePart } from '../../utils/multipart';

function part(buffer: Buffer, mimeType: string, filename = 'logo'): MultipartFilePart {
  return { filename, mimeType, buffer };
}

async function png(width: number, height: number, alpha = true): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: alpha ? 4 : 3,
      background: alpha ? { r: 0, g: 0, b: 255, alpha: 0.5 } : { r: 255, g: 0, b: 0 },
    },
  })
    .png()
    .toBuffer();
}

describe('processTenantLogo', () => {
  it('converts a valid PNG into WebP preserving size and transparency', async () => {
    const output = await processTenantLogo(part(await png(64, 32), 'image/png'));

    expect(output.mimeType).toBe('image/webp');
    const metadata = await sharp(output.contents).metadata();
    expect(metadata.format).toBe('webp');
    expect(metadata.width).toBe(64);
    expect(metadata.height).toBe(32);
    expect(metadata.hasAlpha).toBe(true);
    const stats = await sharp(output.contents).stats();
    expect(stats.channels[3]?.mean).toBeGreaterThan(100);
  });

  it('accepts JPEG and WebP inputs when the declared MIME matches the content', async () => {
    const base = await png(40, 40, false);
    const jpeg = await sharp(base).jpeg().toBuffer();
    const webp = await sharp(base).webp().toBuffer();

    await expect(processTenantLogo(part(jpeg, 'image/jpeg'))).resolves.toMatchObject({
      mimeType: 'image/webp',
    });
    await expect(processTenantLogo(part(webp, 'image/webp'))).resolves.toMatchObject({
      mimeType: 'image/webp',
    });
  });

  it('downsizes large images without enlarging small ones', async () => {
    const large = await processTenantLogo(part(await png(3000, 1500), 'image/png'));
    const largeMetadata = await sharp(large.contents).metadata();
    expect(largeMetadata.width).toBe(TENANT_LOGO_OUTPUT_MAX_DIMENSION);
    expect(largeMetadata.height).toBe(512);

    const small = await processTenantLogo(part(await png(20, 10), 'image/png'));
    const smallMetadata = await sharp(small.contents).metadata();
    expect(smallMetadata.width).toBe(20);
    expect(smallMetadata.height).toBe(10);
  });

  it('rejects empty files with 400', async () => {
    await expect(processTenantLogo(part(Buffer.alloc(0), 'image/png'))).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('rejects files over 2 MB with 413', async () => {
    await expect(
      processTenantLogo(part(Buffer.alloc(TENANT_LOGO_MAX_BYTES + 1), 'image/png')),
    ).rejects.toMatchObject({ statusCode: 413, code: 'TENANT_LOGO_TOO_LARGE' });
  });

  it('rejects unsupported declared MIME types with 415', async () => {
    const gif = await sharp(await png(8, 8))
      .gif()
      .toBuffer();
    await expect(processTenantLogo(part(gif, 'image/gif'))).rejects.toMatchObject({
      statusCode: 415,
      code: 'TENANT_LOGO_UNSUPPORTED_TYPE',
    });
  });

  it('rasterizes a valid SVG into WebP', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="0 0 40 20"><rect width="40" height="20" fill="#2563EB"/></svg>',
    );
    const output = await processTenantLogo(part(svg, 'image/svg+xml', 'logo.svg'));

    expect(output.mimeType).toBe('image/webp');
    const metadata = await sharp(output.contents).metadata();
    expect(metadata.format).toBe('webp');
    expect(metadata.width).toBe(40);
    expect(metadata.height).toBe(20);
  });

  it('rejects SVG with active or external content with 400', async () => {
    const script = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="alert(1)"><rect width="10" height="10"/></svg>',
    );
    const external = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image href="https://evil.example/x.png" width="10" height="10"/></svg>',
    );
    await expect(processTenantLogo(part(script, 'image/svg+xml'))).rejects.toMatchObject({
      statusCode: 400,
      code: 'TENANT_LOGO_INVALID_SVG',
    });
    await expect(processTenantLogo(part(external, 'image/svg+xml'))).rejects.toMatchObject({
      statusCode: 400,
      code: 'TENANT_LOGO_INVALID_SVG',
    });
  });

  it('rejects a declared MIME that does not match the real content with 415', async () => {
    await expect(processTenantLogo(part(await png(8, 8), 'image/jpeg'))).rejects.toMatchObject({
      statusCode: 415,
      code: 'TENANT_LOGO_UNSUPPORTED_TYPE',
    });
  });

  it('rejects content that is not an image with 415', async () => {
    await expect(
      processTenantLogo(part(Buffer.from('%PDF-1.7 not an image'), 'application/pdf')),
    ).rejects.toMatchObject({ statusCode: 415, code: 'TENANT_LOGO_UNSUPPORTED_TYPE' });
  });

  it('rejects a truncated image (valid header, broken pixel data) with 400', async () => {
    const truncated = (await png(64, 64)).subarray(0, 40);
    await expect(processTenantLogo(part(truncated, 'image/png'))).rejects.toMatchObject({
      statusCode: 400,
      code: 'TENANT_LOGO_CORRUPT',
    });
  });

  it('rejects images above the input pixel limit with 400', async () => {
    const header = Buffer.from(await png(8, 8));
    // Rewrite the IHDR width/height so the header declares a 9000x9000 image.
    header.writeUInt32BE(9000, 16);
    header.writeUInt32BE(9000, 20);
    await expect(processTenantLogo(part(header, 'image/png'))).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('rejects disproportionate images with 400', async () => {
    const header = Buffer.from(await png(8, 8));
    header.writeUInt32BE(200, 16);
    header.writeUInt32BE(2000, 20);
    await expect(processTenantLogo(part(header, 'image/png'))).rejects.toMatchObject({
      statusCode: 400,
      code: 'TENANT_LOGO_INVALID_DIMENSIONS',
    });
  });
});
