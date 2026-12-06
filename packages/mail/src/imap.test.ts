import { createServer, type AddressInfo, type Server } from "node:net";
import { ImapFlow } from "imapflow";
import { afterEach, describe, expect, it } from "vitest";
import { imapOptions, supportsTargeted } from "./imap.ts";

describe("IMAP options", () => {
  it("requires STARTTLS on 143 and omits it on 993", () => {
    expect(imapOptions({ host: "h", port: 143, security: "starttls" })).toMatchObject({ secure: false, doSTARTTLS: true });
    expect(imapOptions({ host: "h", port: 993, security: "tls" })).not.toHaveProperty("doSTARTTLS");
    expect(imapOptions({ host: "h", port: 143, security: "none" })).toMatchObject({ secure: false, doSTARTTLS: false });
    expect(imapOptions({ host: "h", port: 993, security: "tls", user: "u", accessToken: "t" }).auth).toEqual({ user: "u", accessToken: "t" });
  });

  it("deletes and moves only when the server can target a single message", () => {
    expect(supportsTargeted(new Set(["UIDPLUS"]), "delete")).toBe(true);
    expect(supportsTargeted(new Set(["MOVE"]), "delete")).toBe(false);
    expect(supportsTargeted(new Map([["MOVE", true]]), "move")).toBe(true);
    expect(supportsTargeted(new Set(), "move")).toBe(false);
  });
});

describe("Sign-in against an IMAP server without STARTTLS", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

  /** Does not advertise STARTTLS, as after a network downgrade; records every client line */
  async function withoutStarttls() {
    const lines: string[] = [];
    server = createServer((socket) => {
      socket.write("* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] ready\r\n");
      socket.on("data", (data) => {
        for (const line of data.toString().split("\r\n").filter(Boolean)) {
          lines.push(line);
          const [tag, command] = line.split(" ");
          if (command?.toUpperCase() === "CAPABILITY") socket.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK done\r\n`);
          else socket.write(`${tag} NO nope\r\n`);
        }
      });
      socket.on("error", () => {});
    });
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    return { port: (server.address() as AddressInfo).port, lines };
  }

  const authCommands = (lines: string[]) => lines.filter((line) => /\b(LOGIN|AUTHENTICATE)\b/i.test(line));

  it("Angriff: stripped STARTTLS does not send the password in plaintext", async () => {
    const { port, lines } = await withoutStarttls();
    const access = { host: "127.0.0.1", port, security: "starttls" as const, user: "u", password: "secret" };
    await expect(new ImapFlow(imapOptions(access, { connectMs: 2000 })).connect()).rejects.toThrow();
    expect(authCommands(lines)).toEqual([]);
    // Control check: imapflow without doSTARTTLS authenticates in plaintext
    const plain = new ImapFlow({ host: "127.0.0.1", port, secure: false, auth: { user: "u", pass: "secret" }, logger: false });
    await plain.connect().catch(() => {});
    expect(authCommands(lines).length).toBeGreaterThan(0);
  });
});
