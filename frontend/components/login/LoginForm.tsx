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
  'h-12 rounded-xl border-white/10 bg-[#0E1417] text-white placeholder:text-white/25 focus-visible:border-emerald-500 focus-visible:ring-emerald-500/20';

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
        <div role="status" className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          Espacio de trabajo creado. Ya puedes iniciar sesión con tu correo y contraseña.
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="email" className="text-sm font-medium text-[#D7E2E0]">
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
          <p className="text-xs text-red-400" role="alert">
            {errors.email.message}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="password" className="text-sm font-medium text-[#D7E2E0]">
            Contraseña
          </Label>
          <Link
            href="/forgot-password"
            className="text-xs font-semibold text-emerald-400 transition-colors hover:text-emerald-300"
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
            tabIndex={-1}
            aria-label={showContraseña ? 'Ocultar contraseña' : 'Mostrar contraseña'}
            onClick={() => setShowContraseña((v) => !v)}
            className="absolute inset-y-0 right-0 flex items-center px-3 text-white/45 transition-colors hover:text-white"
          >
            {showContraseña ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
        {errors.password && (
          <p className="text-xs text-red-400" role="alert">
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
        className="h-12 w-full rounded-xl bg-emerald-500 text-sm font-bold text-[#062117] hover:bg-emerald-400 focus-visible:ring-emerald-500/30"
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
