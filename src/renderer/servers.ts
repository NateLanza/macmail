/** Where the known providers are, so that nobody has to look it up. */
import type { AccountKind, MailServer } from '../shared/settings.ts';

/**
 * The ending of Zoho's addresses in each of its regions. `.com` is on Zoho's own help page. `.eu`,
 * `.in`, `.com.au` and `.jp` are only on pages of others. Nothing that could be checked says how
 * the mail servers of Canada and Saudi Arabia are called: `.ca` and `.sa` follow the pattern of the
 * others, and Zoho's pages name `zohocloud.ca` for other services in Canada.
 */
export const zohoRegions = {
  com: 'United States (.com)',
  eu: 'Europe (.eu)',
  in: 'India (.in)',
  'com.au': 'Australia (.com.au)',
  jp: 'Japan (.jp)',
  ca: 'Canada (.ca)',
  sa: 'Saudi Arabia (.sa)',
} as const;
export type ZohoRegion = keyof typeof zohoRegions;

export interface Servers {
  incoming: MailServer;
  outgoing: MailServer;
}

const encrypted = (reading: string, sending: string): Servers => ({
  incoming: { host: reading, port: 993, encryption: 'immediate' },
  outgoing: { host: sending, port: 465, encryption: 'immediate' },
});

export function serversOf(
  kind: AccountKind,
  { region, isPaid }: { region: ZohoRegion; isPaid: boolean },
): Servers {
  if (kind === 'gmail') return encrypted('imap.gmail.com', 'smtp.gmail.com');
  if (kind === 'other') return encrypted('', '');
  const pro = isPaid ? 'pro' : '';
  return encrypted(`imap${pro}.zoho.${region}`, `smtp${pro}.zoho.${region}`);
}

interface PasswordHelp {
  text: string;
  link: string;
  address: string;
}

export const passwordHelp: Record<AccountKind, PasswordHelp | undefined> = {
  gmail: {
    text: 'Gmail needs an app password here, not the one you use on the web.',
    link: 'How to get one from Google',
    address: 'https://support.google.com/accounts/answer/185833',
  },
  zoho: {
    text: 'Zoho needs an app password here, not the one you use on the web.',
    link: 'How to get one from Zoho',
    address:
      'https://help.zoho.com/portal/en/kb/bigin/channels/email/articles/generate-an-app-specific-password',
  },
  other: undefined,
};
