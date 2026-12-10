import type { RuleInput } from './settings.js';

/**
 * The rules onboarding offers to switch on and edit (design 5.9, step 10).
 * They are suggestions the app shows; nothing is stored until the owner
 * creates one through the API. All start switched off.
 */
export const STARTER_RULES: readonly RuleInput[] = [
  {
    name: 'Payment reminders',
    enabled: false,
    match: 'all',
    conditions: [
      { field: 'platform', op: 'is', value: 'email' },
      {
        field: 'text',
        op: 'containsAny',
        value: ['payment due', 'overdue', 'invoice', 'final reminder'],
      },
    ],
  },
  {
    name: 'Sign-in codes',
    enabled: false,
    match: 'any',
    conditions: [
      {
        field: 'subject',
        op: 'containsAny',
        value: ['verification code', 'security code', 'sign-in code', 'one-time'],
      },
      {
        field: 'text',
        op: 'matches',
        value: '\\b(verification|security|login|sign-in) code\\b.{0,40}\\b\\d{4,8}\\b',
      },
    ],
  },
  {
    name: 'Deliveries today',
    enabled: false,
    match: 'all',
    conditions: [
      { field: 'platform', op: 'is', value: 'email' },
      {
        field: 'subject',
        op: 'containsAny',
        value: ['out for delivery', 'arriving today', 'ready for pickup'],
      },
    ],
  },
];
