/**
 * Child process for the Phase 2.8F.5.4.1.1 multiprocess crash-injection test.
 *
 * A real, independent Node process with its own Prisma connection and the real
 * gateway, budget service, binding repository, attempt repository and
 * controlled HTTPS transport. It is killed with SIGKILL at a real boundary.
 *
 * Usage: node -r ts-node/register/transpile-only structured-extraction-crash-child.ts '<json>'
 */
import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { ExternalEffectGateway } from '../../../services/external/external-effect.gateway';
import { ExternalEffectBindingRepository } from '../../../services/external/external-effect-binding.repository';
import { createExternalOperationCatalog } from '../../../services/external/external-operation.catalog';
import { ControlledHttpsTransport } from '../../../services/external/controlled-https.transport';
import { ResourceBudgetService } from '../../../services/budgets/resource-budget.service';
import { StructuredExtractionAttemptRepository } from '../../../services/extraction/structured-extraction-attempt.repository';
import { OpenAiResponsesStructuredExtractionProvider, createOpenAiResponsesProjector, createOpenAiResponsesUsageMeter } from '../../../services/extraction/openai-structured-extraction.provider';
import { OPENAI_RESPONSES_OPERATION } from '../../../services/extraction/openai-responses.contract';
import { OPENAI_RESPONSES_OUTPUT_SCHEMA } from '../../../services/extraction/openai-responses.codec';
import { DEFAULT_EXTRACTION_SCHEMA_REGISTRY } from '../../../services/extraction/extraction-schema.registry';
import { STRUCTURED_EXTRACTION_LIMITS } from '../../../services/extraction/structured-extraction.contract';
import type { ExtractionProviderInput } from '../../../services/extraction/extraction-provider.port';
import type { AuthorizedExtractionContext } from '../../../services/extraction/authorized-extraction-provider.port';

interface Options {
  scenario: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';
  tenantId: string;
  actorUserId: string;
  jobId: string;
  credentialId: string;
  serverPort: number;
  caPath: string;
}

const options = JSON.parse(process.argv[2] ?? '{}') as Options;
const prisma = new PrismaClient();
const crash = (): never => {
  process.kill(process.pid, 'SIGKILL');
  throw new Error('unreachable');
};

