import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { sha256Of } from "../dateispeicher.ts";
import { testVerschluesselung } from "../testing/verschluesselung.ts";
import { PRUEFTEXT } from "./bucket.ts";
import type { Verschluesselung } from "./index.ts";
import { type Objekteintrag, objektspeicher } from "./index.ts";

// Antworten, die Garage nicht gibt (bedingtes Schreiben, Versionierung) oder die sich schlecht herbeiführen lassen,
// vorgegeben über ein eigenes fetch

interface Gesehen {
  methode: string;
  adresse: URL;
  kopf: Headers;
  /** Der Rumpf, wie er beim Senden war */
  inhalt?: Uint8Array | undefined;
}

function dienst(antworten: (anfrage: Gesehen) => Response, verschluesselung?: ReturnType<typeof testVerschluesselung>) {
  const gesehen: Gesehen[] = [];
  const fetch = (async (adresse: string, init?: RequestInit) => {
    const rumpf = init?.body ? new Uint8Array(init.body as Uint8Array) : undefined;
    const anfrage = { methode: init?.method ?? "GET", adresse: new URL(adresse), kopf: new Headers(init?.headers), inhalt: rumpf };
    gesehen.push(anfrage);
    return antworten(anfrage);
  }) as typeof globalThis.fetch;
  const speicher = objektspeicher({
    endpunkt: "https://s3.example.org",
    region: "eu-central-1",
    bucket: "belege",
    zugang: { schluesselId: "AKID", geheimnis: "geheim" },
    verschluesselung,
    fetch,
  });
  return { speicher, gesehen };
}

