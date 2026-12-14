import { ToolPolicy } from '../security/tool-policy';
import { externalToolInputSchema } from '../validators/tool.schemas';
import { AIToolDefinition } from '../core/types';
import {
  assertExternalToolHeaders,
  resolveExternalToolCredential,
  type ExternalToolCredentialCatalog,
} from '../security/tool-credentials';

/** Hard cap for an external tool response body. */
export const EXTERNAL_TOOL_MAX_RESPONSE_BYTES = 1024 * 1024;

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`External tool response too large (${declared} bytes)`);
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new Error(`External tool response exceeded ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export class ExternalToolRunner {
  constructor(
    private readonly policy: ToolPolicy,
    private readonly credentials: ExternalToolCredentialCatalog,
    private readonly maxResponseBytes: number = EXTERNAL_TOOL_MAX_RESPONSE_BYTES,
  ) {}

  async execute(
    tool: AIToolDefinition,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const safeInput = externalToolInputSchema.parse(input);
    const { url, timeoutMs } = this.policy.validateExternalTool(tool);
    assertExternalToolHeaders(tool.externalHeaders);

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...(tool.externalHeaders ?? {}),
    };

    if (tool.externalAuthEnvKey) {
      // Closed catalogue only: never process.env[arbitraryReference].
      const token = resolveExternalToolCredential(tool.externalAuthEnvKey, this.credentials);
      if (!token) {
        throw new Error('External tool credential is not configured or not allowed');
      }
      headers.authorization = `Bearer ${token}`;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: tool.externalMethod ?? 'POST',
        headers,
        body: tool.externalMethod === 'GET' ? undefined : JSON.stringify(safeInput),
        signal: controller.signal,
        // A redirect can change the effective destination after validation.
        // Revalidating every hop belongs to 2.8F; until then redirects fail.
        redirect: 'manual',
      });

      if (response.status >= 300 && response.status < 400) {
        throw new Error(`External tool redirect is not allowed (HTTP ${response.status})`);
      }

      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
      if (!contentType.includes('application/json') && !contentType.includes('+json')) {
        throw new Error('External tool response must be JSON');
      }

      if (!response.ok) {
        throw new Error(`External tool HTTP ${response.status}`);
      }

      const text = await readBoundedText(response, this.maxResponseBytes);
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new Error('External tool response contains invalid JSON');
      }

      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        return payload as Record<string, unknown>;
      }

      return { result: payload };
    } finally {
      clearTimeout(timeout);
    }
  }
}
