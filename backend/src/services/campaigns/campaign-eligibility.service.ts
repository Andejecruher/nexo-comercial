import type { Campaign, CampaignRecipient } from '@prisma/client';
import { normalizePhoneForStorage } from '../../utils/phone-normalizer';
import type { PrismaService } from '../prisma.service';

/**
 * Central recipient eligibility policy (Phase 2.6F).
 *
 * It separates five things that are not interchangeable:
 *
 *  - stored consent (`Citizen.consentGiven`),
 *  - evidence (`Citizen.consentAt`, kept as a record, never invented),
 *  - the actor's attestation (`Campaign.consentConfirmedAt`),
 *  - exclusion/opt-out (`campaign_exclusions`, tenant-scoped),
 *  - current eligibility (the decision computed here, re-evaluated before send).
 *
 * The absence of an exclusion is NOT positive consent. CSV recipients have no
 * individually verifiable consent evidence, so they stay blocked until an
 * explicit eligibility mechanism exists.
 */
export type CampaignEligibilityCode =
  | 'ELIGIBLE'
  | 'RECIPIENT_TERMINAL'
  | 'RECIPIENT_UNCERTAIN'
  | 'CSV_REQUIRES_INDIVIDUAL_EVIDENCE'
  | 'CITIZEN_MISSING'
  | 'CITIZEN_TENANT_MISMATCH'
  | 'CONSENT_MISSING'
  | 'PHONE_MISSING'
  | 'PHONE_CHANGED'
  | 'OPT_OUT';

export interface CampaignEligibilityDecision {
  eligible: boolean;
  code: CampaignEligibilityCode;
}

export interface EligibilityRecipient {
  id: string;
  citizenId: string | null;
  phone: string;
  status: CampaignRecipient['status'];
  dispatchState: CampaignRecipient['dispatchState'];
}

export interface EligibilityCampaign {
  id: string;
  tenantId: string | null;
  source: string;
}

export interface EligibilityCitizen {
  id: string;
  tenantId: string | null;
  phone: string | null;
  consentGiven: boolean;
  consentAt: Date | null;
}

export function normalizedRecipientIdentity(phone: string): string {
  return normalizePhoneForStorage(phone);
}

/** Pure policy: no I/O, reusable by HTTP preparation and the send worker. */
export function evaluateRecipientEligibility(input: {
  campaign: EligibilityCampaign;
  recipient: EligibilityRecipient;
  citizen?: EligibilityCitizen | null;
  excluded: boolean;
}): CampaignEligibilityDecision {
  const { campaign, recipient, citizen, excluded } = input;

  if (recipient.status !== 'pending') return { eligible: false, code: 'RECIPIENT_TERMINAL' };
  if (recipient.dispatchState === 'uncertain')
    return { eligible: false, code: 'RECIPIENT_UNCERTAIN' };
  if (recipient.dispatchState === 'accepted' || recipient.dispatchState === 'finished')
    return { eligible: false, code: 'RECIPIENT_TERMINAL' };

  if (excluded) return { eligible: false, code: 'OPT_OUT' };

  // CSV audiences inherit ownership from the campaign only. A phone number is
  // never matched to a Citizen of any tenant, so there is no individual
  // consent evidence to rely on.
  if (campaign.source === 'csv' || !recipient.citizenId) {
    return { eligible: false, code: 'CSV_REQUIRES_INDIVIDUAL_EVIDENCE' };
  }
  if (!citizen) return { eligible: false, code: 'CITIZEN_MISSING' };
  if (!campaign.tenantId || citizen.tenantId !== campaign.tenantId)
    return { eligible: false, code: 'CITIZEN_TENANT_MISMATCH' };
  if (!citizen.phone) return { eligible: false, code: 'PHONE_MISSING' };
  if (!citizen.consentGiven) return { eligible: false, code: 'CONSENT_MISSING' };
  if (
    normalizedRecipientIdentity(citizen.phone) !==
    normalizedRecipientIdentity(recipient.phone)
  ) {
    // The contact changed number after preparation: never send to the new one
    // automatically and never assume the old consent covers it.
    return { eligible: false, code: 'PHONE_CHANGED' };
  }
  return { eligible: true, code: 'ELIGIBLE' };
}

export class CampaignEligibilityService {
  constructor(private readonly prisma: PrismaService) {}

  /** Tenant-scoped exclusion lookup. A tenant's exclusion never applies to another. */
  async isExcluded(
    tenantId: string,
    phone: string,
    channel = 'whatsapp',
  ): Promise<boolean> {
    const row = await this.prisma.campaignExclusion.findFirst({
      where: {
        tenantId,
        channel,
        recipientIdentity: normalizedRecipientIdentity(phone),
      },
      select: { id: true },
    });
    return row !== null;
  }

  async evaluate(input: {
    campaign: Pick<Campaign, 'id' | 'tenantId' | 'source'>;
    recipient: EligibilityRecipient;
  }): Promise<CampaignEligibilityDecision> {
    const tenantId = input.campaign.tenantId;
    if (!tenantId) return { eligible: false, code: 'CITIZEN_TENANT_MISMATCH' };
    const [citizen, excluded] = await Promise.all([
      input.recipient.citizenId
        ? this.prisma.citizen.findFirst({
            where: { id: input.recipient.citizenId, tenantId },
            select: {
              id: true,
              tenantId: true,
              phone: true,
              consentGiven: true,
              consentAt: true,
            },
          })
        : Promise.resolve(null),
      this.isExcluded(tenantId, input.recipient.phone),
    ]);
    return evaluateRecipientEligibility({
      campaign: input.campaign,
      recipient: input.recipient,
      citizen,
      excluded,
    });
  }
}
