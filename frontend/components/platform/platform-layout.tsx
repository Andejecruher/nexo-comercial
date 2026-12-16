'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import {
  Building2,
  CreditCard,
  Gauge,
  LayoutDashboard,
  Menu,
  Plug,
  Receipt,
  ScrollText,
  Settings,
  Users,
} from 'lucide-react';
import { cn } from '@/lib/shared/utils';
import { UserDropdown } from '@/components/shared/UserDropdown';
import { WorkspaceBreadcrumbs } from '@/components/shared/workspace-breadcrumbs';
import { BrandLogo } from '@/components/shared/brand/brand-logo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';

interface PlatformNavItem {
  href: string;
  label: string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  comingSoon?: boolean;
}

const NAV_GROUPS: { label: string; items: PlatformNavItem[] }[] = [
  {
    label: 'General',
    items: [{ href: '/platform', label: 'Dashboard', icon: LayoutDashboard }],
  },
  {
    label: 'Empresas',
    items: [
      { href: '/platform/tenants', label: 'Empresas', icon: Building2 },
      { href: '/platform/usuarios', label: 'Usuarios', icon: Users, comingSoon: true },
    ],
  },
  {
    label: 'Comercial',
    items: [
      { href: '/platform/planes', label: 'Planes', icon: CreditCard, comingSoon: true },
      { href: '/platform/suscripciones', label: 'Suscripciones', icon: Receipt, comingSoon: true },
      { href: '/platform/consumo', label: 'Consumo', icon: Gauge, comingSoon: true },
    ],
  },
  {
    label: 'Operación',
    items: [
      { href: '/platform/proveedores', label: 'Proveedores', icon: Plug, comingSoon: true },
      { href: '/platform/auditoria', label: 'Auditoría', icon: ScrollText, comingSoon: true },
    ],
  },
  {
    label: 'Sistema',
    items: [
      { href: '/platform/configuracion', label: 'Configuración', icon: Settings, comingSoon: true },
    ],
  },
];

function isActive(href: string, pathname: string): boolean {
  return pathname === href || (href !== '/platform' && pathname.startsWith(`${href}/`));
}

function PlatformNav({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  return (
    <nav
      aria-label="Administración de plataforma"
      className="flex-1 space-y-5 overflow-y-auto px-2 py-4"
    >
      {NAV_GROUPS.map((group) => (
        <div key={group.label}>
          <p className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground/70">
            {group.label}
          </p>
          <div className="space-y-1">
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = isActive(item.href, pathname);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex items-center gap-3 rounded-xl px-3 py-2 text-sm transition-colors',
                    active
                      ? 'bg-primary text-primary-foreground font-semibold'
                      : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="flex-1 truncate">{item.label}</span>
                  {item.comingSoon && (
                    <Badge variant="secondary" className="text-[9px] uppercase">
                      Pronto
                    </Badge>
                  )}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}

export function PlatformLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  return (
    <div className="flex min-h-dvh bg-background">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-border bg-card md:flex">
        <div className="flex h-16 items-center gap-2 border-b border-border px-4">
          <BrandLogo size="sm" variant="onLight" label="" />
          <div className="min-w-0">
            <p className="truncate text-sm font-black tracking-tight">Nexo Comercial</p>
            <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
              Plataforma
            </p>
          </div>
        </div>
        <PlatformNav pathname={pathname} />
        <div className="border-t border-border p-3">
          <Button asChild variant="ghost" size="sm" className="w-full justify-start">
            <Link href="/admin">Ir al espacio de trabajo</Link>
          </Button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center gap-3 border-b border-border bg-card px-4 md:px-6">
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="md:hidden" aria-label="Abrir menú">
                <Menu className="h-5 w-5" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="flex w-64 flex-col gap-0 p-0">
              <SheetHeader className="sr-only">
                <SheetTitle>Navegación de plataforma</SheetTitle>
              </SheetHeader>
              <div className="flex h-16 items-center border-b border-border px-4">
                <BrandLogo size="sm" variant="onLight" label="Nexo Comercial · Plataforma" />
              </div>
              <PlatformNav pathname={pathname} onNavigate={() => setOpen(false)} />
            </SheetContent>
          </Sheet>

          <div className="min-w-0 flex-1">
            <WorkspaceBreadcrumbs />
          </div>
          <Badge variant="outline" className="hidden sm:inline-flex">
            Administración central
          </Badge>
          <UserDropdown />
        </header>

        <main className="min-w-0 flex-1 overflow-auto p-4 md:p-6">{children}</main>
      </div>
    </div>
  );
}
