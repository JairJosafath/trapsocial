/**
 * The secrets the backend keeps (design 5.10: "stored encrypted in the cloud,
 * never in the repository").
 *
 * A `SecretStore` holds a few named values encrypted: on AWS, SecureString
 * parameters in Systems Manager Parameter Store (`secrets-ssm.ts`). They are:
 *
 * - `owner-password-hash`: written by the owner at deploy (`cli/set-password.ts`).
 * - `vapid-keys`: the Web Push key pair. The backend creates it on first use.
 * - `data-key`: an AES-256 key, also created on first use. Mail passwords and
 *   command payloads are encrypted with it before they go into the table.
 */
import { createCipheriv, createDecipheriv, createECDH, randomBytes } from 'node:crypto';

export interface SecretStore {
  get(name: string): Promise<string | undefined>;
  /** Stores a value unless the name exists. Returns false when it existed. */
  create(name: string, value: string): Promise<boolean>;
}

export const OWNER_PASSWORD_HASH = 'owner-password-hash';
const VAPID_KEYS = 'vapid-keys';
const DATA_KEY = 'data-key';

export interface VapidKeys {
  /** The uncompressed P-256 public key, base64url (65 bytes). */
  publicKey: string;
  /** The private key, base64url (32 bytes). */
  privateKey: string;
}

/** A new P-256 key pair in the form Web Push (RFC 8292) uses. */
export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const privateKey = Buffer.alloc(32);
  const raw = ecdh.getPrivateKey();
  raw.copy(privateKey, 32 - raw.length);
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'),
    privateKey: privateKey.toString('base64url'),
  };
}

export class Secrets {
  private readonly cache = new Map<string, Promise<string>>();

  constructor(private readonly store: SecretStore) {}

  /** The value under a name, created with `make` if nobody has yet. Cached. */
  private getOrCreate(name: string, make: () => string): Promise<string> {
    let value = this.cache.get(name);
    if (!value) {
      value = this.load(name, make);
      this.cache.set(name, value);
      // A failed load must not be remembered for the life of the container.
      value.catch(() => this.cache.delete(name));
    }
    return value;
  }

  private async load(name: string, make: () => string): Promise<string> {
    const existing = await this.store.get(name);
    if (existing !== undefined) return existing;
    const made = make();
    if (await this.store.create(name, made)) return made;
    // Another invocation created it between our read and our write.
    const theirs = await this.store.get(name);
    if (theirs === undefined) throw new Error(`secret ${name} could not be created`);
    return theirs;
  }

  /** The salted hash of the owner's password; absent until the owner set one. */
  ownerPasswordHash(): Promise<string | undefined> {
    return this.store.get(OWNER_PASSWORD_HASH);
  }

  async vapidKeys(): Promise<VapidKeys> {
    const json = await this.getOrCreate(VAPID_KEYS, () => JSON.stringify(generateVapidKeys()));
    return JSON.parse(json) as VapidKeys;
  }

  private async dataKey(): Promise<Buffer> {
    const key = await this.getOrCreate(DATA_KEY, () => randomBytes(32).toString('base64'));
    return Buffer.from(key, 'base64');
  }

  /** Encrypts text for the table: AES-256-GCM, `v1.<iv>.<tag>.<ciphertext>`. */
  async encrypt(plain: string): Promise<string> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', await this.dataKey(), iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv, cipher.getAuthTag(), data]
      .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
      .join('.');
  }

  async decrypt(sealed: string): Promise<string> {
    const [version, iv, tag, data] = sealed.split('.');
    if (version !== 'v1' || iv === undefined || tag === undefined || data === undefined) {
      throw new Error('not a value encrypted by this backend');
    }
    const decipher = createDecipheriv(
      'aes-256-gcm',
      await this.dataKey(),
      Buffer.from(iv, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(data, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }
}
