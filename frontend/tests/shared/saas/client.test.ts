import { afterEach, describe, expect, it, vi } from 'vitest';

import { foreground } from '@/features/saas/branding-provider';
import { SaasClient, TenantRequestGate } from '@/features/saas/client';

afterEach(() => vi.unstubAllGlobals());

describe('request scope', () => {
  it('invalidates A→B→A responses rather than keying only by company ID', () => {
    const gate = new TenantRequestGate();
    const original = gate.select('company-a');
    const other = gate.select('company-b');
    const current = gate.select('company-a');
    if (!original || !other || !current) throw new Error('Missing company selection');
    expect(original.signal.aborted).toBe(true);
    expect(other.signal.aborted).toBe(true);
    expect(() => gate.assertCurrent(original)).toThrow();
    expect(() => gate.assertCurrent(current)).not.toThrow();
  });

  it('rejects stale fulfillment even when a transport ignores cancellation', async () => {
    let deliver: ((value: Response) => void) | undefined;
    const transport = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          deliver = resolve;
        }),
    );
    vi.stubGlobal('fetch', transport);
    const api = new SaasClient();
    const first = api.gate.select('company-a');
    const pending = api.request('/contacts', {}, first);
    expect(
      new Headers((transport.mock.calls as unknown as [string, RequestInit][])[0]?.[1].headers).get(
        'X-Tenant-Id',
      ),
    ).toBe('company-a');
    api.gate.select('company-b');
    deliver?.(new Response(JSON.stringify({ items: ['company-a'] })));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

it('chooses a contrasting foreground for branding colors and uses a safe fallback', () => {
  expect(foreground('#000000')).toBe('#ffffff');
  expect(foreground('#ffffff')).toBe('#000000');
  expect(foreground('red; background:url(hidden)')).toBe('#ffffff');
});
