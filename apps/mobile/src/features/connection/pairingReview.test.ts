import { buildPairingAppLink, resolveRemotePairingTarget } from "@deva/shared/remote";
import { describe, expect, it } from "vite-plus/test";

import { readPairingLink, reviewPairing, changeAddress } from "./pairingReview";

const host = "https://studio.example.invalid:3773";
const direct = host + "/pair#token=one%2Btime";
const hosted =
  "https://ui.example.invalid/pair?host=" + encodeURIComponent(host + "/") + "#token=one%2Btime";
const appLink = buildPairingAppLink(hosted);

describe("pairing review", () => {
  it.each([
    direct,
    hosted,
    appLink,
    ...[
      "devacode-dev",
      "devacode-preview",
      "t3code",
      "t3code-dev",
      "t3code-preview",
      "t3nitro",
      "t3nitro-dev",
    ].map((scheme) => appLink.replace(/^devacode:/, scheme + ":")),
  ])("shows the actual computer behind %s on scan and paste", (link) => {
    const scan = readPairingLink(link);
    expect(scan).toEqual({ host, code: "one+time" });
    expect(changeAddress(" " + link + "\n", "previous")).toEqual(scan);
    const review = reviewPairing(scan!);
    expect(review?.host).toBe(host);
    expect(resolveRemotePairingTarget({ pairingUrl: review!.pairingUrl })).toMatchObject({
      httpBaseUrl: host + "/",
      credential: "one+time",
    });
  });

  it.each([
    "",
    "Example text",
    "https://store.example.invalid/app?token=download",
    "https://store.example.invalid/#token=download",
    "https://host.invalid/mcp#token=other",
    "https://host.invalid/pair?host=#token=example",
    "https://host.invalid/pair?host=a&host=b#token=example",
    "https://host.invalid/pair?token=a#token=b",
    "https://host.invalid/pair#token=a&token=b",
    appLink + "&pairingUrl=" + encodeURIComponent(direct),
    "https://host.invalid/pair?host=https%3A%2F%2Fuser%40server.invalid#token=example",
    "https://user:pass@studio.invalid/pair#token=test",
    "file:///pair#token=test",
    "https://host.invalid/pair#token=%20",
    buildPairingAppLink("https://host.invalid/pair"),
    appLink.replace("//pair?", "//other?"),
    appLink.replace("//pair?", "//pair/other?"),
    appLink.replace("devacode://pair?", "t3nitro://other?"),
    appLink.replace("devacode://pair?", "t3code://user@pair?"),
  ])("rejects unrelated QR contents %s", (value) => {
    expect(readPairingLink(value)).toBeNull();
  });

  it.each([
    ["192.0.2.12:3773", "http://192.0.2.12:3773"],
    ["[2001:db8::1]:3773", "http://[2001:db8::1]:3773"],
    ["studio.example.invalid", "https://studio.example.invalid"],
    ["https://desktop.example.invalid:443/", "https://desktop.example.invalid"],
    ["wss://desktop.example.invalid:4421", "https://desktop.example.invalid:4421"],
  ])("keeps manual address %s and sends exactly the displayed origin", (address, origin) => {
    const draft = changeAddress(address, "manual+code");
    expect(draft).toEqual({ host: address, code: "manual+code" });
    const result = reviewPairing(draft!);
    expect(result?.host).toBe(origin);
    expect(resolveRemotePairingTarget({ pairingUrl: result!.pairingUrl })).toMatchObject({
      httpBaseUrl: origin + "/",
      credential: "manual+code",
    });
  });

  it.each([
    "",
    "Example text",
    "file:///pair",
    "https://download.invalid/app",
    "https://user@host.invalid",
    "https://host.invalid?host=other",
  ])("does not send a typed code to an incomplete or ambiguous address %s", (address) => {
    expect(reviewPairing({ host: address, code: "old" })).toBeNull();
  });

  it("never combines an incomplete pasted link with a previous code", () => {
    expect(changeAddress("https://host.invalid/pair", "old")).toBeNull();
    expect(changeAddress("https://host.invalid/pair#token=", "old")).toBeNull();
    expect(changeAddress(buildPairingAppLink("https://host.invalid"), "old")).toBeNull();
    expect(changeAddress("https://host.invalid/pair?token=new", "old")).toEqual({
      host: "https://host.invalid",
      code: "new",
    });
    expect(changeAddress("", "old")).toEqual({ host: "", code: "old" });
    expect(reviewPairing({ host, code: "  " })).toBeNull();
  });
});
