'use client';

import { DEFAULT_NAVIGATION_TITLES } from '@/hooks/shared/useTenantNavigationTitles';
import { createContext, useContext } from 'react';

export interface SidebarNavigationContextValue {
  collapsed: boolean;
  onNavigate?: () => void;
  sectionTitle: string;
  onEditSectionTitle: () => void;
}

const defaultValue: SidebarNavigationContextValue = {
  collapsed: false,
  sectionTitle: DEFAULT_NAVIGATION_TITLES.campaigns,
  onEditSectionTitle: () => undefined,
};

const SidebarNavigationContext = createContext<SidebarNavigationContextValue | null>(null);

export function SidebarNavigationProvider({
  value,
  children,
}: {
  value: SidebarNavigationContextValue;
  children: React.ReactNode;
}) {
  return (
    <SidebarNavigationContext.Provider value={value}>{children}</SidebarNavigationContext.Provider>
  );
}

export function useSidebarNavigationContext(): SidebarNavigationContextValue {
  return useContext(SidebarNavigationContext) ?? defaultValue;
}