async function main(): Promise<void> {
  const job = await prisma.structuredExtractionJob.findUniqueOrThrow({
    where: { id: options.jobId },
  });
  const schema = DEFAULT_EXTRACTION_SCHEMA_REGISTRY.getPublished(
    job.schemaId,
    job.schemaVersion,
  );
  if (!schema) throw new Error('schema not available');
  const pages = await prisma.documentProcessingPage.findMany({
    where: { tenantId: job.tenantId, resultId: job.sourceResultId },
    orderBy: { pageNumber: 'asc' },
  });

  const ca = readFileSync(options.caPath);
  const transport = new ControlledHttpsTransport({ ca });
  const realBinding = new ExternalEffectBindingRepository(prisma);
  const realBudget = new ResourceBudgetService(prisma);
  const realAttempts = new StructuredExtractionAttemptRepository(prisma);

  const destination = {
    method: 'POST' as const,
    url: `https://effect.invalid:${options.serverPort}/v1/responses`,
    authScheme: 'bearer' as const,
    authHeaderName: null,
    maxRequestBytes: 64 * 1024,
    maxResponseBytes: 1024 * 1024,
    timeoutMs: 5_000,
  };
  const catalog = createExternalOperationCatalog('test', [
    {
      providerId: 'openai',
      operation: OPENAI_RESPONSES_OPERATION,
      purpose: 'llm',
      credentialOperation: 'llm.openai.structured_extract',
      budgetOperation: 'extraction.structured',
      budget: [
        { unit: 'input_tokens', quantity: 1 },
        { unit: 'output_tokens', quantity: 1 },
        { unit: 'requests', quantity: 1 },
      ],
      idempotencyMode: 'none',
      transportProfile: 'https_json',
      availability: 'enabled',
      requiresHumanApproval: false,
      maxPayloadDepth: 16,
      destination,
      outputSchema: OPENAI_RESPONSES_OUTPUT_SCHEMA,
    },
  ]);

  const bindingPort = {
    openDispatch: async (input: Parameters<ExternalEffectBindingRepository['openDispatch']>[0]) => {
      const result = await realBinding.openDispatch(input);
      if (options.scenario === 'A') crash();
      return result;
    },
    completeInFlight: realBinding.completeInFlight.bind(realBinding),
  };

  const budgetPort = {
    reserve: async (input: Parameters<ResourceBudgetService['reserve']>[0]) => {
      const result = await realBudget.reserve(input);
      if (options.scenario === 'B') crash();
      return result;
    },
    settle: realBudget.settle.bind(realBudget),
    settleBatch: realBudget.settleBatch.bind(realBudget),
  };

  const transportPort = {
    send: async (request: Parameters<ControlledHttpsTransport['send']>[0]) => {
      if (options.scenario === 'C') crash();
      const response = await transport.send(request);
      if (options.scenario === 'E') crash();
      return response;
    },
  };

  const attemptPort = {
    recordDispatched: realAttempts.recordDispatched.bind(realAttempts),
    recordOutcome: async (receipt: Parameters<StructuredExtractionAttemptRepository['recordOutcome']>[0]) => {
      if (options.scenario === 'H') crash();
      const result = await realAttempts.recordOutcome(receipt);
      if (options.scenario === 'F') crash();
      return result;
    },
  };

  const gateway = new ExternalEffectGateway({
    repository: bindingPort,
    catalog,
    credentials: {
      async resolve() {
        return {
          metadata: {
            referenceId: options.credentialId,
            version: 1,
            providerId: 'openai',
            purpose: 'llm',
            operation: 'llm.openai.structured_extract',
            owner: { scope: 'tenant' as const, tenantId: job.tenantId },
            correlationId: job.correlationId,
            expiresAt: new Date(Date.now() + 60_000),
          },
          use: async <T>(fn: (secret: string) => Promise<T>) => fn('SYNTHETIC_F5411_SECRET'),
          dispose: () => undefined,
        };
      },
    },
    budgets: budgetPort,
    authorization: { authorize: async () => ({ authorized: true }) },
    transport: transportPort,
    externalEffectsEnabled: () => true,
    resolveDestination: async (url) => {
      const parsed = new URL(url);
      return {
        url: parsed,
        hostname: parsed.hostname,
        port: Number(parsed.port),
        addresses: ['127.0.0.1'],
        pinnedAddress: '127.0.0.1',
      };
    },
    budgetPlanner: () => [
      { unit: 'input_tokens', quantity: 1_000 },
      { unit: 'output_tokens', quantity: 500 },
      { unit: 'requests', quantity: 1 },
    ],
    usageMeter: createOpenAiResponsesUsageMeter(),
    responseProjector: createOpenAiResponsesProjector(),
  });

  // Diagnostic only: never prints a secret or a document body.
  const originalExecute = gateway.execute.bind(gateway);
  (gateway as unknown as { execute: typeof originalExecute }).execute = async (request) => {
    try {
      return await originalExecute(request);
    } catch (error) {
      const record = error as { name?: string; message?: string; meta?: unknown; code?: string };
      console.error(
        'GATEWAY_ERROR',
        record.name,
        record.code,
        record.message,
        JSON.stringify(record.meta ?? null),
      );
      throw error;
    }
  };

  const adapter = new OpenAiResponsesStructuredExtractionProvider({
    gateway,
    attempts: attemptPort,
  });

  const input: ExtractionProviderInput = {
    schema,
    pages: pages.map((page) => ({
      pageNumber: page.pageNumber,
      text: page.text,
      textSha256: page.textSha256,
    })),
    limits: {
      maxOutputFields: STRUCTURED_EXTRACTION_LIMITS.maxOutputFields,
      maxEvidenceChars: STRUCTURED_EXTRACTION_LIMITS.maxEvidenceChars,
      maxValueChars: STRUCTURED_EXTRACTION_LIMITS.maxValueChars,
      timeoutMs: STRUCTURED_EXTRACTION_LIMITS.providerTimeoutMs,
    },
    correlationId: job.correlationId,
  };
  const context: AuthorizedExtractionContext = {
    tenantId: job.tenantId,
    principal: { kind: 'user', id: options.actorUserId },
    credentialOwner: { scope: 'tenant', tenantId: job.tenantId },
    jobId: job.id,
    attemptOrdinal: job.attempts,
    attemptToken: job.attemptToken!,
    correlationId: job.correlationId,
    deadlineAt: job.deadlineAt,
    schemaDigest: job.schemaDigest,
    requestHash: job.requestHash,
    adapterVersion: adapter.version,
  };

  const result = await adapter.extractAuthorized(input, context);
  console.log(JSON.stringify(result.outcome));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
