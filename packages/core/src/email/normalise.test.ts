import { describe, expect, it } from 'vitest';
import type { Envelope } from '../envelope.js';
import { normalise } from '../normalise.js';
import { utf8ByteString } from './bytes.js';
import { normaliseEmail, readEmail, TRUNCATION_MARK } from './normalise.js';
import { emailRawFromRfc822, type EmailRaw } from './raw.js';

// Every name, address and text here is made up. The messages follow RFC 5322
// (the message format), RFC 2045 to 2047 (MIME and encoded words), RFC 2231
// (parameter values) and RFC 3676 (format=flowed).

const ACCOUNT = 'owner@example.com';

/** A message from its lines, with the CRLF line ends of RFC 5322. */
function eml(...lines: string[]): string {
  return lines.join('\r\n');
}

function envelopeOf(raw: unknown, id = 'email:owner@example.com:7-42'): Envelope {
  return { id, source: 'email', account: ACCOUNT, receivedAt: 1765300000, raw };
}

function messageOf(source: string, extra: Partial<EmailRaw> = {}) {
  const result = normaliseEmail(envelopeOf(emailRawFromRfc822(source, extra)));
  if (result.outcome !== 'message') throw new Error(`not a message: ${JSON.stringify(result)}`);
  return result.message;
}

const PLAIN = eml(
  'From: Jane Doe <jane@example.com>',
  'To: owner@example.com',
  'Subject: Lunch on Friday',
  'Date: Tue, 09 Dec 2025 17:06:40 +0000',
  'Message-ID: <lunch-1@mail.example.com>',
  'MIME-Version: 1.0',
  'Content-Type: text/plain; charset=us-ascii',
  '',
  'Hi,',
  '',
  'are we still on for Friday?',
  '',
  'Jane',
  '',
);

