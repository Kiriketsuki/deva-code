import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { providerAuthReturnUrl } from "./providerAuthReturnUrl.ts";

describe("provider auth return destinations", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["t3code"])("returns to %s Welcome and the selected settings instance", (scheme) => {
    expect(providerAuthReturnUrl(`${scheme}://app/welcome?code=secret#agents:machine-id`)).toBe(
      `${scheme}://app/welcome#agents:machine-id`,
    );
    expect(
      providerAuthReturnUrl(`${scheme}://app/settings/providers?instanceId=work&code=secret`),
    ).toBe(`${scheme}://app/settings/providers?instanceId=work`);
  });

  it("allows loopback and explicitly configured hosted app origins, rejecting unconfigured external origins", () => {
    expect(providerAuthReturnUrl("http://127.0.0.1:5733/welcome#agents:local")).toBe(
      "http://127.0.0.1:5733/welcome#agents:local",
    );
    expect(providerAuthReturnUrl("https://app.t3.codes/welcome#agents:remote")).toBeUndefined();

    vi.stubEnv("DEVA_HOSTED_APP_URL", "https://deva.example.com");
    expect(providerAuthReturnUrl("https://deva.example.com/welcome#agents:remote")).toBe(
      "https://deva.example.com/welcome#agents:remote",
    );
  });

  it.each([
    "t3code://attacker/welcome",
    "t3code://app/welcome/../evil",
    "https://attacker.example/welcome",
  ])("rejects %s", (url) => expect(providerAuthReturnUrl(url)).toBeUndefined());
});
