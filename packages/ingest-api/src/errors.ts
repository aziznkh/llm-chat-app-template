import type { ApiErrorBody, ApiErrorCode } from '@health-sync/shared';

/** HTTP status per error code, matching the client contract in spec §5.3. */
const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  malformed_payload: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  idempotency_replay: 409,
  payload_too_large: 413,
  rate_limited: 429,
  internal_error: 500,
};

export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get status(): number {
    return STATUS_BY_CODE[this.code];
  }

  toResponse(): Response {
    const body: ApiErrorBody = {
      error: { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) },
    };
    return json(body, this.status, this.headers);
  }
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

export function unauthorized(message = 'Missing or invalid bearer token'): ApiError {
  return new ApiError('unauthorized', message, undefined, {
    'www-authenticate': 'Bearer realm="health-sync"',
  });
}