describe('the email normaliser: bodies', () => {
  it('reads a plain message', () => {
    expect(messageOf(PLAIN, { uidValidity: '7', uid: 42, internalDate: 1765299000 })).toEqual({
      platform: 'email',
      account: ACCOUNT,
      id: 'lunch-1@mail.example.com',
      sender: { id: 'jane@example.com', name: 'Jane Doe' },
      chat: { type: 'direct', id: 'jane@example.com' },
      kind: 'message',
      subject: 'Lunch on Friday',
      text: 'Hi,\n\nare we still on for Friday?\n\nJane',
      receivedAt: 1765299000,
    });
  });

  it('is the normaliser registered for the email source', () => {
    const result = normalise(envelopeOf(emailRawFromRfc822(PLAIN)));
    expect(result).toMatchObject({ outcome: 'message', message: { platform: 'email' } });
  });

  it('reads a message without MIME headers and with bare line feeds', () => {
    const message = messageOf('From: jane@example.com\nSubject: Short\n\nJust this line.\n');
    expect(message.text).toBe('Just this line.');
    expect(message.subject).toBe('Short');
  });

  it('decodes quoted-printable in a legacy character set', () => {
    const message = messageOf(
      eml(
        'From: Jane Doe <jane@example.com>',
        'Subject: Menu',
        'Content-Type: text/plain; charset="iso-8859-1"',
        'Content-Transfer-Encoding: quoted-printable',
        '',
        'Caf=E9 cr=E8me, 3 =3D three, and a line that is long enough to be wrapped =',
        'softly.   ',
        '',
      ),
    );
    expect(message.text).toBe(
      'Café crème, 3 = three, and a line that is long enough to be wrapped softly.',
    );
  });

  it('decodes base64 in UTF-8', () => {
    const message = messageOf(
      eml(
        'From: Jane Doe <jane@example.com>',
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        // "Grüße aus Köln 🚲\n"
        'R3LDvMOfZSBhdXMg',
        'S8O2bG4g8J+asgo=',
        '',
      ),
    );
    expect(message.text).toBe('Grüße aus Köln 🚲');
  });

  it('reads 8-bit text in the declared character set, and guesses without one', () => {
    const declared = messageOf(
      eml(
        'From: jane@example.com',
        'Content-Type: text/plain; charset=windows-1252',
        'Content-Transfer-Encoding: 8bit',
        '',
        'Price: \x80 5 \x96 cheap',
      ),
    );
    expect(declared.text).toBe('Price: € 5 – cheap');

    const utf8 = messageOf(`From: jane@example.com\r\n\r\n${utf8ByteString('Zoë says hi')}`);
    expect(utf8.text).toBe('Zoë says hi');

    const latin = messageOf('From: jane@example.com\r\n\r\nZo\xeb says hi');
    expect(latin.text).toBe('Zoë says hi');

    const unknown = messageOf(
      eml('From: jane@example.com', 'Content-Type: text/plain; charset=x-made-up', '', 'plain'),
    );
    expect(unknown.text).toBe('plain');
  });

  it('strips the tags of a message that is only HTML', () => {
    const message = messageOf(
      eml(
        'From: "Example Shop" <news@shop.example.com>',
        'Subject: Your order',
        'Content-Type: text/html; charset=utf-8',
        '',
        '<!DOCTYPE html>',
        '<html><head><title>Order</title>',
        '<style type="text/css">p { color: red } a > b { x: "</p>" }</style></head>',
        '<body>',
        '<!-- preview text -->',
        '<div style="display:none">&zwnj;&nbsp;&zwnj;&nbsp;</div>',
        '<h1>Thanks, Jane!</h1>',
        '<p>Your order <b>#1234</b> is',
        'on its way &amp; arrives <a href="https://shop.example.com/t?a=1&amp;b=2" title="a > b">tomorrow</a>.</p>',
        '<table><tr><td>Total</td><td>&euro;&nbsp;12,50</td></tr></table>',
        'Caf&eacute; &#233; &#xE9; &unknown; 1 < 2<br>Bye',
        '<script>alert("<p>no</p>")</script>',
        '</body></html>',
      ),
    );
    expect(message.text).toBe(
      [
        'Thanks, Jane!',
        '',
        'Your order #1234 is on its way & arrives tomorrow.',
        '',
        'Total € 12,50',
        'Café é é &unknown; 1 < 2',
        'Bye',
      ].join('\n'),
    );
    expect(message.sender).toEqual({ id: 'news@shop.example.com', name: 'Example Shop' });
  });

  const ALTERNATIVE = eml(
    'From: Jane Doe <jane@example.com>',
    'Subject: Two versions',
    'Message-ID: <alt-1@mail.example.com>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="b1"',
    '',
    'This is a multi-part message in MIME format.',
    '--b1',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'The plain version.',
    '--b1',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>The <i>HTML</i> version.</p>',
    '--b1--',
    'An epilogue nobody reads.',
  );

  it('prefers the plain part of a multipart/alternative', () => {
    const raw = emailRawFromRfc822(ALTERNATIVE);
    expect(raw.parts.map((part) => [part.part, part.type, part.body])).toEqual([
      ['1', 'text/plain', 'The plain version.'],
      ['2', 'text/html', '<p>The <i>HTML</i> version.</p>'],
    ]);
    expect(messageOf(ALTERNATIVE).text).toBe('The plain version.');

    const read = readEmail(raw);
    expect(read.ok && read.email.html).toBe('<p>The <i>HTML</i> version.</p>');
  });

  it('uses the HTML part when the plain part is empty', () => {
    const message = messageOf(ALTERNATIVE.replace('The plain version.', '  '));
    expect(message.text).toBe('The HTML version.');
  });

  const MIXED = eml(
    'From: Jane Doe <jane@example.com>',
    'Subject: The report',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="outer"',
    '',
    '--outer',
    'Content-Type: multipart/related; boundary="rel"',
    '',
    '--rel',
    'Content-Type: multipart/alternative; boundary=inner',
    '',
    '--inner',
    'Content-Type: text/plain; charset=utf-8; format=flowed',
    'Content-Transfer-Encoding: 7bit',
    '',
    'The report is attached, and this sentence is long enough that the mail ',
    'program wrapped it.',
    '> you asked for ',
    '> it yesterday',
    '-- ',
    'Jane',
    '--inner',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>The report is attached.</p>',
    '--inner--',
    '--rel',
    'Content-Type: image/png',
    'Content-Transfer-Encoding: base64',
    'Content-ID: <logo@example.com>',
    '',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    '--rel--',
    '--outer',
    'Content-Type: text/plain; name="notes.txt"',
    'Content-Disposition: attachment; filename="notes.txt"',
    '',
    'ATTACHED NOTES',
    '--outer',
    'Content-Type: application/pdf; name="report.pdf"',
    'Content-Disposition: attachment; filename="report.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    'JVBERi0xLjQKJSBtYWRlLXVwIGZpeHR1cmUK',
    '--outer--',
    '',
  );

  it('takes the text parts of a nested multipart and leaves attachments alone', () => {
    const raw = emailRawFromRfc822(MIXED);
    expect(raw.parts.map((part) => [part.part, part.type])).toEqual([
      ['1.1.1', 'text/plain'],
      ['1.1.2', 'text/html'],
    ]);
    const json = JSON.stringify(raw);
    expect(json).not.toContain('ATTACHED NOTES');
    expect(json).not.toContain('JVBERi0x');
    expect(json).not.toContain('iVBORw0K');

    expect(messageOf(MIXED).text).toBe(
      [
        'The report is attached, and this sentence is long enough that the mail program wrapped it.',
        '> you asked for it yesterday',
        '--',
        'Jane',
      ].join('\n'),
    );
  });

  it('gives an empty text to a message that is only an attachment', () => {
    const message = messageOf(
      eml(
        'From: Scanner <scanner@example.com>',
        'Subject: Scan',
        'Content-Type: application/pdf',
        'Content-Transfer-Encoding: base64',
        '',
        'JVBERi0xLjQK',
      ),
    );
    expect(message.text).toBe('');
    expect(message.subject).toBe('Scan');
  });

  it('reads a part the relay cut, and marks it', () => {
    // "Grüße aus Köln" in base64, cut in the middle of a group and of the "ö".
    const raw: EmailRaw = {
      headers: 'From: jane@example.com\r\n\r\n',
      parts: [
        {
          part: '1',
          type: 'text/plain',
          parameters: { charset: 'utf-8' },
          encoding: 'base64',
          body: 'R3LDvMOfZSBhdXMgS8O',
          truncated: true,
        },
      ],
    };
    const result = normaliseEmail(envelopeOf(raw));
    expect(result).toMatchObject({
      outcome: 'message',
      message: { text: `Grüße aus K ${TRUNCATION_MARK}` },
    });

    const html: EmailRaw = {
      headers: 'From: jane@example.com\r\n\r\n',
      parts: [
        {
          part: '1',
          type: 'text/html',
          encoding: 'quoted-printable',
          body: '<style>p {</style><p>Half a sen=\r\ntence <a href=3D"https://exam',
          truncated: true,
        },
      ],
    };
    expect(normaliseEmail(envelopeOf(html))).toMatchObject({
      outcome: 'message',
      message: { text: `Half a sentence ${TRUNCATION_MARK}` },
    });
  });
});

