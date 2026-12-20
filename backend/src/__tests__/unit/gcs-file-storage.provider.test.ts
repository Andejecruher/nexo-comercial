import { GCSFileStorageProvider } from '../../services/ine/gcs-file-storage.provider';

function setup() {
  const contents = Buffer.from('synthetic INE image');
  const file = {
    save: jest.fn(async (_contents: Buffer, _options: unknown) => undefined),
    download: jest.fn(async () => [contents]),
    delete: jest.fn(async (_options: unknown) => undefined),
  };
  const bucket = { file: jest.fn(() => file) };
  const storage = { bucket: jest.fn(() => bucket) };
  return {
    provider: new GCSFileStorageProvider(storage as never, 'ine-test'),
    storage,
    bucket,
    file,
    contents,
  };
}

it('stores an INE image under a GCS prefix and returns a Buffer for OCR', async () => {
  const { provider, storage, bucket, file, contents } = setup();
  const path = 'INE/upload-1/front-ine.png';

  const stored = await provider.put({
    path,
    folderPath: ['INE', 'upload-1'],
    filename: 'ine.png',
    mimeType: 'image/png',
    contents,
  });

  expect(stored).toEqual({
    provider: 'google_cloud_storage',
    objectId: path,
    folderId: 'INE/upload-1',
    path,
  });
  expect(storage.bucket).toHaveBeenCalledWith('ine-test');
  expect(bucket.file).toHaveBeenCalledWith(path);
  expect(file.save).toHaveBeenCalledWith(contents, {
    resumable: false,
    validation: 'crc32c',
    preconditionOpts: { ifGenerationMatch: 0 },
    metadata: { contentType: 'image/png' },
  });
  expect(await provider.get(stored.objectId)).toEqual(contents);
  await provider.delete(stored.objectId);
  expect(file.delete).toHaveBeenCalledWith({ ignoreNotFound: true });
});

it('reports a missing GCS object with a non-retryable download code', async () => {
  const { provider, file } = setup();
  file.download.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 404 }));
  await expect(provider.get('INE/upload-1/front-ine.png')).rejects.toMatchObject({
    code: 'GCS_DOWNLOAD_404',
    retryable: false,
  });
});

let errorLog: jest.SpyInstance;

beforeEach(() => {
  errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  errorLog.mockRestore();
});

async function expectUploadError(error: unknown, code: string, retryable: boolean) {
  const { provider, file, contents } = setup();
  file.save.mockRejectedValueOnce(error);
  await expect(
    provider.put({
      path: 'INE/upload-1/front-ine.png',
      filename: 'front-ine.png',
      mimeType: 'image/png',
      contents,
    }),
  ).rejects.toMatchObject({ code, retryable });
}

it.each([
  {
    label: 'a credentials file that is a directory',
    error: Object.assign(new Error('EISDIR: illegal operation on a directory, read'), {
      code: 'EISDIR',
    }),
    code: 'GCS_CREDENTIALS_UNAVAILABLE',
    retryable: false,
  },
  {
    label: 'a missing credentials file',
    error: Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }),
    code: 'GCS_CREDENTIALS_UNAVAILABLE',
    retryable: false,
  },
  {
    label: 'unavailable default credentials',
    error: new Error('Could not load the default credentials.'),
    code: 'GCS_CREDENTIALS_UNAVAILABLE',
    retryable: false,
  },
  {
    label: 'a forbidden bucket',
    error: Object.assign(new Error('forbidden'), { code: 403 }),
    code: 'GCS_UPLOAD_403',
    retryable: false,
  },
  {
    label: 'a precondition failure',
    error: Object.assign(new Error('precondition'), { code: 412 }),
    code: 'GCS_UPLOAD_412',
    retryable: false,
  },
  {
    label: 'throttling',
    error: Object.assign(new Error('throttled'), { code: 429 }),
    code: 'GCS_UPLOAD_429',
    retryable: true,
  },
  {
    label: 'a backend outage',
    error: Object.assign(new Error('unavailable'), { code: 503 }),
    code: 'GCS_UPLOAD_503',
    retryable: true,
  },
  {
    label: 'an unknown network failure',
    error: new Error('socket hang up'),
    code: 'GCS_UPLOAD_FAILED',
    retryable: true,
  },
])('maps $label to a provider error', async ({ error, code, retryable }) => {
  await expectUploadError(error, code, retryable);
});

it('logs structural error metadata without the uploaded contents', async () => {
  await expectUploadError(
    Object.assign(new Error('EISDIR: illegal operation on a directory, read'), { code: 'EISDIR' }),
    'GCS_CREDENTIALS_UNAVAILABLE',
    false,
  );

  const [event, details] = errorLog.mock.calls[0] as [string, Record<string, unknown>];
  expect(event).toBe('[GCS] provider request failed');
  expect(details).toMatchObject({ operation: 'UPLOAD', code: 'EISDIR' });
  expect(JSON.stringify(details)).not.toContain('synthetic INE image');
});
