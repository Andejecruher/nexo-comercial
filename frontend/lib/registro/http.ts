import { z } from 'zod';
import { receiptSchema, schema, slugSchema, type TenantService } from './model';
export function createHttpService(base = process.env.NEXT_PUBLIC_API_URL): TenantService {
  if (!base) throw new Error('Falta la URL del backend.');
  const url = new URL('/api/v1/public/tenants', base).href;
  return {
    demo: false,
    async checkSlug(slug) {
      const r = await fetch(
        `${url}/check-slug?${new URLSearchParams({ slug: slugSchema.parse(slug) })}`,
        { cache: 'no-store' },
      );
      if (!r.ok) throw new Error('No se pudo comprobar el identificador.');
      return z.object({ available: z.boolean() }).parse(await r.json()).available;
    },
    async register(values, logo) {
      const body = new FormData();
      Object.entries(schema.parse(values)).forEach(([key, value]) => {
        if (value) body.append(key, value);
      });
      if (logo) body.append('logo', logo);
      const r = await fetch(url, { method: 'POST', body });
      if (!r.ok)
        throw new Error(
          r.status === 409
            ? 'El identificador ya está en uso. Regresa al primer paso.'
            : 'No se pudo registrar la empresa. Inténtalo de nuevo.',
        );
      return receiptSchema.parse(await r.json());
    },
  };
}
