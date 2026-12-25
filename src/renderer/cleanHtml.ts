import DOMPurify from 'dompurify';
import { contentId, isPictureData } from '../shared/pictures.ts';
import { cleanCss, isRemote, namesRemote } from './cleanCss.ts';

export interface CleanedHtml {
  /** A whole page, from `<html>` on. */
  html: string;
  /** How many pictures, style sheets and fonts of other computers were taken out. */
  remotePictures: number;
}

/** The attributes of an element as they were, or the `text` of a style sheet. */
export type TakenOut = Record<string, string>;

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
 *
 * For a quote, `takenOut` is filled with what was taken out, so that it can be sent as it was. The
 * attribute then says where in it an element has its own.
 */
export function cleanHtml(
  html: string,
  pictures: ReadonlyMap<string, string>,
  takenOut?: Map<string, TakenOut>,
): CleanedHtml {
  let remotePictures = 0;
  const wholeStyles = new WeakMap<Node, string>();
  const purify = DOMPurify(window);

  const style = (text: string) => {
    const { css, remote } = cleanCss(text, pictures);
    remotePictures += remote;
    return { css, remote };
  };

  purify.addHook('uponSanitizeElement', (node, { tagName }) => {
    if (tagName === 'style') {
      const whole = node.textContent ?? '';
      const { css, remote } = style(whole);
      node.textContent = css;
      if (remote > 0) wholeStyles.set(node, whole);
    }
    if (tagName === 'link' && isStyleSheet(node as Element)) remotePictures += 1;
  });

  purify.addHook('afterSanitizeAttributes', (element) => {
    let isMarked = false;
    const taken: TakenOut = {};
    const whole = wholeStyles.get(element);
    if (whole !== undefined) taken.text = whole;
    for (const name of ['src', 'background']) {
      const address = element.getAttribute(name);
      if (address === null) continue;
      const shown =
        pictures.get(contentId(address) ?? '') ?? (isPictureData(address) ? address : undefined);
      if (shown) element.setAttribute(name, shown);
      else element.removeAttribute(name);
      if (!shown && isRemote(address)) {
        isMarked = true;
        taken[name] = address;
      }
    }
    if (element.hasAttribute('srcset')) {
      // Other sizes of the same picture, so they do not count again.
      const sizes = element.getAttribute('srcset') ?? '';
      if (!element.hasAttribute('src') && namesRemote(sizes)) {
        isMarked = true;
        taken.srcset = sizes;
      }
      element.removeAttribute('srcset');
    }
    if (isMarked) remotePictures += 1;

    const written = element.getAttribute('style');
    if (written !== null) {
      const { css, remote } = style(written);
      element.setAttribute('style', css);
      if (remote > 0) {
        isMarked = true;
        taken.style = written;
      }
    }
    if (takenOut && Object.keys(taken).length > 0) {
      const key = String(takenOut.size);
      takenOut.set(key, taken);
      element.setAttribute('data-remote-picture', key);
    } else if (isMarked) element.setAttribute('data-remote-picture', '');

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
