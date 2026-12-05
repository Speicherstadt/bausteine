import { createMcpHandler, type McpHandlerRequestOptions, type McpServerFactory } from "@modelcontextprotocol/server";

/*
 * The MCP endpoint of an app over Streamable HTTP without sessions, built on the official TypeScript SDK v2
 * (`createMcpHandler`): protocol 2026-07-28 and, through the SDK's stateless fallback, 2025-11-25 down to 2025-03-26.
 * What this module adds are the defaults every app of the Speicherstadt wants and the SDK leaves to the caller:
 *
 * - The `Origin` check against DNS rebinding (MCP 2026-07-28, basic/transports/streamable-http.mdx, "Security &
 *   Endpoint": servers MUST validate it, 403 if invalid). The SDK's `originValidationResponse` compares host names
 *   only, so `http://app.example.de` or another port would pass for `https://app.example.de`; here the whole origin
 *   must match.
 * - Answers as JSON, never as a stream: proxies cannot buffer them away, and all apps answered that way before.
 *   Progress notifications are dropped (`responseMode: "json"`); input requests (MRTR) are results and still work.
 * - A body limit, by default the SDK's 4 MiB.
 */

export interface McpEndpointOptions {
  /** The app's MCP server for one request; the SDK calls it per request and era, with `authInfo` passed through */
  server: McpServerFactory;
  /**
   * Origins a browser may call the endpoint from, exactly as the browser sends them, e.g. `["https://app.example.de"]`.
   * A request without `Origin` does not come from a browser and is let through; authentication is the app's job.
   */
  allowedOrigins: readonly string[];
  /** Largest request body in bytes; default 4 MiB */
  maxRequestBodySize?: number;
  /** Rejected requests and errors outside a tool; default `console.error` */
  onError?: (error: Error) => void;
}

/** `authInfo` is handed to the server factory unchanged; the SDK never reads it from headers */
export type McpEndpoint = (request: Request, options?: Pick<McpHandlerRequestOptions, "authInfo">) => Promise<Response>;

/** A JSON-RPC error without id, the shape the SDK uses for errors of the transport */
const rejected = (status: number, message: string) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** Creates the handler for the MCP endpoint; the app checks token, rights and rate before calling it */
export function createMcpEndpoint(options: McpEndpointOptions): McpEndpoint {
  const handler = createMcpHandler(options.server, {
    responseMode: "json",
    maxRequestBodySize: options.maxRequestBodySize,
    onerror: options.onError ?? console.error,
  });
  return (request, requestOptions) => {
    const origin = request.headers.get("origin");
    if (origin !== null && !options.allowedOrigins.includes(origin)) return Promise.resolve(rejected(403, "Forbidden: Origin not allowed"));
    return handler.fetch(request, requestOptions);
  };
}
