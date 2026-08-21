/**
 * MCP caller identity (spec §7.2).
 *
 * An access token resolves to exactly one user. There is no admin scope, no
 * impersonation parameter, and no tool that takes a user id — clinician-facing
 * multi-patient access, if it is ever built, is a different service with its
 * own authorization model.
 *
 * Phase 1 accepts a static token so the prototype can talk to a real client.
 * Phase 2 flips AUTH_MODE to "jwt" and the same call site verifies an OAuth 2.1
 * access token instead; the challenge below already advertises where a client
 * should go to get one.
 */
import type { Principal } from '@health-sync/shared';
import type { Env } from '../env.js';

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

interface StaticTokenEntry {
  tenant_id: string;
  user_id: string;
}

interface JwtClaims {
  sub?: string;
  tenant_id?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  client_id?: string;
  scope?: string;
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header) return null;
  const [scheme, ...rest] = header.split(' ');
  if (!scheme || scheme.toLowerCase() !== 'bearer') return null;
  const token = rest.join(' ').trim();
  return token.length > 0 ? token : null;
}

export async function resolvePrincipal(request: Request, env: Env): Promise<Principal> {
  const token = bearerToken(request);
  if (!token) throw new AuthError('Missing bearer token');
  return env.AUTH_MODE === 'jwt' ? verifyAccessToken(token, env) : resolveStaticToken(token, env);
}

function resolveStaticToken(token: string, env: Env): Principal {
  if (!env.STATIC_TOKENS) throw new AuthError('Static auth is enabled but no tokens are configured');

  let table: Record<string, StaticTokenEntry>;
  try {
    table = JSON.parse(env.STATIC_TOKENS) as Record<string, StaticTokenEntry>;
  } catch {
    throw new AuthError('Static token table is not valid JSON');
  }

  const entry = table[token];
  if (!entry) throw new AuthError('Unknown token');
  return { tenant_id: entry.tenant_id, user_id: entry.user_id, actor: 'mcp:static' };
}

/** HS256 verification. See ingest-api/src/auth.ts — same shape, same caveats. */
export async function verifyAccessToken(token: string, env: Env): Promise<Principal> {
  if (!env.JWT_SIGNING_KEY) throw new AuthError('JWT auth is enabled but no signing key is configured');

  const parts = token.split('.');
  if (parts.length !== 3) throw new AuthError('Malformed token');
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  let header: { alg?: string };
  let claims: JwtClaims;
  try {
    header = JSON.parse(decodeBase64Url(headerPart)) as { alg?: string };
    claims = JSON.parse(decodeBase64Url(payloadPart)) as JwtClaims;
  } catch {
    throw new AuthError('Malformed token');
  }
  if (header.alg !== 'HS256') throw new AuthError('Unsupported token algorithm');

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(env.JWT_SIGNING_KEY),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    base64UrlToBytes(signaturePart),
    new TextEncoder().encode(`${headerPart}.${payloadPart}`),
  );
  if (!valid) throw new AuthError('Token signature does not verify');

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof claims.exp === 'number' && claims.exp <= nowSeconds) throw new AuthError('Token expired');
  if (typeof claims.nbf === 'number' && claims.nbf > nowSeconds) throw new AuthError('Token not yet valid');
  if (claims.iss !== env.JWT_ISSUER) throw new AuthError('Unexpected token issuer');

  // Audience binding is what stops a token minted for the ingest API from
  // being replayed here (RFC 8707 resource indicators).
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(env.JWT_AUDIENCE)) throw new AuthError('Unexpected token audience');

  if (!claims.sub || !claims.tenant_id) throw new AuthError('Token is missing sub or tenant_id');

  return {
    tenant_id: claims.tenant_id,
    user_id: claims.sub,
    actor: `mcp:${claims.client_id ?? 'unknown_client'}`,
  };
}

/**
 * RFC 9728 protected-resource metadata. MCP clients read this after a 401 to
 * discover which authorization server to use.
 */
export function protectedResourceMetadata(env: Env): Record<string, unknown> {
  return {
    resource: env.RESOURCE_URL,
    authorization_servers: [env.JWT_ISSUER],
    bearer_methods_supported: ['header'],
    scopes_supported: ['health:read'],
  };
}

export function challengeHeader(env: Env): string {
  return `Bearer realm="health-sync", resource_metadata="${env.RESOURCE_URL}/.well-known/oauth-protected-resource"`;
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeBase64Url(input: string): string {
  return new TextDecoder().decode(base64UrlToBytes(input));
}
