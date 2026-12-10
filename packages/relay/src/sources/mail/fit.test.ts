import { describe, expect, it } from 'vitest';
import { normaliseEmail, type EmailRaw } from '@socialtrap/core';
import { fitRaw, RAW_BUDGET_BYTES } from './fit.js';

// Made-up content throughout.

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function rawWith(
  plain: string,
  html: string,
  headers = 'From: jane@example.com\r\n\r\n',
): EmailRaw {
  return {
    mailbox: 'INBOX',
    uidValidity: '7',
    uid: 1,
    headers,
    parts: [
      { part: '1', type: 'text/plain', body: plain },
      { part: '2', type: 'text/html', body: html },
    ],
  };
}

describe('fitRaw', () => {
  it('leaves a mail that fits exactly as it is', () => {
    const raw = rawWith('Hello', '<p>Hello</p>');
    expect(fitRaw(raw)).toBe(raw);
  });

  it('cuts the HTML part first and keeps the text', () => {
    const raw = rawWith('Hello '.repeat(1000), '<p>x</p>'.repeat(40_000));
    const fitted = fitRaw(raw);
    expect(jsonBytes(fitted)).toBeLessThanOrEqual(RAW_BUDGET_BYTES);
    expect(fitted.parts[0]).toEqual(raw.parts[0]);
    expect(fitted.parts[1]?.truncated).toBe(true);
    expect(raw.parts[1]?.body.startsWith(fitted.parts[1]?.body ?? '-')).toBe(true);
    // Nearly all of the room is used.
    expect(jsonBytes(fitted)).toBeGreaterThan(RAW_BUDGET_BYTES - 64);
    // The original is not changed.
    expect(raw.parts[1]).not.toHaveProperty('truncated');
  });

  it('then cuts the text part, counting what JSON makes of the bytes', () => {
    // Bytes that take six characters each in JSON, and two bytes each.
    const raw = rawWith('\x01'.repeat(60_000), '\xe9'.repeat(120_000));
    expect(jsonBytes(raw)).toBeGreaterThan(RAW_BUDGET_BYTES);
    const fitted = fitRaw(raw);
    expect(jsonBytes(fitted)).toBeLessThanOrEqual(RAW_BUDGET_BYTES);
    expect(fitted.parts[1]).toMatchObject({ body: '', truncated: true });
    expect(fitted.parts[0]?.truncated).toBe(true);
    expect(fitted.parts[0]?.body.length).toBeGreaterThan(40_000);
    expect(fitted.headers).toBe(raw.headers);
  });

  it('cuts the header block last, and what is left can still be read', () => {
    const raw = rawWith(
      'text',
      '<p>html</p>',
      `From: jane@example.com\r\nX-Filler: ${'\x01'.repeat(50_000)}\r\n\r\n`,
    );
    const fitted = fitRaw(raw);
    expect(jsonBytes(fitted)).toBeLessThanOrEqual(RAW_BUDGET_BYTES);
    expect(fitted.headersTruncated).toBe(true);
    const result = normaliseEmail({
      id: 'email:owner@example.com:7-1',
      source: 'email',
      account: 'owner@example.com',
      receivedAt: 1765300000,
      raw: fitted,
    });
    expect(result).toMatchObject({
      outcome: 'message',
      message: { sender: { id: 'jane@example.com' } },
    });
  });

  it('fits any budget it is given', () => {
    const raw = rawWith('a'.repeat(5000), 'b'.repeat(5000));
    for (const budget of [9000, 6000, 3000, 400]) {
      expect(jsonBytes(fitRaw(raw, budget))).toBeLessThanOrEqual(budget);
    }
  });
});
