import { Storage } from '@google-cloud/storage';
import { readFileSync, statSync } from 'node:fs';

/**
 * Fails fast when GOOGLE_APPLICATION_CREDENTIALS points to something that is
 * not a readable JSON file.
 *
 * Docker silently creates a directory when a bind-mount source is missing, and
 * google-auth then fails lazily on the first request with `EISDIR`, which used
 * to surface as a generic provider error long after the container reported
 * healthy. Validation runs once at startup, before any request is served.
 */
export function assertGoogleApplicationCredentials(
  credentialsPath: string | undefined = process.env.GOOGLE_APPLICATION_CREDENTIALS,
): void {
  // Unset means ADC is resolved by the runtime (metadata server, Workload
  // Identity) or by the gcloud default location; nothing to validate here.
  if (!credentialsPath) return;

  const entry = statSync(credentialsPath, { throwIfNoEntry: false });
  if (!entry?.isFile()) {
    throw new Error(
      `GOOGLE_APPLICATION_CREDENTIALS must point to a JSON file, but ${credentialsPath} is ${
        entry ? 'a directory' : 'missing'
      }`,
    );
  }
  try {
    JSON.parse(readFileSync(credentialsPath, 'utf8'));
  } catch {
    // Never include the file contents: they are credentials.
    throw new Error(`GOOGLE_APPLICATION_CREDENTIALS is not valid JSON: ${credentialsPath}`);
  }
}

assertGoogleApplicationCredentials();

const storage = new Storage();

export { storage as gcsStorage };
