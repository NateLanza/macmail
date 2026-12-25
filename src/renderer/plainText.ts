/** Web and mail addresses in a text. Nothing in it can match the same place in many ways. */
const addresses =
  /(?<web>(?<![\p{L}\p{N}])(?:https?:\/\/|www\.)[^\s<>"“”„«»]+)|(?<mail>(?<![\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-])[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,8}\p{L}{2,63})/giu;

/** A plain text as HTML that keeps its line breaks and spaces and turns addresses into links. */
export function textToHtml(text: string): string {
  let html = '';
  let at = 0;
  for (const found of text.matchAll(addresses)) {
    const { web, mail = '' } = found.groups ?? {};
    const shown = web ? withoutEnding(web) : mail;
    const isBare = web !== undefined && /^www\./i.test(web);
    const link = web ? (isBare ? `http://${shown}` : shown) : `mailto:${shown}`;
    html += `${escapeHtml(text.slice(at, found.index))}<a href="${escapeHtml(link)}">${escapeHtml(shown)}</a>`;
    at = found.index + shown.length;
  }
  return `<div style="white-space: pre-wrap">${html}${escapeHtml(text.slice(at))}</div>`;
}

/** The signs that end a sentence are not a part of the address before them. */
function withoutEnding(address: string): string {
  let end = address.length;
  let open = 0;
  for (const sign of address) {
    if (sign === '(') open += 1;
    if (sign === ')') open -= 1;
  }
  for (; end > 0; end -= 1) {
    const last = address.charAt(end - 1);
    if (last === ')' && open < 0) open += 1;
    else if (!/[.,;:!?'’*_\]}]/.test(last)) break;
  }
  return address.slice(0, end);
}

const escapeHtml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
