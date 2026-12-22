/**
 * Resultado interno de ejecución y confirmación de una tarea en segundo plano.
 *
 * Se mantiene SEPARADO de `ExternalEffectOutcome` (conocimiento sobre el
 * efecto externo real). `ExternalEffectOutcome` describe lo que se sabe del
 * efecto en el proveedor; `BackgroundTaskOutcome` describe el resultado de la
 * ejecución de la tarea y su confirmación durable. La proyección HTTP hacia
 * Cloud Tasks sigue siendo `BackgroundTaskResult` ('processed' | 'noop' |
 * 'not_found'), porque Cloud Tasks solo distingue 2xx/4xx/5xx.
 *
 * Cada valor tiene una semántica inequívoca y una condición de confirmación:
 *
 * - `completed`: trabajo completado y resultado durable persistido.
 * - `already_completed`: trabajo previamente completado (idempotente).
 * - `claim_occupied`: otro propietario vigente con recuperación durable.
 * - `not_found`: trabajo durable inexistente (contrato lo garantiza).
 * - `not_eligible`: trabajo existe pero no es elegible para procesamiento.
 * - `recoverable_failure`: fallo transitorio con retry seguro.
 * - `permanent_failure`: fallo permanente persistido, sin retry necesario.
 * - `uncertain_persisted`: resultado incierto con persistencia durable y
 *   próxima acción verificable.
 * - `ownership_lost`: pérdida de ownership durante la ejecución.
 * - `infrastructure_failure`: infraestructura (PostgreSQL) no disponible.
 */
export type BackgroundTaskOutcome =
  | 'completed'
  | 'already_completed'
  | 'claim_occupied'
  | 'not_found'
  | 'not_eligible'
  | 'recoverable_failure'
  | 'permanent_failure'
  | 'uncertain_persisted'
  | 'ownership_lost'
  | 'infrastructure_failure';

/**
 * Proyección de un `BackgroundTaskOutcome` interno al resultado HTTP-facing
 * que Cloud Tasks consume. Solo los resultados que satisfacen una de las
 * condiciones de confirmación durable (ver R3.3) se proyectan a 'processed'.
 */
export function toBackgroundTaskResult(
  outcome: BackgroundTaskOutcome,
): 'processed' | 'noop' | 'not_found' {
  switch (outcome) {
    case 'completed':
    case 'already_completed':
    case 'permanent_failure':
    case 'uncertain_persisted':
    case 'claim_occupied':
      return 'processed';
    case 'not_found':
      return 'not_found';
    case 'not_eligible':
    case 'recoverable_failure':
    case 'ownership_lost':
    case 'infrastructure_failure':
      // Los fallos recuperables/infraestructura NO se proyectan a 2xx aquí:
      // el caller debe lanzar o devolver 5xx para que Cloud Tasks reintente.
      // Se mapean a 'noop' solo cuando el caller ya decidió no reintentar.
      return 'noop';
  }
}
