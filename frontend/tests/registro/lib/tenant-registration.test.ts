import { httpTenantService } from '@/lib/registro/http';
import { defaults } from '@/lib/registro/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

const values = {
  ...defaults,
  name: 'Acme Norte',
  slug: 'acme-norte',
  ownerFullName: 'Ana Pérez',
  contactEmail: 'owner@example.test',
  contactPhone: '+52 55 1234 5678',
};

const receipt = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Acme Norte',
  slug: 'acme-norte',
  status: 'pending',
  branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  onboarding: {
    accountStatus: 'pending_activation',
    invitationStatus: 'sent',
    ownerEmail: 'owner@example.test',
  },
  createdAt: '2026-12-08T10:00:00.000Z',
};

afterEach(() => vi.unstubAllGlobals());

describe('real tenant registration client', () => {
  it('submits multipart FormData without a password or manual content type', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(receipt), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    const logo = new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' });

    await expect(httpTenantService.register(values, logo)).resolves.toMatchObject({
      slug: 'acme-norte',
      onboarding: { accountStatus: 'pending_activation', invitationStatus: 'sent' },
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/public\/tenants$/);
    expect(init.body).toBeInstanceOf(FormData);
    const body = init.body as FormData;
    expect(body.get('ownerFullName')).toBe('Ana Pérez');
    expect(body.get('contactEmail')).toBe('owner@example.test');
    expect(body.get('password')).toBeNull();
    expect(body.get('logo')).toBe(logo);
    expect(init.headers).not.toHaveProperty('Content-Type');
    expect(init.headers).not.toHaveProperty('Authorization');
  });

  it('accepts registration values without a password before sending', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(receipt), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(httpTenantService.register(values)).resolves.toMatchObject({
      onboarding: { accountStatus: 'pending_activation', invitationStatus: 'sent' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects the receipt when the backend omits onboarding state', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ ...receipt, onboarding: undefined }), { status: 201 }),
        ),
    );

    await expect(httpTenantService.register(values)).rejects.toBeDefined();
  });

  it('maps a 409 to a controlled slug-or-email message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'El identificador ya está en uso.' }), {
          status: 409,
        }),
      ),
    );

    await expect(httpTenantService.register(values)).rejects.toThrow(/identificador/i);
  });

  it('checks availability through the public endpoint', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ slug: 'acme-norte', available: false })));
    vi.stubGlobal('fetch', fetchMock);

    await expect(httpTenantService.checkSlug('acme-norte')).resolves.toBe(false);
    expect(fetchMock.mock.calls[0][0]).toContain(
      '/api/v1/public/tenants/check-slug?slug=acme-norte',
    );
  });
});
