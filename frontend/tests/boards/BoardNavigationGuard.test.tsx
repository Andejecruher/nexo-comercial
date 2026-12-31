import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BoardNavigationGuard } from '@/components/boards/BoardNavigationGuard';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

describe('protección de navegación', () => {
  it('permite cancelar un enlace interno y ofrece continuar después', () => {
    const listener = vi.fn((event: Event) => event.preventDefault());
    const onNavigate = vi.fn();
    window.addEventListener('boards:navigation', listener);
    const { getByText, unmount } = render(
      <>
        <BoardNavigationGuard />
        <a
          href="/orders"
          onClick={(event) => {
            event.preventDefault();
            onNavigate();
          }}
        >
          Pedidos
        </a>
      </>,
    );
    fireEvent.click(getByText('Pedidos'));
    expect(listener).toHaveBeenCalledOnce();
    const event = listener.mock.calls[0][0] as CustomEvent<{
      href: string;
      continueNavigation: () => void;
    }>;
    expect(event.detail.href).toBe('/orders');
    expect(event.defaultPrevented).toBe(true);
    expect(onNavigate).not.toHaveBeenCalled();
    event.detail.continueNavigation();
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledOnce();
    unmount();
    window.removeEventListener('boards:navigation', listener);
  });
});
