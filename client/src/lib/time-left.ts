// Milliseconds as 04:09, 1:04:09 or 2d 01:04:09. It rounds up, so 00:00 appears
// only when the time is really over.
export function formatTimeLeft(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1_000));
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor(seconds / 3_600) % 24;
  const two = (value: number) => String(value).padStart(2, "0");
  const minutesAndSeconds = `${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;

  if (days > 0) return `${days}d ${two(hours)}:${minutesAndSeconds}`;
  return hours > 0 ? `${hours}:${minutesAndSeconds}` : minutesAndSeconds;
}
