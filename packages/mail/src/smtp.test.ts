import type { AddressInfo } from "node:net";
import nodemailer from "nodemailer";
import { SMTPServer } from "smtp-server";
import { afterEach, describe, expect, it } from "vitest";
import { smtpOptionen, smtpZugangAusUrl } from "./smtp.ts";

describe("SMTP-Zugang aus einer URL", () => {
  it("STARTTLS ist der Standard, TLS mit smtps://", () => {
    expect(smtpZugangAusUrl("smtp://post%40firma.de@mail.firma.de", "geheim")).toEqual({
      host: "mail.firma.de",
      port: 587,
      sicherheit: "starttls",
      benutzer: "post@firma.de",
      passwort: "geheim",
    });
    expect(smtpZugangAusUrl("smtps://u:p%2Fw@mail.firma.de:2465")).toMatchObject({ port: 2465, sicherheit: "tls", passwort: "p/w" });
    expect(smtpZugangAusUrl("smtp://[2001:db8::1]")).toMatchObject({ host: "2001:db8::1" });
  });

  it("ohne Verschlüsselung nur ausdrücklich", () => {
    expect(smtpZugangAusUrl("smtp://relay:25?tls=nein")).toEqual({ host: "relay", port: 25, sicherheit: "keine" });
    expect(() => smtpZugangAusUrl("smtps://relay?tls=nein")).toThrow(/passt nicht/);
    expect(() => smtpZugangAusUrl("http://relay")).toThrow(/Keine SMTP-Adresse/);
  });

  it("setzt die Schalter für nodemailer passend", () => {
    expect(smtpOptionen({ host: "h", port: 465, sicherheit: "tls" })).toMatchObject({ secure: true, requireTLS: false, ignoreTLS: false });
    expect(smtpOptionen({ host: "h", port: 587, sicherheit: "starttls" })).toMatchObject({ secure: false, requireTLS: true, ignoreTLS: false });
    expect(smtpOptionen({ host: "h", port: 25, sicherheit: "keine" })).toMatchObject({ secure: false, requireTLS: false, ignoreTLS: true });
    expect(smtpOptionen({ host: "h", port: 587, sicherheit: "starttls", benutzer: "u", accessToken: "t" }).auth).toEqual({
      type: "OAuth2",
      user: "u",
      accessToken: "t",
    });
  });
});

describe("Versand gegen einen echten SMTP-Server", () => {
  let server: SMTPServer | undefined;
  afterEach(() => new Promise<void>((fertig) => (server ? server.close(fertig) : fertig())));

  /** Ein Server, der kein STARTTLS anbietet, so wie ihn ein Angreifer auf dem Netzweg zeigt */
  async function ohneStarttls() {
    const anmeldungen: string[] = [];
    const mails: string[] = [];
    server = new SMTPServer({
      disabledCommands: ["STARTTLS"],
      allowInsecureAuth: true,
      authOptional: true,
      logger: false,
      onAuth: (auth, _s, fertig) => {
        anmeldungen.push(auth.password ?? "");
        fertig(null, { user: auth.username });
      },
      onData: (strom, _s, fertig) => {
        let text = "";
        strom.on("data", (t: Buffer) => (text += t));
        strom.on("end", () => {
          mails.push(text);
          fertig();
        });
      },
    });
    await new Promise<void>((fertig) => server!.listen(0, "127.0.0.1", fertig));
    return { port: (server.server.address() as AddressInfo).port, anmeldungen, mails };
  }

  const mail = { from: "a@firma.de", to: "b@firma.de", subject: "Test", text: "Hallo" };

  it("Angriff: gestrichenes STARTTLS, das Passwort geht nicht im Klartext raus", async () => {
    const { port, anmeldungen } = await ohneStarttls();
    const zugang = { host: "127.0.0.1", port, sicherheit: "starttls" as const, benutzer: "u", passwort: "geheim" };
    await expect(nodemailer.createTransport(smtpOptionen(zugang)).sendMail(mail)).rejects.toThrow(/STARTTLS/);
    expect(anmeldungen).toEqual([]);
    // Gegenprobe: nodemailer ohne die Schalter meldet sich im Klartext an
    await nodemailer.createTransport({ host: "127.0.0.1", port, auth: { user: "u", pass: "geheim" } }).sendMail(mail);
    expect(anmeldungen).toEqual(["geheim"]);
  });

  it("ohne Verschlüsselung, wenn der Zugang es ausdrücklich sagt", async () => {
    const { port, mails } = await ohneStarttls();
    await nodemailer.createTransport(smtpOptionen(smtpZugangAusUrl(`smtp://127.0.0.1:${port}?tls=nein`))).sendMail(mail);
    expect(mails[0]).toContain("Hallo");
  });
});
