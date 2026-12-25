import { z } from 'zod';

export const externalToolInputSchema = z.record(z.string(), z.unknown());
