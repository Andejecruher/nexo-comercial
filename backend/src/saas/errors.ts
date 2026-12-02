import { Prisma } from '@prisma/client';
import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

export class SaasError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export const handleSaasError: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
  if (error instanceof SaasError) {
    response.status(error.status).json({ error: error.code });
    return;
  }
  if (error instanceof ZodError || (error instanceof SyntaxError && 'body' in error)) {
    response.status(400).json({ error: 'invalid_input' });
    return;
  }
  if (error instanceof Error && 'status' in error && error.status === 413) {
    response.status(413).json({ error: 'payload_too_large' });
    return;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2010') {
    switch (error.meta?.code) {
      case '42501':
        response.status(403).json({ error: 'forbidden' });
        return;
      case 'P0002':
        response.status(404).json({ error: 'not_found' });
        return;
      case '23503':
      case '23505':
      case '23514':
      case '40001':
      case '40P01':
      case '55P03':
        response.status(409).json({ error: 'conflict' });
        return;
    }
  }
  // Database errors may include query parameters, including authentication secrets.
  console.error('SaaS request failed', { requestId: response.getHeader('X-Request-Id') });
  response.status(500).json({ error: 'internal_error' });
};
