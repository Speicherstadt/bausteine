import { createServer, type AddressInfo, type Server } from "node:net";
import { ImapFlow } from "imapflow";
import { afterEach, describe, expect, it } from "vitest";
import { gezieltMoeglich, imapOptionen } from "./imap.ts";

describe("IMAP-Optionen", () => {
  it("verlangt STARTTLS auf 143 und setzt es auf 993 nicht", () => {
    expect(imapOptionen({ host: "h", port: 143, sicherheit: "starttls" })).toMatchObject({ secure: false, doSTARTTLS: true });
    expect(imapOptionen({ host: "h", port: 993, sicherheit: "tls" })).not.toHaveProperty("doSTARTTLS");
    expect(imapOptionen({ host: "h", port: 143, sicherheit: "keine" })).toMatchObject({ secure: false, doSTARTTLS: false });
    expect(imapOptionen({ host: "h", port: 993, sicherheit: "tls", benutzer: "u", accessToken: "t" }).auth).toEqual({ user: "u", accessToken: "t" });
  });

  it("löscht und verschiebt nur, wenn der Server es für eine einzelne Mail kann", () => {
    expect(gezieltMoeglich(new Set(["UIDPLUS"]), "loeschen")).toBe(true);
    expect(gezieltMoeglich(new Set(["MOVE"]), "loeschen")).toBe(false);
    expect(gezieltMoeglich(new Map([["MOVE", true]]), "verschieben")).toBe(true);
    expect(gezieltMoeglich(new Set(), "verschieben")).toBe(false);
  });
});

describe("Anmeldung gegen einen IMAP-Server ohne STARTTLS", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((fertig) => (server ? server.close(() => fertig()) : fertig())));

  /** Bietet kein STARTTLS an, wie nach einem Eingriff auf dem Netzweg; merkt sich jede Zeile des Clients */
  async function ohneStarttls() {
    const zeilen: string[] = [];
    server = createServer((socket) => {
      socket.write("* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] bereit\r\n");
      socket.on("data", (daten) => {
        for (const zeile of daten.toString().split("\r\n").filter(Boolean)) {
          zeilen.push(zeile);
          const [tag, befehl] = zeile.split(" ");
          if (befehl?.toUpperCase() === "CAPABILITY") socket.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK fertig\r\n`);
          else socket.write(`${tag} NO nein\r\n`);
        }
      });
      socket.on("error", () => {});
    });
    await new Promise<void>((fertig) => server!.listen(0, "127.0.0.1", fertig));
    return { port: (server.address() as AddressInfo).port, zeilen };
  }

  const anmeldung = (zeilen: string[]) => zeilen.filter((z) => /\b(LOGIN|AUTHENTICATE)\b/i.test(z));

  it("Angriff: gestrichenes STARTTLS, das Passwort geht nicht im Klartext raus", async () => {
    const { port, zeilen } = await ohneStarttls();
    const zugang = { host: "127.0.0.1", port, sicherheit: "starttls" as const, benutzer: "u", passwort: "geheim" };
    await expect(new ImapFlow(imapOptionen(zugang, { verbindenMs: 2000 })).connect()).rejects.toThrow();
    expect(anmeldung(zeilen)).toEqual([]);
    // Gegenprobe: imapflow ohne doSTARTTLS meldet sich im Klartext an
    const offen = new ImapFlow({ host: "127.0.0.1", port, secure: false, auth: { user: "u", pass: "geheim" }, logger: false });
    await offen.connect().catch(() => {});
    expect(anmeldung(zeilen).length).toBeGreaterThan(0);
  });
});
