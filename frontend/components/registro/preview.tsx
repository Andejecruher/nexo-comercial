import type { CSSProperties, ReactNode } from 'react';
import Image from 'next/image';
import { defaults, foreground, hex, type Values } from '@/lib/registro/model';
import { activity } from '@/lib/shared/product-demo';
export function TenantBrandingProvider({ v, children }: { v: Values; children: ReactNode }) {
  const p = hex.safeParse(v.primaryColor).success ? v.primaryColor : defaults.primaryColor;
  const s = hex.safeParse(v.secondaryColor).success ? v.secondaryColor : defaults.secondaryColor;
  return (
    <div
      className="nx-tenant-view"
      style={
        { '--tp': p, '--ts': s, '--tpt': foreground(p), '--tst': foreground(s) } as CSSProperties
      }
    >
      {children}
    </div>
  );
}
export function TenantBrandingPreview({ v, logo }: { v: Values; logo?: string }) {
  return (
    <TenantBrandingProvider v={v}>
      <small>VISTA PREVIA · DATOS DEMOSTRATIVOS</small>
      <div className="nx-tenant-shell">
        <aside>
          {logo && (
            <Image
              className="nx-logo"
              alt="Logotipo seleccionado"
              src={logo}
              width={72}
              height={42}
              unoptimized
            />
          )}
          <b>{v.name || 'Tu empresa'}</b>
          <span className="nx-tenant-active">Vista general</span>
          <span>Contactos</span>
          <span>Campañas</span>
        </aside>
        <div className="nx-tenant-main">
          <header>
            <strong>{v.name || 'Tu empresa'}</strong>
            <span>{(v.name.trim() || 'NC').slice(0, 2).toUpperCase()}</span>
          </header>
          <article>
            <small>Conversaciones</small>
            <b className="block">248</b>
            <div className="nx-bars" aria-label="Gráfica de actividad demostrativa">
              {activity.map((v, i) => (
                <i key={i} style={{ height: v + 'px' }} />
              ))}
            </div>
          </article>
          <span className="nx-tenant-cta">Nueva conversación</span>
        </div>
      </div>
    </TenantBrandingProvider>
  );
}
