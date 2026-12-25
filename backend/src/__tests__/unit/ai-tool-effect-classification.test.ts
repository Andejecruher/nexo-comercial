import { describe, expect, it } from '@jest/globals';
import { AIToolDefinition } from '../../ai/core/types';
import {
  classifyToolEffect,
  isUncertaintySensitive,
  isWriteEffect,
  maxAdditionalRetries,
} from '../../ai/security/tool-effect-classification';

function tool(overrides: Partial<AIToolDefinition> = {}): AIToolDefinition {
  return {
    id: 't-1',
    name: 'someTool',
    description: 'd',
    kind: 'internal',
    timeoutMs: 1000,
    allowlistDomains: [],
    ...overrides,
  };
}

describe('ToolEffectClass classification', () => {
  it('classifies known internal reads as verified_read', () => {
    expect(
      classifyToolEffect(
        tool({ name: 'validateNeighborhood', internalKey: 'validateNeighborhood' }),
      ),
    ).toBe('verified_read');
  });

  it('classifies tagContact as non_idempotent_write', () => {
    expect(classifyToolEffect(tool({ name: 'tagContact', internalKey: 'tagContact' }))).toBe(
      'non_idempotent_write',
    );
  });

  it('classifies internal mutations without demonstrated idempotency as non_idempotent_write', () => {
    expect(
      classifyToolEffect(
        tool({ name: 'upsertContactProfile', internalKey: 'upsertContactProfile' }),
      ),
    ).toBe('non_idempotent_write');
  });

  it('defaults unknown tools to unknown (conservative)', () => {
    expect(classifyToolEffect(tool({ name: 'totallyNew', kind: 'external' }))).toBe('unknown');
  });

  it('honors explicit effectClass metadata', () => {
    expect(classifyToolEffect(tool({ effectClass: 'verified_read' }))).toBe('verified_read');
  });

  it('does not assume read by HTTP method alone (external GET stays unknown without metadata)', () => {
    expect(
      classifyToolEffect(
        tool({ name: 'extGet', kind: 'external', externalMethod: 'GET', externalUrl: 'https://x' }),
      ),
    ).toBe('unknown');
  });

  it('applies retry budgets per class', () => {
    expect(maxAdditionalRetries('llm_generation')).toBe(2);
    expect(maxAdditionalRetries('verified_read')).toBe(2);
    expect(maxAdditionalRetries('idempotent_write')).toBe(1);
    expect(maxAdditionalRetries('non_idempotent_write')).toBe(0);
    expect(maxAdditionalRetries('unknown')).toBe(0);
  });

  it('marks only non-idempotent/unknown as uncertainty-sensitive', () => {
    expect(isUncertaintySensitive('non_idempotent_write')).toBe(true);
    expect(isUncertaintySensitive('unknown')).toBe(true);
    expect(isUncertaintySensitive('idempotent_write')).toBe(false);
    expect(isUncertaintySensitive('verified_read')).toBe(false);
  });

  it('isWriteEffect excludes verified_read and llm_generation', () => {
    expect(isWriteEffect('verified_read')).toBe(false);
    expect(isWriteEffect('llm_generation')).toBe(false);
    expect(isWriteEffect('unknown')).toBe(true);
  });
});
