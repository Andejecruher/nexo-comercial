import { OwnerWelcome } from '@/components/onboarding/OwnerWelcome';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  logout: vi.fn(),
  status: 'authenticated',
  user: { id: 'owner-1', roles: [] as string[] },
  fetchOwnerTenant: vi.fn(),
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

  it('sends unauthenticated visitors to login', async () => {
    mocks.status = 'unauthenticated';

    render(<OwnerWelcome />);

    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith('/login?redirectTo=%2Fonboarding%2Fwelcome'),
    );
  });
});
