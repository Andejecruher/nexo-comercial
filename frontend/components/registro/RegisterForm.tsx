'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { type Resolver, useForm, useWatch } from 'react-hook-form';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { slugify } from '@/lib/registro/model';
import { tenantService } from '@/lib/registro/service';

const RegisterSchema = z.object({
  ownerFullName: z.string().trim().min(2, 'Ingresa tu nombre completo').max(255),
  contactEmail: z.string().trim().email('Ingresa un correo corporativo válido').max(254),
  name: z.string().trim().min(2, 'Ingresa el nombre de tu empresa').max(100),
  slug: z
    .string()
    .min(3, 'Usa al menos 3 caracteres')
    .max(60, 'Usa máximo 60 caracteres')
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Usa minúsculas, números y guiones'),
  password: z.string().min(8, 'Usa al menos 8 caracteres'),
});

type RegisterFormValues = z.infer<typeof RegisterSchema>;

const inputClassName =
  'h-12 rounded-xl border-input bg-background text-foreground placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:ring-primary/20';

function getContraseñaStrength(password: string) {
  let score = 0;
  if (password.length >= 8) score += 1;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
  if (/\d/.test(password) || /[^A-Za-z0-9]/.test(password)) score += 1;
  if (password.length >= 12) score += 1;
  const labels = ['Débil', 'Aceptable', 'Buena', 'Fuerte'];
  return { score, label: labels[Math.max(0, score - 1)] ?? 'Débil' };
}

export function RegisterForm() {
  const router = useRouter();
  const [showContraseña, setShowContraseña] = useState(false);
  const [serverError, setServerError] = useState<string | undefined>();
  const [slugHint, setSlugHint] = useState<string>('');

  const {
    register,
    handleSubmit,
    control,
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
      password: '',
    },
  });

  const [slug, password] = useWatch({ control, name: ['slug', 'password'] });
  const strength = useMemo(() => getContraseñaStrength(password || ''), [password]);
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
      const result = await tenantService.register({
        name: values.name,
        slug: values.slug,
        ownerFullName: values.ownerFullName,
        contactEmail: values.contactEmail,
        password: values.password,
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

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" noValidate>
      <div className="space-y-2">
        <Label htmlFor="ownerFullName" className="text-sm font-medium text-foreground">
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
          <p className="text-xs text-destructive" role="alert">
            {errors.ownerFullName.message}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="contactEmail" className="text-sm font-medium text-foreground">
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
          <p className="text-xs text-destructive" role="alert">
            {errors.contactEmail.message}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="name" className="text-sm font-medium text-foreground">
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
          <p className="text-xs text-destructive" role="alert">
            {errors.name.message}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="slug" className="text-sm font-medium text-foreground">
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
        <div className="rounded-xl border border-border bg-muted px-3 py-2.5">
          <p className="text-[11px] uppercase tracking-[0.14em] text-muted-foreground">
            Tu espacio estará disponible en
          </p>
          <p className="mt-1 text-sm text-[#CFE0DD]">
            <span className="text-secondary">{subdomain}</span>
            <span className="text-muted-foreground">.nexocomercial.com</span>
          </p>
        </div>
        {errors.slug && (
          <p className="text-xs text-destructive" role="alert">
            {errors.slug.message}
          </p>
        )}
        {!errors.slug && slugHint && <p className="text-xs text-muted-foreground">{slugHint}</p>}
      </div>

      <div className="space-y-2">
        <Label htmlFor="password" className="text-sm font-medium text-foreground">
          Contraseña
        </Label>
        <div className="relative">
          <Input
            id="password"
            type={showContraseña ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder="Crea una contraseña segura"
            aria-invalid={!!errors.password}
            className={`${inputClassName} pr-11`}
            {...register('password')}
          />
          <button
            type="button"
            aria-label={showContraseña ? 'Ocultar contraseña' : 'Mostrar contraseña'}
            onClick={() => setShowContraseña((v) => !v)}
            className="absolute inset-y-0 right-0 flex items-center px-3 text-muted-foreground transition-colors hover:text-foreground"
          >
            {showContraseña ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
        <div className="space-y-2">
          <div className="flex gap-1.5" aria-hidden="true">
            {[0, 1, 2, 3].map((index) => (
              <span
                key={index}
                className={`h-1 flex-1 rounded-full ${index < strength.score ? 'bg-primary' : 'bg-muted'}`}
              />
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Seguridad de la contraseña:{' '}
            <span className="text-foreground">
              {password ? strength.label : 'Crea una contraseña'}
            </span>
          </p>
        </div>
        {errors.password && (
          <p className="text-xs text-destructive" role="alert">
            {errors.password.message}
          </p>
        )}
      </div>

      {serverError && (
        <div
          role="alert"
          className="rounded-xl border border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {serverError}
        </div>
      )}

      <Button
        type="submit"
        className="h-12 w-full rounded-xl bg-primary text-sm font-bold text-primary-foreground hover:bg-primary/90 focus-visible:ring-primary/30"
        disabled={isSubmitting}
      >
        {isSubmitting ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Creando espacio de trabajo…
          </>
        ) : (
          <>
            Crear mi espacio de trabajo <span aria-hidden="true">→</span>
          </>
        )}
      </Button>

      <p className="text-xs leading-6 text-muted-foreground">
        Al crear un espacio, aceptas los{' '}
        <Link
          href="/terminos-y-condiciones"
          className="text-foreground underline decoration-foreground/20 underline-offset-4 hover:text-primary"
        >
          términos y condiciones
        </Link>{' '}
        y la{' '}
        <Link
          href="/politica-y-privacidad"
          className="text-foreground underline decoration-foreground/20 underline-offset-4 hover:text-primary"
        >
          política de privacidad
        </Link>
        .
      </p>
    </form>
  );
}
