import type { PastingChoices } from '../shared/pasting.ts';
import { cleanHtml } from './cleanHtml.ts';
import { cleanPaste } from './cleanPaste.ts';

/** Cleans a paste and says what the result is made of. tests/e2e/pasting.spec.ts explains it. */
function clean(html: string, choices: PastingChoices) {
  const start = performance.now();
  const fragment = cleanPaste(html, choices);
  const milliseconds = performance.now() - start;
  const parts = new Set<string>();
  for (const element of fragment.querySelectorAll('*')) {
    parts.add(element.localName);
    for (const { name } of element.attributes) {
      if (name !== 'style') parts.add(`${element.localName}[${name}]`);
    }
    if (element instanceof HTMLElement) {
      for (const property of element.style) parts.add(`style: ${property}`);
    }
  }
  const holder = document.createElement('div');
  holder.append(fragment);
  const written = holder.innerHTML;
  const again = new DOMParser().parseFromString(written, 'text/html').body.innerHTML;
  return { html: written, parts: [...parts].sort(), isStable: again === written, milliseconds };
}

/** What a quote of this HTML may have in it. */
const cleanMail = (html: string) => cleanHtml(html, new Map()).html;

/** The same message for a dark window. */
const darkMail = (html: string) => cleanHtml(html, new Map(), undefined, true).html;

/**
 * A script of its own that only a build with `--test-hooks` has. The whole-app tests load it into
 * a window, to try what needs a page but has no window yet.
 */
Object.assign(globalThis, { testHooks: { clean, cleanMail, darkMail } });
