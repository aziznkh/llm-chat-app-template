/**
 * ULIDs (spec §4.2). Lexicographically sortable by creation time, which keeps
 * `metrics.id` ordered by ingest without a second index.
 */
const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32
const TIME_LEN = 10;
const RANDOM_LEN = 16;

function encodeTime(now: number): string {
  let out = '';
  let value = now;
  for (let i = TIME_LEN - 1; i >= 0; i--) {
    out = ENCODING.charAt(value % 32) + out;
    value = Math.floor(value / 32);
  }
  return out;
}

function encodeRandom(): string {
  const bytes = new Uint8Array(RANDOM_LEN);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const byte of bytes) out += ENCODING.charAt(byte % 32);
  return out;
}

export function ulid(now: number = Date.now()): string {
  return encodeTime(now) + encodeRandom();
}

export function deviceId(now?: number): string {
  return `dev_${ulid(now)}`;
}
