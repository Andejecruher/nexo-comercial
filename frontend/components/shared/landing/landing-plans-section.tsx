'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check } from 'lucide-react';
import {
  formatMinorUnits,
  listPublicPlans,
  type PublicPlan,
} from '@/lib/shared/public-billing-api';

const CAPABILITY_LABELS: Record<string, string> = {
  crm: 'CRM de clientes',
  tickets: 'Tickets y seguimiento',
  campaigns: 'Campañas de WhatsApp',
  templates: 'Plantillas de mensajes',
  messaging_read: 'Mensajería (lectura)',
  messaging_inbound: 'Mensajería entrante por WhatsApp',
  messaging_outbound: 'Mensajería saliente por WhatsApp',
  messaging_media: 'Mensajería multimedia',
  messaging_realtime: 'Mensajería en tiempo real',
  ai_execution: 'Automatización con IA',
  workflows_execution: 'Flujos de trabajo',
  external_tools: 'Herramientas externas',
  provider_reconciliation: 'Reconciliación de proveedores',
  human_approval: 'Aprobación humana',
};

/**
 * Phase 4 commercial section: renders ONLY published public plans from the
 * server catalogue. No prices are hardcoded; when the catalogue is empty the
 * section says so instead of inventing an offer.
 */
export function LandingPlansSection() {
  const [plans, setPlans] = useState<PublicPlan[] | undefined>(undefined);
  const [period, setPeriod] = useState<'monthly' | 'annual'>('monthly');

  useEffect(() => {
    const controller = new AbortController();
    listPublicPlans(controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setPlans(loaded);
      })
      .catch(() => {
        if (!controller.signal.aborted) setPlans([]);
      });
    return () => controller.abort();
  }, []);

  return (
    <section className="lc-section lc-shell" id="planes" aria-labelledby="lc-plans-title">
      <div className="lc-section-heading lc-section-heading--center">
        <span className="lc-eyebrow">
          <span className="lc-eyebrow-dot" aria-hidden="true" /> Planes para cada etapa
        </span>
        <h2 id="lc-plans-title">
          Elige cómo <span>contratar tu espacio</span>
        </h2>
        <p>
          Precios y módulos configurados por Nexo Comercial. Sin permanencia forzosa en esta
          demostración local.
        </p>
      </div>

      <div className="mb-8 flex justify-center gap-2" role="group" aria-label="Periodicidad">
        <button
          type="button"
          className={period === 'monthly' ? 'lc-button lc-button--primary' : 'lc-button'}
          onClick={() => setPeriod('monthly')}
          aria-pressed={period === 'monthly'}
        >
          Mensual
        </button>
        <button
          type="button"
          className={period === 'annual' ? 'lc-button lc-button--primary' : 'lc-button'}
          onClick={() => setPeriod('annual')}
          aria-pressed={period === 'annual'}
        >
          Anual
        </button>
      </div>

      {plans === undefined && (
        <p className="text-center text-sm opacity-70">Cargando planes publicados…</p>
      )}
      {plans !== undefined && plans.length === 0 && (
        <p className="text-center text-sm opacity-70">
          Todavía no hay planes publicados. Crea tu espacio de trabajo y el equipo comercial te
          contactará.
        </p>
      )}

      <div className="grid gap-6 md:grid-cols-3">
        {plans?.map((plan) => {
          const price = plan.prices.find((p) => p.billingPeriod === period) ?? plan.prices[0];
          const capabilities = plan.entitlements
            .filter((e) => e.kind === 'capability' && e.capability)
            .map((e) => CAPABILITY_LABELS[e.capability ?? ''] ?? e.capability ?? '');
          const usersLimit = plan.entitlements.find((e) => e.limitKey === 'users')?.limitValue;
          return (
            <article
              key={plan.id}
              className="lc-plan-card rounded-2xl border border-white/10 bg-white/[0.03] p-6"
            >
              <h3 className="text-lg font-semibold">{plan.name}</h3>
              {plan.description && <p className="mt-1 text-sm opacity-70">{plan.description}</p>}
              {price ? (
                <p className="mt-4 text-2xl font-bold">
                  {formatMinorUnits(price.amountMinor, price.currency)}
                  <span className="text-sm font-normal opacity-70">
                    {' '}
                    / {price.billingPeriod === 'monthly' ? 'mes' : 'año'}
                  </span>
                </p>
              ) : (
                <p className="mt-4 text-sm opacity-70">Precio a consultar</p>
              )}
              <ul className="mt-4 space-y-1.5 text-sm">
                {capabilities.map((label) => (
                  <li key={label} className="flex items-center gap-2">
                    <Check className="h-4 w-4 shrink-0" aria-hidden="true" /> {label}
                  </li>
                ))}
                {usersLimit && (
                  <li className="flex items-center gap-2">
                    <Check className="h-4 w-4 shrink-0" aria-hidden="true" /> Hasta {usersLimit}{' '}
                    usuarios
                  </li>
                )}
              </ul>
              {price && (
                <Link
                  className="lc-button lc-button--primary mt-6 inline-flex"
                  href={`/registro?planPriceId=${encodeURIComponent(price.id)}`}
                >
                  Elegir {plan.name}
                </Link>
              )}
            </article>
          );
        })}
      </div>
      <p className="mt-6 text-center text-xs opacity-60">
        En este entorno local el pago es simulado: no se realiza ningún cobro real.
      </p>
    </section>
  );
}
