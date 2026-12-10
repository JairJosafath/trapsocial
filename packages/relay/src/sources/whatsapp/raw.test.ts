import { describe, expect, it } from 'vitest';
import { CUT_MARK, fit, rawCall, rawMessage, toJson } from './raw.js';

// Every number, name and text here is made up.

const noLookup = (): Promise<undefined> => Promise.resolve(undefined);

describe('toJson', () => {
  it('leaves bytes out', () => {
    expect(
      toJson({
        imageMessage: {
          caption: 'A photo',
          mediaKey: new Uint8Array([1, 2, 3]),
          jpegThumbnail: Buffer.from('made-up'),
          fileSha256: new Uint8Array(32).buffer,
        },
      }),
    ).toEqual({ imageMessage: { caption: 'A photo' } });
  });

  it('turns protobuf Long numbers into numbers', () => {
    expect(toJson({ low: 1765299990, high: 0, unsigned: true })).toBe(1765299990);
    expect(toJson({ low: 0, high: 1, unsigned: false })).toBe(2 ** 32);
    expect(toJson({ low: -1, high: -1, unsigned: false })).toBe(-1);
    expect(toJson({ low: -1, high: 0, unsigned: true })).toBe(2 ** 32 - 1);
    expect(toJson(12n)).toBe(12);
  });

  it('writes dates as ISO 8601 and drops what JSON cannot hold', () => {
    expect(
      toJson({
        date: new Date(1765299995000),
        bad: Number.NaN,
        gone: undefined,
        fn: () => 1,
        list: [1, undefined, 'a'],
      }),
    ).toEqual({ date: '2025-12-09T17:06:35.000Z', list: [1, 'a'] });
  });
});

describe('fit', () => {
  it('leaves a payload that fits as it is', () => {
    const raw = { message: { conversation: 'Short' } };
    expect(fit(raw, 1000)).toBe(raw);
  });

  it('drops quoted messages first', () => {
    const raw = {
      message: {
        extendedTextMessage: {
          text: 'The reply',
          contextInfo: { quotedMessage: { conversation: 'x'.repeat(5000) } },
        },
      },
    };
    expect(fit(raw, 1000)).toEqual({ message: { extendedTextMessage: { text: 'The reply' } } });
  });

  it('then cuts the longest texts, and marks the cut', () => {
    const raw = { message: { conversation: 'y'.repeat(100_000) } };
    const fitted = fit(raw, 20_000) as { message: { conversation: string } };
    expect(fitted.message.conversation.endsWith(CUT_MARK)).toBe(true);
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(20_000);
  });

  it('gives up on what cannot be made to fit', () => {
    const raw = { many: Array.from({ length: 2000 }, (_, i) => `entry ${String(i)}`) };
    expect(fit(raw, 1000)).toBeUndefined();
  });
});

describe('the raw payloads', () => {
  it('keeps a message as Baileys gave it, without bytes', async () => {
    expect(
      await rawMessage(
        {
          key: { remoteJid: '15550100002@s.whatsapp.net', fromMe: false, id: '3EB0E1' },
          messageTimestamp: 1765299990,
          pushName: 'Jane',
          message: {
            conversation: 'Hello',
            messageContextInfo: { messageSecret: Buffer.from('k') },
          },
        },
        noLookup,
      ),
    ).toEqual({
      key: { remoteJid: '15550100002@s.whatsapp.net', fromMe: false, id: '3EB0E1' },
      messageTimestamp: 1765299990,
      pushName: 'Jane',
      message: { conversation: 'Hello', messageContextInfo: {} },
    });
  });

  it('fills in the number of a group participant addressed by a hidden id', async () => {
    const raw = await rawMessage(
      {
        key: { remoteJid: '120363000000000001@g.us', participant: '111@lid', id: '3EB0E2' },
        message: { conversation: 'In the group' },
      },
      (lid) => Promise.resolve(lid === '111@lid' ? '15550100002@s.whatsapp.net' : undefined),
    );
    expect(raw).toMatchObject({
      key: { participant: '111@lid', participantAlt: '15550100002@s.whatsapp.net' },
    });
  });

  it('keeps the number Baileys filled in itself', async () => {
    const raw = await rawMessage(
      {
        key: { remoteJid: '111@lid', remoteJidAlt: '15550100003@s.whatsapp.net', id: '3EB0E3' },
        message: { conversation: 'Hi' },
      },
      () => Promise.resolve('15550100009@s.whatsapp.net'),
    );
    expect(raw).toMatchObject({ key: { remoteJidAlt: '15550100003@s.whatsapp.net' } });
  });

  it('fills in the number of a caller addressed by a hidden id', async () => {
    expect(
      await rawCall(
        {
          chatId: '111@lid',
          from: '111@lid',
          id: 'CALL0003',
          date: new Date(1765299995000),
          status: 'offer',
          offline: false,
        },
        () => Promise.resolve('15550100002@s.whatsapp.net'),
      ),
    ).toEqual({
      chatId: '111@lid',
      from: '111@lid',
      callerPn: '15550100002@s.whatsapp.net',
      id: 'CALL0003',
      date: '2025-12-09T17:06:35.000Z',
      status: 'offer',
      offline: false,
    });
  });
});
