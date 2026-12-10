'use client';
import { useEffect, useState } from 'react';
import { FormProvider, useForm } from 'react-hook-form';
import type { FieldErrors } from 'react-hook-form';
import { ArrowRight, CheckCircle2, MailCheck, MailWarning } from 'lucide-react';
import { Toaster, toast } from 'sonner';
import Link from 'next/link';
import { defaults, schema, type TenantReceipt, type Values } from '@/lib/registro/model';
import { tenantService } from '@/lib/registro/service';
import { TenantCompanyForm } from './company';
import { TenantBrandingForm } from './branding';
import { TenantBrandingPreview } from './preview';
const steps = ['Empresa', 'Identidad visual', 'Confirmación'];
function TenantReview({ v, logo }: { v: Values; logo?: File }) {
  return (
    <>
      <h2>Revisa tu configuración</h2>
      <dl className="nx-review">
        {[
          ['Empresa', v.name],
          ['Identificador', v.slug],
          ['Propietario', v.ownerFullName],
          ['Correo del propietario', v.contactEmail],
          ['Teléfono', v.contactPhone || 'No indicado'],
          ['Configuración regional', `${v.timezone} · ${v.currency}`],
          ['Logotipo', logo?.name || 'Sin logotipo'],
          ['Colores', `${v.primaryColor} · ${v.secondaryColor}`],
        ].map(([key, val]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{val}</dd>
          </div>
        ))}
      </dl>
      <p className="nx-hint">
        Al registrar la empresa, enviaremos una invitación al correo del propietario para que defina
        su contraseña y active la cuenta. El espacio de trabajo comenzará pendiente de habilitación.
      </p>
    </>
  );
}

const invitationCopy = {
  sent: {
    title: 'Invitación enviada',
    body: 'Enviamos el enlace de activación al correo del propietario. Revisá la bandeja de entrada y la carpeta de spam.',
  },
  pending: {
    title: 'Invitación en preparación',
    body: 'La cuenta quedó creada y la invitación está pendiente de entrega. Podés reenviarla en unos minutos.',
  },
  failed: {
    title: 'No pudimos entregar la invitación',
    body: 'La empresa y la cuenta quedaron creadas, pero el correo no pudo entregarse. Podés reenviarlo cuando quieras.',
  },
  not_required: {
    title: 'La cuenta está lista',
    body: 'La cuenta del propietario quedó activa con la contraseña definida durante el registro. No se envió un enlace de activación.',
  },
} as const;

