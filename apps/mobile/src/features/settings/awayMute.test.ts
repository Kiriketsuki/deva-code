import { expect, it } from "vite-plus/test";
import { awayMuteUntil } from "./awayMute";

it("mutes for one elapsed hour or until 08:00 on the next local date", () => {
  const now = new Date(2026, 11, 31, 23, 45).getTime();
  expect(Date.parse(awayMuteUntil("hour", now))).toBe(now + 3600000);
  expect(awayMuteUntil("tomorrow", now)).toBe(new Date(2027, 0, 1, 8).toISOString());
});
