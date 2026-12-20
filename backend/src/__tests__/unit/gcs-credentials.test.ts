import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertGoogleApplicationCredentials } from '../../config/gcs.client';

const created: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gcs-credentials-'));
  created.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('accepts a readable JSON credentials file', () => {
  const file = join(tempDir(), 'adc.json');
  writeFileSync(file, JSON.stringify({ type: 'authorized_user' }));

  expect(() => assertGoogleApplicationCredentials(file)).not.toThrow();
});

it('rejects a directory, the shape Docker mounts when the source file is missing', () => {
  const dir = tempDir();
  mkdirSync(join(dir, 'nested'));

  expect(() => assertGoogleApplicationCredentials(dir)).toThrow(/is a directory/);
});

it('rejects a missing path', () => {
  expect(() => assertGoogleApplicationCredentials(join(tempDir(), 'missing.json'))).toThrow(
    /missing/,
  );
});

it('rejects invalid JSON without echoing its contents', () => {
  const file = join(tempDir(), 'adc.json');
  writeFileSync(file, 'super-secret-not-json');

  expect(() => assertGoogleApplicationCredentials(file)).toThrow(/not valid JSON/);
  try {
    assertGoogleApplicationCredentials(file);
  } catch (error) {
    expect((error as Error).message).not.toContain('super-secret');
  }
});

it('does nothing when the variable is unset and the runtime provides ADC', () => {
  expect(() => assertGoogleApplicationCredentials(undefined)).not.toThrow();
});