function TenantRegistrationSuccess({ receipt }: { receipt: TenantReceipt }) {
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [resendError, setResendError] = useState('');
  const delivery = invitationCopy[receipt.onboarding.invitationStatus];
  const canResend =
    receipt.onboarding.invitationStatus !== 'sent' &&
    receipt.onboarding.invitationStatus !== 'not_required' &&
    !tenantService.demo;

  async function resend() {
    if (resending) return;
    setResending(true);
    setResendError('');
    try {
      await tenantService.resendInvitation(receipt.onboarding.ownerEmail);
      setResent(true);
      toast.success('Solicitud de reenvío recibida');
    } catch (e) {
      setResendError(
        e instanceof Error ? e.message : 'No pudimos reenviar la invitación. Intentá más tarde.',
      );
    } finally {
      setResending(false);
    }
  }

  return (
    <div className="nx-card nx-success" role="status">
      <CheckCircle2 size={34} />
      <h2>{tenantService.demo ? 'Demostración completada' : 'Empresa registrada'}</h2>
      <p>
        {tenantService.demo
          ? `Revisaste la configuración de ${receipt.name}. No se creó un tenant real ni se enviaron correos.`
          : `${receipt.name} está pendiente de habilitación. La cuenta del propietario está pendiente de activación.`}
      </p>

      <dl className="nx-review">
        {[
          ['Empresa', receipt.name],
          ['Identificador', receipt.slug],
          ['Estado de la empresa', receipt.status],
          ['Correo del propietario', receipt.onboarding.ownerEmail],
          [
            'Cuenta del propietario',
            receipt.onboarding.accountStatus === 'active' ? 'Activa' : 'Pendiente de activación',
          ],
        ].map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>

      <div className="nx-tenant-view">
        <small>IDENTIDAD VISUAL REGISTRADA</small>
        <div className="nx-tenant-shell">
          <aside style={{ background: receipt.branding.secondaryColor }}>
            {receipt.branding.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                className="nx-logo"
                alt={`Logotipo de ${receipt.name}`}
                src={receipt.branding.logoUrl}
                width={72}
                height={42}
              />
            )}
            <b>{receipt.name}</b>
          </aside>
          <div className="nx-tenant-main">
            <header>
              <strong>{receipt.name}</strong>
              <span style={{ background: receipt.branding.primaryColor }} />
            </header>
            <div className="nx-palettes">
              <i style={{ background: receipt.branding.primaryColor }} />{' '}
              {receipt.branding.primaryColor}
              <i style={{ background: receipt.branding.secondaryColor }} />{' '}
              {receipt.branding.secondaryColor}
            </div>
          </div>
        </div>
      </div>

      <div className="nx-delivery" data-status={receipt.onboarding.invitationStatus}>
        {receipt.onboarding.invitationStatus === 'sent' ? (
          <MailCheck size={18} />
        ) : receipt.onboarding.invitationStatus === 'not_required' ? (
          <CheckCircle2 size={18} />
        ) : (
          <MailWarning size={18} />
        )}
        <div>
          <b>{delivery.title}</b>
          <p>{delivery.body}</p>
        </div>
      </div>

      <p className="nx-hint">
        {receipt.onboarding.accountStatus === 'active'
          ? 'La cuenta del propietario está activa. La empresa seguirá en estado pendiente hasta que el equipo de Nexo la habilite.'
          : 'Para activar la cuenta, el propietario debe abrir el enlace recibido, definir su contraseña y luego iniciar sesión. La empresa seguirá en estado pendiente hasta que el equipo de Nexo la habilite.'}
      </p>

      {resendError && (
        <p className="nx-error" role="alert">
          {resendError}
        </p>
      )}
      {canResend && (
        <button
          className="nx-ghost"
          type="button"
          disabled={resending || resent}
          onClick={() => void resend()}
        >
          {resent ? 'Reenvío solicitado' : resending ? 'Reenviando…' : 'Reenviar invitación'}
        </button>
      )}

      <div className="nx-hero-actions">
        <Link className="nx-btn" href="/">
          Volver al inicio
        </Link>
        <Link className="nx-secondary" href="/login">
          Ir a iniciar sesión
        </Link>
      </div>
    </div>
  );
}
export function TenantRegistrationWizard() {
  const form = useForm<Values>({
    resolver: (values) => {
      const result = schema.safeParse(values);
      if (result.success) return { values: result.data, errors: {} };
      const errors: FieldErrors<Values> = {};
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof Values;
        errors[key] ??= { type: issue.code, message: issue.message };
      }
      return { values: {}, errors };
    },
    defaultValues: defaults,
    mode: 'onBlur',
  });
  const v = form.watch();
  const [step, setStep] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [logo, setLogo] = useState<File>(),
    [url, setUrl] = useState<string>(),
    [receipt, setReceipt] = useState<TenantReceipt>();
  useEffect(() => {
    const next = logo ? URL.createObjectURL(logo) : undefined;
    setUrl(next);
    return () => {
      if (next) URL.revokeObjectURL(next);
    };
  }, [logo]);
  async function advance() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (
        !(await form.trigger(
          step === 0
            ? [
                'name',
                'slug',
                'ownerFullName',
                'contactEmail',
                'contactPhone',
                'timezone',
                'currency',
              ]
            : step === 1
              ? ['primaryColor', 'secondaryColor']
              : undefined,
          { shouldFocus: true },
        ))
      )
        return;
      const current = form.getValues();
      if (step === 0 && !(await tenantService.checkSlug(current.slug))) {
        form.setError(
          'slug',
          { message: 'Este identificador está reservado. Elige otro.' },
          { shouldFocus: true },
        );
        return;
      }
      if (step < 2) {
        setStep(step + 1);
        return;
      }
      const result = await tenantService.register(current, logo);
      toast.success(tenantService.demo ? 'Demostración completada' : 'Registro recibido');
      setReceipt(result);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'No se pudo completar la operación. Vuelve a intentarlo.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="nx-reg nx-wrap">
      <Toaster position="bottom-right" />
      {receipt ? (
        <TenantRegistrationSuccess receipt={receipt} />
      ) : (
        <>
          <span className="nx-kicker">
            {tenantService.demo ? 'REGISTRO DEMOSTRATIVO' : 'REGISTRO DE EMPRESAS'}
          </span>
          <h1>Crea tu espacio de trabajo.</h1>
          <p>
            {tenantService.demo
              ? 'Explora el registro sin crear una empresa real. Los datos no se envían ni se guardan.'
              : 'Configura la empresa para solicitar su habilitación.'}
          </p>
          <ol className="nx-progress">
            {steps.map((s, i) => (
              <li
                key={s}
                className={step >= i ? 'on' : ''}
                aria-current={i === step ? 'step' : undefined}
              >
                0{i + 1} · {s}
              </li>
            ))}
          </ol>
          <div className="nx-regcols">
            <FormProvider {...form}>
              <form
                className="nx-card"
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  void advance();
                }}
              >
                <fieldset disabled={busy}>
                  {step === 0 ? (
                    <TenantCompanyForm />
                  ) : step === 1 ? (
                    <TenantBrandingForm logo={logo} onLogo={setLogo} />
                  ) : (
                    <TenantReview v={v} logo={logo} />
                  )}
                </fieldset>
                {error && (
                  <p className="nx-error" role="alert">
                    {error}
                  </p>
                )}
                <div className="nx-regfooter">
                  {step > 0 && (
                    <button
                      className="nx-ghost"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setError('');
                        setStep(step - 1);
                      }}
                    >
                      Atrás
                    </button>
                  )}
                  <button className="nx-btn" disabled={busy} type="submit">
                    {busy
                      ? 'Procesando…'
                      : error
                        ? 'Reintentar'
                        : step === 2
                          ? 'Registrar mi empresa'
                          : 'Continuar'}
                    <ArrowRight size={15} />
                  </button>
                </div>
              </form>
            </FormProvider>
            <TenantBrandingPreview v={v} logo={url} />
          </div>
        </>
      )}
    </main>
  );
}
