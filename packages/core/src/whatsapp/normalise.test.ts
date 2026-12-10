import { describe, expect, it } from 'vitest';
import type { Envelope } from '../envelope.js';
import { evaluate } from '../filter.js';
import { normalise } from '../normalise.js';
import { parseJid, personId, phoneOfJid } from './jid.js';
import { normaliseWhatsApp, UNKNOWN_CONTENT, VIEW_ONCE } from './normalise.js';
import type { WhatsAppRawCall, WhatsAppRawMessage } from './raw.js';

// Every number, name, id and text here is made up (the numbers are from the
// 555-01xx range reserved for fiction). The objects are shaped after Baileys
// 7.2's documented types: `WAMessage` and `WAMessageKey` (Types/Message.d.ts),
// the `Message` protobuf they carry, and `WACallEvent` (Types/Call.d.ts), as
// the relay writes them to JSON.

const ACCOUNT = '+15550100001';
const MOM = '15550100002@s.whatsapp.net';
const MOM_HIDDEN = '200000000000002@lid';
const FAMILY = '120363000000000001@g.us';

function envelopeOf(raw: unknown, id = 'whatsapp:+15550100001:made-up'): Envelope {
  return { id, source: 'whatsapp', account: ACCOUNT, receivedAt: 1765300000, raw };
}

function direct(
  message: Record<string, unknown>,
  extra: Partial<WhatsAppRawMessage> = {},
): WhatsAppRawMessage {
  return {
    key: { remoteJid: MOM, fromMe: false, id: '3EB0AAAA0000000000A1', addressingMode: 'pn' },
    messageTimestamp: 1765299000,
    pushName: 'Mom',
    message,
    ...extra,
  };
}

function messageOf(raw: unknown) {
  const result = normaliseWhatsApp(envelopeOf(raw));
  if (result.outcome !== 'message') throw new Error(`not a message: ${JSON.stringify(result)}`);
  return result.message;
}

function textOf(message: Record<string, unknown>): string {
  return messageOf(direct(message)).text;
}

