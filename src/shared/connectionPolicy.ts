export function reconnectDelay(attempt: number, limit: number) {
  return attempt >= limit ? null : Math.min(30_000, 1000 * 2 ** attempt);
}

export function serverTimeMs(seconds: number, offsetSeconds: number) {
  return seconds ? (seconds - offsetSeconds) * 1000 : 0;
}

export function keepaliveOptions(seconds: number) {
  return { keepaliveInterval: seconds * 1000, keepaliveCountMax: 4 };
}
