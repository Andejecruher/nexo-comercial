import Image from 'next/image';
import { safeLogoSrc, safeTenantName, tenantInitials } from '@/lib/shared/tenant-branding';

/**
 * Renders a tenant's persisted identity with a deterministic fallback: a safe
 * logo when one exists, otherwise initials. Every string passes through the
 * branding sanitizers, so a tenant cannot inject markup through its name.
 */
export function TenantBrandMark({
  name,
  logoUrl,
  className,
  compact = false,
}: {
  name: string | undefined;
  logoUrl?: string | undefined;
  className?: string;
  compact?: boolean;
}) {
  const displayName = safeTenantName(name);
  const logoSrc = safeLogoSrc(logoUrl);

  return (
    <div className={className ?? 'flex min-w-0 items-center gap-2'}>
      {logoSrc ? (
        <Image
          src={logoSrc}
          alt={`Logotipo de ${displayName ?? 'la empresa'}`}
          width={28}
          height={28}
          unoptimized
          className="h-7 w-7 shrink-0 rounded-md object-contain"
        />
      ) : (
        <span
          aria-hidden="true"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--tenant-primary,#2563EB)] text-[10px] font-black text-[var(--tenant-primary-foreground,#FFFFFF)]"
        >
          {tenantInitials(displayName)}
        </span>
      )}
      {!compact && (
        <span className="min-w-0 truncate text-sm font-semibold">
          {displayName ?? 'Nexo Comercial'}
        </span>
      )}
    </div>
  );
}