describe('the WhatsApp normaliser: who and where', () => {
  it('reads a one-to-one message', () => {
    expect(messageOf(direct({ conversation: 'Are you coming Sunday?' }))).toEqual({
      platform: 'whatsapp',
      account: ACCOUNT,
      id: '3EB0AAAA0000000000A1',
      sender: { id: '+15550100002', name: 'Mom' },
      chat: { type: 'direct', id: '+15550100002' },
      kind: 'message',
      text: 'Are you coming Sunday?',
      receivedAt: 1765299000,
      openLink: 'https://wa.me/15550100002',
    });
  });

  it('is the registered normaliser for the whatsapp source', () => {
    const result = normalise(envelopeOf(direct({ conversation: 'Hello' })));
    expect(result.outcome).toBe('message');
  });

  it('reads a group message: the chat is the group, the sender the participant', () => {
    const raw: WhatsAppRawMessage = {
      key: {
        remoteJid: FAMILY,
        fromMe: false,
        id: 'ACAAAA0000000000B2',
        participant: '15550100002:7@s.whatsapp.net',
        addressingMode: 'pn',
      },
      messageTimestamp: 1765299100,
      pushName: 'Mom',
      message: { conversation: 'Dinner at seven' },
    };
    expect(messageOf(raw)).toEqual({
      platform: 'whatsapp',
      account: ACCOUNT,
      id: 'ACAAAA0000000000B2',
      sender: { id: '+15550100002', name: 'Mom' },
      chat: { type: 'group', id: FAMILY },
      kind: 'message',
      text: 'Dinner at seven',
      receivedAt: 1765299100,
    });
  });

  it('takes the number of a one-to-one sender that arrives as a hidden id', () => {
    const raw = direct(
      { conversation: 'Hi' },
      {
        key: {
          remoteJid: MOM_HIDDEN,
          remoteJidAlt: MOM,
          fromMe: false,
          id: 'A1',
          addressingMode: 'lid',
        },
      },
    );
    const message = messageOf(raw);
    expect(message.sender.id).toBe('+15550100002');
    expect(message.chat).toEqual({ type: 'direct', id: '+15550100002' });
  });

  it('takes the number of a group sender that arrives as a hidden id', () => {
    const message = messageOf({
      key: {
        remoteJid: FAMILY,
        fromMe: false,
        id: 'B1',
        participant: '200000000000002:3@lid',
        participantAlt: '15550100002:3@s.whatsapp.net',
        addressingMode: 'lid',
      },
      message: { conversation: 'Hi all' },
    });
    expect(message.sender.id).toBe('+15550100002');
    expect(message.chat).toEqual({ type: 'group', id: FAMILY });
  });

  it('takes the number when the hidden id is the alternative', () => {
    const message = messageOf({
      key: {
        remoteJid: FAMILY,
        fromMe: false,
        id: 'B2',
        participant: MOM,
        participantAlt: MOM_HIDDEN,
        addressingMode: 'pn',
      },
      message: { conversation: 'Hi all' },
    });
    expect(message.sender.id).toBe('+15550100002');
  });

  it('keeps the hidden id as the sender when no number is known', () => {
    const message = messageOf(
      direct({ conversation: 'Hi' }, { key: { remoteJid: MOM_HIDDEN, fromMe: false, id: 'A2' } }),
    );
    expect(message.sender).toEqual({ id: MOM_HIDDEN, name: 'Mom' });
    expect(message.chat).toEqual({ type: 'direct', id: MOM_HIDDEN });
    expect(message.openLink).toBeUndefined();
  });

  it('a sender with a known number matches a person listed by that number', () => {
    const raw = direct(
      { conversation: 'Hi' },
      { key: { remoteJid: MOM_HIDDEN, remoteJidAlt: MOM, fromMe: false, id: 'A3' } },
    );
    const verdict = evaluate(messageOf(raw), {
      people: [
        {
          id: 'p1',
          name: 'Mom',
          identities: [{ platform: 'whatsapp', kind: 'id', value: '+1 555 0100 002' }],
        },
      ],
      groups: [],
      rules: [],
    });
    expect(verdict).toEqual({ pass: true, reason: 'person: Mom' });
  });

  it('names the sender by number when there is no display name', () => {
    const message = messageOf(direct({ conversation: 'Hi' }, { pushName: null }));
    expect(message.sender.name).toBe('+15550100002');
    expect(
      messageOf(direct({ conversation: 'Hi' }, { pushName: '', verifiedBizName: 'Example Shop' }))
        .sender.name,
    ).toBe('Example Shop');
  });

  it('falls back to the envelope time, and reads other forms of the timestamp', () => {
    expect(
      messageOf(direct({ conversation: 'Hi' }, { messageTimestamp: undefined })).receivedAt,
    ).toBe(1765300000);
    expect(
      messageOf(direct({ conversation: 'Hi' }, { messageTimestamp: '1765299000' })).receivedAt,
    ).toBe(1765299000);
    expect(
      messageOf(
        direct(
          { conversation: 'Hi' },
          { messageTimestamp: { low: 1765299000, high: 0, unsigned: true } },
        ),
      ).receivedAt,
    ).toBe(1765299000);
  });

  it('reads a message from a broadcast list as one-to-one from its sender', () => {
    const message = messageOf({
      key: { remoteJid: '1765000000@broadcast', fromMe: false, id: 'C1', participant: MOM },
      message: { conversation: 'Happy new year' },
    });
    expect(message.chat).toEqual({ type: 'direct', id: '+15550100002' });
  });
});

