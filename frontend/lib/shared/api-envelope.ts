/**
 * Unwraps the backend's standard success envelope when present.
 *
 * Most panel routers answer `{ success: true, data, meta? }`, while a few
 * public/legacy endpoints answer the payload directly. Frontend clients use
 * this helper so both shapes are accepted without guessing per endpoint.
 * Pagination `meta` is merged into object payloads so list contracts like
 * `{ items, meta }` keep working.
 */
export function unwrapEnvelope<T>(body: unknown): T {
  if (
    body !== null &&
    typeof body === 'object' &&
    (body as { success?: unknown }).success === true &&
    'data' in body
  ) {
    const envelope = body as { data: unknown; meta?: unknown };
    const { data, meta } = envelope;
    if (meta !== undefined && data !== null && typeof data === 'object' && !Array.isArray(data)) {
      return { ...(data as Record<string, unknown>), meta } as T;
    }
    return data as T;
  }
  return body as T;
}
