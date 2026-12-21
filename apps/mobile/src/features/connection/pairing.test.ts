import { buildPairingAppLink, resolveRemotePairingTarget } from "@deva/shared/remote";
import { describe, expect, it } from "vite-plus/test";

import { buildPairingUrl, extractPairingUrlFromQrPayload, parsePairingUrl } from "./pairing";

describe("buildPairingUrl", () => {
  it("uses HTTP for a schemeless IP address", () => {
    expect(buildPairingUrl("192.168.1.100:3783", "pairing-token")).toBe(
      "http://192.168.1.100:3783/#token=pairing-token",
    );
  });

  it("keeps HTTPS as the default for a schemeless hostname", () => {
    expect(buildPairingUrl("remote.example.com", "pairing-token")).toBe(
      "https://remote.example.com/#token=pairing-token",
    );
  });

  it("pairs with the address's own origin when the address carries a query", () => {
    const pairingUrl = buildPairingUrl(
      "https://remote.example.com/?host=https%3A%2F%2Fother.example.com",
      "pairing-token",
    );

    expect(pairingUrl).toBe("https://remote.example.com/#token=pairing-token");
    expect(resolveRemotePairingTarget({ pairingUrl })).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });
});

describe("extractPairingUrlFromQrPayload", () => {
  it.each([
    "devacode",
    "devacode-dev",
    "devacode-preview",
    "t3code",
    "t3code-dev",
    "t3code-preview",
    "t3nitro",
    "t3nitro-dev",
  ])("reads the same address and code when scanning or pasting a %s link", (scheme) => {
    const direct = "https://remote.example.com:3773/pair#token=test%2Bcode";
    const link = buildPairingAppLink(direct).replace(/^devacode:/, `${scheme}:`);
    const scan = extractPairingUrlFromQrPayload(` ${link}\n`);
    expect(scan).toBe(direct);
    expect(parsePairingUrl(scan)).toEqual({
      host: "https://remote.example.com:3773",
      code: "test+code",
    });
    expect(parsePairingUrl(` ${link}\n`)).toEqual(parsePairingUrl(scan));
  });

  it.each(["devacode", "t3code", "t3nitro-dev"])("only unwraps %s pairing routes", (scheme) => {
    for (const route of ["threads", "pair/other"]) {
      const link = buildPairingAppLink("https://example.com/pair#token=test").replace(
        "devacode://pair",
        `${scheme}://${route}`,
      );
      expect(extractPairingUrlFromQrPayload(link)).toBe(link);
      expect(parsePairingUrl(link).code).toBe("");
    }
  });
});

describe("parsePairingUrl", () => {
  it("uses the computer behind a wrapped hosted link", () => {
    const link = buildPairingAppLink(
      "https://ui.example.com/pair?host=https%3A%2F%2Fstudio.example.com%3A3773%2F#token=example",
    );
    expect(parsePairingUrl(link)).toEqual({
      host: "https://studio.example.com:3773",
      code: "example",
    });
  });

  it.each(["", "not a URL", "https://example.com/pair", "file:///pair#token=test"])(
    "does not extract a code from an invalid nested destination %s",
    (nested) => {
      expect(parsePairingUrl(buildPairingAppLink(nested)).code).toBe("");
    },
  );

  it("reads hosted pairing links into backend host fields", () => {
    expect(
      parsePairingUrl(
        "https://app.t3.codes/pair?host=https%3A%2F%2Fdesktop.tailnet.ts.net%2F#token=pairing-token",
      ),
    ).toEqual({
      host: "https://desktop.tailnet.ts.net",
      code: "pairing-token",
    });
  });
});
