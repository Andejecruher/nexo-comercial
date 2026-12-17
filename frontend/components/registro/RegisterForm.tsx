'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { type Resolver, useForm } from 'react-hook-form';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { slugify } from '@/lib/registro/model';
import { tenantService } from '@/lib/registro/service';
import {
  createCheckout,
  formatMinorUnits,
  listPublicPlans,
  simulateFakePayment,
  type Checkout,
  type PublicPlan,
} from '@/lib/shared/public-billing-api';

const RegisterSchema = z.object({
  ownerFullName: z.string().trim().min(2, 'Ingresa tu nombre completo').max(255),
  contactEmail: z.string().trim().email('Ingresa un correo corporativo válido').max(254),
  name: z.string().trim().min(2, 'Ingresa el nombre de tu empresa').max(100),
  slug: z
    .string()
    .min(3, 'Usa al menos 3 caracteres')
    .max(60, 'Usa máximo 60 caracteres')
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Usa minúsculas, números y guiones'),
});

type RegisterFormValues = z.infer<typeof RegisterSchema>;

const inputClassName =
  'h-12 rounded-xl border-white/10 bg-[#0E1417] text-white placeholder:text-white/25 focus-visible:border-emerald-500 focus-visible:ring-emerald-500/20';

export function RegisterForm({ planPriceId }: { planPriceId?: string }) {
  const router = useRouter();
  const [serverError, setServerError] = useState<string | undefined>();
  const [slugHint, setSlugHint] = useState<string>('');
  const [checkout, setCheckout] = useState<Checkout | undefined>(undefined);
  const [paying, setPaying] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState<PublicPlan | undefined>(undefined);

  useEffect(() => {
    if (!planPriceId) return;
    const controller = new AbortController();
    listPublicPlans(controller.signal)
      .then((plans) => {
        const found = plans.find((plan) => plan.prices.some((price) => price.id === planPriceId));
        if (!controller.signal.aborted && found) setSelectedPlan(found);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [planPriceId]);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    setError,
    formState: { errors, isSubmitting, dirtyFields },
  } = useForm<RegisterFormValues>({
    resolver: zodResolver(
      RegisterSchema as unknown as Parameters<typeof zodResolver>[0],
    ) as Resolver<RegisterFormValues>,
    defaultValues: {
      ownerFullName: '',
      contactEmail: '',
      name: '',
      slug: '',
    },
  });

  const idempotencyKeyRef = useRef<string | undefined>(undefined);
  const slug = watch('slug');

  const runFakePayment = async (outcome: 'approved' | 'rejected' | 'pending') => {
    if (!checkout || !idempotencyKeyRef.current) return;
    setPaying(true);
    setServerError(undefined);
    try {
      const result = await simulateFakePayment(checkout.id, idempotencyKeyRef.current, outcome);
      setCheckout(result);
      if (result.status === 'paid') {
        toastSuccess();
        router.push('/login?registered=1');
      } else if (result.status === 'failed' || result.status === 'canceled') {
        // Terminal checkout: a retry needs a fresh checkout/intent.
        idempotencyKeyRef.current = undefined;
        setServerError('El pago simulado fue rechazado. Revisa los datos e inténtalo de nuevo.');
      }
    } catch (error) {
      setServerError(
        error instanceof Error ? error.message : 'No se pudo procesar el pago simulado.',
      );
    } finally {
      setPaying(false);
    }
  };

  const toastSuccess = () => {
    sessionStorage.setItem(
      'nexo.registration.receipt',
      JSON.stringify({ checkoutId: checkout?.id }),
    );
  };
  const subdomain = (slug || 'tu-empresa').replace(/^-+|-+$/g, '') || 'tu-empresa';

  async function onSubmit(values: RegisterFormValues) {
    setServerError(undefined);
    setSlugHint('');

    const available = await tenantService.checkSlug(values.slug).catch(() => null);
    if (available === false) {
      setError('slug', { message: 'Esta URL de espacio ya está en uso' });
      return;
    }
    if (available === null) {
      setSlugHint(
        'No pudimos verificar la disponibilidad ahora. Aun así puedes intentar crear el espacio.',
      );
    }

    try {
      if (planPriceId) {
        // Phase 4 checkout: the server prices the intent; the tenant is only
        // provisioned after the (simulated) payment is approved server-side.
        idempotencyKeyRef.current ??= crypto.randomUUID();
        const created = await createCheckout(
          {
            planPriceId,
            registration: {
              name: values.name,
              slug: values.slug,
              ownerFullName: values.ownerFullName,
              contactEmail: values.contactEmail,
            },
          },
          idempotencyKeyRef.current,
        );
        setCheckout(created);
        return;
      }
      const result = await tenantService.register({
        name: values.name,
        slug: values.slug,
        ownerFullName: values.ownerFullName,
        contactEmail: values.contactEmail,
        contactPhone: '',
        timezone: 'America/Mexico_City',
        currency: 'MXN',
        primaryColor: '#10B981',
        secondaryColor: '#0F172A',
      });

      sessionStorage.setItem('nexo.registration.receipt', JSON.stringify(result));
      router.push('/login?registered=1');
    } catch (error) {
      setServerError(
        error instanceof Error
          ? error.message
          : 'No se pudo crear el espacio de trabajo. Inténtalo de nuevo.',
      );
    }
  }

  const selectedPrice = selectedPlan?.prices.find((price) => price.id === planPriceId);

  if (checkout) {
    return (
      <div className="space-y-5">
        <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-sm text-[#D7E2E0]">
          <p className="font-semibold text-white">
            {formatMinorUnits(checkout.amountMinor, checkout.currency)} ·{' '}
            {checkout.billingPeriod === 'monthly' ? 'Mensual' : 'Anual'}
          </p>
          <p className="mt-1 text-xs text-white/60">
            Entorno local: el pago es simulado, no se realiza ningún cobro real ni se solicitan
            datos de tarjeta.
          </p>
        </div>
        {serverError && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-3 text-sm text-red-300"
          >
            {serverError}
          </div>
        )}
        <div className="grid gap-2">
          <Button
            type="button"
            className="h-12 w-full rounded-xl bg-emerald-500 text-sm font-bold text-[#062117] hover:bg-emerald-400"
            disabled={paying}
            onClick={() => void runFakePayment('approved')}
          >
            {paying ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Aprobar pago simulado y crear mi espacio
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full rounded-xl"
            disabled={paying}
            onClick={() => void runFakePayment('pending')}
          >
            Dejar pago pendiente
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="h-11 w-full rounded-xl text-red-300 hover:text-red-200"
            disabled={paying}
            onClick={() => void runFakePayment('rejected')}
          >
            Rechazar pago simulado
          </Button>
        </div>
        <button
          type="button"
          className="text-xs text-white/60 underline underline-offset-4"
          onClick={() => {
            setCheckout(undefined);
            idempotencyKeyRef.current = undefined;
            setServerError(undefined);
          }}
        >
          Volver a corregir los datos de la empresa
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" noValidate>
      {planPriceId && (
        <div
          className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-100"
          role="status"
        >
          {selectedPlan && selectedPrice ? (
            <>
              <p className="font-semibold">
                Plan {selectedPlan.name} ·{' '}
                {formatMinorUnits(selectedPrice.amountMinor, selectedPrice.currency)} /{' '}
                {selectedPrice.billingPeriod === 'monthly' ? 'mes' : 'año'}
              </p>
              <p className="mt-1 text-xs text-emerald-100/70">
                Al continuar crearás un checkout con pago simulado local. Tu empresa se provisiona
                solo si el pago simulado es aprobado.
              </p>
            </>
          ) : (
            <p>Validando el plan seleccionado… Si no carga, vuelve a la sección de planes.</p>
          )}
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="ownerFullName" className="text-sm font-medium text-[#D7E2E0]">
          Nombre completo
        </Label>
        <Input
          id="ownerFullName"
          autoComplete="name"
          placeholder="Tu nombre completo"
          aria-invalid={!!errors.ownerFullName}
          className={inputClassName}
          {...register('ownerFullName')}
        />
        {errors.ownerFullName && (
          <p className="text-xs text-red-400" role="alert">
            {errors.ownerFullName.message}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="contactEmail" className="text-sm font-medium text-[#D7E2E0]">
          Correo electrónico corporativo
        </Label>
        <Input
          id="contactEmail"
          type="email"
          autoComplete="email"
          placeholder="tu@empresa.com"
          aria-invalid={!!errors.contactEmail}
          className={inputClassName}
          {...register('contactEmail')}
        />
        {errors.contactEmail && (
          <p className="text-xs text-red-400" role="alert">
            {errors.contactEmail.message}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="name" className="text-sm font-medium text-[#D7E2E0]">
          Nombre de tu empresa
        </Label>
        <Input
          id="name"
          autoComplete="organization"
          placeholder="Nombre de tu empresa"
          aria-invalid={!!errors.name}
          className={inputClassName}
          {...register('name', {
            onChange: (event) => {
              if (!dirtyFields.slug) {
                setValue('slug', slugify(event.target.value), { shouldValidate: true });
              }
            },
          })}
        />
        {errors.name && (
          <p className="text-xs text-red-400" role="alert">
            {errors.name.message}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="slug" className="text-sm font-medium text-[#D7E2E0]">
          URL del espacio de trabajo
        </Label>
        <Input
          id="slug"
          autoComplete="off"
          placeholder="tu-empresa"
          aria-invalid={!!errors.slug}
          className={inputClassName}
          {...register('slug')}
        />
        <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
          <p className="text-[11px] uppercase tracking-[0.14em] text-[#7F8E8C]">
            Tu espacio estará disponible en
          </p>
          <p className="mt-1 text-sm text-[#CFE0DD]">
            <span className="text-emerald-400">{subdomain}</span>
            <span className="text-white/45">.nexocomercial.com</span>
          </p>
        </div>
        {errors.slug && (
          <p className="text-xs text-red-400" role="alert">
            {errors.slug.message}
          </p>
        )}
        {!errors.slug && slugHint && <p className="text-xs text-amber-300">{slugHint}</p>}
      </div>

      {serverError && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-3 text-sm text-red-300"
        >
          {serverError}
        </div>
      )}

      <Button
        type="submit"
        className="h-12 w-full rounded-xl bg-emerald-500 text-sm font-bold text-[#062117] hover:bg-emerald-400 focus-visible:ring-emerald-500/30"
        disabled={isSubmitting}
      >
        {isSubmitting ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Creando espacio de trabajo…
          </>
        ) : (
          <>
            {planPriceId ? (
              <>
                Continuar al pago simulado <span aria-hidden="true">→</span>
              </>
            ) : (
              <>
                Crear mi espacio de trabajo <span aria-hidden="true">→</span>
              </>
            )}
          </>
        )}
      </Button>

      <p className="text-xs leading-6 text-[#7F8E8C]">
        Al crear un espacio, aceptas los{' '}
        <Link
          href="/terminos-y-condiciones"
          className="text-[#B9C8C5] underline decoration-white/20 underline-offset-4 hover:text-white"
        >
          Terms
        </Link>{' '}
        y{' '}
        <Link
          href="/politica-y-privacidad"
          className="text-[#B9C8C5] underline decoration-white/20 underline-offset-4 hover:text-white"
        >
          Privacy Policy
        </Link>
        .
      </p>
    </form>
  );
}
