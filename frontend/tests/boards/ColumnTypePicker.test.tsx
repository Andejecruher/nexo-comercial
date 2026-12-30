import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ColumnTypePicker } from '@/components/boards/ColumnTypePicker';

describe('Selector de tipo de columna', () => {
  it('presenta los seis tipos con explicaciones y actualiza la selección', () => {
    const onValueChange = vi.fn();
    render(<ColumnTypePicker value="text" onValueChange={onValueChange} />);

    expect(screen.getAllByRole('radio')).toHaveLength(6);
    expect(screen.getByText('Nombres y notas')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Estado/ }));

    expect(onValueChange).toHaveBeenCalledWith('status');
  });
});
