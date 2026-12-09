import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LandingPage } from '@/components/shared/landing/landing-page';

describe('landing interactive use cases', () => {
  it('switches every tab without changing hook order', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<LandingPage />);

    const cases = [
      ['Comercios y retail', /Recuperación por WhatsApp/],
      ['Agencias de marketing', /Cuentas de clientes/],
      ['Equipos comerciales', /Embudo de cierre/],
      ['Empresas de servicios', /Solicitudes de servicio/],
      ['Pymes', /Flujo comercial/],
    ] as const;

    for (const [tab, simulation] of cases) {
      fireEvent.click(screen.getByRole('tab', { name: tab }));
      expect(screen.getByText(simulation)).toBeInTheDocument();
    }

    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