const xml = (text: string, status = 200) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>${text}`, { status, headers: { "content-type": "application/xml" } });
const inhalt = new TextEncoder().encode("Rechnung 2026-001");
const hash = sha256Of(inhalt);

describe("objektspeicher, Antworten des Dienstes", () => {
  it("schreibt nur, wenn es den Namen noch nicht gibt: erst HEAD, dann PUT mit If-None-Match: *", async () => {
    const { speicher, gesehen } = dienst(({ methode }) => (methode === "HEAD" ? new Response(null, { status: 404 }) : new Response(null)));
    expect(await speicher.speichern(inhalt)).toBe(hash);
    expect(gesehen.map((anfrage) => anfrage.methode)).toEqual(["HEAD", "PUT"]);
    const put = gesehen[1] as Gesehen;
    expect(put.adresse.href).toBe(`https://s3.example.org/belege/${hash.slice(0, 2)}/${hash}`);
    expect(put.kopf.get("if-none-match")).toBe("*");
    expect(put.kopf.get("x-amz-content-sha256")).toBe(hash);
    expect(put.kopf.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/eu-central-1\/s3\/aws4_request, SignedHeaders=content-md5;content-type;host;if-none-match;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
  });

  it("schickt beim Schreiben Content-MD5 mit, wie es AWS für Buckets mit Object Lock verlangt", async () => {
    const md5 = createHash("md5").update(inhalt).digest("base64");
    const antworten = { HEAD: () => new Response(null, { status: 404 }), GET: () => new Response(PRUEFTEXT), PUT: () => new Response(null) };
    const { speicher, gesehen } = dienst(({ methode }) => antworten[methode as keyof typeof antworten]());
    await speicher.speichern(inhalt);
    await speicher.zugangPruefen();
    const puts = gesehen.filter((anfrage) => anfrage.methode === "PUT");
    expect(puts[0]?.kopf.get("content-md5")).toBe(md5);
    expect(puts[1]?.kopf.get("content-md5")).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });

  it("lehnt beim Zugang einen Dienst ab, der etwas anderes als das Prüfobjekt liefert (etwa ein Proxy, der auf alles 200 sagt)", async () => {
    const { speicher } = dienst(() => new Response("<html>Willkommen</html>"));
    await expect(speicher.zugangPruefen()).rejects.toThrow("Zugang zum Bucket belege prüfen: der Dienst liefert unter gobd-kern-zugang etwas anderes");
  });

  it.each([
    ["inhalt", (speicher: ReturnType<typeof dienst>["speicher"]) => speicher.inhalt()],
    [
      "auflisten",
      async (speicher: ReturnType<typeof dienst>["speicher"]) => {
        for await (const _ of speicher.auflisten());
      },
    ],
  ])("Angriff: %s fragt nicht endlos weiter, wenn der Dienst immer dasselbe Fortsetzungstoken nennt", async (_methode, aufruf) => {
    let seiten = 0;
    const { speicher } = dienst(() => {
      seiten++;
      if (seiten > 100) throw new Error("Test bricht nach 100 Seiten ab");
      return xml(
        `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>immer-dasselbe</NextContinuationToken><Contents><Key>${hash.slice(0, 2)}/${hash}</Key><Size>17</Size></Contents></ListBucketResult>`,
      );
    });
    const ende = await aufruf(speicher).then(
      () => "fertig",
      (error: Error) => error.message,
    );
    expect(ende).not.toContain("Test bricht");
    expect(seiten).toBeLessThan(10);
  });

  it.each([
    ["auflisten, Liste", "<Contents ", 200, (speicher: ReturnType<typeof dienst>["speicher"]) => speicher.auflisten()[Symbol.asyncIterator]().next()],
    ["inhalt, Liste", "<CommonPrefixes ", 200, (speicher: ReturnType<typeof dienst>["speicher"]) => speicher.inhalt()],
    ["laden, Fehlerantwort", "<Code ", 500, (speicher: ReturnType<typeof dienst>["speicher"]) => speicher.laden(hash)],
  ])(
    "Angriff: %s aus 300 KB offener Tags ist in unter einer Sekunde gelesen, statt den Prozess zu blockieren",
    async (_fall, tag, status, aufruf) => {
      // 300 KB: so groß wie eine echte Seite mit 1000 Schlüsseln
      const { speicher } = dienst(() => xml(`<ListBucketResult>${tag.repeat(300_000 / tag.length)}`, status));
      const beginn = performance.now();
      await (aufruf(speicher) as Promise<unknown>).catch(() => undefined);
      expect(performance.now() - beginn).toBeLessThan(1000);
    },
    120_000,
  );

  it("schreibt bedingt, wenn HEAD nicht 404 sagt (AWS ohne s3:ListBucket: 403), und nennt den Grund aus dem PUT", async () => {
    const erlaubt = dienst(({ methode }) => (methode === "HEAD" ? new Response(null, { status: 403 }) : new Response(null)));
    expect(await erlaubt.speicher.speichern(inhalt)).toBe(hash);
    expect(erlaubt.gesehen.map((anfrage) => anfrage.methode)).toEqual(["HEAD", "PUT"]);
    const verboten = dienst(({ methode }) =>
      methode === "HEAD" ? new Response(null, { status: 403 }) : xml("<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>", 403),
    );
    await expect(verboten.speicher.speichern(inhalt)).rejects.toMatchObject({
      code: "AccessDenied",
      message: `Datei ${hash} speichern: dem Zugang fehlt das Recht dazu (AccessDenied: Access Denied)`,
    });
  });

  it("liest beim Nachsehen den Grund eines Fehlers aus einem GET, weil HEAD keinen Inhalt hat", async () => {
    const name = `${hash.slice(0, 2)}/${hash}`;
    const fehlt = dienst(({ methode }) => (methode === "HEAD" ? new Response(null, { status: 404 }) : xml("<Error><Code>NoSuchKey</Code></Error>", 404)));
    expect(await fehlt.speicher.nachsehen(name)).toBeUndefined();
    expect(fehlt.gesehen.map((anfrage) => anfrage.methode)).toEqual(["HEAD", "GET"]);
    const ohneBucket = dienst(({ methode }) =>
      methode === "HEAD" ? new Response(null, { status: 404 }) : xml("<Error><Code>NoSuchBucket</Code></Error>", 404),
    );
    await expect(ohneBucket.speicher.nachsehen(name)).rejects.toMatchObject({ code: "NoSuchBucket" });
  });

  it("prüft den Zugang mit bedingtem Schreiben und nimmt 412 (Prüfobjekt liegt schon) als Erfolg", async () => {
    const { speicher, gesehen } = dienst(({ methode }) =>
      methode === "PUT" ? xml("<Error><Code>PreconditionFailed</Code></Error>", 412) : new Response(PRUEFTEXT),
    );
    await expect(speicher.zugangPruefen()).resolves.toBeUndefined();
    expect(gesehen.map((anfrage) => anfrage.methode)).toEqual(["PUT", "GET"]);
    expect(gesehen[0]?.kopf.get("if-none-match")).toBe("*");
  });

  it("schreibt nicht, wenn das Objekt schon unbeschädigt da ist", async () => {
    const { speicher, gesehen } = dienst(() => new Response(inhalt));
    expect(await speicher.speichern(inhalt)).toBe(hash);
    expect(gesehen.map((anfrage) => anfrage.methode)).toEqual(["HEAD", "GET"]);
  });

  it("ersetzt ein vorhandenes beschädigtes Objekt, ohne If-None-Match", async () => {
    const { speicher, gesehen } = dienst(({ methode }) => (methode === "GET" ? new Response("Fälschung") : new Response(null)));
    expect(await speicher.speichern(inhalt)).toBe(hash);
    expect(gesehen.map((anfrage) => anfrage.methode)).toEqual(["HEAD", "GET", "PUT"]);
    expect(gesehen[2]?.kopf.get("if-none-match")).toBeNull();
  });

  it("nimmt 412 (zwischen HEAD und PUT geschrieben) als gespeichert und versucht es nach 409 erneut", async () => {
    let puts = 0;
    const { speicher } = dienst(({ methode }) => {
      if (methode === "HEAD") return new Response(null, { status: 404 });
      puts++;
      return puts === 1 ? xml("<Error><Code>ConditionalRequestConflict</Code></Error>", 409) : xml("<Error><Code>PreconditionFailed</Code></Error>", 412);
    });
    expect(await speicher.speichern(inhalt)).toBe(hash);
    expect(puts).toBe(2);
  });

  it("gibt nach drei Konflikten (409) auf und nennt den Code", async () => {
    const { speicher } = dienst(({ methode }) =>
      methode === "HEAD" ? new Response(null, { status: 404 }) : xml("<Error><Code>ConditionalRequestConflict</Code><Message>busy</Message></Error>", 409),
    );
    await expect(speicher.speichern(inhalt)).rejects.toThrow(`Datei ${hash} speichern: der Dienst antwortet 409 (ConditionalRequestConflict: busy)`);
  });

  it.each([
    ["Enabled", "an"],
    ["Suspended", "ausgesetzt"],
  ])("liest die Versionierung %s als „%s“", async (status, erwartet) => {
    const { speicher, gesehen } = dienst(() =>
      xml(`<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>${status}</Status></VersioningConfiguration>`),
    );
    expect(await speicher.versionierung()).toBe(erwartet);
    expect(gesehen[0]?.adresse.href).toBe("https://s3.example.org/belege?versioning=");
  });

  it("nennt beim fehlenden Recht, die Versionierung zu lesen, den Grund", async () => {
    const { speicher } = dienst(() => xml("<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>", 403));
    await expect(speicher.versionierung()).rejects.toThrow(
      "Versionierung des Buckets belege abfragen: dem Zugang fehlt das Recht dazu (AccessDenied: Access Denied)",
    );
  });

  it("liest alle Seiten der Liste und entschlüsselt Entitäten im XML", async () => {
    const zweiter = sha256Of(new TextEncoder().encode("zwei"));
    const { speicher, gesehen } = dienst(({ adresse }) =>
      adresse.searchParams.get("continuation-token") === "weiter&mehr"
        ? xml(
            `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${zweiter.slice(0, 2)}/${zweiter}</Key><LastModified>2026-12-18T10:00:00.000Z</LastModified><ETag>&quot;b&quot;</ETag><Size>4</Size></Contents></ListBucketResult>`,
          )
        : xml(
            `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>weiter&amp;mehr</NextContinuationToken><Contents><Key>${hash.slice(0, 2)}/${hash}</Key><LastModified>2026-12-18T09:00:00.000Z</LastModified><ETag>&quot;a&quot;</ETag><Size>17</Size></Contents><Contents><Key>x&amp;y</Key><Size>1</Size></Contents></ListBucketResult>`,
          ),
    );
    const liste: Objekteintrag[] = [];
    for await (const eintrag of speicher.auflisten()) liste.push(eintrag);
    expect(liste).toEqual([
      { name: `${hash.slice(0, 2)}/${hash}`, sha256: hash, groesse: 17, geaendert: new Date("2026-12-18T09:00:00.000Z"), etag: '"a"' },
      { name: `${zweiter.slice(0, 2)}/${zweiter}`, sha256: zweiter, groesse: 4, geaendert: new Date("2026-12-18T10:00:00.000Z"), etag: '"b"' },
    ]);
    expect(gesehen.map((anfrage) => anfrage.adresse.search)).toEqual(["?list-type=2", "?continuation-token=weiter%26mehr&list-type=2"]);
  });

  it("liest die Kennungen der Schlüssel aus einer zweiten Liste unter enc/, nur wenn es enc/ gibt", async () => {
    const ebene = (...praefixe: string[]) =>
      xml(
        `<ListBucketResult><IsTruncated>false</IsTruncated>${praefixe.map((p) => `<CommonPrefixes><Prefix>${p}</Prefix></CommonPrefixes>`).join("")}</ListBucketResult>`,
      );
    const mit = dienst(({ adresse }) =>
      adresse.searchParams.get("prefix") === "enc/" ? ebene("enc/k2/", "enc/a b/", "enc/k1/") : ebene("ab/", "enc/", "vorlagen/"),
    );
    expect(await mit.speicher.inhalt()).toEqual({ unverschluesselt: true, verschluesselt: ["k1", "k2"] });
    expect(mit.gesehen.map(({ adresse }) => [adresse.searchParams.get("prefix"), adresse.searchParams.get("delimiter")])).toEqual([
      [null, "/"],
      ["enc/", "/"],
    ]);
    const ohne = dienst(() => ebene("ab/", "vorlagen/"));
    expect(await ohne.speicher.inhalt()).toEqual({ unverschluesselt: true, verschluesselt: [] });
    expect(ohne.gesehen).toHaveLength(1);
  });

  it("wirft bei einem fehlenden Bucket beim Laden, statt die Datei als fehlend zu melden", async () => {
    const { speicher } = dienst(() => xml("<Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist</Message></Error>", 404));
    await expect(speicher.laden(hash)).rejects.toThrow("den Bucket belege gibt es unter https://s3.example.org nicht");
    await expect(speicher.pruefen(hash)).rejects.toThrow("NoSuchBucket");
    expect((await speicher.pruefenAlle([hash])).befunde).toEqual([{ sha256: hash, befund: "nicht lesbar", ursache: "NoSuchBucket" }]);
  });

  it("folgt keiner Umleitung", async () => {
    const { speicher } = dienst(() => new Response(null, { status: 301, headers: { location: "https://anderswo.example.org/" } }));
    await expect(speicher.laden(hash)).rejects.toThrow("der Dienst antwortet 301");
  });
});

