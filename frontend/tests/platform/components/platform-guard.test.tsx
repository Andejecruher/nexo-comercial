import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformGuard } from '@/components/platform/platform-guard';
import { getMockRouter, resetMockRouter } from '@/tests/shared/utils/next-navigation';

const mocks = vi.hoisted(() => ({
  status: 'loading' as string,
  roles: [] as string[],
}));

vi.mock('@/hooks/shared/useAuth', () => ({
  useAuth: () => ({
    status: mocks.status,
    isAuthenticated: mocks.status === 'authenticated',
    user:
      mocks.status === 'authenticated'
        ? { id: 'u1', email: 'u@example.test', fullName: 'User', roles: mocks.roles }
        : undefined,
  }),
}));

function push() {
  return getMockRouter().push;
}

describe('PlatformGuard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockRouter();
    mocks.status = 'loading';
    mocks.roles = [];
  });

  it('waits while the session is being restored', () => {
    render(<PlatformGuard>Central</PlatformGuard>);
    expect(screen.queryByText('Central')).not.toBeInTheDocument();
    expect(push()).not.toHaveBeenCalled();
  });

  it('admits only platform operators', () => {
    mocks.status = 'authenticated';
    mocks.roles = ['SUPER_ADMIN'];
    render(<PlatformGuard>Central</PlatformGuard>);
    expect(screen.getByText('Central')).toBeInTheDocument();
  });

  it('denies tenant accounts explicitly instead of redirecting them', () => {
    mocks.status = 'authenticated';
    mocks.roles = [];
    render(<PlatformGuard>Central</PlatformGuard>);
    expect(screen.queryByText('Central')).not.toBeInTheDocument();
    expect(screen.getByText('Esta área es solo para operadores de plataforma')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir a mi espacio de trabajo' })).toHaveAttribute(
      'href',
      '/admin',
    );
    expect(push()).not.toHaveBeenCalled();
  });

  it('redirects unauthenticated visitors to login preserving the destination', () => {
    mocks.status = 'unauthenticated';
    render(<PlatformGuard>Central</PlatformGuard>);
    expect(push()).toHaveBeenCalledWith(expect.stringContaining('/login?redirectTo='));
  });
});
