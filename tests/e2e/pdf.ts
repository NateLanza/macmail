import { inflateSync } from 'node:zlib';

/**
 * The text of each page of a PDF that Chromium made. It reads only what Chromium writes: each
 * object by itself, and text as numbers of signs that a table of the font turns into letters.
 * `colors` has those that anything is filled with, as red, green and blue from 0 to 1.
 */
export function pdfPages(content: Buffer): { text: string; pictures: number; colors: string[] }[] {
  const objects = new Map<string, string>();
  for (const [, id = '', body = ''] of content
    .toString('latin1')
    .matchAll(/(?:^|\n)(\d+) 0 obj\n(.*?)\nendobj/gs)) {
    objects.set(id, body);
  }
  /** The plain content of an object that has a stream. */
  const stream = (id = ''): string => {
    const [start = '', head = '', length = ''] =
      /^(.*?\/Length (\d+).*?)stream\r?\n/s.exec(objects.get(id) ?? '') ?? [];
    const bytes = (objects.get(id) ?? '').slice(start.length, start.length + Number(length));
    if (!head.includes('/FlateDecode')) return bytes;
    return inflateSync(Buffer.from(bytes, 'latin1')).toString('latin1');
  };
  const letters = (font: string): Map<number, string> => {
    const [, table] = /\/ToUnicode (\d+) 0 R/.exec(objects.get(font) ?? '') ?? [];
    const signs = table ? stream(table) : '';
    const found = new Map<number, string>();
    const text = (hex: string) => Buffer.from(hex, 'hex').swap16().toString('utf16le');
    for (const [, part = ''] of signs.matchAll(/beginbfchar(.*?)endbfchar/gs)) {
      for (const [, sign = '', to = ''] of part.matchAll(/<(\w+)> <(\w+)>/g)) {
        found.set(Number.parseInt(sign, 16), text(to));
      }
    }
    for (const [, part = ''] of signs.matchAll(/beginbfrange(.*?)endbfrange/gs)) {
      for (const [, first = '', last = '', to = ''] of part.matchAll(/<(\w+)> <(\w+)> <(\w+)>/g)) {
        const start = Number.parseInt(first, 16);
        for (let sign = start; sign <= Number.parseInt(last, 16); sign += 1) {
          found.set(sign, String.fromCharCode(Number.parseInt(to, 16) + sign - start));
        }
      }
    }
    return found;
  };

  return [...objects.values()]
    .filter((body) => /\/Type \/Page\b/.test(body))
    .map((page) => {
      const [, fonts = ''] = /\/Font <<(.*?)>>/s.exec(page) ?? [];
      const byName = new Map(
        [...fonts.matchAll(/\/(\w+) (\d+) 0 R/g)].map(([, name = '', id = '']) => {
          // Fonts that hold all signs count them with two bytes, and others with one.
          const width = objects.get(id)?.includes('/Type0') ? 4 : 2;
          return [name, { width, letters: letters(id) }];
        }),
      );
      const [, drawing] = /\/Contents (\d+) 0 R/.exec(page) ?? [];
      let text = '';
      let font: { width: number; letters: Map<number, string> } | undefined;
      for (const [, name, hex] of stream(drawing).matchAll(/\/(\w+) [\d.]+ Tf|<([\dA-F]+)>/g)) {
        if (name) font = byName.get(name);
        for (let at = 0; hex && font && at < hex.length; at += font.width) {
          text += font.letters.get(Number.parseInt(hex.slice(at, at + font.width), 16)) ?? '?';
        }
      }
      // Some fonts have one sign for letters such as “fi”, so it depends on the computer.
      text = text.replace(/[\ufb00-\ufb06]/g, (sign) => sign.normalize('NFKC'));
      const colors = [...stream(drawing).matchAll(/([\d.]+ [\d.]+ [\d.]+) rg\b/g)];
      return {
        text,
        pictures: [...stream(drawing).matchAll(/\/X\d+ Do/g)].length,
        colors: colors.map(([, color = '']) => color),
      };
    });
}
