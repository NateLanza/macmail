import PostalMime from 'postal-mime';

export interface ReadableText {
  body: string;
  /** Their names, one on each line. */
  attachments: string;
}

/** What a person reads in a message, for searching. Throws when the message cannot be parsed. */
export async function readText(source: Uint8Array, mostCharacters: number): Promise<ReadableText> {
  const parser = new PostalMime({ forceRfc822Attachments: true });
  const { attachments } = await parser.parse(source);
  // The library's own `text` holds the addresses of links when a message has an HTML part and a
  // plain one that is not its alternative, such as the footer of a mailing list. The parts it was
  // made from are not in the library's types.
  const { textMap } = parser as unknown as { textMap: Map<unknown, TextPart> };
  const join = (parts: { value: string }[] = []) => parts.map(({ value }) => value).join('\n');
  const texts = [...textMap.values()].map(({ plain, html }) => {
    const text = join(plain);
    return text.trim() ? text : htmlToText(join(html), mostCharacters);
  });
  return {
    body: texts.join('\n').slice(0, mostCharacters),
    attachments: attachments.flatMap(({ filename }) => filename ?? []).join('\n'),
  };
}

/** One part of a message that has text, in the forms the sender gave it. */
interface TextPart {
  plain?: { value: string }[];
  html?: { value: string }[];
}

/** Tags that can stand inside a word. At any other a word ends. */
const inline = new Set(
  (
    'a abbr acronym b bdi bdo big cite code del dfn em font i ins kbd label mark nobr q s samp ' +
    'small span strike strong sub sup tt u var wbr'
  ).split(' '),
);
/** Elements whose content nobody sees. */
const unseen = new Set(['script', 'style', 'title']);

/**
 * The text of an HTML part, for searching only: it is not safe to show. It goes through the HTML
 * once and never back, so that no message can make it slow. Like a browser, it takes everything
 * after an unclosed comment, tag or script for a part of it.
 */
export function htmlToText(html: string, mostCharacters: number): string {
  let text = '';
  let at = 0;
  while (at < html.length && text.length < mostCharacters) {
    const open = html.indexOf('<', at);
    const end = open < 0 ? html.length : open;
    text += decodeEntities(html.slice(at, end));
    if (open < 0) break;
    if (html.startsWith('<!--', open)) {
      // A comment can be as short as `<!-->`.
      at = after(html, '-->', open + 2);
      continue;
    }
    tagName.lastIndex = open;
    const [start, slash, name = ''] = tagName.exec(html) ?? [];
    if (start === undefined) {
      const isMarkup = /[!?/]/.test(html.charAt(open + 1));
      if (!isMarkup) text += '<';
      at = isMarkup ? after(html, '>', open) : open + 1;
      continue;
    }
    const tag = name.toLowerCase();
    at = endOfTag(html, open + start.length);
    if (!inline.has(tag)) text += ' ';
    if (slash === '' && unseen.has(tag)) {
      const close = new RegExp(`</${tag}(?=[\\s/>])`, 'gi');
      close.lastIndex = at;
      at = close.exec(html)?.index ?? html.length;
    }
  }
  return text.slice(0, mostCharacters);
}

const tagName = /<(\/?)([a-z][^\s/>]*)/iy;

function after(html: string, end: string, from: number): number {
  const index = html.indexOf(end, from);
  return index < 0 ? html.length : index + end.length;
}

/** The end of a tag, past any `>` inside a quoted value. */
function endOfTag(html: string, from: number): number {
  const stop = /[>=]/g;
  const value = /\s*(?:(["'])|[^\s>]*)/y;
  stop.lastIndex = from;
  for (;;) {
    const found = stop.exec(html);
    if (!found) return html.length;
    if (found[0] === '>') return stop.lastIndex;
    value.lastIndex = stop.lastIndex;
    const quote = value.exec(html)?.[1];
    stop.lastIndex = quote ? after(html, quote, value.lastIndex) : value.lastIndex;
  }
}

/** Accents by the end of an entity's name: `&eacute;` is an e with an acute. */
const accents: Record<string, string> = {
  acute: '\u0301',
  breve: '\u0306',
  caron: '\u030c',
  cedil: '\u0327',
  circ: '\u0302',
  dot: '\u0307',
  dblac: '\u030b',
  grave: '\u0300',
  macr: '\u0304',
  ogon: '\u0328',
  ring: '\u030a',
  tilde: '\u0303',
  uml: '\u0308',
};
const accented = new RegExp(`^([a-z])(${Object.keys(accents).join('|')})$`, 'i');
const letters = new Map(
  Object.entries({
    aelig: 'æ',
    dstrok: 'đ',
    eth: 'ð',
    imath: 'ı',
    lstrok: 'ł',
    oelig: 'œ',
    oslash: 'ø',
    szlig: 'ß',
    thorn: 'þ',
    alpha: 'α',
    beta: 'β',
    gamma: 'γ',
    delta: 'δ',
    epsilon: 'ε',
    zeta: 'ζ',
    eta: 'η',
    theta: 'θ',
    iota: 'ι',
    kappa: 'κ',
    lambda: 'λ',
    mu: 'μ',
    nu: 'ν',
    xi: 'ξ',
    omicron: 'ο',
    pi: 'π',
    rho: 'ρ',
    sigma: 'σ',
    sigmaf: 'ς',
    tau: 'τ',
    upsilon: 'υ',
    phi: 'φ',
    chi: 'χ',
    psi: 'ψ',
    omega: 'ω',
  }),
);
const windows1252 = new TextDecoder('windows-1252');

/** Only letters matter here. Every other sign ends a word, whatever it is, so it becomes a space. */
function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#x([\da-f]+)|([a-z][a-z\d]*))(;?)/gi,
    (entity, decimal, hex, name, end) => {
      if (name === undefined) {
        const code = decimal ? Number.parseInt(decimal, 10) : Number.parseInt(hex, 16);
        // Browsers read these as Windows characters, which is what the sender meant.
        if (code >= 0x80 && code < 0xa0) return windows1252.decode(Uint8Array.of(code));
        return code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
      }
      const [, letter, accent = ''] = accented.exec(name) ?? [];
      if (letter) return letter + accents[accent.toLowerCase()];
      const known = letters.get(name.toLowerCase());
      if (known) return known;
      if (name === 'shy') return '';
      return end || name === 'nbsp' ? ' ' : entity;
    },
  );
}
