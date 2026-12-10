/**
 * The owner's password as a salted, slow hash (scrypt from `node:crypto`),
 * as `docs/api.md` asks. The hash carries its own parameters, so they can be
 * raised later without breaking a stored hash:
 *
 *   scrypt$<N>$<r>$<p>$<salt, base64url>$<hash, base64url>
 */
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/** The shortest password `set-password` accepts. */
export const MIN_PASSWORD_LENGTH = 12;

// N = 2^15, r = 8, p = 3 is one of OWASP's recommended scrypt settings; it
// needs 32 MiB, which fits the app API's Lambda.
const PARAMS = { N: 32768, r: 8, p: 3 } as const;
const KEY_LENGTH = 32;

function derive(password: string, salt: Buffer, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize('NFKC'),
      salt,
      KEY_LENGTH,
      { N, r, p, maxmem: 256 * N * r },
      (error, key) => {
        if (error) reject(error);
        else resolve(key);
      },
    );
  });
}

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

/** The hash to store for a password. `params` is for tests, which want it fast. */
export async function hashPassword(
  password: string,
  params: ScryptParams = PARAMS,
): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, params.N, params.r, params.p);
  return [
    'scrypt',
    String(params.N),
    String(params.r),
    String(params.p),
    salt.toString('base64url'),
    key.toString('base64url'),
  ].join('$');
}

/** Whether the password is the one the hash was made from. Never throws. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, N, r, p, salt, hash] = stored.trim().split('$');
  if (scheme !== 'scrypt' || salt === undefined || hash === undefined) return false;
  const numbers = [Number(N), Number(r), Number(p)] as const;
  // Bounds keep a damaged stored value from asking for absurd amounts of memory.
  if (!numbers.every((n) => Number.isInteger(n) && n > 0) || numbers[0] > 2 ** 20) return false;
  const expected = Buffer.from(hash, 'base64url');
  if (expected.length !== KEY_LENGTH) return false;
  try {
    const key = await derive(password, Buffer.from(salt, 'base64url'), ...numbers);
    return timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}