/** Ein HTTP-Dienst auf 127.0.0.1, der die Anfragen mitschreibt */
async function httpDienst(antwort: (anfrage: IncomingMessage, rueck: ServerResponse) => void) {
  const anfragen: string[] = [];
  const server = createServer((anfrage, rueck) => {
    anfragen.push(`${anfrage.method} ${anfrage.url}`);
    antwort(anfrage, rueck);
  });
  await new Promise<void>((fertig) => server.listen(0, "127.0.0.1", fertig));
  const adresse = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const schliessen = () =>
    new Promise<void>((fertig) => {
      server.closeAllConnections();
      server.close(() => fertig());
    });
  return { adresse, anfragen, schliessen };
}

describe("objektspeicher, echte Verbindungen", () => {
  const zugang = { schluesselId: "AKID", geheimnis: "geheim", sitzungstoken: "token" };

  it("Angriff: eine Umleitung auf einen anderen Host bekommt weder die Datei noch das Sitzungstoken", async () => {
    const fremd = await httpDienst((_anfrage, rueck) => rueck.end());
    const dienst = await httpDienst((anfrage, rueck) => {
      anfrage.resume();
      rueck.writeHead(anfrage.method === "HEAD" ? 404 : 307, { location: `${fremd.adresse}/abgefangen` }).end();
    });
    try {
      const speicher = objektspeicher({ endpunkt: dienst.adresse, region: "eu-central-1", bucket: "belege", zugang });
      await expect(speicher.speichern(inhalt)).rejects.toThrow("der Dienst antwortet 307");
      expect(fremd.anfragen).toEqual([]);
    } finally {
      await Promise.all([fremd.schliessen(), dienst.schliessen()]);
    }
  });

  it("bricht eine Anfrage nach dem Zeitlimit ab, wenn der Dienst nicht antwortet", async () => {
    const stumm = await httpDienst(() => {});
    try {
      const speicher = objektspeicher({ endpunkt: stumm.adresse, region: "eu-central-1", bucket: "belege", zugang, zeitlimit: 300 });
      await expect(speicher.laden(hash)).rejects.toThrow(`Objektspeicher ${stumm.adresse} nicht erreichbar`);
    } finally {
      await stumm.schliessen();
    }
  });
});

