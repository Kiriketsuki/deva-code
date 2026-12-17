import { describe, expect, it } from "vite-plus/test";

import { voiceMessageDuration } from "./speech.ts";

describe("voiceMessageDuration", () => {
  it("computes duration from 16 kHz mono 16-bit WAV byte length", () => {
    expect(voiceMessageDuration({ name: "Voice.wav", sizeBytes: 44 + 32_000 })).toBe(1);
    expect(
      voiceMessageDuration({
        name: "recording-1700000000000.wav",
        mimeType: "audio/wav",
        sizeBytes: 44 + 16_000,
      }),
    ).toBe(0.5);
  });

  it("rejects non-voice names, non-wav MIME types, and invalid byte sizes", () => {
    expect(voiceMessageDuration({ name: "clip.wav", sizeBytes: 44 + 32_000 })).toBeNull();
    expect(
      voiceMessageDuration({ name: "Voice.wav", mimeType: "audio/mpeg", sizeBytes: 44 + 32_000 }),
    ).toBeNull();
    expect(voiceMessageDuration({ name: "Voice.wav", sizeBytes: 44 })).toBeNull();
    expect(voiceMessageDuration({ name: "Voice.wav", sizeBytes: 45 })).toBeNull();
  });
});