describe('the WhatsApp normaliser: the text', () => {
  it('reads the plain, extended and caption fields', () => {
    expect(textOf({ conversation: ' plain ' })).toBe('plain');
    expect(textOf({ extendedTextMessage: { text: 'see https://example.com' } })).toBe(
      'see https://example.com',
    );
    expect(textOf({ imageMessage: { caption: 'the garden', mimetype: 'image/jpeg' } })).toBe(
      '[photo] the garden',
    );
    expect(textOf({ videoMessage: { caption: 'first steps' } })).toBe('[video] first steps');
    expect(textOf({ documentMessage: { caption: 'as agreed', fileName: 'offer.pdf' } })).toBe(
      '[document] as agreed',
    );
  });

  it.each([
    [{ imageMessage: { mimetype: 'image/jpeg' } }, '[photo]'],
    [{ videoMessage: { seconds: 4 } }, '[video]'],
    [{ videoMessage: { gifPlayback: true } }, '[GIF]'],
    [{ ptvMessage: { seconds: 9 } }, '[video message]'],
    [{ audioMessage: { ptt: true, seconds: 12 } }, '[voice message]'],
    [{ audioMessage: { ptt: false } }, '[audio]'],
    [{ documentMessage: { fileName: 'offer.pdf' } }, '[document] offer.pdf'],
    [{ stickerMessage: { isAnimated: false } }, '[sticker]'],
    [{ contactMessage: { displayName: 'Plumber' } }, '[contact] Plumber'],
    [{ contactsArrayMessage: { contacts: [{}, {}] } }, '[contacts]'],
    [
      { locationMessage: { degreesLatitude: 0, degreesLongitude: 0, name: 'Station' } },
      '[location] Station',
    ],
    [{ liveLocationMessage: { caption: 'on my way' } }, '[live location] on my way'],
    [
      { pollCreationMessageV3: { name: 'Saturday or Sunday?', options: [] } },
      '[poll] Saturday or Sunday?',
    ],
    [{ eventMessage: { name: 'Birthday' } }, '[event] Birthday'],
    [{ groupInviteMessage: { groupName: 'Neighbours' } }, '[group invite] Neighbours'],
    [{ buttonsMessage: { contentText: 'Confirm your appointment' } }, 'Confirm your appointment'],
    [
      {
        templateMessage: { hydratedTemplate: { hydratedContentText: 'Your parcel is on its way' } },
      },
      'Your parcel is on its way',
    ],
    [{ interactiveMessage: { body: { text: 'Pick a slot' } } }, 'Pick a slot'],
    [{ requestPaymentMessage: {} }, '[payment]'],
  ])('%j becomes %s', (message, expected) => {
    expect(textOf(message)).toBe(expected);
  });

  it('looks inside disappearing, view-once and document-with-caption wrappers', () => {
    expect(
      textOf({
        ephemeralMessage: { message: { extendedTextMessage: { text: 'gone in a week' } } },
      }),
    ).toBe('gone in a week');
    expect(textOf({ viewOnceMessageV2: { message: { imageMessage: { caption: 'once' } } } })).toBe(
      '[photo] once',
    );
    expect(
      textOf({
        documentWithCaptionMessage: {
          message: { documentMessage: { caption: 'signed', fileName: 'a.pdf' } },
        },
      }),
    ).toBe('[document] signed');
    expect(
      textOf({
        ephemeralMessage: { message: { viewOnceMessage: { message: { videoMessage: {} } } } },
      }),
    ).toBe('[video]');
  });

  it('ignores what travels along with a message', () => {
    expect(
      textOf({
        senderKeyDistributionMessage: { groupId: FAMILY },
        messageContextInfo: { deviceListMetadataVersion: 2 },
        conversation: 'Hello',
      }),
    ).toBe('Hello');
  });

  it('gives a view-once message that linked devices do not get a placeholder', () => {
    const raw = direct(
      { messageContextInfo: {} },
      { key: { remoteJid: MOM, fromMe: false, id: 'V1', isViewOnce: true } },
    );
    expect(messageOf(raw).text).toBe(VIEW_ONCE);
  });

  it('does not lose content it has no name for', () => {
    expect(textOf({ somethingNewMessage: { a: 1 } })).toBe(UNKNOWN_CONTENT);
  });
});

describe('the WhatsApp normaliser: what is no message', () => {
  const skipped = (raw: unknown) => normaliseWhatsApp(envelopeOf(raw));

  it('drops what the owner sent', () => {
    expect(
      skipped(
        direct({ conversation: 'On my way' }, { key: { remoteJid: MOM, fromMe: true, id: 'O1' } }),
      ),
    ).toEqual({
      outcome: 'skipped',
      reason: 'fromOwner',
    });
    // A group message whose participant is the linked number.
    expect(
      skipped({
        key: {
          remoteJid: FAMILY,
          fromMe: false,
          id: 'O2',
          participant: '15550100001:4@s.whatsapp.net',
        },
        message: { conversation: 'On my way' },
      }),
    ).toEqual({ outcome: 'skipped', reason: 'fromOwner' });
  });

  it.each([
    ['a reaction', { reactionMessage: { text: '👍', key: { id: 'A1' } } }],
    ['a deletion', { protocolMessage: { type: 0, key: { id: 'A1' } } }],
    [
      'an edit',
      {
        editedMessage: {
          message: { protocolMessage: { type: 14, editedMessage: { conversation: 'fixed' } } },
        },
      },
    ],
    ['a poll vote', { pollUpdateMessage: { pollCreationMessageKey: { id: 'P1' } } }],
    ['a pin', { pinInChatMessage: { type: 1 } }],
    ['an album header', { albumMessage: { expectedImageCount: 3 } }],
    ['the note of a group call', { call: {} }],
    ['only key material', { senderKeyDistributionMessage: { groupId: FAMILY } }],
  ])('skips %s', (_, message) => {
    expect(skipped(direct(message))).toEqual({ outcome: 'skipped', reason: 'notAMessage' });
  });

  it('skips stubs: a missed-call note, a message not decrypted yet', () => {
    const stub: WhatsAppRawMessage = {
      key: { remoteJid: MOM, fromMe: false, id: 'S1' },
      messageTimestamp: 1765299000,
      messageStubType: 40,
    };
    expect(skipped(stub)).toEqual({ outcome: 'skipped', reason: 'notAMessage' });
    expect(skipped({ ...stub, message: null })).toEqual({
      outcome: 'skipped',
      reason: 'notAMessage',
    });
  });

  it('skips status updates and channels', () => {
    expect(
      skipped({
        key: { remoteJid: 'status@broadcast', fromMe: false, id: 'T1', participant: MOM },
        message: { imageMessage: {} },
      }),
    ).toEqual({ outcome: 'skipped', reason: 'notAMessage' });
    expect(
      skipped({
        key: { remoteJid: '120363000000000009@newsletter', fromMe: false, id: 'T2' },
        message: { conversation: 'News' },
      }),
    ).toEqual({ outcome: 'skipped', reason: 'notAMessage' });
  });

  it('reports a payload it cannot read as invalid', () => {
    expect(skipped('text').outcome).toBe('invalid');
    expect(skipped(null).outcome).toBe('invalid');
    expect(skipped({}).outcome).toBe('invalid');
    expect(skipped({ key: { id: 'X1' }, message: { conversation: 'Hi' } }).outcome).toBe('invalid');
    expect(skipped({ key: { remoteJid: MOM }, message: { conversation: 'Hi' } }).outcome).toBe(
      'invalid',
    );
    expect(
      skipped({ key: { remoteJid: FAMILY, id: 'X2' }, message: { conversation: 'Hi' } }),
    ).toEqual({
      outcome: 'invalid',
      problem: 'key.participant is missing',
    });
  });
});

