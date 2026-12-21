import { ConnectionBlockedError, ConnectionTransientError } from "@deva/client-runtime/connection";
import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import { pairingFailure, pairingRecovery, savedPairingStatus } from "./pairingOutcome";

describe("pairing feedback", () => {
  it("only asks for a new code when the computer rejects it", () => {
    const rejected = pairingFailure(
      new ConnectionBlockedError({
        reason: "authentication",
        hop: "server",
        detail: "Credential rejected",
      }),
      mSource,
    );
    expect(rejected.error).toBe("Credential rejected");
    expect(pairingRecovery(rejected)).toBe("new-code");
    for (const failureCause of ["clock_skew", "session_expired", "dpop_proof_rejected"] as const) {
      const failure = pairingFailure(
        new ConnectionBlockedError({
          reason: "authentication",
          hop: "server",
          failureCause,
          detail: "Check this device",
        }),
        mSource,
      );
      expect(pairingRecovery(failure)).toBe("review");
    }
    expect(pairingRecovery({ ...rejected, hop: "relay" })).toBe("review");
    expect(pairingRecovery({ ...rejected, hop: undefined })).toBe("review");
  });

  it.each([
    ["network", "network"],
    ["transport", "network"],
    ["remote-unavailable", "network"],
    ["timeout", "network"],
    ["approval-pending", "approval"],
    ["session-pending", "review"],
  ] as const)("keeps the code for a %s failure", (reason, recovery) => {
    const failure = pairingFailure(
      new ConnectionTransientError({
        reason,
        hop: "server",
        detail: "Check the connection",
      }),
      mSource,
    );
    expect(pairingRecovery(failure)).toBe(recovery);
  });

  it("keeps marked messages and hides unexpected errors that might include a full link", () => {
    const failure = pairingFailure({ i18nMessage: ["Check the address."] }, mSource);
    expect(failure.error).toBe("Check the address.");
    const raw = pairingFailure(
      new Error("Failure at https://studio.invalid/pair#token=private"),
      mSource,
    );
    expect(raw.error).not.toContain("private");
    expect(pairingRecovery(raw)).toBe("review");
  });

  it("reports a saved computer as connected only after it is enabled and approved", () => {
    expect(savedPairingStatus(undefined, undefined)).toBe("pending");
    expect(savedPairingStatus(false, { phase: "connected" })).toBe("disabled");
    expect(savedPairingStatus(true, { phase: "reconnecting", awaitingApproval: true })).toBe(
      "approval",
    );
    expect(savedPairingStatus(true, { phase: "unsupported" })).toBe("unsupported");
    expect(savedPairingStatus(true, { phase: "connected" })).toBe("connected");
  });
});
