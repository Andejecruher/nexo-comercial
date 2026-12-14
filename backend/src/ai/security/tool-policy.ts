import { AIToolDefinition } from '../core/types';
import { assertSafeExternalUrl } from './http-safety';

/**
 * Execution policy for external AI tools (Phase 2.8B).
 *
 * - HTTPS only.
 * - The allowlist is mandatory: an empty allowlist is not "allow everything".
 * - Timeout is capped.
 *
 * Redirects, response bounds and credentials are enforced by the runner.
 */
export class ToolPolicy {
  validateExternalTool(tool: AIToolDefinition): { url: URL; timeoutMs: number } {
    if (!tool.externalUrl) {
      throw new Error(`Tool ${tool.name} has no external URL`);
    }

    const url = assertSafeExternalUrl(tool.externalUrl);
    if (url.protocol !== 'https:') {
      throw new Error(`Tool ${tool.name} must use HTTPS`);
    }
    if (url.username || url.password) {
      throw new Error(`Tool ${tool.name} URL must not embed credentials`);
    }

    const timeoutMs = Math.max(250, Math.min(tool.timeoutMs, 15_000));
    const allowlist = tool.allowlistDomains;

    if (allowlist.length === 0) {
      throw new Error(`Tool ${tool.name} requires an explicit host allowlist`);
    }

    const allowed = allowlist.some((entry) => {
      const normalized = entry.trim().toLowerCase();
      return (
        normalized.length > 0 &&
        (url.hostname === normalized || url.hostname.endsWith(`.${normalized}`))
      );
    });
    if (!allowed) {
      throw new Error(`Tool ${tool.name} host is not allowlisted`);
    }

    return { url, timeoutMs };
  }
}
