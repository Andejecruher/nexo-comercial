'use client';

import { useCallback, useEffect, useState } from 'react';

export type NavigationSectionKey = 'attention' | 'commercial' | 'campaigns' | 'settings';
export type NavigationTitles = Record<NavigationSectionKey, string>;

export const DEFAULT_NAVIGATION_TITLES: NavigationTitles = {
  attention: 'Atención y Agenda',
  commercial: 'Gestión Comercial',
  campaigns: 'Gestión de Campañas',
  settings: 'Configuración de la plataforma',
};

const storageKey = (tenantId: string) => `nexo.sidebar-titles.v1.${tenantId}`;

function readTitles(tenantId: string): NavigationTitles {
  try {
    const stored = window.localStorage.getItem(storageKey(tenantId));
    if (!stored) return DEFAULT_NAVIGATION_TITLES;
    const parsed = JSON.parse(stored) as Partial<NavigationTitles>;
    return Object.fromEntries(
      Object.entries(DEFAULT_NAVIGATION_TITLES).map(([key, defaultTitle]) => {
        const value = parsed[key as NavigationSectionKey];
        return [key, typeof value === 'string' && value.trim() ? value.slice(0, 50) : defaultTitle];
      }),
    ) as NavigationTitles;
  } catch {
    return DEFAULT_NAVIGATION_TITLES;
  }
}

export function useTenantNavigationTitles(tenantId?: string) {
  const [state, setState] = useState<{ tenantId?: string; titles: NavigationTitles }>({
    titles: DEFAULT_NAVIGATION_TITLES,
  });

  useEffect(() => {
    setState({ tenantId, titles: tenantId ? readTitles(tenantId) : DEFAULT_NAVIGATION_TITLES });
  }, [tenantId]);

  useEffect(() => {
    if (!tenantId || state.tenantId !== tenantId) return;
    try {
      window.localStorage.setItem(storageKey(tenantId), JSON.stringify(state.titles));
    } catch {
      // Storage can be unavailable in restricted browser contexts.
    }
  }, [state, tenantId]);

  const updateTitle = useCallback(
    (key: NavigationSectionKey, title: string) => {
      const nextTitle = title.trim().slice(0, 50);
      if (!nextTitle) return;
      setState((current) =>
        current.tenantId === tenantId
          ? { ...current, titles: { ...current.titles, [key]: nextTitle } }
          : current,
      );
    },
    [tenantId],
  );

  return {
    titles: state.tenantId === tenantId ? state.titles : DEFAULT_NAVIGATION_TITLES,
    ready: state.tenantId === tenantId,
    updateTitle,
  };
}
