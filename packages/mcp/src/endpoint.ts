import {
  createMcpHandler,
  isLegacyRequest,
  type McpHandlerRequestOptions,
  type McpServerFactory,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";

/*
 * The MCP endpoint of an app over Streamable HTTP without sessions, built on the official TypeScript SDK v2: protocol
 * 2026-07-28 through `createMcpHandler`, 2025-11-25 down to 2024-10-07 (the SDK's list) through its stateless transport. What
 * this module adds are the defaults every app of the Speicherstadt wants and the SDK leaves to the caller:
 *
 * - The `Origin` check against DNS rebinding (MCP 2026-07-28, basic/transports/streamable-http.mdx, "Security &
 *   Endpoint": servers MUST validate it, 403 if invalid). The SDK's `originValidationResponse` compares host names
 *   only, so `http://app.example.de` or another port would pass for `https://app.example.de`; here the whole origin
 *   must match.
 * - Answers as JSON, never as a stream, in every protocol version: proxies cannot buffer them away, and all apps
 *   answered that way before. For 2026-07-28 that is `responseMode: "json"`; progress notifications are dropped,
 *   input requests (MRTR) are results and still work. The SDK's own fallback for older clients always streams
 *   (`legacyStatelessFallback` sets no `enableJsonResponse`), so older requests go to a transport of their own here;
 *   a server request in the middle of a call (`elicitInput` before 2026-07-28) needs a stream and fails there.
 * - A body limit, by default the SDK's 4 MiB.
 */

export interface McpEndpointOptions {
  /** The app's MCP server for one request; called per request and era, with `authInfo` passed through */
  server: McpServerFactory;
  /**
   * Origins a browser may call the endpoint from, e.g. `["https://app.example.de"]`. A request without `Origin` does
   * not come from a browser and is let through; authentication is the app's job.
   */
  allowedOrigins: readonly string[];
  /** Largest request body in bytes; default 4 MiB */
  maxRequestBodySize?: number;
  /**
   * Errors outside a tool (the server factory, the SDK) and requests the SDK rejects; default `console.error`. A foreign
   * `Origin` (403) and GET or DELETE from an older client (405) are not reported: they are not errors of the app.
   */
  onError?: (error: Error) => void;
}

/** `authInfo` is handed to the server factory unchanged; the SDK never reads it from headers */
export type McpEndpoint = (request: Request, options?: Pick<McpHandlerRequestOptions, "authInfo">) => Promise<Response>;

/** A JSON-RPC error without id, the shape the SDK uses for errors of the transport */
const rejected = (status: number, message: string, headers: Record<string, string> = {}, code = -32000) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

/**
 * The origin as a browser sends it; a trailing slash or the default port in the configuration does not matter. For
 * schemes outside http(s), such as `chrome-extension:`, `URL.origin` is the opaque "null" that sandboxed iframes send,
 * so scheme and host are kept as they are (WHATWG URL, "origin").
 */
function origin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(`allowedOrigins: not an origin: ${value}`);
  }
  if (url.origin !== "null") return url.origin;
  if (!url.host) throw new TypeError(`allowedOrigins: not an origin: ${value}`);
  return `${url.protocol}//${url.host}`;
}

const report = (options: McpEndpointOptions, error: unknown) => (options.onError ?? console.error)(error instanceof Error ? error : new Error(String(error)));

/** One request of a client before 2026-07-28, answered as JSON by a fresh server and transport */
async function legacy(request: Request, options: McpEndpointOptions, requestOptions: Pick<McpHandlerRequestOptions, "authInfo"> | undefined) {
  // No server stream and no session to end (streamable-http.mdx, "Backward Compatibility")
  if (request.method !== "POST") return rejected(405, "Method not allowed.", { Allow: "POST" });
  const authInfo = requestOptions?.authInfo;
  let server: Awaited<ReturnType<McpServerFactory>>;
  try {
    server = await options.server({ era: "legacy", requestInfo: request, ...(authInfo ? { authInfo } : {}) });
  } catch (error) {
    // As the modern path and the SDK's own fallback do: report it, answer 500 without the message
    report(options, error);
    return rejected(500, "Internal server error", {}, -32603);
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    ...(options.maxRequestBodySize !== undefined ? { maxRequestBodySize: options.maxRequestBodySize } : {}),
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request, authInfo ? { authInfo } : {});
  } catch (error) {
    report(options, error);
    return rejected(500, "Internal server error", {}, -32603);
  } finally {
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

/** Creates the handler for the MCP endpoint; the app checks token, rights and rate before calling it */
export function createMcpEndpoint(options: McpEndpointOptions): McpEndpoint {
  const allowed = new Set(options.allowedOrigins.map(origin));
  const modern = createMcpHandler(options.server, {
    legacy: "reject",
    responseMode: "json",
    ...(options.maxRequestBodySize !== undefined ? { maxRequestBodySize: options.maxRequestBodySize } : {}),
    onerror: options.onError ?? console.error,
  });
  return async (request, requestOptions) => {
    const header = request.headers.get("origin");
    if (header !== null && !allowed.has(header)) return rejected(403, "Forbidden: Origin not allowed");
    const limit = options.maxRequestBodySize !== undefined ? { maxRequestBodySize: options.maxRequestBodySize } : {};
    if (await isLegacyRequest(request, undefined, limit)) return legacy(request, options, requestOptions);
    return modern.fetch(request, requestOptions);
  };
}