describe('the email normaliser: headers', () => {
  function withHeaders(...headers: string[]) {
    return messageOf(eml(...headers, '', 'Body.'));
  }

  it('decodes encoded words in the subject and joins folded lines', () => {
    expect(
      withHeaders(
        'From: jane@example.com',
        'Subject: =?UTF-8?B?UmVjaG51bmcgZsO8cg==?= =?UTF-8?Q?_Dezember_=E2=82=AC_12?=',
        '\t(second line)',
      ).subject,
    ).toBe('Rechnung für Dezember € 12 (second line)');

    expect(
      withHeaders('From: jane@example.com', 'Subject: =?ISO-8859-1?Q?Caf=E9_cr=E8me?= today')
        .subject,
    ).toBe('Café crème today');

    // "日本語" with its bytes split inside a character, across two words.
    expect(
      withHeaders(
        'From: jane@example.com',
        'Subject: Re: =?utf-8?B?5pel5pw=?=',
        ' =?utf-8?B?rOiqng==?=',
      ).subject,
    ).toBe('Re: 日本語');

    // Not encoded words: kept as they are.
    expect(withHeaders('From: jane@example.com', 'Subject: 2 =? 3 ?= ok').subject).toBe(
      '2 =? 3 ?= ok',
    );
  });

  it('leaves out the subject when there is none', () => {
    expect(withHeaders('From: jane@example.com')).not.toHaveProperty('subject');
    expect(withHeaders('From: jane@example.com', 'Subject:   ')).not.toHaveProperty('subject');
  });

  it.each([
    ['Jane Doe <jane@example.com>', 'jane@example.com', 'Jane Doe'],
    ['"Doe, Jane" <jane@example.com>', 'jane@example.com', 'Doe, Jane'],
    ['"Jane \\"The Boss\\" Doe" <jane@example.com>', 'jane@example.com', 'Jane "The Boss" Doe'],
    ['Jane "JD" Doe <jane@example.com>', 'jane@example.com', 'Jane JD Doe'],
    ['jane@example.com', 'jane@example.com', 'jane@example.com'],
    ['<jane@example.com>', 'jane@example.com', 'jane@example.com'],
    ['jane@example.com (Jane Doe)', 'jane@example.com', 'Jane Doe'],
    ['Jane Doe (work (mostly)) <jane@example.com>', 'jane@example.com', 'Jane Doe'],
    ['Jane Doe <JANE@Example.COM>', 'jane@example.com', 'Jane Doe'],
    ['Jane Doe jane@example.com', 'jane@example.com', 'Jane Doe'],
    ['"jane@example.com" <jane@example.com>', 'jane@example.com', 'jane@example.com'],
    ['=?UTF-8?Q?J=C3=B6rg_M=C3=BCller?= <joerg@example.com>', 'joerg@example.com', 'Jörg Müller'],
    ['"=?UTF-8?B?SsO2cmcgTcO8bGxlcg==?=" <joerg@example.com>', 'joerg@example.com', 'Jörg Müller'],
    [
      '=?iso-8859-1?Q?M=FCller=2C_J=F6rg?= <joerg@example.com>',
      'joerg@example.com',
      'Müller, Jörg',
    ],
    ['Jane <jane@example.com>, Bob <bob@example.com>', 'jane@example.com', 'Jane'],
    ['Friends: Jane <jane@example.com>, bob@example.com;', 'jane@example.com', 'Jane'],
    ['Jane Doe <@relay.example.com:jane@example.com>', 'jane@example.com', 'Jane Doe'],
    ['Jane Doe < jane@example.com >', 'jane@example.com', 'Jane Doe'],
    [
      'Example Bank via Notify <notify+bank@mail.example.org>',
      'notify+bank@mail.example.org',
      'Example Bank via Notify',
    ],
    ['Mailer Daemon', 'Mailer Daemon', 'Mailer Daemon'],
    ['undisclosed-recipients:;', 'unknown', 'Unknown sender'],
  ])('reads From: %s', (from, id, name) => {
    const message = withHeaders(`From: ${from}`);
    expect(message.sender).toEqual({ id, name });
    expect(message.chat).toEqual({ type: 'direct', id });
  });

  it('reads a From with raw UTF-8 in it', () => {
    const message = messageOf(`${utf8ByteString('From: Zoë Müller <zoe@example.com>')}\r\n\r\nHi`);
    expect(message.sender).toEqual({ id: 'zoe@example.com', name: 'Zoë Müller' });
  });

  it('falls back to Sender, and to an unknown sender', () => {
    expect(withHeaders('Sender: List Robot <list@example.org>').sender).toEqual({
      id: 'list@example.org',
      name: 'List Robot',
    });
    expect(withHeaders('From: Somebody', 'Sender: <list@example.org>').sender).toEqual({
      id: 'list@example.org',
      name: 'list@example.org',
    });
    expect(withHeaders('Subject: No sender at all').sender).toEqual({
      id: 'unknown',
      name: 'Unknown sender',
    });
  });

  it('drops a message the owner sent', () => {
    const raw = emailRawFromRfc822('From: Me <Owner@Example.com>\r\n\r\nNote to self.');
    expect(normaliseEmail(envelopeOf(raw))).toEqual({ outcome: 'skipped', reason: 'fromOwner' });
  });

  it('takes the id from Message-ID, else from the mailbox, else from the envelope', () => {
    const withId = eml(
      'From: jane@example.com',
      'Message-Id:',
      ' <AbC.123@mail.example.com> ',
      '',
      'x',
    );
    expect(messageOf(withId, { uidValidity: '7', uid: 42 }).id).toBe('AbC.123@mail.example.com');

    const without = eml('From: jane@example.com', '', 'x');
    expect(messageOf(without, { uidValidity: '7', uid: 42 }).id).toBe('7-42');
    expect(messageOf(without).id).toBe('email:owner@example.com:7-42');

    const long = eml(
      'From: jane@example.com',
      `Message-ID: <${'a'.repeat(300)}@example.com>`,
      '',
      'x',
    );
    expect(messageOf(long, { uidValidity: '7', uid: 43 }).id).toBe('7-43');
  });

  it('uses the time the mail server received it, else the time the relay did', () => {
    expect(messageOf(PLAIN, { internalDate: 1765200000 }).receivedAt).toBe(1765200000);
    expect(messageOf(PLAIN).receivedAt).toBe(1765300000);
  });

  it('passes on Gmail labels as IMAP gives them, and has none for other accounts', () => {
    const labels = ['\\Important', 'Receipts', 'Family/School'];
    expect(messageOf(PLAIN, { gmail: { labels, msgId: '1', threadId: '2' } }).labels).toEqual(
      labels,
    );
    expect(messageOf(PLAIN, { gmail: { labels: [] } }).labels).toEqual([]);
    expect(messageOf(PLAIN)).not.toHaveProperty('labels');
  });
});

