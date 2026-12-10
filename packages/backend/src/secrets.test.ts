import { createECDH } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Secrets, generateVapidKeys, type SecretStore } from './secrets.js';
import { MemorySecretStore } from './testing/harness.js';

describe('secrets', () => {
  it('encrypts so that only the same data key reads it back', async () => {
    const store = new MemorySecretStore();
    const secrets = new Secrets(store);
    const sealed = await secrets.encrypt('app password ünï');
    expect(sealed).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(sealed).not.toContain('app password');
    expect(await secrets.encrypt('app password ünï')).not.toBe(sealed);

    // Another container: same store, nothing cached.
    expect(await new Secrets(store).decrypt(sealed)).toBe('app password ünï');
    await expect(new Secrets(new MemorySecretStore()).decrypt(sealed)).rejects.toThrow();
    await expect(secrets.decrypt('not sealed')).rejects.toThrow();
  });

  it('refuses a sealed value that was changed', async () => {
    const secrets = new Secrets(new MemorySecretStore());
    const sealed = await secrets.encrypt('value');
    const last = sealed.at(-1) === 'A' ? 'B' : 'A';
    await expect(secrets.decrypt(sealed.slice(0, -1) + last)).rejects.toThrow();
  });

  it('creates the VAPID keys once and reads the store once per container', async () => {
    const store = new MemorySecretStore();
    let reads = 0;
    const counting: SecretStore = {
      get: (name) => {
        reads += 1;
        return store.get(name);
      },
      create: (name, value) => store.create(name, value),
    };
    const secrets = new Secrets(counting);
    const [a, b] = await Promise.all([secrets.vapidKeys(), secrets.vapidKeys()]);
    expect(a).toEqual(b);
    expect(reads).toBe(1);
    expect(await new Secrets(store).vapidKeys()).toEqual(a);
  });

  it('uses the keys another invocation created in the same moment', async () => {
    const store = new MemorySecretStore();
    const racing: SecretStore = {
      get: (name) => store.get(name),
      create: async (name, value) => {
        // The other invocation gets there first.
        await store.create(name, JSON.stringify({ publicKey: 'theirs', privateKey: 'theirs' }));
        return store.create(name, value);
      },
    };
    expect(await new Secrets(racing).vapidKeys()).toEqual({
      publicKey: 'theirs',
      privateKey: 'theirs',
    });
  });

  it('does not remember a failed read', async () => {
    const store = new MemorySecretStore();
    let fail = true;
    const flaky: SecretStore = {
      get: (name) => (fail ? Promise.reject(new Error('throttled')) : store.get(name)),
      create: (name, value) => store.create(name, value),
    };
    const secrets = new Secrets(flaky);
    await expect(secrets.vapidKeys()).rejects.toThrow('throttled');
    fail = false;
    expect((await secrets.vapidKeys()).publicKey).toBeTruthy();
  });

  it('generates a P-256 key pair in the form Web Push uses', () => {
    const keys = generateVapidKeys();
    const privateKey = Buffer.from(keys.privateKey, 'base64url');
    expect(privateKey).toHaveLength(32);
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(privateKey);
    expect(ecdh.getPublicKey().toString('base64url')).toBe(keys.publicKey);
  });
});
