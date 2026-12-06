'use client';

import type { CSSProperties, ReactNode } from 'react';
import { createContext, useContext, useEffect } from 'react';

import type { Branding } from './client';

export const nexoBranding: Branding = {
  appName: 'Nexo Comercial',
  shortName: 'Nexo',
  primaryColor: '#711b2c',
  secondaryColor: '#374151',
  accentColor: '#b8973a',
  fontFamily: 'montserrat',
  defaultTheme: 'light',
  hideNexoBrand: false,
  version: '0',
  assetKinds: [],
};

const BrandContext = createContext(nexoBranding);
const safeHex = (value: string, fallback: string) =>
  /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
const fontFamilies: Readonly<Record<string, string>> = Object.freeze({
  montserrat: 'var(--font-montserrat), sans-serif',
  system: 'system-ui, sans-serif',
  sans: 'ui-sans-serif, sans-serif',
  serif: 'Georgia, serif',
});

export function foreground(hex: string) {
  const color = safeHex(hex, nexoBranding.primaryColor);
  const channels = [1, 3, 5].map((i) => {
    const channel = Number.parseInt(color.slice(i, i + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance =
    (channels[0] ?? 0) * 0.2126 + (channels[1] ?? 0) * 0.7152 + (channels[2] ?? 0) * 0.0722;
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? '#000000' : '#ffffff';
}

export function TenantBrandingProvider({
  value = nexoBranding,
  children,
}: {
  value?: Branding;
  children: ReactNode;
}) {
  useEffect(() => {
    const titleBefore = document.title;
    document.title = value.appName;
    return () => {
      document.title = titleBefore;
    };
  }, [value.appName]);
  const primary = safeHex(value.primaryColor, nexoBranding.primaryColor);
  const accent = safeHex(value.accentColor, nexoBranding.accentColor);
  const style = {
    '--saas-brand': primary,
    '--saas-on-brand': foreground(primary),
    '--saas-secondary': safeHex(value.secondaryColor, nexoBranding.secondaryColor),
    '--saas-accent': accent,
    '--saas-on-accent': foreground(accent),
    fontFamily: Object.hasOwn(fontFamilies, value.fontFamily)
      ? fontFamilies[value.fontFamily]
      : fontFamilies.montserrat,
  } as CSSProperties;

  return (
    <BrandContext.Provider value={value}>
      <div
        className="saas-workspace"
        data-theme={
          ['light', 'dark', 'system'].includes(value.defaultTheme) ? value.defaultTheme : 'light'
        }
        style={style}
      >
        {children}
      </div>
    </BrandContext.Provider>
  );
}

export function useTenantBranding() {
  return useContext(BrandContext);
}
