import { OwnerWelcome } from '@/components/onboarding/OwnerWelcome';
import { authStorage } from '@/lib/shared/auth-storage';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  logout: vi.fn(),
  refreshTenants: vi.fn(),
  tryRefreshToken: vi.fn(),
  getMe: vi.fn(),
  status: 'authenticated',
  user: { id: 'owner-1', roles: [] as string[] },
  fetchOwnerTenant: vi.fn(),
  saveOwnerBranding: vi.fn(),
}));

const router = { replace: mocks.replace };
vi.mock('next/navigation', () => ({
  useRouter: () => router,
}));
vi.mock('@/hooks/shared/useAuth', () => ({
  useAuth: () => ({ status: mocks.status, user: mocks.user, logout: mocks.logout }),
}));
vi.mock('@/hooks/shared/useTenant', () => ({
  useTenant: () => ({ refreshTenants: mocks.refreshTenants }),
}));
vi.mock('@/lib/shared/api-client', () => ({
  tryRefreshToken: mocks.tryRefreshToken,
  apiClient: { get: mocks.getMe },
}));
vi.mock('@/lib/onboarding/tenant-api', () => ({
  fetchOwnerTenant: mocks.fetchOwnerTenant,
  saveOwnerBranding: mocks.saveOwnerBranding,
}));

const context = {
  tenant: {
    id: 'tenant-1',
    name: 'Acme Norte',
    slug: 'acme-norte',
    status: 'pending' as const,
    createdAt: '2026-12-08T10:00:00.000Z',
  },
  branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  owner: { fullName: 'Ana Pérez', email: 'owner@example.test' },
  accountStatus: 'active' as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.status = 'authenticated';
  mocks.user = { id: 'owner-1', roles: [] };
  mocks.tryRefreshToken.mockResolvedValue(false);
  mocks.refreshTenants.mockResolvedValue(undefined);
});