describe('the email normaliser: what it cannot read', () => {
  it.each([
    [null, 'raw is not an object'],
    ['From: jane@example.com', 'raw is not an object'],
    [{ parts: [] }, 'raw.headers is missing'],
    [{ headers: 'From: jane@example.com\r\n\r\n' }, 'raw.parts is missing'],
    [
      { headers: '', parts: [{ type: 'text/plain' }] },
      'raw.parts holds something that is not a part',
    ],
  ])('reports %j as invalid', (raw, problem) => {
    expect(normaliseEmail(envelopeOf(raw))).toEqual({ outcome: 'invalid', problem });
  });

  it('survives fields of the wrong kind', () => {
    const raw = {
      headers: 'From: jane@example.com\r\n\r\n',
      parts: [{ part: '1', type: 'text/plain', parameters: 'nope', encoding: 7, body: 'Hello' }],
      internalDate: 'yesterday',
      gmail: { labels: 'none' },
    };
    expect(normalise(envelopeOf(raw))).toMatchObject({
      outcome: 'message',
      message: { text: 'Hello', receivedAt: 1765300000 },
    });
  });
});

describe('the email normaliser: hostile input', () => {
  it('decodes odd quoted-printable as the RFC says', () => {
    const body = ['a=3Db', 'soft =', 'break', 'bad =ZZ escape', 'trailing space \t', 'cut =C'].join(
      '\r\n',
    );
    const raw: EmailRaw = {
      headers: 'From: jane@example.com\r\n\r\n',
      parts: [{ part: '1', type: 'text/plain', encoding: 'Quoted-Printable', body }],
    };
    expect(normaliseEmail(envelopeOf(raw))).toMatchObject({
      outcome: 'message',
      message: { text: 'a=b\nsoft break\nbad =ZZ escape\ntrailing space\ncut' },
    });
  });

  it('stays fast on bodies built to be slow', () => {
    const size = 128 * 1024;
    const bodies: [string, string, string | undefined][] = [
      ['text/plain', ' '.repeat(size), 'quoted-printable'],
      ['text/plain', '\xff'.repeat(size), undefined],
      ['text/plain', '=\r\n'.repeat(size / 4), 'quoted-printable'],
      ['text/html', '<p>'.repeat(size / 3), undefined],
      ['text/html', '<'.repeat(size), undefined],
      ['text/html', `<a href="${'"'.repeat(size)}`, undefined],
      ['text/html', '<style>'.repeat(size / 8), undefined],
      ['text/html', '<div> </div>\n'.repeat(size / 16), undefined],
      ['text/html', '&amp'.repeat(size / 4), undefined],
      ['text/html', '\n '.repeat(size / 2), undefined],
    ];
    const started = Date.now();
    for (const [type, body, encoding] of bodies) {
      const part = { part: '1', type, body, truncated: true, parameters: { charset: 'utf-8' } };
      const raw: EmailRaw = {
        headers: `From: ${'('.repeat(2000)} <jane@example.com>\r\nSubject: ${'=?utf-8?Q?a?= '.repeat(2000)}\r\n\r\n`,
        parts: [encoding === undefined ? part : { ...part, encoding }],
      };
      expect(normaliseEmail(envelopeOf(raw)).outcome).toBe('message');
    }
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
