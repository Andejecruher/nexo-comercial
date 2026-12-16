import type { IncomingMessage } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type {
  ExternalEffectTransport,
  ExternalTransportRequest,
  ExternalTransportResponse,
} from './external-effect.contracts';

/**
 * Phase 2.8F.3 - controlled HTTPS transport.
 *
 * Properties:
 *  - HTTPS only, default port, no proxy environment variable, no redirects
 *    followed (a 3xx is returned as an error, never chased);
 *  - connects only to the address pinned by `resolveAndPinDestination`: the
 *    request `lookup` returns that exact address and never queries DNS again;
 *  - bounded duration and bounded response bytes, aborting the socket as soon
 *    as the bound is exceeded;
 *  - compressed responses (`content-encoding` other than identity) are refused
 *    rather than decompressed, so a decompression bomb is never expanded;
 *  - the request has no ambient credential: the caller supplies the exact
 *    headers (built from the catalogue + credential lease).
 */
export type ExternalTransportErrorCode =
  | 'redirect_refused'
  | 'compressed_response_refused'
  | 'content_type_rejected'
  | 'response_too_large'
  | 'timeout'
  | 'network_error'
  | 'cancelled'
  | 'invalid_request';

export class ExternalTransportError extends Error {
  constructor(
    readonly code: ExternalTransportErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ExternalTransportError';
  }
}

function abortIncoming(response: IncomingMessage): void {
  response.destroy();
}

export interface ControlledHttpsTransportOptions {
  /** Test-only trust anchor. Production omits it and uses the system store. */
  readonly ca?: string | Buffer;
}

export class ControlledHttpsTransport implements ExternalEffectTransport {
  constructor(private readonly options: ControlledHttpsTransportOptions = {}) {}

  async send(request: ExternalTransportRequest): Promise<ExternalTransportResponse> {
    if (request.signal?.aborted) {
      throw new ExternalTransportError('cancelled', 'The request was cancelled');
    }
    if (!Number.isSafeInteger(request.maxResponseBytes) || request.maxResponseBytes <= 0) {
      throw new ExternalTransportError('invalid_request', 'Response bound must be positive');
    }
    if (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs <= 0) {
      throw new ExternalTransportError('invalid_request', 'Timeout must be positive');
    }
    const family = isIP(request.pinnedAddress);
    if (family === 0) {
      throw new ExternalTransportError('invalid_request', 'Pinned address is not an IP literal');
    }

    const agent = new HttpsAgent({ keepAlive: false, maxSockets: 1 });
    try {
      const parsedUrl = new URL(request.url);
      const path = parsedUrl.pathname + parsedUrl.search;
      return await new Promise<ExternalTransportResponse>((resolve, reject) => {
        let settled = false;
        // Assigned once after the callbacks that close over them are declared.
        // eslint-disable-next-line prefer-const
        let timer: ReturnType<typeof setTimeout> | undefined;
        // eslint-disable-next-line prefer-const
        let req: ReturnType<typeof httpsRequest>;
        const clearTimer = (): void => {
          if (timer) clearTimeout(timer);
        };
        function onAbort(): void {
          fail(new ExternalTransportError('cancelled', 'The request was cancelled'));
        }
        const fail = (error: ExternalTransportError): void => {
          if (settled) return;
          settled = true;
          clearTimer();
          request.signal?.removeEventListener('abort', onAbort);
          req?.destroy();
          reject(error);
        };
        const succeed = (response: ExternalTransportResponse): void => {
          if (settled) return;
          settled = true;
          clearTimer();
          request.signal?.removeEventListener('abort', onAbort);
          resolve(response);
        };

        req = httpsRequest(
          {
            protocol: 'https:',
            hostname: request.hostname,
            port: request.port,
            path,
            method: request.method,
            headers: request.headers,
            agent,
            ...(this.options.ca ? { ca: this.options.ca } : {}),
            // Pin the connection to the address validated before dispatch.
            lookup: (_hostname, options, callback) => {
              const wantsAll =
                typeof options === 'object' && options !== null && 'all' in options && options.all === true;
              if (wantsAll) {
                (callback as unknown as (err: null, addresses: unknown) => void)(null, [
                  { address: request.pinnedAddress, family },
                ]);
                return;
              }
              (callback as (err: null, address: string, fd: number) => void)(
                null,
                request.pinnedAddress,
                family,
              );
            },
          },
          (response) => {
            const status = response.statusCode ?? 0;
            if (status >= 300 && status < 400) {
              abortIncoming(response);
              fail(new ExternalTransportError('redirect_refused', `Redirect refused (HTTP ${status})`));
              return;
            }
            const encoding = (response.headers['content-encoding'] ?? 'identity')
              .toString()
              .trim()
              .toLowerCase();
            if (encoding !== '' && encoding !== 'identity') {
              abortIncoming(response);
              fail(
                new ExternalTransportError(
                  'compressed_response_refused',
                  'Compressed provider responses are refused',
                ),
              );
              return;
            }
            const contentType = (response.headers['content-type'] ?? '').toString();
            if (
              status >= 200 &&
              status < 300 &&
              !/application\/json|\+json/i.test(contentType)
            ) {
              abortIncoming(response);
              fail(
                new ExternalTransportError(
                  'content_type_rejected',
                  'Provider response must be JSON',
                ),
              );
              return;
            }
            const declared = Number(response.headers['content-length'] ?? '');
            if (Number.isFinite(declared) && declared > request.maxResponseBytes) {
              abortIncoming(response);
              fail(new ExternalTransportError('response_too_large', 'Provider response too large'));
              return;
            }

            const chunks: Buffer[] = [];
            let total = 0;
            response.on('data', (chunk: Buffer) => {
              total += chunk.byteLength;
              if (total > request.maxResponseBytes) {
                abortIncoming(response);
                fail(new ExternalTransportError('response_too_large', 'Provider response exceeded bound'));
                return;
              }
              chunks.push(chunk);
            });
            response.on('error', () => {
              fail(new ExternalTransportError('network_error', 'Provider response stream failed'));
            });
            response.on('end', () => {
              const body = Buffer.concat(chunks).toString('utf8');
              const rawRequestId = response.headers['x-request-id'];
              const requestId =
                typeof rawRequestId === 'string' &&
                /^[A-Za-z0-9._:-]{1,128}$/.test(rawRequestId)
                  ? rawRequestId
                  : undefined;
              succeed({
                status,
                contentType,
                body,
                bytes: total,
                ...(requestId === undefined ? {} : { requestId }),
              });
            });
          },
        );

        request.signal?.addEventListener('abort', onAbort, { once: true });

        timer = setTimeout(() => {
          fail(new ExternalTransportError('timeout', 'Provider request timed out'));
        }, request.timeoutMs);

        req.on('error', () => {
          fail(new ExternalTransportError('network_error', 'Provider request failed'));
        });

        if (request.method === 'GET' || request.body === undefined) {
          req.end();
        } else {
          req.end(request.body);
        }
      });
    } finally {
      agent.destroy();
    }
  }
}
