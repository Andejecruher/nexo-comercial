import { ValidateNeighborhoodTool } from '../../ai/tools/validate-neighborhood.tool';

it('identifies a unique SEPOMEX colony from the global catalog', async () => {
  const settlement = {
    id: 'geo-id',
    nombre: 'Colonia Árbol',
    codigoPostal: '03400',
    estado: { nombre: 'Chiapas' },
    municipio: { nombre: 'Cintalapa' },
  };
  const geo = { findExactSettlements: jest.fn().mockResolvedValue([settlement]) };
  const tool = new ValidateNeighborhoodTool(geo as never);

  expect(await tool.execute({ query: 'Colonia Árbol', codigoPostal: '03400' })).toMatchObject({
    valid: true,
    colonia: 'Colonia Árbol',
    asentamientoId: settlement.id,
    codigoPostal: '03400',
    suggestions: [],
  });
  expect(geo.findExactSettlements).toHaveBeenCalledWith({ matchKey: 'arbol', cp: '03400' });
});

it('returns SEPOMEX suggestions when the colony is ambiguous or absent', async () => {
  const settlements = [
    {
      id: 'geo-a',
      nombre: 'El Árbol',
      codigoPostal: '03400',
      estado: { nombre: 'Chiapas' },
      municipio: { nombre: 'Cintalapa' },
    },
    {
      id: 'geo-b',
      nombre: 'Los Árboles',
      codigoPostal: '03401',
      estado: { nombre: 'Chiapas' },
      municipio: { nombre: 'Jiquipilas' },
    },
  ];
  const geo = { findExactSettlements: jest.fn().mockResolvedValue(settlements) };
  const tool = new ValidateNeighborhoodTool(geo as never);

  expect(await tool.execute({ query: 'Árbol' })).toEqual({
    valid: false,
    asentamientoId: null,
    suggestions: [
      expect.objectContaining({ asentamientoId: 'geo-a', colonia: 'El Árbol' }),
      expect.objectContaining({ asentamientoId: 'geo-b', colonia: 'Los Árboles' }),
    ],
  });
});
