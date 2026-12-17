'use client';

import { useState } from 'react';
import { BudgetPoliciesManager } from '@/components/platform/tenant-admin-sections';
import { TenantSelector } from '@/components/platform/tenant-selector';
import { Card, CardContent } from '@/components/ui/card';

export default function PlatformBudgetsPage() {
  const [tenantId, setTenantId] = useState<string | undefined>(undefined);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Cuotas y presupuestos</h1>
        <p className="text-sm text-muted-foreground">
          Políticas operativas locales por empresa. Los límites comerciales de planes llegan en
          Phase 4.
        </p>
      </div>
      <TenantSelector value={tenantId} onChange={setTenantId} label="Seleccioná una empresa" />
      {tenantId ? (
        <BudgetPoliciesManager tenantId={tenantId} />
      ) : (
        <Card>
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            Seleccioná una empresa para ver y administrar sus políticas.
          </CardContent>
        </Card>
      )}
    </div>
  );
}
