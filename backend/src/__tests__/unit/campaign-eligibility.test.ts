import {
  evaluateRecipientEligibility,
  normalizedRecipientIdentity,
  type EligibilityCampaign,
  type EligibilityCitizen,
  type EligibilityRecipient,
} from '../../services/campaigns/campaign-eligibility.service';

/**
 * Pure eligibility policy. No database, no provider: the same function is used
 * by HTTP preparation and by the pre-send worker revalidation.
 */
const campaign: EligibilityCampaign = {
  id: '00000000-0000-4000-8000-0000000000c1',
  tenantId: '00000000-0000-4000-8000-0000000000a1',
  source: 'citizen',
};

function recipient(overrides: Partial<EligibilityRecipient> = {}): EligibilityRecipient {
  return {
    id: '00000000-0000-4000-8000-0000000000d1',
    citizenId: '00000000-0000-4000-8000-0000000000e1',
    phone: '5219611234567',
    status: 'pending',
    dispatchState: 'queued',
    ...overrides,
  };
}

function citizen(overrides: Partial<EligibilityCitizen> = {}): EligibilityCitizen {
  return {
    id: '00000000-0000-4000-8000-0000000000e1',
    tenantId: campaign.tenantId,
    phone: '529611234567',
    consentGiven: true,
    consentAt: new Date(),
    ...overrides,
  };
}

describe('campaign recipient eligibility', () => {
  it('accepts a consenting Citizen whose persisted phone still matches', () => {
    expect(
      evaluateRecipientEligibility({ campaign, recipient: recipient(), citizen: citizen(), excluded: false }),
    ).toEqual({ eligible: true, code: 'ELIGIBLE' });
  });

  it('never treats absence of exclusion as positive consent', () => {
    expect(
      evaluateRecipientEligibility({
        campaign,
        recipient: recipient(),
        citizen: citizen({ consentGiven: false }),
        excluded: false,
      }),
    ).toEqual({ eligible: false, code: 'CONSENT_MISSING' });
  });

  it('blocks an excluded (opt-out) recipient', () => {
    expect(
      evaluateRecipientEligibility({ campaign, recipient: recipient(), citizen: citizen(), excluded: true }),
    ).toEqual({ eligible: false, code: 'OPT_OUT' });
  });

  it('blocks when the contact changed phone after preparation', () => {
    expect(
      evaluateRecipientEligibility({
        campaign,
        recipient: recipient(),
        citizen: citizen({ phone: '529610000000' }),
        excluded: false,
      }),
    ).toEqual({ eligible: false, code: 'PHONE_CHANGED' });
  });

  it('blocks CSV recipients without individual consent evidence', () => {
    expect(
      evaluateRecipientEligibility({
        campaign: { ...campaign, source: 'csv' },
        recipient: recipient({ citizenId: null }),
        citizen: null,
        excluded: false,
      }),
    ).toEqual({ eligible: false, code: 'CSV_REQUIRES_INDIVIDUAL_EVIDENCE' });
  });

  it('rejects a Citizen of another tenant', () => {
    expect(
      evaluateRecipientEligibility({
        campaign,
        recipient: recipient(),
        citizen: citizen({ tenantId: '00000000-0000-4000-8000-0000000000b1' }),
        excluded: false,
      }),
    ).toEqual({ eligible: false, code: 'CITIZEN_TENANT_MISMATCH' });
  });

  it('never revives terminal or uncertain recipients', () => {
    for (const [overrides, code] of [
      [{ status: 'sent' }, 'RECIPIENT_TERMINAL'],
      [{ dispatchState: 'accepted' }, 'RECIPIENT_TERMINAL'],
      [{ dispatchState: 'finished' }, 'RECIPIENT_TERMINAL'],
      [{ dispatchState: 'uncertain' }, 'RECIPIENT_UNCERTAIN'],
    ] as const) {
      expect(
        evaluateRecipientEligibility({
          campaign,
          recipient: recipient(overrides),
          citizen: citizen(),
          excluded: false,
        }),
      ).toEqual({ eligible: false, code });
    }
  });

  it('normalizes every destination identity instead of comparing raw strings', () => {
    expect(normalizedRecipientIdentity('+521 961 123 4567')).toBe('529611234567');
    expect(normalizedRecipientIdentity('5219611234567')).toBe('529611234567');
  });
});