describe('the WhatsApp normaliser: calls', () => {
  const call: WhatsAppRawCall = {
    chatId: MOM,
    from: MOM,
    id: 'CA11AAAA00000001',
    date: '2025-12-09T16:50:00.000Z',
    isVideo: false,
    status: 'offer',
    offline: false,
  };

  it('reads a call that comes in as kind call', () => {
    expect(messageOf(call)).toEqual({
      platform: 'whatsapp',
      account: ACCOUNT,
      id: 'CA11AAAA00000001',
      sender: { id: '+15550100002', name: '+15550100002' },
      chat: { type: 'direct', id: '+15550100002' },
      kind: 'call',
      text: '[voice call]',
      receivedAt: 1765299000,
      openLink: 'https://wa.me/15550100002',
    });
  });

  it('reads a video call, and a caller that arrives as a hidden id', () => {
    const message = messageOf({
      ...call,
      chatId: MOM_HIDDEN,
      from: MOM_HIDDEN,
      callerPn: MOM,
      isVideo: true,
    });
    expect(message.text).toBe('[video call]');
    expect(message.sender.id).toBe('+15550100002');
  });

  it('a call from a listed person passes the filter', () => {
    const verdict = evaluate(messageOf(call), {
      people: [
        {
          id: 'p1',
          name: 'Mom',
          identities: [{ platform: 'whatsapp', kind: 'id', value: '+15550100002' }],
        },
      ],
      groups: [],
      rules: [],
    });
    expect(verdict.pass).toBe(true);
  });

  it('reads a group call: the chat is the group, the sender the caller', () => {
    const message = messageOf({ ...call, chatId: FAMILY, isGroup: true, groupJid: FAMILY });
    expect(message.chat).toEqual({ type: 'group', id: FAMILY });
    expect(message.sender.id).toBe('+15550100002');
    expect(message.kind).toBe('call');
  });

  it('skips the later updates of a call', () => {
    for (const status of ['ringing', 'accept', 'reject', 'timeout', 'terminate']) {
      expect(normaliseWhatsApp(envelopeOf({ ...call, status }))).toEqual({
        outcome: 'skipped',
        reason: 'notAMessage',
      });
    }
  });

  it('reports a call without id or caller as invalid', () => {
    expect(normaliseWhatsApp(envelopeOf({ ...call, id: undefined })).outcome).toBe('invalid');
    expect(normaliseWhatsApp(envelopeOf({ status: 'offer', id: 'C2', from: null })).outcome).toBe(
      'invalid',
    );
  });
});

describe('WhatsApp addresses', () => {
  it('splits user, agent, device and server', () => {
    expect(parseJid('15550100002:12@s.whatsapp.net')).toEqual({
      user: '15550100002',
      server: 's.whatsapp.net',
    });
    expect(parseJid('15550100002_1:12@s.whatsapp.net')?.user).toBe('15550100002');
    expect(parseJid('nothing')).toBeUndefined();
    expect(parseJid('@g.us')).toBeUndefined();
    expect(parseJid(42)).toBeUndefined();
  });

  it('knows which addresses carry a phone number', () => {
    expect(phoneOfJid(parseJid(MOM))).toBe('+15550100002');
    expect(phoneOfJid(parseJid('15550100002@c.us'))).toBe('+15550100002');
    expect(phoneOfJid(parseJid(MOM_HIDDEN))).toBeUndefined();
    expect(phoneOfJid(parseJid(FAMILY))).toBeUndefined();
    expect(personId(undefined, MOM_HIDDEN, MOM)).toBe('+15550100002');
    expect(personId(undefined, null)).toBeUndefined();
  });
});
