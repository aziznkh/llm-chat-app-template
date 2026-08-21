/**
 * Minimal MCP server over Streamable HTTP: JSON-RPC 2.0 in, JSON out.
 *
 * Only the methods this server actually needs are implemented — initialize,
 * tools/list, tools/call, ping — rather than pulling in a transport library
 * for a Worker that exposes five read-only tools.
 */
import { z } from 'zod';
import { ToolInputError } from './tools/common.js';
import { findTool, TOOLS } from './tools/index.js';
import type { ToolContext } from './tools/common.js';

export const PROTOCOL_VERSION = '2025-06-18';
export const SERVER_INFO = { name: 'health-sync', version: '0.1.0' } as const;

export const JSON_RPC_ERRORS = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const requestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
});

function ok(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function fail(id: string | number | null, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } };
}

/**
 * Handle one JSON-RPC message. Returns null for notifications, which by
 * definition get no response.
 */
export async function handleMessage(message: unknown, context: ToolContext): Promise<JsonRpcResponse | null> {
  const parsed = requestSchema.safeParse(message);
  if (!parsed.success) {
    return fail(null, JSON_RPC_ERRORS.invalidRequest, 'Not a valid JSON-RPC 2.0 request');
  }

  const { method, params } = parsed.data;
  const id = parsed.data.id ?? null;
  const isNotification = parsed.data.id === undefined;

  switch (method) {
    case 'initialize':
      return isNotification
        ? null
        : ok(id, {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions:
              'Read-only access to one person’s health metrics. Call list_available_metrics first to see what data exists and over what range. Values carry an explicit unit and a tz_offset_min; use the offset when the time of day matters, for example fasting glucose.',
          });

    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;

    case 'ping':
      return isNotification ? null : ok(id, {});

    case 'tools/list':
      return isNotification
        ? null
        : ok(id, {
            tools: TOOLS.map((tool) => ({
              name: tool.name,
              title: tool.title,
              description: tool.description,
              inputSchema: tool.inputSchema,
            })),
          });

    case 'tools/call':
      return callTool(id, params, context);

    default:
      return isNotification ? null : fail(id, JSON_RPC_ERRORS.methodNotFound, `Unknown method: ${method}`);
  }
}

const callParamsSchema = z.object({
  name: z.string(),
  arguments: z.unknown().optional(),
});

async function callTool(
  id: string | number | null,
  params: unknown,
  context: ToolContext,
): Promise<JsonRpcResponse> {
  const parsed = callParamsSchema.safeParse(params);
  if (!parsed.success) {
    return fail(id, JSON_RPC_ERRORS.invalidParams, 'tools/call requires a tool name');
  }

  const tool = findTool(parsed.data.name);
  if (!tool) {
    return fail(id, JSON_RPC_ERRORS.invalidParams, `Unknown tool: ${parsed.data.name}`);
  }

  let input: unknown;
  try {
    input = tool.parse(parsed.data.arguments ?? {});
  } catch (error) {
    // Bad arguments come back as a tool error rather than a protocol error, so
    // the model can read what was wrong and try again.
    return ok(id, toolError(describe(error)));
  }

  try {
    const result = await tool.handler(input, context);
    return ok(id, {
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result,
      isError: false,
    });
  } catch (error) {
    if (error instanceof ToolInputError) return ok(id, toolError(error.message));
    console.error('tool_failed', tool.name, error instanceof Error ? error.stack : String(error));
    return fail(id, JSON_RPC_ERRORS.internalError, 'Tool execution failed');
  }
}

function toolError(message: string): Record<string, unknown> {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function describe(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ');
  }
  return error instanceof Error ? error.message : String(error);
}
