import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import { hexColor } from './crm';
import { SaasError } from './errors';

export const companySlug = z.string().regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/);
export const assetKind = z.enum(['logo-light', 'logo-dark', 'favicon', 'auth-background']);
export const versionInput = z
  .string()
  .regex(/^[1-9][0-9]{0,17}$/)
  .transform(BigInt);
export const brandingInput = z
  .object({
    version: versionInput,
    appName: z.string().trim().min(1).max(80),
    shortName: z.string().trim().min(1).max(32),
    primaryColor: hexColor,
    secondaryColor: hexColor,
    accentColor: hexColor,
    fontFamily: z.enum(['montserrat', 'system', 'sans', 'serif']),
    defaultTheme: z.enum(['light', 'dark', 'system']),
    supportLabel: z.string().trim().min(1).max(80).optional(),
    supportEmail: z.email().max(254).optional(),
    supportUrl: z
      .url()
      .max(512)
      .refine((value) => {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !value.includes('@');
      })
      .optional(),
    hideNexoBrand: z.boolean(),
    supportPublic: z.boolean(),
    publicEnabled: z.boolean(),
  })
  .strict();

export interface BrandingRow {
  app_name: string;
  short_name: string;
  primary_color: string;
  secondary_color: string;
  accent_color: string;
  font_family: string;
  default_theme: string;
  support_label?: string;
  support_email?: string;
  support_url?: string;
  hide_nexo_brand: boolean;
  version: string;
  asset_kinds: string[];
}

export function brandingDto(row: BrandingRow) {
  return {
    appName: row.app_name,
    shortName: row.short_name,
    primaryColor: row.primary_color,
    secondaryColor: row.secondary_color,
    accentColor: row.accent_color,
    fontFamily: row.font_family,
    defaultTheme: row.default_theme,
    hideNexoBrand: row.hide_nexo_brand,
    supportLabel: row.support_label ?? undefined,
    supportEmail: row.support_email ?? undefined,
    supportUrl: row.support_url ?? undefined,
    version: row.version,
    assetKinds: row.asset_kinds,
  };
}

export function etag(value: string) {
  return '"' + createHash('sha256').update(value).digest('base64url') + '"';
}

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const maxImageBytes = 524288;
let activeDecodes = 0;

function validPng(bytes: Buffer, maxDimension: number) {
  if (bytes.length < 45 || bytes.length > maxImageBytes || !bytes.subarray(0, 8).equals(signature))
    return false;
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') return false;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width < 1 || height < 1 || width > maxDimension || height > maxDimension) return false;
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const kind = bytes.toString('ascii', offset + 4, offset + 8);
    offset += length + 12;
    if (offset > bytes.length || ['acTL', 'fcTL', 'fdAT'].includes(kind)) return false;
    if (kind === 'IEND') return length === 0 && offset === bytes.length;
  }
  return false;
}

export async function normalizePng(
  body: unknown,
  kind: z.infer<typeof assetKind>,
): Promise<Buffer> {
  const limit = kind === 'favicon' ? 128 : 2048;
  if (!Buffer.isBuffer(body) || !validPng(body, limit)) throw new SaasError(400, 'invalid_png');
  if (activeDecodes >= 2) throw new SaasError(503, 'image_processor_busy');
  activeDecodes++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const child = execFile(
        'ffmpeg',
        [
          '-nostdin',
          '-hide_banner',
          '-loglevel',
          'error',
          '-xerror',
          '-max_alloc',
          '33554432',
          '-protocol_whitelist',
          'pipe',
          '-f',
          'image2pipe',
          '-c:v',
          'png',
          '-threads',
          '1',
          '-i',
          'pipe:0',
          '-map_metadata',
          '-1',
          '-frames:v',
          '1',
          '-f',
          'image2pipe',
          '-c:v',
          'png',
          '-threads',
          '1',
          'pipe:1',
        ],
        { timeout: 3000, maxBuffer: maxImageBytes, encoding: 'buffer' },
        (error, output) => {
          if (error || !validPng(output, limit)) reject(new SaasError(400, 'invalid_png'));
          else resolve(output);
        },
      );
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(body);
    });
  } finally {
    activeDecodes--;
  }
}
