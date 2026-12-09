import Image from 'next/image';
import { TenantBrandingProvider } from '@/components/shared/tenant-branding-provider';
import { defaults, hex, type Values } from '@/lib/registro/model';
import { activity } from '@/lib/shared/product-demo';

export function TenantBrandingPreview({ v, logo }: { v: Values; logo?: string }) {
  const primary = hex.safeParse(v.primaryColor).success ? v.primaryColor : defaults.primaryColor;
  const secondary = hex.safeParse(v.secondaryColor).success
    ? v.secondaryColor
    : defaults.secondaryColor;

  return (
    <TenantBrandingProvider
      className="nx-tenant-view"
      primaryColor={primary}
      secondaryColor={secondary}
    >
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
              {activity.map((value, index) => (
                <i key={index} style={{ height: value + 'px' }} />
              ))}
            </div>
          </article>
          <span className="nx-tenant-cta">Nueva conversación</span>
        </div>
      </div>
    </TenantBrandingProvider>
  );
}
