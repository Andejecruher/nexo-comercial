'use client';

/**
 * Login form for Nexo Comercial.
 */

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/hooks/shared/useAuth';
import { hasPanelAccess } from '@/lib/shared/panel-access';
import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { type Resolver, useForm } from 'react-hook-form';
import { z } from 'zod';

const LoginSchema = z.object({
  email: z.string().email('Ingresa un correo válido'),
  password: z.string().min(1, 'La contraseña es requerida'),
});

type LoginFormValues = z.infer<typeof LoginSchema>;

const inputClassName =
  'h-12 rounded-xl border-input bg-background text-foreground placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:ring-primary/20';

export function LoginForm() {
  const { login } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [showContraseña, setShowContraseña] = useState(false);
  const [serverError, setServerError] = useState<string | undefined>(undefined);
  const registered = searchParams.get('registered') === '1';

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(
      LoginSchema as unknown as Parameters<typeof zodResolver>[0],
    ) as Resolver<LoginFormValues>,
  });

  const onSubmit = async (values: LoginFormValues) => {
    setServerError(undefined);
    const { error, user } = await login(values);

    if (error) {
      setServerError(error);
      return;
    }

    // Owners have no panel roles: their entry point is the onboarding welcome.
    if (!hasPanelAccess(user?.roles)) {
      router.push('/onboarding/welcome');
      return;
    }

    const redirectTo = searchParams.get('redirectTo') ?? '/admin';
    router.push(redirectTo);
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" noValidate>
      {registered && !serverError && (
        <div
          role="status"
          className="rounded-xl border border-primary/25 bg-primary/10 px-4 py-3 text-sm text-foreground"
        >
          Espacio de trabajo creado. Ya puedes iniciar sesión con tu correo y contraseña.
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="email" className="text-sm font-medium text-foreground">
          Correo electrónico
        </Label>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          placeholder="tu@empresa.com"
          aria-invalid={!!errors.email}
          className={inputClassName}
          {...register('email')}
        />
        {errors.email && (
          <p className="text-xs text-destructive" role="alert">
            {errors.email.message}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="password" className="text-sm font-medium text-foreground">
            Contraseña
          </Label>
          <Link
            href="/forgot-password"
            className="text-xs font-semibold text-secondary transition-colors hover:text-primary"
          >
            ¿Olvidaste tu contraseña?
          </Link>
        </div>
        <div className="relative">
          <Input
            id="password"
            type={showContraseña ? 'text' : 'password'}
            autoComplete="current-password"
            placeholder="Ingresa tu contraseña"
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
        {errors.password && (
          <p className="text-xs text-destructive" role="alert">
            {errors.password.message}
          </p>
        )}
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
        className="h-12 w-full rounded-xl bg-primary text-sm font-bold text-primary-foreground hover:bg-primary/90 focus-visible:ring-primary/30"
        disabled={isSubmitting}
      >
        {isSubmitting ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Iniciando sesión…
          </>
        ) : (
          'Iniciar sesión'
        )}
      </Button>
    </form>
  );
}
