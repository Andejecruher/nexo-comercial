import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceBreadcrumbs, breadcrumbTrail } from '@/components/shared/workspace-breadcrumbs';
import { setMockPathname } from '@/tests/shared/utils/next-navigation';

describe('breadcrumbTrail', () => {
  it('derives human labels for workspace routes', () => {
    expect(breadcrumbTrail('/admin/conversaciones')).toEqual([
      { href: '/admin', label: 'Panel' },
      { href: '/admin/conversaciones', label: 'Conversaciones' },
    ]);
  });

  it('never exposes raw ids as labels', () => {
    const id = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';
    expect(breadcrumbTrail(`/admin/tickets/${id}`).at(-1)?.label).toBe('Detalle');
  });

  it('renders the current page as non-link', () => {
    setMockPathname('/platform/tenants');
    render(<WorkspaceBreadcrumbs />);
    expect(screen.getByRole('link', { name: 'Administración' })).toHaveAttribute(
      'href',
      '/platform',
    );
    expect(screen.getByText('Empresas')).toHaveAttribute('aria-current', 'page');
  });
});

beforeEach(() => setMockPathname('/'));
