import { EventEmitter } from 'node:events';
import { request as httpsRequest } from 'node:https';
import { requestPublicHttp } from '../../../ai/runners/public-http';

jest.mock('node:https', () => ({ request: jest.fn() }));

describe('External tool HTTP response telemetry', () => {
  it('observes the response status even when consuming its body fails', async () => {
    const response = Object.assign(new EventEmitter(), { statusCode: 200 });
    const request = Object.assign(new EventEmitter(), {
      end: () => response.emit('error', new Error('incomplete body')),
    });
    jest.mocked(httpsRequest).mockImplementationOnce((...args: unknown[]) => {
      const onResponse = args[2] as (value: typeof response) => void;
      onResponse(response);
      return request as never;
    });
    const onStatus = jest.fn();
    await expect(
      requestPublicHttp(new URL('https://example.test/'), {
        method: 'GET',
        headers: {},
        signal: new AbortController().signal,
        onStatus,
      }),
    ).rejects.toThrow('incomplete body');
    expect(onStatus).toHaveBeenCalledWith(200);
  });
});
