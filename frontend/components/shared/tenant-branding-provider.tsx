import type { CSSProperties, ReactNode } from 'react';

/**
 * Tenant branding provider.
 *
 * Exposes the tenant colors as scoped CSS variables so any child component can
 * theme itself without knowing where the values came from. Names are stable
 * across the app and never global: the wrapper owns the scope.
 */
export const TENANT_COLORS = {
  primary: '#2563EB',
  secondary: '#0F172A',
} as const;

const HEX = /^#[\da-f]{6}$/i;

function safeColor(value: string | undefined, fallback: string): string {
  return value !== undefined && HEX.test(value) ? value : fallback;
}

/** Relative luminance (WCAG 2.x) used to pick an accessible foreground. */
export function relativeLuminance(color: string): number {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const channel = parseInt(color.slice(index, index + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

export function foregroundFor(color: string): string {
  return relativeLuminance(color) > 0.179 ? '#000000' : '#FFFFFF';
}

export interface TenantBrandingProviderProps {
  primaryColor?: string;
  secondaryColor?: string;
  className?: string;
  children: ReactNode;
}

export function TenantBrandingProvider({
  primaryColor,
  secondaryColor,
  className,
  children,
}: TenantBrandingProviderProps) {
  const primary = safeColor(primaryColor, TENANT_COLORS.primary);
  const secondary = safeColor(secondaryColor, TENANT_COLORS.secondary);

  const style = {
    '--tenant-primary': primary,
    '--tenant-primary-foreground': foregroundFor(primary),
    '--tenant-secondary': secondary,
    '--tenant-secondary-foreground': foregroundFor(secondary),
  } as CSSProperties;

  return (
    <div className={className} style={style}>
      {children}
    </div>
  );
}
