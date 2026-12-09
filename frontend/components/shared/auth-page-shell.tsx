import Link from 'next/link';
import type { ReactNode } from 'react';
import { BrandLogo } from '@/components/shared/brand/brand-logo';

type AuthSideItem = { title: string; description: string };

type AuthPageShellProps = {
  eyebrow: string;
  title: string;
  description: string;
  children: ReactNode;
  /** New split layout props */
  sideTitle?: string;
  sideDescription?: string;
  sideItems?: AuthSideItem[];
  footnote?: ReactNode;
  /** Legacy prop kept for compatibility */
  cardEyebrow?: string;
};

const defaultSideItems: AuthSideItem[] = [
  {
    title: '100% isolated multi-tenant environment',
    description: 'Each company gets its own secure workspace with separate data and users.',
  },
  {
    title: 'Direct connection to WhatsApp Cloud API',
    description: 'Centralize conversations and commercial follow-up with full context.',
  },
  {
    title: 'Brand customization and your own subdomain',
    description: 'Operate with your identity, your team, and your own workspace URL.',
  },
];

/** Shared auth shell for login/register and recovery flows. */
export function AuthPageShell({
  eyebrow,
  title,
  description,
  children,
  sideTitle = 'Your commercial operation, in one place.',
  sideDescription = 'Connect WhatsApp, CRM, and automation in an isolated workspace built for each company.',
  sideItems = defaultSideItems,
  footnote,
  cardEyebrow,
}: AuthPageShellProps) {
  return (
    <main className="min-h-screen bg-[#080C0E] text-[#F3F7F6]">
      <div className="mx-auto grid min-h-screen w-full max-w-[1400px] lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
        <section className="flex flex-col justify-center px-6 py-10 sm:px-10 lg:px-16 xl:px-24">
          <div className="mx-auto w-full max-w-[480px]">
            <Link href="/" className="inline-flex items-center gap-3 text-white" aria-label="Go to Nexo Comercial home">
              <BrandLogo size="lg" label="" />
              <span className="text-[19px] tracking-tight">
                <span className="font-black text-white">Nexo</span>{' '}
                <span className="font-medium text-white/65">Comercial</span>
              </span>
            </Link>

            <div className="mt-12">
              <p className="text-[11px] font-bold uppercase tracking-[0.24em] text-emerald-400/90">
                {cardEyebrow ?? eyebrow}
              </p>
              <h1 className="mt-4 text-4xl font-black tracking-tight text-white sm:text-[44px] sm:leading-[1.05]">
                {title}
              </h1>
              <p className="mt-4 max-w-[440px] text-[15px] leading-7 text-[#9BA8A7]">{description}</p>
            </div>

            <div className="mt-10">{children}</div>

            {footnote ? <div className="mt-8 text-sm text-[#9BA8A7]">{footnote}</div> : null}
          </div>
        </section>

        <section className="relative hidden overflow-hidden border-l border-white/10 bg-[#0A1012] px-10 py-12 lg:flex lg:flex-col lg:justify-center xl:px-16">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(16,185,129,0.18),transparent_34%),radial-gradient(circle_at_20%_80%,rgba(16,185,129,0.10),transparent_28%)]"
          />
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 opacity-[0.35]"
            style={{
              backgroundImage:
                'linear-gradient(rgba(255,255,255,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.04) 1px, transparent 1px)',
              backgroundSize: '36px 36px',
              maskImage: 'radial-gradient(circle at center, black 35%, transparent 100%)',
              WebkitMaskImage: 'radial-gradient(circle at center, black 35%, transparent 100%)',
            }}
          />

          <div className="relative mx-auto w-full max-w-[560px]">
            <p className="inline-flex items-center gap-2 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.18em] text-emerald-300">
              <span className="size-1.5 rounded-full bg-emerald-400" />
              Built for B2B operations
            </p>
            <h2 className="mt-6 text-3xl font-black tracking-tight text-white xl:text-[40px] xl:leading-[1.1]">
              {sideTitle}
            </h2>
            <p className="mt-4 max-w-[460px] text-[15px] leading-7 text-[#9BA8A7]">{sideDescription}</p>

            <div className="mt-10 space-y-4">
              {sideItems.map((item) => (
                <div
                  key={item.title}
                  className="rounded-2xl border border-white/10 bg-[#0E1417]/90 p-5 backdrop-blur-sm"
                >
                  <div className="flex items-start gap-4">
                    <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border border-emerald-500/20 bg-emerald-500/10 text-emerald-400">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                        <path d="M20 6L9 17l-5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-white">{item.title}</p>
                      <p className="mt-1 text-sm leading-6 text-[#95A3A2]">{item.description}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-8 rounded-2xl border border-white/10 bg-[#0B1113] p-5">
              <div className="flex items-center justify-between border-b border-white/8 pb-4">
                <div className="flex items-center gap-2">
                  <span className="size-2 rounded-full bg-emerald-400" />
                  <span className="text-xs font-semibold text-[#C7D3D1]">Workspace preview</span>
                </div>
                <span className="rounded-full bg-white/5 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#8FA09E]">
                  Isolated
                </span>
              </div>
              <div className="mt-4 grid grid-cols-[120px_1fr] gap-3">
                <div className="rounded-xl border border-white/8 bg-white/[0.03] p-3">
                  <div className="h-2 w-10 rounded bg-emerald-400/70" />
                  <div className="mt-4 space-y-2">
                    <div className="h-2 w-full rounded bg-white/10" />
                    <div className="h-2 w-4/5 rounded bg-white/6" />
                    <div className="h-2 w-3/4 rounded bg-white/6" />
                  </div>
                </div>
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-3">
                    {['Conversations', 'Pipeline', 'Revenue'].map((label) => (
                      <div key={label} className="rounded-xl border border-white/8 bg-white/[0.03] p-3">
                        <p className="text-[10px] text-[#8FA09E]">{label}</p>
                        <div className="mt-2 h-2 w-10 rounded bg-emerald-400/60" />
                      </div>
                    ))}
                  </div>
                  <div className="rounded-xl border border-white/8 bg-white/[0.03] p-3">
                    <div className="flex items-center justify-between">
                      <p className="text-[10px] text-[#8FA09E]">WhatsApp + CRM activity</p>
                      <p className="text-[10px] text-emerald-400">Live</p>
                    </div>
                    <div className="mt-3 flex items-end gap-1.5">
                      {[28, 44, 36, 58, 46, 72, 54].map((h, i) => (
                        <div key={i} className="w-full rounded-t bg-emerald-500/55" style={{ height: `${h}%`, minHeight: 18 }} />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}

export function AuthPageLoader() {
  return (
    <div className="flex justify-center py-12">
      <span
        className="size-7 animate-spin rounded-full border-2 border-emerald-500/20 border-t-emerald-400"
        aria-label="Loading"
      />
    </div>
  );
}
