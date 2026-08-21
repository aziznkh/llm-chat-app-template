/**
 * Caller identity (spec §6, layer 1).
 *
 * The tenant is derived from the token here and nowhere else. A `tenant_id` in
 * a request body is ignored entirely — there is no code path that reads one.
 */
import type { Principal } from '@health-sync/shared';
import type { Env } from './env.js';
import { unauthorized } from './errors.js';

interface StaticTokenEntry {
  tenant_id: string;
  user_id: string;
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header) return null;
  const [scheme, ...rest] = header.split(' ');
  if (!scheme || scheme.toLowerCase() !== 'bearer') return null;
  const token = rest.join(' ').trim();
  return token.length > 0 ? token : null;
}

/**
 * Resolve a request to a principal, or throw a 401.
 *
 * Phase 1 uses a static token map held as a Worker secret; phase 2 switches
 * `AUTH_MODE` to "jwt" and the same call site verifies a signed token instead.
 */
export async function resolvePrincipal(request: Request, env: Env): Promise<Principal> {
  const token = bearerToken(request);
  if (!token) throw unauthorized();

  const identity =
    env.AUTH_MODE === 'jwt'
      ? await verifyJwt(token, env)
      : resolveStaticToken(token, env);

  return identity;
}

function resolveStaticToken(token: string, env: Env): Principal {
  if (!env.STATIC_TOKENS) throw unauthorized('Static auth is enabled but no tokens are configured');

  let table: Record<string, StaticTokenEntry>;
  try {
    table = JSON.parse(env.STATIC_TOKENS) as Record<string, StaticTokenEntry>;
  } catch {
    throw unauthorized('Static token table is not valid JSON');
  }

  const entry = table[token];
  if (!entry) throw unauthorized();

  return { tenant_id: entry.tenant_id, user_id: entry.user_id, actor: `token:${fingerprint(token)}` };
}

interface JwtClaims {
  sub?: string;
  tenant_id?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
}

/**
 * HS256 verification against a Worker secret.
 *
 * Deliberately minimal: no `alg` negotiation (the header must say HS256, so a
 * token claiming "none" is rejected rather than trusted) and no key lookup by
 * `kid`. When the identity provider question in spec §12.1 is answered, this
 * is the one function that changes.
 */
export async function verifyJwt(token: string, env: Env): Promise<Principal> {
  if (!env.JWT_SIGNING_KEY) throw unauthorized('JWT auth is enabled but no signing key is configured');

  const parts = token.split('.');
  if (parts.length !== 3) throw unauthorized('Malformed token');
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  let header: { alg?: string; typ?: string };
  let claims: JwtClaims;
  try {
    header = JSON.parse(decodeBase64Url(headerPart)) as { alg?: string };
    claims = JSON.parse(decodeBase64Url(payloadPart)) as JwtClaims;
  } catch {
    throw unauthorized('Malformed token');
  }

  if (header.alg !== 'HS256') throw unauthorized('Unsupported token algorithm');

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
  if (!valid) throw unauthorized('Token signature does not verify');

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof claims.exp === 'number' && claims.exp <= nowSeconds) throw unauthorized('Token expired');
  if (typeof claims.nbf === 'number' && claims.nbf > nowSeconds) throw unauthorized('Token not yet valid');
  if (claims.iss !== env.JWT_ISSUER) throw unauthorized('Unexpected token issuer');

  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(env.JWT_AUDIENCE)) throw unauthorized('Unexpected token audience');

  if (!claims.sub || !claims.tenant_id) throw unauthorized('Token is missing sub or tenant_id');

  return { tenant_id: claims.tenant_id, user_id: claims.sub, actor: `user:${claims.sub}` };
}

/** Short, non-reversible token label for audit rows. Never log the token. */
function fingerprint(token: string): string {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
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
