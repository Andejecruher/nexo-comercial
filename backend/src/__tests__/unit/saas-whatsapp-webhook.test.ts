import { createHmac } from 'node:crypto';
import { describe, expect, it, jest } from '@jest/globals';
import {
  resolveWhatsAppWebhook,
  type WebhookAuthority,
  type WebhookDirectory,
  type WebhookLine,
  type WebhookWaba,
} from '../../saas/whatsapp-webhook';

const authorityA = {
  callbackId: 'callback-a',
  tenantId: 'tenant-a',
  integrationId: 'integration-a',
  metaAppId: '100001',
  tenantStatus: 'active',
  integrationStatus: 'active',
  appSecret: 'test-only-app-secret-a',
} satisfies WebhookAuthority;
const authorityB = {
  ...authorityA,
  callbackId: 'callback-b',
  tenantId: 'tenant-b',
  integrationId: 'integration-b',
  metaAppId: '2',
  appSecret: 'test-only-app-secret-b',
} satisfies WebhookAuthority;

function waba(authority: WebhookAuthority, wabaId: string, metaWabaId: string): WebhookWaba {
  return {
    tenantId: authority.tenantId,
    integrationId: authority.integrationId,
    metaAppId: authority.metaAppId,
    wabaId,
    metaWabaId,
    status: 'active',
  };
}

const wabaA = waba(authorityA, 'waba-a', '200001');
const wabaA2 = waba(authorityA, 'waba-a2', '200002');
const wabaB = waba(authorityB, 'waba-b', '200003');

function line(account: WebhookWaba, lineId: string, phoneNumberId: string): WebhookLine {
  return {
    tenantId: account.tenantId,
    integrationId: account.integrationId,
    metaAppId: account.metaAppId,
    wabaId: account.wabaId,
    lineId,
    phoneNumberId,
    status: 'active',
  };
}

const lineA = line(wabaA, 'line-a', '300001');
const lineA2 = line(wabaA, 'line-a2', '300002');
const lineB = line(wabaB, 'line-b', '300003');
const lineB2 = line(wabaB, 'line-b2', '300004');

function directory() {
  return {
    findAuthorities: jest.fn((callbackId: string): readonly WebhookAuthority[] =>
      [authorityA, authorityB].filter((candidate) => candidate.callbackId === callbackId),
    ),
    findWabas: jest.fn<WebhookDirectory['findWabas']>(({ metaWabaId }) =>
      [wabaA, wabaA2, wabaB].filter((candidate) => candidate.metaWabaId === metaWabaId),
    ),
    findLines: jest.fn<WebhookDirectory['findLines']>(({ phoneNumberId }) =>
      [lineA, lineA2, lineB, lineB2].filter(
        (candidate) => candidate.phoneNumberId === phoneNumberId,
      ),
    ),
  } satisfies WebhookDirectory;
}

function message(phoneNumberId = lineA.phoneNumberId) {
  return {
    field: 'messages',
    value: {
      messaging_product: 'whatsapp',
      metadata: { phone_number_id: phoneNumberId, display_phone_number: '+15550000000' },
      messages: [{ id: 'wamid.fixture', from: '15550000001', type: 'text', text: { body: 'hi' } }],
    },
  };
}

function receipt(phoneNumberId: string) {
  return {
    field: 'messages',
    value: {
      messaging_product: 'whatsapp',
      metadata: { phone_number_id: phoneNumberId },
      statuses: [{ id: 'wamid.fixture', status: 'delivered' }],
    },
  };
}

function template() {
  return {
    field: 'message_template_status_update',
    value: { message_template_id: 400001, message_template_name: 'welcome', event: 'APPROVED' },
  };
}

function payload(...entry: { id: string; changes: unknown[] }[]) {
  return { object: 'whatsapp_business_account', tenant_id: 'not-authority', entry };
}

function validPayload() {
  return payload({ id: wabaA.metaWabaId, changes: [message()] });
}

function request(payload: unknown, authority = authorityA) {
  const rawBody = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const signature = `sha256=${createHmac('sha256', authority.appSecret).update(rawBody).digest('hex')}`;
  return { callbackId: authority.callbackId, rawBody, signature };
}

