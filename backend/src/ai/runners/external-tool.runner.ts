import { ToolPolicy } from '../security/tool-policy';
import { assertToolOwnership } from '../security/tool-ownership';
import { externalToolInputSchema } from '../validators/tool.schemas';
import { AIToolDefinition } from '../core/types';
import { requestPublicHttp } from './public-http';

function addGetQuery(url: URL, input: Record<string, unknown>, schema?: Record<string, unknown>) {
  const configured = schema?.properties;
  const properties =
    configured && typeof configured === 'object' && !Array.isArray(configured)
      ? (configured as Record<string, { type?: string; default?: unknown }>)
      : undefined;
  const required = Array.isArray(schema?.required) ? schema.required : [];
  const inputKeys = Object.keys(input);
  const declared = new Set(Object.keys(properties ?? {}));
  if (schema?.additionalProperties === false) {
    const unknown = inputKeys.find((key) => !declared.has(key));
    if (unknown !== undefined) throw new Error(`Invalid external GET parameter: ${unknown}`);
  }
  for (const key of new Set([...declared, ...inputKeys])) {
    const property = declared.has(key) ? properties?.[key] : undefined;
    const value = Object.prototype.hasOwnProperty.call(input, key) ? input[key] : property?.default;
    if (value === undefined && !required.includes(key)) continue;
    const scalar =
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value));
    if (
      !scalar ||
      (property?.type === 'integer' && !Number.isInteger(value)) ||
      (property?.type && property.type !== 'integer' && typeof value !== property.type)
    ) {
      throw new Error(`Invalid external GET parameter: ${key}`);
    }
    url.searchParams.set(key, String(value));
  }
}

export class ExternalToolRunner {
  constructor(
    private readonly policy: ToolPolicy,
    private readonly request: typeof requestPublicHttp = requestPublicHttp,
  ) {}

  executeWithHttpStatus(
    tool: AIToolDefinition,
    input: Record<string, unknown>,
    onHttpStatus: (status: number) => void,
  ): Promise<Record<string, unknown>> {
    return this.execute(tool, input, onHttpStatus);
  }

  async execute(
    tool: AIToolDefinition,
    input: Record<string, unknown>,
    onHttpStatus?: (status: number) => void,
  ): Promise<Record<string, unknown>> {
    if (tool.kind !== 'external') throw new Error('Expected an external tool');
    assertToolOwnership(tool);
    const safeInput = externalToolInputSchema.parse(input);
    const { url, timeoutMs } = this.policy.validateExternalTool(tool);
    const method = tool.externalMethod ?? 'POST';
    if (method === 'GET') addGetQuery(url, safeInput, tool.inputSchema);
    const body = method === 'GET' ? undefined : JSON.stringify(safeInput);

    const headers: Record<string, string> = {
      accept: 'application/json',
      'content-type': 'application/json',
    };
    for (const [name, value] of Object.entries(tool.externalHeaders ?? {})) {
      if (['host', 'content-length', 'transfer-encoding'].includes(name.toLowerCase())) {
        throw new Error('External tool cannot set routing or framing headers');
      }
      headers[name] = value;
    }

    if (tool.externalAuthEnvKey) {
      throw new Error('Tenant tools cannot read server environment credentials');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    let statusObserved = false;
    const reportStatus = (status: number) => {
      if (statusObserved || !Number.isInteger(status) || status < 100 || status > 599) return;
      statusObserved = true;
      try {
        onHttpStatus?.(status);
      } catch {
        // La observación no debe interferir con el resultado HTTP.
      }
    };

    try {
      const { status, text } = await this.request(url, {
        method,
        headers,
        body,
        signal: controller.signal,
        ...(onHttpStatus ? { onStatus: reportStatus } : {}),
      });
      reportStatus(status);
      if (status < 200 || status >= 300) throw new Error(`External tool HTTP ${status}`);
      let payload: unknown = text;
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { raw: text };
      }

      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        return payload as Record<string, unknown>;
      }

      return { result: payload };
    } catch (error) {
      if (controller.signal.aborted)
        throw new Error(`External tool timed out after ${timeoutMs}ms`);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
