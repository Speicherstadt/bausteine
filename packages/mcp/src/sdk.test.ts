import { Client as ClientV2, StreamableHTTPClientTransport as TransportV2 } from "@modelcontextprotocol/client";
import { Client as ClientV1 } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as TransportV1 } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { endpoint, URL_ } from "./testing/example.ts";

/*
 * The endpoint against the clients of the official TypeScript SDK: v2 (`@modelcontextprotocol/client`) pinned to
 * 2026-07-28, v1 (`@modelcontextprotocol/sdk`) with the `initialize` handshake of the earlier versions, which the
 * server's SDK serves statelessly. If an SDK update changes the protocol, these tests fail. Both clients are dev
 * dependencies only.
 */

const fetchVia = async (input: string | URL | Request, init?: RequestInit) => endpoint(new Request(input, init));

const open: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const c of open.splice(0)) await c.close();
});

describe("SDK v2 client with 2026-07-28", () => {
  async function connect() {
    const client = new ClientV2({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    open.push(client);
    await client.connect(new TransportV2(URL_, { fetch: fetchVia }));
    return client;
  }

  it("discovers the server and lists its tools", async () => {
    const c = await connect();
    expect(c.getInstructions()).toBe("Read only.");
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name)).toEqual(["sum", "grüße", "document", "ask", "image", "mail", "nothing"]);
    expect(tools[0]).toMatchObject({ title: "Sum", annotations: { readOnlyHint: true }, inputSchema: { type: "object", required: ["a"] } });
  });

  it("calls tools, also with a name outside ASCII", async () => {
    const c = await connect();
    expect(await c.callTool({ name: "sum", arguments: { a: 1.5, b: 2 } })).toMatchObject({
      content: [{ type: "text", text: '{"sum":3.5}' }],
      structuredContent: { sum: 3.5 },
    });
    expect(await c.callTool({ name: "grüße", arguments: {} })).toMatchObject({ content: [{ type: "text", text: "Moin" }] });
  });

  it("gives invalid input as a result with isError and an unknown tool as an error", async () => {
    const c = await connect();
    expect((await c.callTool({ name: "sum", arguments: { a: "one" } })).isError).toBe(true);
    await expect(c.callTool({ name: "missing", arguments: {} })).rejects.toThrow(/missing/);
  });
});

describe("SDK v1 client with initialize", () => {
  async function connect() {
    const client = new ClientV1({ name: "test", version: "1.0.0" });
    open.push(client);
    await client.connect(new TransportV1(URL_, { fetch: fetchVia }));
    return client;
  }

  it("connects and knows name, instructions and tools", async () => {
    const c = await connect();
    expect(c.getServerVersion()).toMatchObject({ name: "beispiel", version: "1.0.0" });
    expect(c.getInstructions()).toBe("Read only.");
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name)).toEqual(["sum", "grüße", "document", "ask", "image", "mail", "nothing"]);
  });

  it("calls tools and tells invalid input from an unknown tool", async () => {
    const c = await connect();
    expect(await c.callTool({ name: "sum", arguments: { a: 1.5, b: 2 } })).toMatchObject({ content: [{ type: "text", text: '{"sum":3.5}' }] });
    expect((await c.callTool({ name: "sum", arguments: { a: "one" } })).isError).toBe(true);
    const unknown = await c.callTool({ name: "missing", arguments: {} }).catch((error: Error) => ({ isError: true, error }));
    expect(unknown.isError).toBe(true);
  });
});
