import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { assertSafeExternalUrl } from '../../../ai/security/http-safety';
import { ToolPolicy } from '../../../ai/security/tool-policy';
import {
  assertExternalToolHeaders,
  resolveExternalToolCredential,
} from '../../../ai/security/tool-credentials';
import { ExternalToolRunner } from '../../../ai/runners/external-tool.runner';
import type { AIToolDefinition } from '../../../ai/core/types';

const tool = (overrides: Partial<AIToolDefinition> = {}): AIToolDefinition => ({
  id: 'tool-1',
  name: 'tool',
  description: 'tool',
  kind: 'external',
  externalUrl: 'https://api.example.test/hook',
  externalMethod: 'POST',
  timeoutMs: 1000,
  allowlistDomains: ['example.test'],
  ...overrides,
});

describe('SSRF literal policy', () => {
  it.each([
    'http://localhost/',
    'http://127.0.0.1/',
    'http://10.0.0.1/',
    'http://172.16.0.1/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://metadata.google.internal/',
    'http://printer.local/',
  ])('blocks %s', (url) => {
    expect(() => assertSafeExternalUrl(url)).toThrow(/Blocked/);
  });

  it('allows a public https URL', () => {
    expect(assertSafeExternalUrl('https://api.example.com/path').hostname).toBe(
      'api.example.com',
    );
  });
});

describe('ToolPolicy', () => {
  it('requires HTTPS', () => {
    expect(() => new ToolPolicy().validateExternalTool(tool({ externalUrl: 'http://example.test' })))
      .toThrow(/HTTPS/);
  });

  it('requires an explicit allowlist', () => {
    expect(() => new ToolPolicy().validateExternalTool(tool({ allowlistDomains: [] }))).toThrow(
      /allowlist/,
    );
  });

  it('rejects a host outside the allowlist', () => {
    expect(() =>
      new ToolPolicy().validateExternalTool(tool({ allowlistDomains: ['other.test'] })),
    ).toThrow(/not allowlisted/);
  });

  it('accepts an allowlisted subdomain', () => {
    expect(
      new ToolPolicy().validateExternalTool(
        tool({ externalUrl: 'https://sub.example.test/x' }),
      ).url.hostname,
    ).toBe('sub.example.test');
  });
});

describe('credential catalogue', () => {
  const environment = { ALLOWED_TOKEN: 'allowed-value', FORBIDDEN_TOKEN: 'forbidden-value' };
  const catalog = { allowed: 'ALLOWED_TOKEN' };

  it('never falls back to process.env[reference]', () => {
    expect(resolveExternalToolCredential('FORBIDDEN_TOKEN', catalog, environment)).toBeUndefined();
  });

  it('resolves only a catalogued logical reference', () => {
    expect(resolveExternalToolCredential('allowed', catalog, environment)).toBe('allowed-value');
  });

  it('fails closed when the catalogued env var is missing', () => {
    expect(resolveExternalToolCredential('allowed', catalog, {})).toBeUndefined();
  });

  it('rejects non-transport headers', () => {
    expect(() => assertExternalToolHeaders({ authorization: 'Bearer secret' })).toThrow(
      /not allowed/,
    );
    expect(() => assertExternalToolHeaders({ 'x-api-key': 'secret' })).toThrow(/not allowed/);
    expect(() => assertExternalToolHeaders({ 'content-type': 'application/json\r\ninjected' }))
      .toThrow(/invalid value/);
    expect(() => assertExternalToolHeaders({ 'content-type': 'application/json' })).not.toThrow();
  });
});

describe('ExternalToolRunner containment', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('refuses an uncatalogued credential before any HTTP call', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const runner = new ExternalToolRunner(new ToolPolicy(), {});
    await expect(
      runner.execute(tool({ externalAuthEnvKey: 'PATH' }), {}),
    ).rejects.toThrow(/not configured or not allowed/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects redirects instead of following them', async () => {
    global.fetch = jest.fn(async () => new Response('', { status: 302 })) as unknown as typeof fetch;
    const runner = new ExternalToolRunner(new ToolPolicy(), {});
    await expect(runner.execute(tool(), {})).rejects.toThrow(/redirect is not allowed/);
  });

  it('rejects non-JSON responses', async () => {
    global.fetch = jest.fn(
      async () => new Response('hello', { status: 200, headers: { 'content-type': 'text/plain' } }),
    ) as unknown as typeof fetch;
    const runner = new ExternalToolRunner(new ToolPolicy(), {});
    await expect(runner.execute(tool(), {})).rejects.toThrow(/must be JSON/);
  });

  it('bounds the response size', async () => {
    global.fetch = jest.fn(
      async () =>
        new Response('x'.repeat(500), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ) as unknown as typeof fetch;
    const runner = new ExternalToolRunner(new ToolPolicy(), {}, 100);
    await expect(runner.execute(tool(), {})).rejects.toThrow(/exceeded 100 bytes/);
  });

  it('returns a bounded JSON object on success', async () => {
    global.fetch = jest.fn(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ) as unknown as typeof fetch;
    const runner = new ExternalToolRunner(new ToolPolicy(), {});
    await expect(runner.execute(tool(), { query: 'x' })).resolves.toEqual({ ok: true });
  });
});
