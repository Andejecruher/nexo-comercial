import Link from 'next/link';
import type { ReactNode } from 'react';
import { BrandLogo } from '@/components/shared/brand/brand-logo';

type AuthSideItem = { title: string; description: string };

type AuthPageShellProps = {
  eyebrow: string;
  title: string;
  description: string;
  children: ReactNode;
  sideTitle?: string;
  sideDescription?: string;
  sideItems?: AuthSideItem[];
  footnote?: ReactNode;
  cardEyebrow?: string;
};

const defaultSideItems: AuthSideItem[] = [
  {
    title: 'Conversaciones con contexto',
    description: 'WhatsApp y la información de tus clientes, en el mismo lugar.',
  },
  {
    title: 'Seguimiento sin perder el hilo',
    description: 'Ten claros los responsables y próximos pasos de cada oportunidad.',
  },
  {
    title: 'Un espacio para tu equipo',
    description: 'Accede al entorno de tu empresa de forma segura.',
  },
];

const conversations = [
  {
    initials: 'MR',
    name: 'María Ramírez',
    context: 'Cotización · hace 4 min',
    stage: 'Por responder',
  },
  { initials: 'JL', name: 'Javier López', context: 'Seguimiento · hoy', stage: 'En negociación' },
];

export function AuthPageShell({
  eyebrow,
  title,
  description,
  children,
  sideTitle = 'Cada conversación puede convertirse en una oportunidad.',
  sideDescription = 'Organiza tus contactos, responde a tiempo y da seguimiento a cada venta desde Nexo Comercial.',
  sideItems = defaultSideItems,
  footnote,
  cardEyebrow,
}: AuthPageShellProps) {
  return (
    <main className="nexo-auth min-h-screen bg-background font-sans text-foreground lg:grid lg:grid-cols-2">
      <section className="flex flex-col bg-secondary px-6 py-4 text-secondary-foreground sm:px-10 sm:py-6 lg:sticky lg:top-0 lg:h-screen lg:min-h-screen lg:justify-center lg:self-start lg:px-12 lg:py-6 xl:px-20">
        <div className="mx-auto flex w-full max-w-xl flex-col gap-3 lg:gap-6">
          <Link
            href="/"
            className="inline-flex w-fit items-center gap-3"
            aria-label="Ir al inicio de Nexo Comercial"
          >
            <BrandLogo size="lg" variant="onDark" label="" />
            <span className="flex flex-col leading-none">
              <span className="text-[18px] tracking-tight">
                <span className="font-black text-white">Nexo</span>{' '}
                <span className="font-medium text-white/70">Comercial</span>
              </span>
              <span className="mt-1 text-[10px] font-semibold uppercase tracking-[0.17em] text-white/50">
                Canales y operación
              </span>
            </span>
          </Link>

          <p className="text-xs font-medium text-primary lg:hidden">
            WhatsApp + CRM para equipos comerciales
          </p>

          <div className="hidden lg:block">
            <p className="text-sm font-medium text-primary">
              WhatsApp + CRM para equipos comerciales
            </p>
            <h2 className="mt-3 max-w-lg text-balance text-3xl font-bold tracking-tight sm:text-4xl sm:leading-tight">
              {sideTitle}
            </h2>
            <p className="mt-3 max-w-lg text-sm leading-6 text-white/70 sm:text-base sm:leading-7">
              {sideDescription}
            </p>
          </div>

          <div className="hidden rounded-2xl border border-white/10 bg-white/[0.05] p-4 sm:p-5 lg:block">
            <div className="mb-4 flex items-center justify-between gap-4 border-b border-white/10 pb-4">
              <div>
                <p className="text-sm font-semibold text-white">Bandeja comercial</p>
                <p className="mt-1 text-xs text-white/55">Conversaciones y oportunidades</p>
              </div>
              <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium text-white/80">
                <span className="size-2 rounded-full bg-primary" aria-hidden="true" />
                Equipo activo
              </span>
            </div>

            <div
              role="group"
              className="flex flex-col gap-2.5"
              aria-label="Ejemplo de seguimiento de conversaciones"
            >
              {conversations.map((conversation) => (
                <div
                  key={conversation.name}
                  className="flex items-center gap-3 rounded-xl bg-white/[0.06] px-3 py-3"
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-semibold text-white/85">
                    {conversation.initials}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-white">{conversation.name}</p>
                    <p className="mt-0.5 truncate text-xs text-white/55">{conversation.context}</p>
                  </div>
                  <span className="hidden rounded-full border border-white/10 px-2.5 py-1 text-[11px] font-medium text-white/70 sm:inline-flex">
                    {conversation.stage}
                  </span>
                </div>
              ))}
            </div>
            <p className="mt-4 text-xs text-white/45">
              WhatsApp <span aria-hidden="true">·</span> clientes <span aria-hidden="true">·</span>{' '}
              seguimiento
            </p>
          </div>

          <ul className="hidden flex-wrap gap-2 lg:flex" aria-label="Ventajas de Nexo Comercial">
            {sideItems.map((item) => (
              <li
                key={item.title}
                className="rounded-full border border-white/10 px-3 py-2 text-xs font-medium text-white/70"
              >
                {item.title}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="flex min-h-[65vh] flex-col justify-center px-6 py-10 sm:px-10 lg:min-h-screen lg:px-12 lg:py-12 xl:px-20">
        <div className="mx-auto w-full max-w-[480px]">
          <div className="mb-8 sm:mb-10">
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-secondary">
              {cardEyebrow ?? eyebrow}
            </p>
            <h1 className="mt-3 text-balance text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
              {title}
            </h1>
            <p className="mt-3 text-sm leading-6 text-muted-foreground sm:text-base sm:leading-7">
              {description}
            </p>
          </div>

          {children}

          {footnote ? (
            <div className="mt-7 border-t border-border pt-6 text-sm leading-6 text-muted-foreground">
              {footnote}
            </div>
          ) : null}
        </div>
      </section>
    </main>
  );
}

export function AuthPageLoader() {
  return (
    <div className="flex justify-center py-12">
      <span
        className="size-7 animate-spin rounded-full border-2 border-primary/20 border-t-primary"
        aria-label="Cargando"
      />
    </div>
  );
}
