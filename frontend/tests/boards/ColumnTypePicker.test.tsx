import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ColumnTypePicker } from '@/components/boards/ColumnTypePicker';

describe('Selector de tipo de campo', () => {
  it('ofrece los tipos del contrato y permite seleccionar uno', () => {
    const change = vi.fn();
    render(<ColumnTypePicker value="string" onValueChange={change} />);
    fireEvent.change(screen.getByLabelText('Tipo de campo'), { target: { value: 'enum_multi' } });
    expect(change).toHaveBeenCalledWith('enum_multi');
    expect(screen.getByRole('option', { name: 'Archivos' })).toBeInTheDocument();
  });
  it('bloquea el tipo después de la creación', () => {
    render(<ColumnTypePicker value="number" onValueChange={vi.fn()} disabled />);
    expect(screen.getByLabelText('Tipo de campo')).toBeDisabled();
  });
});
