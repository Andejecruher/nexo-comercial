export type ExternalEffectOutcome =
  | 'confirmed_success'
  | 'confirmed_retryable_failure'
  | 'confirmed_permanent_failure'
  | 'uncertain'
  | 'not_started'
  | 'ownership_lost';
