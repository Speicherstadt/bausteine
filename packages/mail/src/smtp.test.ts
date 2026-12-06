import type { AddressInfo } from "node:net";
import nodemailer from "nodemailer";
import { SMTPServer } from "smtp-server";
import { afterEach, describe, expect, it } from "vitest";
import { smtpAccessFromUrl, smtpOptions } from "./smtp.ts";

describe("SMTP access from URL", () => {
  it("defaults to STARTTLS and uses implicit TLS for smtps://", () => {
    expect(smtpAccessFromUrl("smtp://post%40firma.de@mail.firma.de", "secret")).toEqual({
      host: "mail.firma.de",
      port: 587,
      security: "starttls",
      user: "post@firma.de",
      password: "secret",
    });
    expect(smtpAccessFromUrl("smtps://u:p%2Fw@mail.firma.de:2465")).toMatchObject({ port: 2465, security: "tls", password: "p/w" });
    expect(smtpAccessFromUrl("smtp://[2001:db8::1]")).toMatchObject({ host: "2001:db8::1" });
  });

  it("disables encryption only when explicitly requested", () => {
    expect(smtpAccessFromUrl("smtp://relay:25?tls=no")).toEqual({ host: "relay", port: 25, security: "none" });
    expect(() => smtpAccessFromUrl("smtps://relay?tls=no")).toThrow(/incompatible/);
    expect(() => smtpAccessFromUrl("http://relay")).toThrow(/Not an SMTP URL/);
  });

  it("sets the matching nodemailer flags", () => {
    expect(smtpOptions({ host: "h", port: 465, security: "tls" })).toMatchObject({ secure: true, requireTLS: false, ignoreTLS: false });
    expect(smtpOptions({ host: "h", port: 587, security: "starttls" })).toMatchObject({ secure: false, requireTLS: true, ignoreTLS: false });
    expect(smtpOptions({ host: "h", port: 25, security: "none" })).toMatchObject({ secure: false, requireTLS: false, ignoreTLS: true });
    expect(smtpOptions({ host: "h", port: 587, security: "starttls", user: "u", accessToken: "t" }).auth).toEqual({
      type: "OAuth2",
      user: "u",
      accessToken: "t",
    });
  });
});

describe("Sending against a real SMTP server", () => {
  let server: SMTPServer | undefined;
  afterEach(() => new Promise<void>((done) => (server ? server.close(done) : done())));

  /** Server that does not advertise STARTTLS, simulating an active network downgrade */
  async function withoutStarttls() {
    const logins: string[] = [];
    const mails: string[] = [];
    server = new SMTPServer({
      disabledCommands: ["STARTTLS"],
      allowInsecureAuth: true,
      authOptional: true,
      logger: false,
      onAuth: (auth, _s, done) => {
        logins.push(auth.password ?? "");
        done(null, { user: auth.username });
      },
      onData: (stream, _s, done) => {
        let text = "";
        stream.on("data", (chunk: Buffer) => (text += chunk));
        stream.on("end", () => {
          mails.push(text);
          done();
        });
      },
    });
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    return { port: (server.server.address() as AddressInfo).port, logins, mails };
  }

  const mail = { from: "a@firma.de", to: "b@firma.de", subject: "Test", text: "Hello" };

  it("Angriff: stripped STARTTLS does not send the password in plaintext", async () => {
    const { port, logins } = await withoutStarttls();
    const access = { host: "127.0.0.1", port, security: "starttls" as const, user: "u", password: "secret" };
    await expect(nodemailer.createTransport(smtpOptions(access)).sendMail(mail)).rejects.toThrow(/STARTTLS/);
    expect(logins).toEqual([]);
    // Control check: nodemailer without the flags authenticates in plaintext
    await nodemailer.createTransport({ host: "127.0.0.1", port, auth: { user: "u", pass: "secret" } }).sendMail(mail);
    expect(logins).toEqual(["secret"]);
  });

  it("sends unencrypted when access explicitly requests it", async () => {
    const { port, mails } = await withoutStarttls();
    await nodemailer.createTransport(smtpOptions(smtpAccessFromUrl(`smtp://127.0.0.1:${port}?tls=no`))).sendMail(mail);
    expect(mails[0]).toContain("Hello");
  });
});
