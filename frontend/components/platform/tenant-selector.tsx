'use client';

import { usePlatformTenants } from '@/hooks/platform/use-platform-tenants';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const ALL = '__all__';

export function TenantSelector({
  value,
  onChange,
  includeAll = false,
  label = 'Empresa',
}: {
  value: string | undefined;
  onChange: (tenantId: string | undefined) => void;
  includeAll?: boolean;
  label?: string;
}) {
  const { tenants, loading } = usePlatformTenants({ limit: 100 });
  return (
    <Select
      value={value ?? (includeAll ? ALL : undefined)}
      onValueChange={(next) => onChange(next === ALL ? undefined : next)}
    >
      <SelectTrigger className="w-full sm:w-72" aria-label={label}>
        <SelectValue placeholder={loading ? 'Cargando empresas…' : label} />
      </SelectTrigger>
      <SelectContent>
        {includeAll && <SelectItem value={ALL}>Todas las empresas</SelectItem>}
        {tenants.map((tenant) => (
          <SelectItem key={tenant.id} value={tenant.id}>
            {tenant.name} ({tenant.slug})
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
