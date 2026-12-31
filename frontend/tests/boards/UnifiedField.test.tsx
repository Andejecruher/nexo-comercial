import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UnifiedField } from '@/components/boards/UnifiedField';
import { boardsApi, type Column } from '@/lib/boards/api';
const column = (type: Column['type']): Column => ({
  id: 'id',
  key: 'campo',
  name: 'Campo',
  type,
  isRequired: false,
  isConfidential: false,
  position: 0,
  config: {},
});
const props = { boardId: 'b', isAdmin: true, onChange: vi.fn() };
describe('Campo unificado', () => {
  it('oculta los valores confidenciales', () => {
    render(
      <UnifiedField
        {...props}
        column={{ ...column('string'), isConfidential: true }}
        value="secreto"
        isAdmin={false}
      />,
    );
    expect(screen.getByText('••••••••')).toBeInTheDocument();
    expect(screen.queryByText('secreto')).not.toBeInTheDocument();
  });
  it('edita booleanos directamente', () => {
    const onChange = vi.fn();
    render(
      <UnifiedField {...props} column={column('boolean')} value={false} onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onChange).toHaveBeenCalledWith(true);
  });
  it('muestra las etiquetas agrupadas sin peticiones adicionales', () => {
    render(
      <UnifiedField
        {...props}
        column={column('contact_multi')}
        value={['a', 'b', 'c']}
        included={{
          campo: [
            { id: 'a', label: 'Ana' },
            { id: 'b', label: 'Beto' },
            { id: 'c', label: 'Ceci' },
          ],
        }}
      />,
    );
    expect(screen.getByText('Ana')).toBeInTheDocument();
    expect(screen.getByText('Beto')).toBeInTheDocument();
    expect(screen.getByText('+1')).toBeInTheDocument();
  });
  it('permite limpiar una fecha', async () => {
    const onChange = vi.fn();
    render(
      <UnifiedField {...props} column={column('date')} value="2024-01-01" onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Editar Campo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar' }));
    expect(onChange).toHaveBeenCalledWith(null);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Limpiar' })).not.toBeInTheDocument(),
    );
  });
  it('presenta lookup como lectura y formato numérico', () => {
    const { rerender } = render(
      <UnifiedField {...props} column={column('lookup')} value="Consulta" />,
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(
      <UnifiedField
        {...props}
        column={{ ...column('number'), config: { decimals: 2 } }}
        value={1234}
      />,
    );
    expect(screen.getByText('1,234.00')).toBeInTheDocument();
  });

  it('renderiza texto, URL, opciones y archivos', () => {
    const { rerender } = render(
      <UnifiedField {...props} column={column('string')} value="https://example.com" />,
    );
    expect(screen.getByRole('link', { name: 'Abrir enlace' })).toHaveAttribute(
      'href',
      'https://example.com',
    );
    rerender(
      <UnifiedField
        {...props}
        column={{
          ...column('enum_multi'),
          config: { options: [{ id: 'a', label: 'Activo', color: '#ff0000' }] },
        }}
        value={['a']}
      />,
    );
    expect(screen.getByText('Activo')).toBeInTheDocument();
    rerender(<UnifiedField {...props} column={column('files')} value={['a', 'b']} />);
    expect(screen.getByText('2 archivos')).toBeInTheDocument();
  });
  it('respeta el modo de solo lectura', () => {
    render(<UnifiedField {...props} column={column('boolean')} value={true} readOnly />);
    expect(screen.getByRole('checkbox')).toBeDisabled();
  });
  it('usa el campo visible del tablero relacionado y protege los valores redactados', async () => {
    vi.spyOn(boardsApi, 'schema').mockResolvedValue({
      board: { id: 'target', name: 'Destino', schemaRevision: 1 },
      columns: [{ ...column('string'), id: 'display' }],
    });
    vi.spyOn(boardsApi, 'search').mockResolvedValue({
      items: [
        { id: 'a', title: '', values: { campo: 'Etiqueta' }, revision: 1 },
        {
          id: 'b',
          title: '',
          values: { campo: 'Secreto' },
          redactedFields: ['campo'],
          revision: 1,
        },
      ],
      total: 2,
      included: {},
      pagination: { page: 1, pageSize: 50 },
    });
    render(
      <UnifiedField
        {...props}
        column={{
          ...column('relation_single'),
          config: { toBoardId: 'target', displayFieldId: 'display' },
        }}
        value={null}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Editar Campo' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Etiqueta' })).toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Registro b' })).toBeInTheDocument();
    expect(screen.queryByText('Secreto')).not.toBeInTheDocument();
  });
  it('edita en la celda y cierra al cambiar la celda activa', () => {
    const activate = vi.fn();
    const { rerender } = render(
      <UnifiedField
        {...props}
        column={column('string')}
        value="Inicial"
        active
        onActivate={activate}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Editar Campo' }));
    expect(activate).toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Campo' })).toBeInTheDocument();
    rerender(
      <UnifiedField
        {...props}
        column={column('string')}
        value="Inicial"
        active={false}
        onActivate={activate}
      />,
    );
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
  it('revierte el cambio optimista cuando falla', async () => {
    const onChange = vi.fn().mockRejectedValue(new Error('No se pudo guardar'));
    render(
      <UnifiedField {...props} column={column('boolean')} value={false} onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('checkbox')).toBeChecked();
    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked());
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo guardar');
  });
});
