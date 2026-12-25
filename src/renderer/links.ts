import { isAddress } from '../shared/address.ts';
import { outsideLink } from './cleanHtml.ts';

/** The address that somebody means who types `example.com` or a mail address. */
export function readLink(typed: string): string | undefined {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return undefined;
  if (isAddress(text)) return outsideLink(`mailto:${text}`);
  // `example.com:8080` looks as if it had a scheme.
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return outsideLink(text);
  return text.includes('.') ? outsideLink(`https://${text}`) : undefined;
}
