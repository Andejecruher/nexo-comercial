'use client';
import { useEffect, useState } from 'react';
import { FormProvider, useForm } from 'react-hook-form';
import type { FieldErrors } from 'react-hook-form';
import { ArrowRight, CheckCircle2 } from 'lucide-react';
import { Toaster, toast } from 'sonner';
import Link from 'next/link';
import { defaults, schema, type Values } from '@/lib/registro/model';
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
          ['Correo de contacto', v.contactEmail],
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
    </>
  );
}
function TenantRegistrationSuccess({ name }: { name: string }) {
  return (
    <div className="nx-card nx-success" role="status">
      <CheckCircle2 size={34} />
      <h2>{tenantService.demo ? 'Demostración completada' : 'Empresa registrada'}</h2>
      <p>
        {tenantService.demo
          ? `Has revisado la configuración de ${name}. No se ha creado un tenant real ni se han guardado los datos.`
          : `${name} está pendiente de habilitación.`}
      </p>
      <Link className="nx-btn" href="/">
        Volver al inicio
      </Link>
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
    [success, setSuccess] = useState(false);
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
            ? ['name', 'slug', 'contactEmail', 'contactPhone', 'timezone', 'currency']
            : step === 1
              ? ['primaryColor', 'secondaryColor']
              : undefined,
          { shouldFocus: true },
        ))
      )
        return;
      if (step === 0 && !(await tenantService.checkSlug(v.slug))) {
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
      await tenantService.register(form.getValues(), logo);
      toast.success(tenantService.demo ? 'Demostración completada' : 'Registro recibido');
      setSuccess(true);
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
      {success ? (
        <TenantRegistrationSuccess name={v.name} />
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
