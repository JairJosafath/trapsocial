/**
 * What the mail linking screen knows about the usual providers: where their
 * IMAP server is and how the owner gets an app password. Linking is always
 * IMAP over TLS with an app password (docs/api.md, "Linking").
 */

export interface MailProvider {
  id: string;
  name: string;
  /** Address domains that belong to this provider. */
  domains: readonly string[];
  host: string;
  port: number;
  /** Steps for the owner, in order. */
  howTo: readonly string[];
  /** Something the owner should know before trying. */
  caution?: string;
}

export const MAIL_PROVIDERS: readonly MailProvider[] = [
  {
    id: 'gmail',
    name: 'Gmail',
    domains: ['gmail.com', 'googlemail.com'],
    host: 'imap.gmail.com',
    port: 993,
    howTo: [
      'Turn on 2-Step Verification in your Google Account, under Security.',
      'Open myaccount.google.com/apppasswords and create an app password named SocialTrap.',
      'Paste the 16 characters here. Your normal Google password will not work.',
    ],
  },
  {
    id: 'icloud',
    name: 'iCloud Mail',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    host: 'imap.mail.me.com',
    port: 993,
    howTo: [
      'Sign in at account.apple.com and open Sign-In and Security.',
      'Choose App-Specific Passwords and create one named SocialTrap.',
      'Paste it here. If it is refused, open Advanced and use only the part before the @ as the login name.',
    ],
  },
  {
    id: 'outlook',
    name: 'Outlook and Hotmail',
    domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
    host: 'outlook.office365.com',
    port: 993,
    howTo: [
      'Turn on two-step verification at account.microsoft.com, under Security.',
      'Under Advanced security options, create an app password.',
      'Paste it here.',
    ],
    caution:
      'Microsoft is switching personal accounts away from app passwords. If linking is refused, this account cannot be linked yet.',
  },
  {
    id: 'yahoo',
    name: 'Yahoo Mail',
    domains: ['yahoo.com', 'ymail.com'],
    host: 'imap.mail.yahoo.com',
    port: 993,
    howTo: [
      'Open your Yahoo account security page.',
      'Choose Generate app password and name it SocialTrap.',
      'Paste it here.',
    ],
  },
  {
    id: 'fastmail',
    name: 'Fastmail',
    domains: ['fastmail.com', 'fastmail.fm'],
    host: 'imap.fastmail.com',
    port: 993,
    howTo: [
      'In Fastmail, open Settings, then Privacy and Security, then App passwords.',
      'Create one with read-only access to mail (IMAP).',
      'Paste it here.',
    ],
  },
];

export const OTHER_PROVIDER_HOW_TO: readonly string[] = [
  'Ask your mail provider for its IMAP server name and port (usually 993).',
  'If the provider offers app passwords, create one for SocialTrap; otherwise use your mail password.',
  'Open Advanced below and fill in the server.',
];

/** The provider an address belongs to, by its domain. */
export function providerFor(address: string): MailProvider | undefined {
  const domain = address.trim().toLowerCase().split('@')[1];
  if (!domain) return undefined;
  return MAIL_PROVIDERS.find((provider) => provider.domains.includes(domain));
}

/** Good enough to catch a typo before a command is sent; the mail server has the last word. */
export function looksLikeAddress(address: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address.trim());
}

/** `06 12 34 56 78` or `+31 6 1234 5678` → `+31612345678`; undefined when it cannot be one. */
export function toInternationalNumber(input: string): string | undefined {
  const compact = input.replace(/[\s().-]/g, '');
  const withPlus = compact.startsWith('00') ? `+${compact.slice(2)}` : compact;
  return /^\+\d{8,15}$/.test(withPlus) ? withPlus : undefined;
}
