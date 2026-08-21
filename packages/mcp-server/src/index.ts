/**
 * MCP server (spec §3.5, §7).
 *
 * Read-only by construction: the tool registry contains no mutating tool, and
 * the only INSERT this Worker issues is the audit row for a read.
 */
import { AuthError, challengeHeader, protectedResourceMetadata, resolvePrincipal } from './auth/index.js';
import type { Env } from './env.js';
import { handleMessage, type JsonRpcResponse } from './mcp.js';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'GET' && path === '/health') {
      return json({ status: 'ok', environment: env.ENVIRONMENT });
    }

    if (request.method === 'GET' && path === '/.well-known/oauth-protected-resource') {
      return json(protectedResourceMetadata(env));
    }

    if (path !== '/' && path !== '/mcp') {
      return json({ error: 'not_found' }, 404);
    }

    // No server-initiated stream: this server never pushes, so the optional
    // SSE half of Streamable HTTP is declined rather than faked.
    if (request.method === 'GET') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
    }
    if (request.method !== 'POST') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
    }

    let principal;
    try {
      principal = await resolvePrincipal(request, env);
    } catch (error) {
      if (error instanceof AuthError) {
        return json({ error: 'unauthorized', message: error.message }, 401, {
          'www-authenticate': challengeHeader(env),
        });
      }
      throw error;
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json(
        { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } },
        400,
      );
    }

    const context = { db: env.DB, principal, now: Date.now() };

    // A JSON-RPC batch arrives as an array; anything else is a single message.
    if (Array.isArray(body)) {
      const responses: JsonRpcResponse[] = [];
      for (const message of body) {
        const response = await handleMessage(message, context);
        if (response) responses.push(response);
      }
      return responses.length === 0 ? new Response(null, { status: 202 }) : json(responses);
    }

    const response = await handleMessage(body, context);
    return response === null ? new Response(null, { status: 202 }) : json(response);
  },
} satisfies ExportedHandler<Env>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}
