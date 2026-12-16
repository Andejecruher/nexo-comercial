import type {
  ExtractionProviderInput,
  ExtractionProviderOutcome,
  StructuredExtractionProvider,
} from './extraction-provider.port';

/**
 * Honest production default: no semantic AI provider is authorized in this
 * repository yet. It never invents data and is never a fake presented as a
 * productive capability. A job that reaches it settles as blocked.
 */
export class UnavailableStructuredExtractionProvider implements StructuredExtractionProvider {
  readonly id = 'unavailable-extraction';
  readonly version = 'none';

  extract(_input: ExtractionProviderInput): Promise<ExtractionProviderOutcome> {
    return Promise.resolve({
      kind: 'unavailable',
      reason: 'structured_extraction_provider_not_authorized',
    });
  }
}