describe("objektspeicher, falscher Schlüssel: Anfragen", () => {
  const verschluesselung = testVerschluesselung(Buffer.alloc(32, 7), "t1");
  const nichtDa = () => xml("<Error><Code>NoSuchKey</Code></Error>", 404);
  const kennungen = (...ids: string[]) =>
    xml(`<ListBucketResult>${ids.map((id) => `<CommonPrefixes><Prefix>enc/${id}/</Prefix></CommonPrefixes>`).join("")}</ListBucketResult>`);
  const listen = (gesehen: Gesehen[]) => gesehen.filter((anfrage) => anfrage.adresse.searchParams.has("list-type"));

  it("ein vorhandenes Objekt prüft er ohne Liste", async () => {
    let chiffrat: Uint8Array = new Uint8Array();
    const { speicher, gesehen } = dienst(
      ({ adresse }) => (adresse.searchParams.has("list-type") ? kennungen("t1") : new Response(chiffrat.slice())),
      verschluesselung,
    );
    chiffrat = verschluesselung.verschluesseln(inhalt, speicher.name(hash));
    expect(await speicher.pruefen(hash)).toBe("ok");
    expect(gesehen).toHaveLength(1);
  });

  it("ein fehlendes kostet eine Liste der Kennungen unter enc/; liegt die eigene darunter, fehlt es", async () => {
    const { speicher, gesehen } = dienst(({ adresse }) => (adresse.searchParams.has("list-type") ? kennungen("t1", "t2") : nichtDa()), verschluesselung);
    expect(await speicher.pruefen(hash)).toBe("fehlt");
    await expect(speicher.laden(hash)).rejects.toMatchObject({ code: "ENOENT" });
    expect(listen(gesehen).map((anfrage) => anfrage.adresse.searchParams.get("prefix"))).toEqual(["enc/", "enc/"]);
  });

  it("liegen nur andere Kennungen unter enc/, meldet sich ein fehlendes wie ein beschädigtes", async () => {
    const { speicher } = dienst(({ adresse }) => (adresse.searchParams.has("list-type") ? kennungen("t2") : nichtDa()), verschluesselung);
    expect(await speicher.pruefen(hash)).toBe("beschädigt");
    await expect(speicher.laden(hash)).rejects.toThrow(`Datei ${hash} ist beschädigt`);
  });

  it("rohSpeichern schreibt wie speichern nur, wenn nichts unter dem Namen liegt (If-None-Match)", async () => {
    const { speicher, gesehen } = dienst(({ methode }) => (methode === "HEAD" ? new Response(null, { status: 404 }) : new Response(null)), verschluesselung);
    const name = speicher.name(hash);
    expect(await speicher.rohSpeichern(name, verschluesselung.verschluesseln(inhalt, name))).toBe(hash);
    expect(gesehen.map((anfrage) => anfrage.methode)).toEqual(["HEAD", "PUT"]);
    expect(gesehen[1]?.kopf.get("if-none-match")).toBe("*");
  });

  it("rohSpeichern sendet die geprüften Bytes, auch wenn der Aufrufer seinen Puffer währenddessen ändert", async () => {
    const { speicher, gesehen } = dienst(({ methode }) => (methode === "HEAD" ? new Response(null, { status: 404 }) : new Response(null)), verschluesselung);
    const name = speicher.name(hash);
    const geprueft = verschluesselung.verschluesseln(inhalt, name);
    const roh = Uint8Array.from(geprueft);
    const laeuft = speicher.rohSpeichern(name, roh);
    roh.fill(0);
    expect(await laeuft).toBe(hash);
    expect(gesehen.find((anfrage) => anfrage.methode === "PUT")?.inhalt).toEqual(new Uint8Array(geprueft));
  });

  it("rohLaden wie laden: ein fehlendes meldet sich nur bei anderen Kennungen unter enc/ wie ein beschädigtes", async () => {
    const mitKennungen = (...ids: string[]) =>
      dienst(({ adresse }) => (adresse.searchParams.has("list-type") ? kennungen(...ids) : nichtDa()), verschluesselung).speicher;
    const name = mitKennungen().name(hash);
    await expect(mitKennungen("t2").rohLaden(name)).rejects.toThrow(`Datei ${name} ist beschädigt`);
    await expect(mitKennungen("t1", "t2").rohLaden(name)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("lässt der Dienst nicht auflisten, bleibt es bei „fehlt“ und ENOENT", async () => {
    const { speicher } = dienst(
      ({ adresse }) => (adresse.searchParams.has("list-type") ? xml("<Error><Code>AccessDenied</Code></Error>", 403) : nichtDa()),
      verschluesselung,
    );
    expect(await speicher.pruefen(hash)).toBe("fehlt");
    await expect(speicher.laden(hash)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("objektspeicher, verschlüsseln erst nach dem Nachsehen", () => {
  it("speichern verschlüsselt eine unbeschädigte Dublette nicht noch einmal", async () => {
    const basis = testVerschluesselung(Buffer.alloc(32, 7), "t1");
    const zaehler = { verschluesselt: 0 };
    const verschluesselung: Verschluesselung = {
      ...basis,
      verschluesseln(klartext, name) {
        zaehler.verschluesselt++;
        return basis.verschluesseln(klartext, name);
      },
    };
    let chiffrat: Uint8Array = new Uint8Array();
    // HEAD: das Objekt liegt; GET: das unbeschädigte Chiffrat
    const { speicher, gesehen } = dienst(({ methode }) => (methode === "HEAD" ? new Response(null) : new Response(chiffrat.slice())), verschluesselung);
    chiffrat = basis.verschluesseln(inhalt, speicher.name(hash));
    expect(await speicher.speichern(inhalt)).toBe(hash);
    expect(gesehen.map((anfrage) => anfrage.methode)).toEqual(["HEAD", "GET"]);
    expect(zaehler.verschluesselt).toBe(0);
  });
});
