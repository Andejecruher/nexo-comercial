import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UpsertContactProfileTool } from '../../ai/tools/upsert-contact-profile.tool';
import type { CitizenRepository } from '../../repositories/citizen.repository';
import { runWithTenant } from '../../database/tenant-context';

const scratch = mkdtempSync(join(tmpdir(), 'nexo-tool-address-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const session = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  conversationId: '22222222-2222-4222-8222-222222222222',
  citizenId: '33333333-3333-4333-8333-333333333333',
  phone: '525512345678',
};
let serial = 0;
function fixture() {
  const state: Record<string, unknown> = {
    id: session.citizenId,
    tenantId: session.tenantId,
    phone: session.phone,
    name: 'Alice',
    email: 'alice@example.com',
    interests: ['existing'],
    consentGiven: false,
    asentamientoId: 'old',
    codigoPostal: '11111',
    colonia: 'Old',
    estado: 'Old State',
    municipio: 'Old City',
  };
  const file = join(scratch, `address-state-${serial++}.json`);
  const save = () => writeFileSync(file, JSON.stringify(state));
  save();
  const digest = () => createHash('sha256').update(readFileSync(file)).digest('hex');
  const repo = {
    findByIdOrPhone: jest.fn(async () => ({ ...state })),
    findOrCreate: jest.fn(async () => ({ ...state })),
    updateCitizen: jest.fn(async (_id: string, data: Record<string, unknown>) => {
      Object.assign(state, data);
      save();
      return { ...state };
    }),
    findSettlementAddress: jest.fn(async () => ({
      codigoPostal: '22222',
      nombre: 'Centro',
      estado: { nombre: 'State' },
      municipio: { nombre: 'City' },
    })),
  };
  const geo = { findExactSettlements: jest.fn(async () => [{ id: 'settlement-a' }]) };
  return {
    state,
    repo,
    geo,
    tool: new UpsertContactProfileTool(repo as unknown as CitizenRepository, geo as never),
    digest,
  };
}

test('S3 canonical address resolution preserves unsent profile fields', async () => {
  const f = fixture();
  const result = await runWithTenant(session.tenantId, () =>
    f.tool.execute({ neighborhood: ' Centro ', codigoPostal: '22222' }, session),
  );
  expect(f.geo.findExactSettlements).toHaveBeenCalledWith({ matchKey: 'centro', cp: '22222' });
  expect(f.repo.findSettlementAddress).toHaveBeenCalledWith('settlement-a');
  expect(f.repo.updateCitizen).toHaveBeenCalledWith(session.citizenId, {
    asentamientoId: 'settlement-a',
    codigoPostal: '22222',
    colonia: 'Centro',
    estado: 'State',
    municipio: 'City',
  });
  expect(result).toEqual({ created: false, updated: true, citizen: { ...f.state } });
  expect(f.state).toMatchObject({
    name: 'Alice',
    email: 'alice@example.com',
    interests: ['existing'],
    consentGiven: false,
  });
  expect(f.repo.findOrCreate).not.toHaveBeenCalled();
});

test('S3 ambiguous neighborhood rejects without changing persisted bytes', async () => {
  const f = fixture();
  f.geo.findExactSettlements.mockResolvedValue([{ id: 'settlement-a' }, { id: 'settlement-b' }]);
  const before = f.digest();
  const result = await runWithTenant(session.tenantId, () =>
    f.tool.execute({ neighborhood: 'Centro', codigoPostal: '22222' }, session),
  );
  expect(result).toEqual({ error: 'INVALID_NEIGHBORHOOD', query: 'Centro' });
  expect(f.geo.findExactSettlements).toHaveBeenCalledWith({ matchKey: 'centro', cp: '22222' });
  expect(f.repo.findSettlementAddress).not.toHaveBeenCalled();
  expect(f.repo.findOrCreate).not.toHaveBeenCalled();
  expect(f.repo.updateCitizen).not.toHaveBeenCalled();
  expect(f.digest()).toBe(before);
});
