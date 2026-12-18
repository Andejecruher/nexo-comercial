'use client';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTenant } from '@/hooks/shared/useTenant';
import { cn } from '@/lib/shared/utils';
import { Building2, Check, ChevronsUpDown } from 'lucide-react';

/**
 * Workspace selector for the top bar. With a single tenant it is a static
 * label; with several it lists every accessible tenant.
 */
export function TenantSwitcher({ compact = false }: { compact?: boolean }) {
  const { tenants, activeTenant, setActiveTenant } = useTenant();
  if (!activeTenant) return null;

  const label = activeTenant.tenant.name;
  const triggerClassName = cn(
    'flex items-center gap-2 rounded-xl border border-border px-3 py-1.5 text-xs font-medium text-foreground transition-colors',
    compact && 'px-2',
  );

  if (tenants.length <= 1) {
    return (
      <div className={triggerClassName} title={label}>
        <Building2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        {!compact && <span className="max-w-40 truncate">{label}</span>}
      </div>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(triggerClassName, 'hover:bg-muted')}
          aria-label={`Cambiar de empresa. Empresa activa: ${label}`}
        >
          <Building2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {!compact && <span className="max-w-40 truncate">{label}</span>}
          <ChevronsUpDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>Empresas disponibles</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {tenants.map((membership) => {
          const isActive = membership.tenant.id === activeTenant.tenant.id;
          return (
            <DropdownMenuItem
              key={membership.tenant.id}
              className="flex items-center gap-2"
              onSelect={() => setActiveTenant(membership.tenant.id)}
            >
              <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{membership.tenant.name}</span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {membership.tenant.slug}
                  {membership.isOwner
                    ? ' · Propietario'
                    : membership.role
                      ? ` · ${membership.role}`
                      : ''}
                </span>
              </span>
              {isActive && <Check className="h-4 w-4 shrink-0 text-primary" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
