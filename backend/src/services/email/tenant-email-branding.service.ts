import sharp from 'sharp';
import { runWithTenant } from '../../database/tenant-context';
import type { TenantRepository } from '../../repositories/tenant.repository';
import type { EmailAttachment } from '../email.types';
import {
  TENANT_DEFAULT_PRIMARY_COLOR,
  TENANT_DEFAULT_SECONDARY_COLOR,
  TenantHexColorSchema,
} from '../tenants/tenant.contract';
import { TENANT_LOGO_OUTPUT_MAX_DIMENSION } from '../tenants/tenant-logo.image';
import type { TenantLogoStorage } from '../tenants/tenant-logo.storage';
import { assertTenantObjectPath } from '../storage/object-path';
import { LOGO_CID, type EmailBranding } from './templates/branding';

function contrastingText(hex: string): string {
  const channels = [1, 3, 5].map((offset) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
  // Elige el mayor contraste WCAG entre blanco y negro.
  return luminance > 0.179 ? '#000000' : '#FFFFFF';
}

export class TenantEmailBrandingService {
  constructor(
    private readonly tenants: Pick<TenantRepository, 'findById'>,
    private readonly storage: Pick<TenantLogoStorage, 'read'>,
  ) {}

  async resolve(
    tenantId: string,
  ): Promise<{ branding: EmailBranding; attachment?: EmailAttachment } | undefined> {
    const tenant = await runWithTenant(tenantId, () => this.tenants.findById(tenantId));
    if (!tenant) return undefined;

    const primary =
      TenantHexColorSchema.safeParse(tenant.branding?.primaryColor).data ??
      TENANT_DEFAULT_PRIMARY_COLOR;
    const secondary =
      TenantHexColorSchema.safeParse(tenant.branding?.secondaryColor).data ??
      TENANT_DEFAULT_SECONDARY_COLOR;
    const branding: EmailBranding = {
      name: tenant.name,
      primary,
      secondary,
      onPrimary: contrastingText(primary),
      isTenant: true,
    };
    const storedKey = tenant.branding?.logoStorageKey;
    let key: string;
    try {
      // The logo must belong to this tenant and to the branding section.
      key = assertTenantObjectPath(tenant.id, storedKey ?? '', 'branding');
    } catch {
      return { branding };
    }

    try {
      const contents = await this.storage.read(key);
      if (contents) {
        // PNG en línea conserva las proporciones y evita depender de WebP o imágenes remotas.
        const { data, info } = await sharp(contents, {
          limitInputPixels: TENANT_LOGO_OUTPUT_MAX_DIMENSION ** 2,
        })
          .resize(144, 48, { fit: 'inside', withoutEnlargement: true })
          .png()
          .toBuffer({ resolveWithObject: true });
        branding.logo = { src: `cid:${LOGO_CID}`, width: info.width, height: info.height };
        return {
          branding,
          attachment: {
            filename: 'tenant-logo.png',
            type: 'image/png',
            content: data.toString('base64'),
            disposition: 'inline',
            contentId: LOGO_CID,
          },
        };
      }
    } catch (error) {
      console.warn('[Email] No se pudo preparar el logo del tenant', {
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { branding };
  }
}
