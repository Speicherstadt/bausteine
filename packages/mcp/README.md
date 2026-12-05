# @speicherstadt/mcp

The MCP endpoint of an app, built on the official TypeScript SDK v2 (`@modelcontextprotocol/server`), with the
defaults every app of the Speicherstadt needs. Protocol 2026-07-28 and, for older clients, 2025-11-25 down to
2024-10-07, all without sessions. `Request` in, `Response` out, so it works the same in Hono, TanStack Start or plain Bun.

What it adds to the SDK:

- **Origin checked exactly** against DNS rebinding. The SDK compares host names only, so `http://` or another port
  would pass.
- **Answers as JSON**, never as a stream, in every protocol version (the SDK streams to clients before 2026-07-28).
  Input requests to the user (MRTR, 2026-07-28) still work; progress notifications are dropped, and `elicitInput` in
  the middle of a call from an older client fails, because it needs a stream.
- **Tools never show internal errors to the model.** The SDK passes a thrown error's message on, a database error
  with table names included; `runTool` does not.

## Endpoint

```ts
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpEndpoint, finished, runTool, toolError } from "@speicherstadt/mcp";
import { z } from "zod";

const mcp = createMcpEndpoint({
  allowedOrigins: ["https://app.example.de"],
  // one fresh server per request, with the tools this caller may use
  server: ({ authInfo }) => {
    const server = new McpServer({ name: "app", version: "1.0.0" }, { instructions: "…" });
    server.registerTool(
      "document",
      { description: "Reads a document", inputSchema: z.object({ id: z.string() }), annotations: { readOnlyHint: true } },
      ({ id }) =>
        runTool(async () => {
          const document = await load(id, authInfo);
          if (!document) throw toolError("No document with this id");
          return document; // text for the model, a plain object also as structuredContent;
          // finished(inputRequired(...)) or finished({ content: [image] }) is passed on as it is
        }),
    );
    return server;
  },
});

// in the route, after checking token, rights and rate:
return mcp(request, { authInfo: { token, clientId: access.id, scopes: access.scopes } });
```

`allowedOrigins` holds the origins a browser may call from; requests without `Origin` (every MCP client outside a
browser) pass. Authentication stays in the app: the SDK never reads `authInfo` from headers. Further options:
`maxRequestBodySize` (default 4 MiB) and `onError`.

An error thrown in a tool does not reach the endpoint's `onError`: `runTool(work, onError)` reports it to its own
second argument, by default `console.error`. `toolResult(value)` is the conversion `runTool` uses, for tools without it.

A finished result (an image, `inputRequired(...)` for an input request) goes through `runTool` only when marked with
`finished(...)`. Unmarked, an object is data: a mail or document from outside that happens to look like a result
cannot turn into a request to the user.