describe('Owner welcome', () => {
  it('renders only the authenticated owner tenant and account state', async () => {
    mocks.fetchOwnerTenant.mockResolvedValue({ ok: true, data: context });

    render(<OwnerWelcome />);

    expect(await screen.findByRole('heading', { name: 'Acme Norte' })).toBeInTheDocument();
    expect(screen.getByText('Ana Pérez')).toBeInTheDocument();
    expect(screen.getByText('owner@example.test')).toBeInTheDocument();
    expect(screen.getByText('Activación completada')).toBeInTheDocument();
    expect(screen.getByText('Pendiente de habilitación')).toBeInTheDocument();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('sends authenticated panel users back to the dashboard', async () => {
    mocks.user = { id: 'admin-1', roles: ['LIDER'] };

    render(<OwnerWelcome />);

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/admin'));
    expect(mocks.fetchOwnerTenant).not.toHaveBeenCalled();
  });

  it('previews a changed color, reports failed saves, and confirms successful saves', async () => {
    mocks.fetchOwnerTenant.mockResolvedValue({ ok: true, data: context });
    const colors = { primaryColor: '#112233', secondaryColor: '#0F172A' };
    mocks.saveOwnerBranding
      .mockResolvedValueOnce({ ok: false, status: 500, message: 'No se pudo guardar la marca.' })
      .mockResolvedValueOnce({
        ok: true,
        data: { ...colors, onboardingCompletedAt: '2026-12-19T10:00:00Z' },
      });
    render(<OwnerWelcome />);

    const primary = await screen.findByLabelText('Color principal');
    fireEvent.change(primary, { target: { value: 'red' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar marca' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Usa un color HEX de seis dígitos.');
    expect(mocks.saveOwnerBranding).not.toHaveBeenCalled();

    fireEvent.change(primary, { target: { value: '#112233' } });
    expect(document.querySelector('[style*="--tenant-primary: #112233"]')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar marca' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo guardar la marca.');
    expect(screen.queryByText('Marca guardada')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar marca' }));
    expect(await screen.findByText('Marca guardada')).toBeInTheDocument();
    expect(mocks.saveOwnerBranding).toHaveBeenLastCalledWith(colors, undefined);
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('keeps the saved logo visible in the preview after saving and after replacing it', async () => {
    const savedLogoUrl = 'https://cdn.example.test/logo-current.webp';
    const replacementLogoUrl = 'https://cdn.example.test/logo-replacement.webp';
    mocks.fetchOwnerTenant.mockResolvedValue({
      ok: true,
      data: {
        ...context,
        branding: { ...context.branding, logoUrl: savedLogoUrl },
      },
    });
    mocks.saveOwnerBranding.mockImplementation(async (_colors: unknown, logo?: File) => ({
      ok: true,
      data: {
        primaryColor: '#112233',
        secondaryColor: '#0F172A',
        onboardingCompletedAt: '2026-12-19T10:00:00Z',
        logoUrl: logo ? replacementLogoUrl : savedLogoUrl,
      },
    }));
    URL.createObjectURL = vi.fn(() => 'blob:logo-preview');
    URL.revokeObjectURL = vi.fn();
    const { container } = render(<OwnerWelcome />);

    const logoImg = (src: string) => container.querySelector(`img[src="${src}"]`);
    await waitFor(() => expect(logoImg(savedLogoUrl)).not.toBeNull());

    // Saving colors only must not drop the stored logo from the preview.
    fireEvent.change(await screen.findByLabelText('Color principal'), {
      target: { value: '#112233' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar marca' }));
    expect(await screen.findByText('Marca guardada')).toBeInTheDocument();
    expect(logoImg(savedLogoUrl)).not.toBeNull();
    expect(mocks.saveOwnerBranding).toHaveBeenLastCalledWith(
      { primaryColor: '#112233', secondaryColor: '#0F172A' },
      undefined,
    );

    // Replacing the logo must swap the preview to the newly returned URL once saved.
    const file = new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Archivo de logotipo'), {
      target: { files: [file] },
    });
    expect(logoImg('blob:logo-preview')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar marca' }));
    await waitFor(() => expect(logoImg(replacementLogoUrl)).not.toBeNull());
    expect(logoImg('blob:logo-preview')).toBeNull();
    // With the branding consolidated and the account active, platform entry is offered.
    expect(screen.getByRole('button', { name: 'Entrar a la plataforma' })).toBeInTheDocument();
    expect(mocks.saveOwnerBranding).toHaveBeenLastCalledWith(
      { primaryColor: '#112233', secondaryColor: '#0F172A' },
      file,
    );
  });

  it('re-syncs the full profile and tenant branding before announcing the session update', async () => {
    mocks.fetchOwnerTenant.mockResolvedValue({ ok: true, data: context });
    mocks.saveOwnerBranding.mockResolvedValue({
      ok: true,
      data: {
        primaryColor: '#112233',
        secondaryColor: '#0F172A',
        onboardingCompletedAt: '2026-12-19T10:00:00Z',
      },
    });
    mocks.tryRefreshToken.mockResolvedValue(true);
    mocks.getMe.mockResolvedValue({
      ok: true,
      data: {
        user: {
          roles: ['SUPER_ADMIN'],
          fullName: 'Ana Pérez',
          permissions: ['tickets.view', 'users.view'],
          permissionsByModule: { tickets: ['view'], users: ['view'] },
          scope: { kind: 'admin' },
          isActive: true,
        },
      },
    });
    localStorage.setItem(
      'vc_user',
      JSON.stringify({
        id: 'owner-1',
        email: 'owner@example.test',
        fullName: 'Owner',
        roles: [],
        permissions: [],
        isActive: true,
      }),
    );
    const order: string[] = [];
    mocks.refreshTenants.mockImplementation(async () => {
      order.push('tenants');
    });
    const onUserUpdated = () => order.push('event');
    window.addEventListener('vc:user-updated', onUserUpdated);
    render(<OwnerWelcome />);

    fireEvent.click(await screen.findByRole('button', { name: 'Guardar marca' }));

    await waitFor(() => expect(order).toEqual(['tenants', 'event']));
    expect(authStorage.getUser()).toMatchObject({
      roles: ['SUPER_ADMIN'],
      permissions: ['tickets.view', 'users.view'],
      permissionsByModule: { tickets: ['view'], users: ['view'] },
      scope: { kind: 'admin' },
    });
    window.removeEventListener('vc:user-updated', onUserUpdated);
  });

  it('sends unauthenticated visitors to login', async () => {
    mocks.status = 'unauthenticated';

    render(<OwnerWelcome />);

    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith('/login?redirectTo=%2Fonboarding%2Fwelcome'),
    );
  });
});