describe('Phase 02 WhatsApp webhook context resolution', () => {
  it('returns ordered contexts for every entry and line under one authority without enabling processing', () => {
    const records = directory();
    const rawBody = Buffer.from(
      ` ${JSON.stringify(
        payload(
          { id: wabaA.metaWabaId, changes: [message(), receipt(lineA2.phoneNumberId)] },
          { id: wabaA2.metaWabaId, changes: [template()] },
        ),
        undefined,
        2,
      )}\n`,
    );
    const result = resolveWhatsAppWebhook(records, request(rawBody));
    const base = {
      source: 'whatsapp_webhook',
      tenantId: authorityA.tenantId,
      integrationId: authorityA.integrationId,
      metaAppId: authorityA.metaAppId,
      integrationStatus: 'active',
      operational: false,
    };
    expect(result).toEqual({
      ok: true,
      contexts: [
        {
          ...base,
          field: 'messages',
          entryIndex: 0,
          changeIndex: 0,
          wabaId: wabaA.wabaId,
          metaWabaId: wabaA.metaWabaId,
          lineId: lineA.lineId,
          phoneNumberId: lineA.phoneNumberId,
        },
        {
          ...base,
          field: 'messages',
          entryIndex: 0,
          changeIndex: 1,
          wabaId: wabaA.wabaId,
          metaWabaId: wabaA.metaWabaId,
          lineId: lineA2.lineId,
          phoneNumberId: lineA2.phoneNumberId,
        },
        {
          ...base,
          field: 'message_template_status_update',
          entryIndex: 1,
          changeIndex: 0,
          wabaId: wabaA2.wabaId,
          metaWabaId: wabaA2.metaWabaId,
        },
      ],
    });
    expect(records.findAuthorities).toHaveBeenCalledTimes(1);
    expect(records.findAuthorities).toHaveBeenCalledWith(authorityA.callbackId);
    expect(records.findWabas).toHaveBeenCalledWith({
      tenantId: authorityA.tenantId,
      integrationId: authorityA.integrationId,
      metaAppId: authorityA.metaAppId,
      metaWabaId: wabaA.metaWabaId,
    });
    expect(records.findLines).toHaveBeenCalledTimes(2);
    expect(records.findLines).toHaveBeenCalledWith({
      tenantId: authorityA.tenantId,
      integrationId: authorityA.integrationId,
      metaAppId: authorityA.metaAppId,
      wabaId: wabaA.wabaId,
      metaWabaId: wabaA.metaWabaId,
      phoneNumberId: lineA.phoneNumberId,
    });
  });

  it('resolves two lines of a separate tenant through only its callback authority', () => {
    const events = payload({
      id: wabaB.metaWabaId,
      changes: [message(lineB.phoneNumberId), receipt(lineB2.phoneNumberId)],
    });
    const result = resolveWhatsAppWebhook(directory(), request(events, authorityB));
    expect(result).toMatchObject({
      ok: true,
      contexts: [
        { tenantId: authorityB.tenantId, lineId: lineB.lineId, operational: false },
        { tenantId: authorityB.tenantId, lineId: lineB2.lineId, operational: false },
      ],
    });
  });

  it('verifies the exact raw bytes before using the payload, even when the body cannot be parsed', () => {
    const records = directory();
    const signed = request(validPayload());
    expect(
      resolveWhatsAppWebhook(records, { ...signed, rawBody: Buffer.from('{not-json') }),
    ).toEqual({ ok: false, code: 'unauthorized' });
    expect(records.findWabas).not.toHaveBeenCalled();
    expect(records.findLines).not.toHaveBeenCalled();
    expect(resolveWhatsAppWebhook(records, request(Buffer.from('{not-json')))).toEqual({
      ok: false,
      code: 'invalid_payload',
    });
  });

  it('rejects an invalid selector, oversized body and non-single signature before directory access', () => {
    const records = directory();
    const signed = request(validPayload());
    for (const input of [
      { ...signed, callbackId: `${authorityA.callbackId}\n` },
      { ...signed, rawBody: Buffer.alloc(256 * 1024 + 1) },
      { ...signed, signature: `${signed.signature},${signed.signature}` },
      { ...signed, signature: undefined },
    ]) {
      expect(resolveWhatsAppWebhook(records, input)).toMatchObject({ ok: false });
    }
    expect(records.findAuthorities).not.toHaveBeenCalled();
    expect(records.findWabas).not.toHaveBeenCalled();
  });

  it('rejects an unknown, ambiguous, mismatched or disabled authority without trying other secrets', () => {
    const signed = request(validPayload());
    for (const matches of [
      [],
      [authorityA, authorityA],
      [authorityB],
      [{ ...authorityA, integrationStatus: 'disabled' }],
      [{ ...authorityA, tenantStatus: 'suspended' }],
    ]) {
      const records = directory();
      records.findAuthorities.mockReturnValue(matches);
      expect(resolveWhatsAppWebhook(records, signed)).toEqual({ ok: false, code: 'unauthorized' });
      expect(records.findAuthorities).toHaveBeenCalledTimes(1);
      expect(records.findAuthorities).toHaveBeenCalledWith(authorityA.callbackId);
      expect(records.findWabas).not.toHaveBeenCalled();
      expect(records.findLines).not.toHaveBeenCalled();
    }
  });

  it.each(
    [
      payload(),
      payload({ id: `${wabaA.metaWabaId}\n`, changes: [message()] }),
      payload({ id: wabaA.metaWabaId, changes: [{ ...message(), field: 'unknown' }] }),
      payload({
        id: wabaA.metaWabaId,
        changes: [{ field: 'messages', value: { phone_number_id: lineA.phoneNumberId } }],
      }),
      payload({
        id: wabaA.metaWabaId,
        changes: [
          { ...template(), value: { ...template().value, metadata: message().value.metadata } },
        ],
      }),
      payload({
        id: wabaA.metaWabaId,
        changes: [{ ...message(), value: { ...message().value, messages: [] } }],
      }),
      payload({ id: wabaA.metaWabaId, changes: Array.from({ length: 129 }, () => message()) }),
      Buffer.from([0x7b, 0xff, 0x7d]),
    ].map((body, index) => ({ body, index })),
  )('rejects malformed or oversized signed payload $index before ownership lookup', ({ body }) => {
    const records = directory();
    expect(resolveWhatsAppWebhook(records, request(body))).toEqual({
      ok: false,
      code: 'invalid_payload',
    });
    expect(records.findWabas).not.toHaveBeenCalled();
    expect(records.findLines).not.toHaveBeenCalled();
  });

  it('rejects a validly signed mixed-authority batch without returning partially resolved contexts', () => {
    const records = directory();
    const signed = request(
      payload(
        { id: wabaA.metaWabaId, changes: [message()] },
        { id: wabaB.metaWabaId, changes: [message(lineB.phoneNumberId)] },
      ),
    );
    expect(resolveWhatsAppWebhook(records, signed)).toEqual({
      ok: false,
      code: 'unresolved_context',
    });
    expect(records.findLines).toHaveBeenCalledTimes(1);
  });

  it('rejects missing, disabled, ambiguous, and detached WABA or line associations', () => {
    const signed = request(validPayload());
    for (const matches of [
      [],
      [wabaA, wabaA],
      [wabaA2],
      [{ ...wabaA, status: 'disabled' }],
      [{ ...wabaA, metaAppId: authorityB.metaAppId }],
    ]) {
      const records = directory();
      records.findWabas.mockReturnValue(matches);
      expect(resolveWhatsAppWebhook(records, signed)).toEqual({
        ok: false,
        code: 'unresolved_context',
      });
      expect(records.findLines).not.toHaveBeenCalled();
    }
    for (const matches of [
      [],
      [lineA, lineA],
      [lineA2],
      [{ ...lineA, status: 'disabled' }],
      [{ ...lineA, wabaId: wabaA2.wabaId }],
      [{ ...lineA, tenantId: authorityB.tenantId }],
      [{ ...lineA, integrationId: authorityB.integrationId }],
    ]) {
      const records = directory();
      records.findLines.mockReturnValue(matches);
      expect(resolveWhatsAppWebhook(records, signed)).toEqual({
        ok: false,
        code: 'unresolved_context',
      });
    }
  });

  it('rejects aliases between external identifiers and internal ownership records within one delivery', () => {
    const first = { id: wabaA.metaWabaId, changes: [message()] };
    const records = directory();
    const alternateWaba = { id: wabaA2.metaWabaId, changes: [message()] };
    expect(resolveWhatsAppWebhook(records, request(payload(first, alternateWaba)))).toEqual({
      ok: false,
      code: 'unresolved_context',
    });

    records.findWabas.mockImplementation(({ metaWabaId }) => [{ ...wabaA, metaWabaId }]);
    expect(resolveWhatsAppWebhook(records, request(payload(first, alternateWaba)))).toEqual({
      ok: false,
      code: 'unresolved_context',
    });

    const aliasedLine = directory();
    aliasedLine.findLines.mockImplementation(({ phoneNumberId }) => [{ ...lineA, phoneNumberId }]);
    const alternatePhone = { id: wabaA.metaWabaId, changes: [message(lineA2.phoneNumberId)] };
    expect(resolveWhatsAppWebhook(aliasedLine, request(payload(first, alternatePhone)))).toEqual({
      ok: false,
      code: 'unresolved_context',
    });
  });

  it('does not expose directory exception details', () => {
    const records = directory();
    records.findWabas.mockImplementation(() => {
      throw new Error(authorityA.appSecret);
    });
    expect(resolveWhatsAppWebhook(records, request(validPayload()))).toEqual({
      ok: false,
      code: 'directory_unavailable',
    });
  });
});
