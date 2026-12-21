export function awayMuteUntil(preset: "hour" | "tomorrow", now: number) {
  if (preset === "hour") return new Date(now + 3600000).toISOString();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);
  return tomorrow.toISOString();
}
