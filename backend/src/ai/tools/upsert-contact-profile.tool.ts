import { z } from 'zod';
import type { CitizenAddressWrite, CitizenRepository } from '../../repositories/citizen.repository';
import type { GeoRepository } from '../../repositories/geo.repository';
import { CitizensService } from '../../services/citizens.service';
import { neighborhoodMatchKey } from '../../utils/neighborhood-match-key';
import { normalizePhoneForStorage } from '../../utils/phone-normalizer';
import { requireToolExecutionContext, ToolExecutionContext } from '../core/tool-execution-context';

export const upsertContactProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    lastName: z.string().trim().min(1).max(80).optional(),
    neighborhood: z.string().trim().min(2).max(120).optional(),
    codigoPostal: z
      .string()
      .regex(/^[0-9]{5}$/)
      .optional(),
    email: z.string().trim().email().max(255).optional(),
    interests: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
    consentGiven: z.boolean().optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: 'Debes enviar al menos un campo a actualizar',
  });

export class UpsertContactProfileTool {
  readonly key = 'upsertContactProfile';

  constructor(
    private readonly citizens: CitizenRepository,
    private readonly geo?: Pick<GeoRepository, 'findExactSettlements'>,
  ) {}

  async execute(input: unknown, context?: ToolExecutionContext): Promise<unknown> {
    const session = requireToolExecutionContext(context);
    const parsed = upsertContactProfileSchema.safeParse(input);
    if (!parsed.success) return { error: 'INVALID_INPUT', details: parsed.error.issues };
    const data = parsed.data;
    const phone = normalizePhoneForStorage(session.phone);
    const existing = await this.citizens.findByIdOrPhone({
      citizenId: session.citizenId,
      normalizedPhone: phone,
    });
    // Nunca reinterpretar un ID ajeno/invisible como permiso para crear o actualizar otro contacto.
    if (session.citizenId && !existing) return { error: 'CONTACT_NOT_FOUND' };
    if (existing && (existing.tenantId !== session.tenantId || existing.phone !== phone)) {
      return { error: 'CONTACT_NOT_FOUND' };
    }

    let address: CitizenAddressWrite = {};
    const service = new CitizensService(this.citizens);
    if (data.neighborhood !== undefined) {
      const settlements = await this.geo?.findExactSettlements({
        matchKey: neighborhoodMatchKey(data.neighborhood),
        cp: data.codigoPostal,
      });
      if (settlements?.length !== 1) {
        return { error: 'INVALID_NEIGHBORHOOD', query: data.neighborhood };
      }
      address = await service.resolveAddress({ asentamientoId: settlements[0].id });
    } else if (data.codigoPostal !== undefined) {
      address = await service.resolveAddress({ codigoPostal: data.codigoPostal });
    }

    // findOrCreate conserva la normalización y la recuperación ante unicidad (tenantId, phone).
    const citizen = existing ?? (await this.citizens.findOrCreate(phone));
    const updated = await this.citizens.updateCitizen(citizen.id, {
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.lastName !== undefined ? { lastName: data.lastName } : {}),
      ...(data.email !== undefined ? { email: data.email } : {}),
      ...(data.consentGiven !== undefined ? { consentGiven: data.consentGiven } : {}),
      ...(data.interests !== undefined
        ? {
            interests: [
              ...new Set(data.interests.map((value) => value.toLowerCase().replace(/\s+/g, '_'))),
            ],
          }
        : {}),
      ...address,
    });
    return { created: !existing, updated: true, citizen: updated };
  }
}
