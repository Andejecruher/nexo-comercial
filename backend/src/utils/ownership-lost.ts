/**
 * Señal interna de que una escritura quedó fuera de ownership (lease/token o
 * generación ya no pertenecen al worker). No es un estado de negocio ni un
 * error reintentable: quien la recibe debe registrar la pérdida y abstenerse
 * de repetir efectos externos a ciegas.
 */
export class OwnershipLostError extends Error {
  readonly scope: string;
  readonly recordId: string;

  constructor(scope: string, recordId: string) {
    super(`${scope} ownership lost for ${recordId}`);
    this.name = 'OwnershipLostError';
    this.scope = scope;
    this.recordId = recordId;
  }
}
