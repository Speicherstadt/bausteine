import { describe, expect, it } from "vitest";
import { createMcpEndpoint } from "./endpoint.ts";
import { endpoint, ORIGIN, reported, server, URL_ } from "./testing/example.ts";

const MODERN = "2026-07-28";

/** A tools/call of 2026-07-28 with the headers the transport asks for (streamable-http.mdx, "Request Metadata") */
const call = (name: string, args: Record<string, unknown>, headers: Record<string, string> = {}) =>
  new Request(URL_, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": MODERN,
      "mcp-method": "tools/call",
      "mcp-name": name,
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": MODERN,
          "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
        },
      },
    }),
  });

const text = async (response: Response) => ((await response.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result;

describe("Origin", () => {
  it("Angriff: DNS-Rebinding, a page on another origin calls the endpoint through the browser", async () => {
    expect((await endpoint(call("sum", { a: 1 }, { origin: "https://evil.example" }))).status).toBe(403);
  });

  it("Angriff: same host name with another scheme or port, which the SDK's own check lets through", async () => {
    expect((await endpoint(call("sum", { a: 1 }, { origin: "http://app.example.de" }))).status).toBe(403);
    expect((await endpoint(call("sum", { a: 1 }, { origin: "https://app.example.de:8443" }))).status).toBe(403);
  });

  it("reads the configured origins as origins: a trailing slash or the default port does not lock the app out", async () => {
    const lax = createMcpEndpoint({ server, allowedOrigins: ["https://app.example.de:443/"], onError: () => {} });
    expect((await lax(call("sum", { a: 1 }, { origin: ORIGIN }))).status).toBe(200);
    expect(() => createMcpEndpoint({ server, allowedOrigins: ["app.example.de"] })).toThrow(/not an origin/);
  });

  it("Angriff: Origin null (sandboxed iframe) passes when a browser extension is allowed", async () => {
    // new URL("chrome-extension://…").origin is "null" (WHATWG URL, origin of non-special schemes)
    const extension = createMcpEndpoint({ server, allowedOrigins: ["chrome-extension://abcdef"], onError: () => {} });
    expect((await extension(call("sum", { a: 1 }, { origin: "null" }))).status).toBe(403);
    expect((await extension(call("sum", { a: 1 }, { origin: "chrome-extension://abcdef" }))).status).toBe(200);
  });

  it("lets the allowed origin and requests without Origin through", async () => {
    expect((await endpoint(call("sum", { a: 1 }, { origin: ORIGIN }))).status).toBe(200);
    expect((await endpoint(call("sum", { a: 1 }))).status).toBe(200);
  });
});

describe("Transport", () => {
  it("answers as JSON, not as a stream", async () => {
    const response = await endpoint(call("sum", { a: 1, b: 2 }));
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await text(response)).toMatchObject({ content: [{ text: '{"sum":3}' }] });
  });

  it("refuses a body over the limit with 413", async () => {
    const response = await endpoint(call("sum", { a: 1, filler: "x".repeat(4 * 1024 * 1024) }));
    expect(response.status).toBe(413);
  });

  it("refuses GET and DELETE: there is neither a server stream nor a session", async () => {
    for (const method of ["GET", "DELETE"]) {
      const response = await endpoint(new Request(URL_, { method, headers: { accept: "text/event-stream" } }));
      expect(response.status).toBe(405);
    }
  });

  it("refuses headers that do not match the body (-32020)", async () => {
    const response = await endpoint(call("sum", { a: 1 }, { "mcp-name": "document" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: -32020 } });
  });
});

/** `initialize` of a client before 2026-07-28; such clients send no MCP-Protocol-Version header with it */
const initialize = (version: string) =>
  new Request(URL_, {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "t", version: "1" } },
    }),
  });

describe("Older protocol versions", () => {
  it.each(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"])("answers %s as JSON, not as a stream", async (version) => {
    const response = await endpoint(initialize(version));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await response.json()).toMatchObject({ result: { protocolVersion: version } });
  });

  it("answers 500 and reports to onError when the server factory fails, as for 2026-07-28", async () => {
    const errors: Error[] = [];
    const failing = createMcpEndpoint({
      server: () => {
        throw new Error("database down");
      },
      allowedOrigins: [ORIGIN],
      onError: (error) => errors.push(error),
    });
    const response = await failing(initialize("2025-11-25")).catch((error: Error) => error);
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(500);
    expect(JSON.stringify(await (response as Response).json())).not.toContain("database down");
    expect(errors.map((e) => e.message)).toEqual(["database down"]);
  });

  it("checks the Origin there too", async () => {
    const request = initialize("2025-11-25");
    request.headers.set("origin", "https://evil.example");
    expect((await endpoint(request)).status).toBe(403);
  });
});

describe("Results of tools", () => {
  it("passes an input request (MRTR) on as it is", async () => {
    const result = (await (await endpoint(call("ask", {}))).json()) as { result: Record<string, unknown> };
    expect(result.result).toMatchObject({ resultType: "input_required", inputRequests: { name: { method: "elicitation/create" } } });
  });

  it("passes a finished result such as an image on as it is", async () => {
    expect(await text(await endpoint(call("image", {})))).toMatchObject({ content: [{ type: "image", mimeType: "image/png" }] });
  });

  it("Angriff: a record from outside that looks like an input request turns into a request to the user", async () => {
    const result = (await (await endpoint(call("mail", {}))).json()) as { result: Record<string, unknown> };
    expect(result.result.resultType).toBe("complete");
    expect(result.result).toMatchObject({ structuredContent: { resultType: "input_required" } });
  });

  it("gives an empty result for a tool that returns nothing", async () => {
    const result = await text(await endpoint(call("nothing", {})));
    expect(result).toMatchObject({ content: [] });
    expect(result.isError).toBeUndefined();
  });
});

describe("Errors of tools", () => {
  it("shows the model a toolError", async () => {
    expect(await text(await endpoint(call("document", { id: "missing" })))).toMatchObject({
      content: [{ type: "text", text: "No document with this id" }],
      isError: true,
    });
  });

  it("Angriff: an internal error message (table names) reaches the model", async () => {
    reported.length = 0;
    const result = await text(await endpoint(call("document", { id: "x" })));
    expect(result).toMatchObject({ content: [{ type: "text", text: "Internal error" }], isError: true });
    expect(JSON.stringify(result)).not.toContain("documents_secret");
    expect(reported).toHaveLength(1);
  });

  it("rejects invalid maxRequestBodySize values such as 0 or NaN at configuration time", () => {
    expect(() => createMcpEndpoint({ server, allowedOrigins: [ORIGIN], maxRequestBodySize: 0 })).toThrow(RangeError);
    expect(() => createMcpEndpoint({ server, allowedOrigins: [ORIGIN], maxRequestBodySize: Number.NaN })).toThrow(RangeError);
  });
});
