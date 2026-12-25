import DOMPurify from 'dompurify';
import { contentId, isPictureData } from '../shared/pictures.ts';
import { cleanCss, isRemote, namesRemote } from './cleanCss.ts';

export interface CleanedHtml {
  /** A whole page, from `<html>` on. */
  html: string;
  /** How many pictures, style sheets and fonts of other computers were taken out. */
  remotePictures: number;
}

/** Forms, media, and what only a script could use. The text inside them stays. */
const unwanted = (
  'audio button canvas content datalist decorator element form input menuitem optgroup option ' +
  'output picture select shadow slot source template textarea track video'
).split(' ');

/**
 * Makes the HTML of a message safe to show and takes out everything that would be loaded from
 * elsewhere. What is taken out leaves the attribute `data-remote-picture` on its element, which
 * the frame shows as a dashed box.
 *
 * This is the first of two walls. The frame that shows the result has to hold without it.
 */
export function cleanHtml(html: string, pictures: ReadonlyMap<string, string>): CleanedHtml {
  let remotePictures = 0;
  const purify = DOMPurify(window);

  const style = (text: string) => {
    const { css, remote } = cleanCss(text, pictures);
    remotePictures += remote;
    return { css, remote };
  };

  purify.addHook('uponSanitizeElement', (node, { tagName }) => {
    if (tagName === 'style') node.textContent = style(node.textContent ?? '').css;
    if (tagName === 'link' && isStyleSheet(node as Element)) remotePictures += 1;
  });

  purify.addHook('afterSanitizeAttributes', (element) => {
    let isMarked = false;
    for (const name of ['src', 'background']) {
      const address = element.getAttribute(name);
      if (address === null) continue;
      const shown =
        pictures.get(contentId(address) ?? '') ?? (isPictureData(address) ? address : undefined);
      if (shown) element.setAttribute(name, shown);
      else element.removeAttribute(name);
      if (!shown && isRemote(address)) isMarked = true;
    }
    if (element.hasAttribute('srcset')) {
      // Other sizes of the same picture, so they do not count again.
      isMarked ||=
        !element.hasAttribute('src') && namesRemote(element.getAttribute('srcset') ?? '');
      element.removeAttribute('srcset');
    }
    if (isMarked) remotePictures += 1;

    const written = element.getAttribute('style');
    if (written !== null) {
      const { css, remote } = style(written);
      element.setAttribute('style', css);
      isMarked ||= remote > 0;
    }
    if (isMarked) element.setAttribute('data-remote-picture', '');

    const link = element.getAttribute('href');
    if (link !== null && !outsideLink(link)) element.removeAttribute('href');
  });

  return {
    html: purify.sanitize(html, {
      USE_PROFILES: { html: true },
      WHOLE_DOCUMENT: true,
      ALLOW_DATA_ATTR: false,
      FORBID_TAGS: unwanted,
      FORBID_ATTR: ['action', 'cite', 'download', 'ping', 'poster', 'target'],
    }),
    remotePictures,
  };
}

const isStyleSheet = (link: Element) =>
  /\bstylesheet\b/i.test(link.getAttribute('rel') ?? '') &&
  isRemote(link.getAttribute('href') ?? '');

/** The address in full if a mail may lead there. Relative addresses lead nowhere in a mail. */
export function outsideLink(address: string): string | undefined {
  if (!URL.canParse(address)) return undefined;
  const { protocol, href } = new URL(address);
  return ['http:', 'https:', 'mailto:'].includes(protocol) ? href : undefined;
}
