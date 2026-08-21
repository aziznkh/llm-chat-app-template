export interface Env {
  DB: D1Database;

  AUTH_MODE: 'static' | 'jwt';
  JWT_ISSUER: string;
  JWT_AUDIENCE: string;
  /** Canonical URL of this MCP resource, published in the auth challenge. */
  RESOURCE_URL: string;
  ENVIRONMENT: string;

  STATIC_TOKENS?: string;
  JWT_SIGNING_KEY?: string;
}
