'use client';

import { useEffect, type CSSProperties, type ReactNode } from 'react';

/**
 * Tenant branding provider.
 *
 * Exposes the tenant colors as scoped CSS variables so any child component can
 * theme itself without knowing where the values came from. Names are stable
 * across the app and never global: the wrapper owns the scope.
 *
 * With `applyToDocument` the variables are also written to `<html>` while the
 * provider is mounted, so portals (dialogs, toasts) inherit the active tenant
 * theme. The previous values are restored on unmount or tenant change.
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
  /** Also theme `<html>` so portals inherit the active tenant colors. */
  applyToDocument?: boolean;
  className?: string;
  children: ReactNode;
}

export function TenantBrandingProvider({
  primaryColor,
  secondaryColor,
  applyToDocument = false,
  className,
  children,
}: TenantBrandingProviderProps) {
  const primary = safeColor(primaryColor, TENANT_COLORS.primary);
  const secondary = safeColor(secondaryColor, TENANT_COLORS.secondary);

  useEffect(() => {
    if (!applyToDocument || typeof document === 'undefined') return;

    const root = document.documentElement;
    const primaryForeground = foregroundFor(primary);
    const secondaryForeground = foregroundFor(secondary);
    const values: Record<string, string> = {
      '--tenant-primary': primary,
      '--tenant-primary-foreground': primaryForeground,
      '--tenant-secondary': secondary,
      '--tenant-secondary-foreground': secondaryForeground,
      '--primary': primary,
      '--primary-foreground': primaryForeground,
      '--primary-hover': `color-mix(in srgb, ${primary} 85%, black)`,
      '--primary-light': `color-mix(in srgb, ${primary} 75%, white)`,
      '--ring': primary,
      '--sidebar': secondary,
      '--sidebar-foreground': secondaryForeground,
      '--sidebar-primary': primary,
      '--sidebar-primary-foreground': primaryForeground,
      '--sidebar-accent': `color-mix(in srgb, ${secondary} 85%, ${secondaryForeground})`,
      '--sidebar-accent-foreground': secondaryForeground,
      '--sidebar-border': `color-mix(in srgb, ${secondary} 75%, ${secondaryForeground})`,
      '--sidebar-ring': primary,
    };

    const previous = new Map<string, string>();
    for (const [name, value] of Object.entries(values)) {
      previous.set(name, root.style.getPropertyValue(name));
      root.style.setProperty(name, value);
    }

    return () => {
      for (const [name, value] of previous) {
        if (value) root.style.setProperty(name, value);
        else root.style.removeProperty(name);
      }
    };
  }, [applyToDocument, primary, secondary]);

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
