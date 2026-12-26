import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { lookupPublicAddress } from '../security/http-safety';

const MAX_RESPONSE_BYTES = 1024 * 1024;

export function requestPublicHttp(
  url: URL,
  options: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal: AbortSignal;
    onStatus?: (status: number) => void;
  },
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const request = url.protocol === 'https:' ? https : http;
    const req = request(
      url,
      {
        method: options.method,
        headers: options.headers,
        signal: options.signal,
        agent: false,
        lookup: lookupPublicAddress,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (response.statusCode !== undefined) {
          try {
            options.onStatus?.(response.statusCode);
          } catch {
            // La observación no debe interferir con el transporte.
          }
        }
        // Never follow a redirect or expose its destination or an upstream error body to the LLM.
        if (status < 200 || status >= 300) {
          resolve({ status, text: '' });
          response.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('error', reject);
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            response.destroy(new Error('External tool response exceeds size limit'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => resolve({ status, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}
