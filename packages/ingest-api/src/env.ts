export interface Env {
  DB: D1Database;
  /** Optional short-TTL cache for verified tokens (spec §9). */
  TOKEN_CACHE?: KVNamespace;

  /** "static" for the phase 1 prototype, "jwt" from phase 2 on. */
  AUTH_MODE: 'static' | 'jwt';
  JWT_ISSUER: string;
  JWT_AUDIENCE: string;
  ENVIRONMENT: string;

  /** Secret. Phase 1 only: {"<token>":{"tenant_id":"...","user_id":"..."}} */
  STATIC_TOKENS?: string;
  /** Secret. HS256 key used to verify device tokens from phase 2 on. */
  JWT_SIGNING_KEY?: string;
}
