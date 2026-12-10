/**
 * Made-up messages for the mock backend. Every name, number and address is
 * invented: the phone numbers are in the 555-01xx range reserved for fiction,
 * the domains are `.example` names.
 */
import type { NormalisedMessage } from '@socialtrap/core';

/** A message without its account and arrival time; `agoMinutes` places it before "now". */
export type SeedMessage = Omit<NormalisedMessage, 'account' | 'receivedAt'> & {
  agoMinutes: number;
};

export const MOM_NUMBER = '+15550100101';
export const FAMILY_GROUP_ID = '120363000000000001@g.us';
export const BOOK_CLUB_GROUP_ID = '120363000000000002@g.us';

export const WHATSAPP_GROUPS = [
  { id: FAMILY_GROUP_ID, name: 'Family' },
  { id: BOOK_CLUB_GROUP_ID, name: 'Book club' },
  { id: '120363000000000003@g.us', name: 'Neighbours' },
] as const;

export const WHATSAPP_SEED: readonly SeedMessage[] = [
  {
    platform: 'whatsapp',
    id: 'wa-1',
    sender: { id: MOM_NUMBER, name: 'Mom' },
    chat: { type: 'direct', id: MOM_NUMBER },
    kind: 'message',
    text: 'Are you coming Sunday? Dad is making his soup.',
    openLink: 'https://wa.me/15550100101',
    agoMinutes: 4,
  },
  {
    platform: 'whatsapp',
    id: 'wa-2',
    sender: { id: MOM_NUMBER, name: 'Mom' },
    chat: { type: 'group', id: FAMILY_GROUP_ID, name: 'Family' },
    kind: 'message',
    text: '[photo] The garden this morning',
    agoMinutes: 35,
  },
  {
    platform: 'whatsapp',
    id: 'wa-3',
    sender: { id: '+15550100144', name: 'Priya' },
    chat: { type: 'group', id: BOOK_CLUB_GROUP_ID, name: 'Book club' },
    kind: 'message',
    text: 'Next meeting moved to Thursday, same place.',
    agoMinutes: 90,
  },
  {
    platform: 'whatsapp',
    id: 'wa-4',
    sender: { id: '+15550100177', name: '+15550100177' },
    chat: { type: 'direct', id: '+15550100177' },
    kind: 'message',
    text: 'Hello! A limited offer on solar panels in your street, reply YES for a quote.',
    openLink: 'https://wa.me/15550100177',
    agoMinutes: 200,
  },
  {
    platform: 'whatsapp',
    id: 'wa-5',
    sender: { id: MOM_NUMBER, name: 'Mom' },
    chat: { type: 'direct', id: MOM_NUMBER },
    kind: 'call',
    text: '',
    openLink: 'https://wa.me/15550100101',
    agoMinutes: 110,
  },
  {
    platform: 'whatsapp',
    id: 'wa-6',
    sender: { id: '+15550100188', name: '+15550100188' },
    chat: { type: 'direct', id: '+15550100188' },
    kind: 'call',
    text: '',
    agoMinutes: 400,
  },
];

const LONG_LETTER = [
  'Hi! It has been far too long, so here is the long version of everything.',
  'We moved in March, the new place is smaller but it has a real kitchen and a balcony that gets the evening sun.',
  'The cat took a week to forgive us. Work is fine, the project I told you about finally shipped.',
  'I will be in town the second weekend of next month and would love to see you: dinner on Saturday?',
  'Tell me what works and I will book something. Love to everyone.',
].join(' ');

export const MAIL_SEED: readonly SeedMessage[] = [
  {
    platform: 'email',
    id: 'mail-0',
    sender: { id: 'billing@northwind-bank.example', name: 'Northwind Bank' },
    chat: { type: 'direct', id: 'billing@northwind-bank.example' },
    kind: 'message',
    subject: 'Invoice 1987',
    text: 'Invoice 1987 is overdue. Please pay it this week.',
    agoMinutes: 2900,
  },
  {
    platform: 'email',
    id: 'mail-1',
    sender: { id: 'billing@northwind-bank.example', name: 'Northwind Bank' },
    chat: { type: 'direct', id: 'billing@northwind-bank.example' },
    kind: 'message',
    subject: 'Payment due 12 December',
    text: 'Your invoice 2041 is waiting. The payment due date is 12 December.',
    agoMinutes: 20,
  },
  {
    platform: 'email',
    id: 'mail-2',
    sender: { id: 'no-reply@parcels.example', name: 'Parcel Service' },
    chat: { type: 'direct', id: 'no-reply@parcels.example' },
    kind: 'message',
    subject: 'Your parcel is out for delivery',
    text: 'Your parcel will arrive today between 14:00 and 16:00.',
    agoMinutes: 55,
  },
  {
    platform: 'email',
    id: 'mail-3',
    sender: { id: 'news@deals.example', name: 'Weekly Deals' },
    chat: { type: 'direct', id: 'news@deals.example' },
    kind: 'message',
    subject: 'This week: 40% off everything',
    text: 'Only until Sunday. Unsubscribe at any time.',
    labels: ['Promotions'],
    agoMinutes: 120,
  },
  {
    platform: 'email',
    id: 'mail-4',
    sender: { id: 'no-reply@accounts.example', name: 'Accounts' },
    chat: { type: 'direct', id: 'no-reply@accounts.example' },
    kind: 'message',
    subject: 'Your verification code',
    text: 'Your verification code is 482913. It works for ten minutes.',
    agoMinutes: 150,
  },
  {
    platform: 'email',
    id: 'mail-5',
    sender: { id: 'alex@friends.example', name: 'Alex Kim' },
    chat: { type: 'direct', id: 'alex@friends.example' },
    kind: 'message',
    subject: 'Long overdue update',
    text: LONG_LETTER,
    agoMinutes: 300,
  },
  {
    platform: 'linkedin',
    id: 'mail-6',
    sender: { id: 'Sam Rivera', name: 'Sam Rivera' },
    chat: { type: 'direct', id: 'Sam Rivera' },
    kind: 'message',
    text: 'Hi, are you open to a quick chat about the role we discussed?',
    openLink: 'https://www.linkedin.com/messaging/',
    agoMinutes: 500,
  },
];
