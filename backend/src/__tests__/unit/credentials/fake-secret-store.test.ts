import { describe, expect, it } from '@jest/globals';
import { FakeSecretStore } from '../../../services/credentials/fake-secret-store';
import {
  SecretAccessDeniedError,
  SecretNotFoundError,
  SecretStoreUnavailableError,
  SecretTimeoutError,
  SecretVersionDisabledError,
  SecretVersionNotFoundError,
} from '../../../services/credentials/secret-store.port';

const REF = 'fake://tenant-a/provider-key';

describe('FakeSecretStore', () => {
  it('returns a deterministic value for an existing version', async () => {
    const store = new FakeSecretStore({ [REF]: { 2: { value: 'synthetic-value', enabled: true } } });
    await expect(store.access({ backend: 'fake', externalReference: REF, version: 2 })).resolves.toMatchObject({
      value: 'synthetic-value',
      version: 2,
    });
    await expect(store.describe({ backend: 'fake', externalReference: REF, version: 2 })).resolves.toMatchObject({
      status: 'enabled',
    });
  });

  it('distinguishes missing secret, missing version and disabled version', async () => {
    const store = new FakeSecretStore({ [REF]: { 1: { value: 'v1', enabled: false } } });
    await expect(
      store.access({ backend: 'fake', externalReference: 'fake://missing/key', version: 1 }),
    ).rejects.toBeInstanceOf(SecretNotFoundError);
    await expect(
      store.access({ backend: 'fake', externalReference: REF, version: 9 }),
    ).rejects.toBeInstanceOf(SecretVersionNotFoundError);
    await expect(
      store.access({ backend: 'fake', externalReference: REF, version: 1 }),
    ).rejects.toBeInstanceOf(SecretVersionDisabledError);
  });

  it('simulates permission and timeout failures', async () => {
    const store = new FakeSecretStore({
      [REF]: {
        1: { value: 'v1', enabled: true, failure: 'permission_denied' },
        2: { value: 'v2', enabled: true, failure: 'timeout' },
      },
    });
    await expect(
      store.access({ backend: 'fake', externalReference: REF, version: 1 }),
    ).rejects.toBeInstanceOf(SecretAccessDeniedError);
    await expect(
      store.access({ backend: 'fake', externalReference: REF, version: 2 }),
    ).rejects.toBeInstanceOf(SecretTimeoutError);
  });

  it('fails closed when the backend is unavailable', async () => {
    const store = new FakeSecretStore({ [REF]: { 1: { value: 'v1', enabled: true } } });
    store.setAvailable(false);
    await expect(
      store.access({ backend: 'fake', externalReference: REF, version: 1 }),
    ).rejects.toBeInstanceOf(SecretStoreUnavailableError);
  });
});
