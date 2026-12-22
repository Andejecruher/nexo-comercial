import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from '@jest/globals';

const repoRoot = resolve(__dirname, '../../../..');

type ComposeServiceName = 'api' | 'worker' | 'realtime-relay';

function readCompose(fileName: string): string {
  return readFileSync(resolve(repoRoot, fileName), 'utf8');
}

/**
 * Extrae el bloque de un servicio de Compose por indentación de dos espacios.
 * Suficiente para validar configuraciones versionadas sin agregar dependencias.
 */
function serviceBlock(compose: string, service: ComposeServiceName): string {
  const lines = compose.split('\n');
  const start = lines.findIndex((line) => line === `  ${service}:`);
  if (start === -1) {
    throw new Error(`Service ${service} not found in compose file`);
  }
  const rest = lines.slice(start + 1);
  const endOffset = rest.findIndex(
    (line) => /^\S/.test(line) || /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line),
  );
  const end = endOffset === -1 ? lines.length : start + 1 + endOffset;
  return lines.slice(start + 1, end).join('\n');
}

function environmentValue(block: string, key: string): string | undefined {
  const match = block.match(new RegExp(`^ {6}${key}:\\s*(.+)$`, 'm'));
  return match?.[1]?.trim();
}

function gracePeriodSeconds(block: string): number {
  const match = block.match(/^ {4}stop_grace_period:\s*(\d+)s$/m);
  return match ? Number(match[1]) : 0;
}

describe('Docker Compose deployment config — B1 ownership, ports and grace', () => {
  const composeFiles = ['docker-compose.dev.yml', 'docker-compose.qa.yml', 'docker-compose.prod.yml'];

  it.each(composeFiles)('%s disables the embedded relay in the worker process', (fileName) => {
    const worker = serviceBlock(readCompose(fileName), 'worker');

    expect(environmentValue(worker, 'REALTIME_EMBEDDED_RELAY_ENABLED')).toMatch(/^["']false["']$/);
  });

  it.each(composeFiles)('%s pins the api PORT to the healthcheck port 8000', (fileName) => {
    const api = serviceBlock(readCompose(fileName), 'api');

    expect(environmentValue(api, 'PORT')).toMatch(/^["']?8000["']?$/);
    expect(api).toMatch(/http:\/\/127\.0\.0\.1:8000\/(ready|healthz)/);
  });

  it.each(composeFiles)('%s pins the worker PORT to the healthcheck port 8000', (fileName) => {
    const worker = serviceBlock(readCompose(fileName), 'worker');

    expect(environmentValue(worker, 'PORT')).toMatch(/^["']?8000["']?$/);
    expect(worker).toMatch(/http:\/\/127\.0\.0\.1:8000\/healthz/);
  });

  it.each(composeFiles)(
    '%s does not set the embedded-relay flag on the dedicated relay',
    (fileName) => {
      const relay = serviceBlock(readCompose(fileName), 'realtime-relay');

      expect(environmentValue(relay, 'REALTIME_EMBEDDED_RELAY_ENABLED')).toBeUndefined();
    },
  );

  it('production keeps the dedicated relay interval and worker ownership contract', () => {
    const compose = readCompose('docker-compose.prod.yml');
    const worker = serviceBlock(compose, 'worker');
    const relay = serviceBlock(compose, 'realtime-relay');

    expect(environmentValue(worker, 'REALTIME_EMBEDDED_RELAY_ENABLED')).toMatch(/^["']false["']$/);
    expect(environmentValue(relay, 'REALTIME_RELAY_INTERVAL_MS')).toBe('250');
  });

  it.each(composeFiles)(
    '%s keeps the dedicated relay compatible with its startup flags',
    (fileName) => {
      const relay = serviceBlock(readCompose(fileName), 'realtime-relay');

      expect(environmentValue(relay, 'WORKERS_ENABLED')).toMatch(/^["']?true["']?$/);
      expect(environmentValue(relay, 'REALTIME_DURABLE_ENABLED')).toMatch(/true/);
    },
  );

  it.each(composeFiles)('%s pins the dedicated relay PORT to the healthcheck port 8000', (fileName) => {
    const relay = serviceBlock(readCompose(fileName), 'realtime-relay');

    expect(environmentValue(relay, 'PORT')).toMatch(/^["']?8000["']?$/);
    if (fileName !== 'docker-compose.dev.yml') {
      expect(relay).toMatch(/http:\/\/127\.0\.0\.1:8000\/ready/);
    }
  });

  it.each(composeFiles)(
    '%s gives api, worker and relay more grace than the default 15s shutdown budget',
    (fileName) => {
      const compose = readCompose(fileName);

      for (const service of ['api', 'worker', 'realtime-relay'] as const) {
        expect(gracePeriodSeconds(serviceBlock(compose, service))).toBeGreaterThanOrEqual(20);
      }
    },
  );
});
