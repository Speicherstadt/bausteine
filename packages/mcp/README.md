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

## Optional OAuth for connectors

Apps with their own authentication can keep using the endpoint above. For an app that issues its own codes and
tokens, import the server-side helpers separately.

```ts
import { createMcpOAuth, type OAuthStore } from "@speicherstadt/mcp/oauth";

const transaction: OAuthStore = (work) => db.serializable((tx) => work(oauthTables(tx)));
const oauth = createMcpOAuth({
  issuer: "https://app.example",
  resource: "https://app.example/mcp",
  authorizationEndpoint: "https://app.example/consent",
  registrationEndpoint: "https://app.example/register",
  tokenEndpoint: "https://app.example/token",
  redirectUris: ["https://client.example/callback"],
  scopes: ["read"],
  transaction,
});
```

The app serves `resourceMetadata` and `serverMetadata` at the [MCP discovery URLs](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).
It handles HTTP, request size and rate limits, and keeps secrets out of logs. Set
[`Cache-Control: no-store`](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-13#section-3.2.3)
on all sensitive responses, including registration responses with a client secret.
`await` each operation to get its result or `{ error }`. Show a failed authorization check locally.
Never redirect to unchecked input.

1. Pass the parsed registration JSON to `oauth.register(body)`. Dynamic registration supports existing clients.
   [RFC 7591 §2](https://www.rfc-editor.org/rfc/rfc7591.html#section-2) defaults to Basic authentication and the
   code grant. Public clients specify `token_endpoint_auth_method: "none"`. To receive refresh tokens, include
   both `authorization_code` and `refresh_token` in `grant_types`. HTTPS callbacks must match exactly. HTTP loopback
   accepts a port change only on `127.0.0.1` and `[::1]`.
2. Call `oauth.inspect(query)` with the original `URLSearchParams`. Show the untrusted client name as plain text,
   the callback and requested scopes. Authenticate the person and bind consent to that exact request on the server.
   Call `oauth.authorize(query, { subject, scopes })` with the approved subset or pass `null` for denial.
   Use the returned `redirect`. Codes last 60 seconds and require PKCE S256.
3. For exchange and rotation call `oauth.token(form, request.headers.get("authorization"))` with the URL-encoded
   form as `URLSearchParams`. Both query and form require the configured `resource`. Before each MCP call the app
   looks up the current access token by SHA-256 hex, checks expiry (one hour), resource, revocation and current
   permissions, then supplies `authInfo`.

### Storage contract

Implement [`OAuthTransaction`](src/oauth/store.ts) for one issuer and resource. See the
[serial test store](https://github.com/Speicherstadt/bausteine/blob/main/packages/mcp/src/testing/oauth-store.ts)
and [complete flow](https://github.com/Speicherstadt/bausteine/blob/main/packages/mcp/src/oauth.test.ts).
Serialize conflicting operations across workers, including the count, eviction and insertion of clients.
At `maxUnusedClients` (default 50) the oldest client without a connection makes room.

Keep the code digest and **every** refresh digest linked to the grant until it ends (30 days of inactivity with
rotation). Reusing a refresh token or repeating an otherwise valid code exchange revokes only that grant.
An invalid PKCE proof on a spent code cannot revoke the connection ([OAuth 2.1 draft 13 §7.5.3](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-13#section-7.5.3)). **Commit even on an OAuth error** so revocation
and its audit entry survive. Roll back on a thrown storage error. There is no grace period, even for simultaneous
requests. A retry after a lost response looks just like a copied token, so the person must authorize again
([RFC 6749 §4.1.2](https://www.rfc-editor.org/rfc/rfc6749.html#section-4.1.2), [RFC 9700 §4.14.2](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2)).
