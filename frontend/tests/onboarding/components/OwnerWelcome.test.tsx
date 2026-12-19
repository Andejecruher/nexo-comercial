import { OwnerWelcome } from '@/components/onboarding/OwnerWelcome';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  logout: vi.fn(),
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
  mocks.status = 'authenticated';
  mocks.user = { id: 'owner-1', roles: [] };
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

  it('sends unauthenticated visitors to login', async () => {
    mocks.status = 'unauthenticated';

    render(<OwnerWelcome />);

    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith('/login?redirectTo=%2Fonboarding%2Fwelcome'),
    );
  });
});
