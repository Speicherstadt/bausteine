import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type Anfrage, kodieren, signieren } from "./signatur.ts";

// Fälle aus der Testsuite von AWS für Signature Version 4: awslabs/aws-c-auth, tests/aws-signing-test-suite/v4
// (Stand 24bae874), je request.txt und header-signature.txt; Dienst „service“, nicht normalisierte Pfade wie bei S3
const zugang = { schluesselId: "AKIDEXAMPLE", geheimnis: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };
const bereich = { region: "us-east-1", dienst: "service", zeit: new Date("2015-08-30T12:36:00Z") };
const LEER = createHash("sha256").update("").digest("hex");

function anfrage(teile: Partial<Anfrage>): Anfrage {
  return { methode: "GET", host: "example.amazonaws.com", pfad: "/", inhaltHash: LEER, ...teile };
}

function signatur(kopf: Record<string, string>): string | undefined {
  return /Signature=([0-9a-f]{64})$/.exec(kopf.authorization ?? "")?.[1];
}

describe("signieren", () => {
  it.each([
    ["get-vanilla", anfrage({}), "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31"],
    ["get-space-unnormalized", anfrage({ pfad: "/example space/" }), "652487583200325589f1fba4c7e578f72c47cb61beeca81406b39ddec1366741"],
    ["get-utf8", anfrage({ pfad: "/ሴ" }), "8318018e0b0f223aa2bbf98705b62bb787dc9c0e678f255a891fd03141be5d85"],
    [
      "get-unreserved",
      anfrage({ pfad: "/-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz" }),
      "07ef7494c76fa4850883e2b006601f940f8a34d404d0cfa977f52a65bbf5f24f",
    ],
    [
      "get-vanilla-query-order-encoded",
      anfrage({
        query: [
          ["Param-3", "Value3"],
          ["Param", "Value2"],
          ["ሴ", "Value1"],
        ],
      }),
      "371d3713e185cc334048618a97f809c9ffe339c62934c032af5a0e595648fcac",
    ],
    ["get-vanilla-empty-query-key", anfrage({ query: [["Param1", "value1"]] }), "a67d582fa61cc504c4bae71f336f98b97f1ea3c7a6bfe1b6e45aec72011b9aeb"],
  ])("%s", (_fall, eingabe, erwartet) => {
    const kopf = signieren(eingabe, zugang, bereich);
    expect(kopf.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=${erwartet}`,
    );
    expect(kopf["x-amz-date"]).toBe("20150830T123600Z");
  });

  it("get-vanilla-with-session-token: signiert das Token mit", () => {
    const token = "6e86291e8372ff2a2260956d9b8aae1d763fbf315fa00fa31553b73ebf194267";
    const kopf = signieren(anfrage({}), { ...zugang, sitzungstoken: token }, bereich);
    expect(kopf["x-amz-security-token"]).toBe(token);
    expect(kopf.authorization).toContain("SignedHeaders=host;x-amz-date;x-amz-security-token,");
    expect(signatur(kopf)).toBe("07ec1639c89043aa0e3e2de82b96708f198cceab042d4a97044c66dd9f74e7f8");
  });

  it("post-x-www-form-urlencoded: signiert weitere Kopfzeilen und den Hash des Inhalts", () => {
    const inhaltHash = createHash("sha256").update("Param1=value1").digest("hex");
    const kopf = signieren(
      anfrage({
        methode: "POST",
        inhaltHash,
        kopf: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Content-Length": "13",
          "X-Amz-Content-Sha256": inhaltHash,
        },
      }),
      zugang,
      bereich,
    );
    expect(kopf.authorization).toContain("SignedHeaders=content-length;content-type;host;x-amz-content-sha256;x-amz-date,");
    expect(signatur(kopf)).toBe("d3875051da38690788ef43de4db0d8f280229d82040bfac253562e56c3f20e0b");
    expect(kopf["content-type"]).toBe("application/x-www-form-urlencoded");
  });

  it("ändert die Signatur mit jedem Teil der Anfrage", () => {
    const grund = signatur(signieren(anfrage({}), zugang, bereich));
    const varianten = [
      signieren(anfrage({ methode: "PUT" }), zugang, bereich),
      signieren(anfrage({ pfad: "/a" }), zugang, bereich),
      signieren(anfrage({ host: "example.org" }), zugang, bereich),
      signieren(anfrage({ query: [["a", ""]] }), zugang, bereich),
      signieren(anfrage({ inhaltHash: "0".repeat(64) }), zugang, bereich),
      signieren(anfrage({ kopf: { "if-none-match": "*" } }), zugang, bereich),
      signieren(anfrage({}), { ...zugang, geheimnis: "anders" }, bereich),
      signieren(anfrage({}), zugang, { ...bereich, region: "eu-central-1" }),
      signieren(anfrage({}), zugang, { ...bereich, zeit: new Date("2015-08-30T12:36:01Z") }),
    ].map(signatur);
    expect(new Set([grund, ...varianten]).size).toBe(varianten.length + 1);
  });
});

describe("kodieren", () => {
  it("kodiert alles außer den nicht reservierten Zeichen, groß geschrieben und als UTF-8", () => {
    expect(kodieren("a-b_c.d~e")).toBe("a-b_c.d~e");
    expect(kodieren("a b/c?d#e&f=g+h!'()*")).toBe("a%20b%2Fc%3Fd%23e%26f%3Dg%2Bh%21%27%28%29%2A");
    expect(kodieren("ä")).toBe("%C3%A4");
  });

  it("lässt den Schrägstrich auf Wunsch stehen, für den Pfad", () => {
    expect(kodieren("/ab/c d", true)).toBe("/ab/c%20d");
  });
});
