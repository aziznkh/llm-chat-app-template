/**
 * Ingest API (spec §3.3).
 *
 * Stateless Cloudflare Worker. Verifies the bearer token, validates the
 * payload, upserts idempotently, and hands back the updated sync cursors.
 */
import type { Env } from './env.js';
import { ApiError, json } from './errors.js';
import { registerDeviceRoute } from './routes/devices.js';
import { ingestBatchRoute } from './routes/metrics.js';

/** Refuse bodies large enough to be an attack rather than a batch. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof ApiError) return error.toResponse();
      console.error('unhandled_error', error instanceof Error ? error.stack : String(error));
      return new ApiError('internal_error', 'Unexpected server error').toResponse();
    }
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'GET' && (path === '/health' || path === '/')) {
    return json({ status: 'ok', environment: env.ENVIRONMENT });
  }

  const declaredLength = Number(request.headers.get('content-length') ?? '0');
  if (declaredLength > MAX_BODY_BYTES) {
    throw new ApiError('payload_too_large', 'Request body exceeds 4 MiB; split and retry');
  }

  if (path === '/v1/devices/register') {
    if (request.method !== 'POST') throw methodNotAllowed();
    return registerDeviceRoute(request, env);
  }

  if (path === '/v1/metrics/batch') {
    if (request.method !== 'POST') throw methodNotAllowed();
    return ingestBatchRoute(request, env);
  }

  throw new ApiError('not_found', `No route for ${request.method} ${path}`);
}

function methodNotAllowed(): ApiError {
  return new ApiError('malformed_payload', 'Method not allowed for this route');
}
