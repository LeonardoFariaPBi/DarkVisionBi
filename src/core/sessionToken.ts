// Browser session token for the PostgreSQL bridge (/api/pg).
//
// Format: 10 blocks of 5 characters, joined by '-' (59 chars total).
// Alphabet: Crockford base32 (no I, L, O, U to avoid visual ambiguity) —
// 32 symbols, so each character carries exactly 5 bits: 50 chars = 250 bits
// of entropy.
//
// Randomness: crypto.getRandomValues fills 50 bytes; `byte % 32` maps them to
// the alphabet. 256 % 32 == 0, so there is NO modulo bias — every character
// is equally likely. No Math.random anywhere.
export const TOKEN_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const TOKEN_BLOCK_COUNT = 10;
export const TOKEN_BLOCK_SIZE = 5;

export function randomSessionToken(): string {
  const total = TOKEN_BLOCK_COUNT * TOKEN_BLOCK_SIZE; // 50
  const bytes = new Uint8Array(total);
  crypto.getRandomValues(bytes);
  let raw = '';
  for (let i = 0; i < total; i++) raw += TOKEN_ALPHABET[bytes[i] % TOKEN_ALPHABET.length];
  const blocks: string[] = [];
  for (let i = 0; i < TOKEN_BLOCK_COUNT; i++) {
    blocks.push(raw.slice(i * TOKEN_BLOCK_SIZE, (i + 1) * TOKEN_BLOCK_SIZE));
  }
  return blocks.join('-');
}

// Accepts the new block format plus older stored tokens (hex), so an existing
// browser session keeps working. The server applies the same loose shape.
export function isValidSessionToken(t: string): boolean {
  return typeof t === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(t);
}