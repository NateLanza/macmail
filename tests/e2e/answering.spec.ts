import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import type { Options } from 'nodemailer/lib/mailer/index.js';
import { type ElectronApplication, expect, type Page, test } from 'playwright/test';
import { chooseMenuItem, cursorTo, deliver, idOf, openFolder, row } from './app.ts';
import { hostile } from './hostile.ts';
import {
  around,
  close,
  field,
  launchDemo,
  newMessage,
  other,
  own,
  paste,
  received,
  send,
  text,
  toMainWindow,
  writer,
} from './writing.ts';

let userData: string;
let app: ElectronApplication;
let window: Page;

async function launch(...args: string[]): Promise<void> {
  ({ app, window } = await launchDemo(userData, {}, ...args));
  await window.evaluate("import('app://macmail/testHooks.js')");
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openExternal = async (address) => void opened.push(address);
  });
}

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'macmail-answering-'));
});
test.afterEach(async () => {
  await app.close();
  rmSync(userData, { recursive: true, force: true });
});

const dot = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** Puts a message into the inbox of the first demo account. */
async function arrive(subject: string, content: Options): Promise<void> {
  const raw = await new MailComposer({
    from: `Sam at Work <${other}>`,
    to: `Me <${own}>`,
    subject,
    date: new Date('2026-01-05T09:00:00Z'),
    messageId: `<${subject.replaceAll(/\W/g, '-')}@studio.example>`,
    ...content,
  })
    .compile()
    .build();
  await deliver(app, 'demo-gmail', raw.toString('latin1'));
}

async function answer(subject: string, kind: 'reply' | 'reply-all' | 'forward'): Promise<Page> {
  const id = await idOf(window, 'demo-gmail', subject);
  return writer(app, () =>
    window.evaluate(([kind, id]) => macmail.answerMessage(kind, id), [kind, id] as const),
  );
}

const clean = (html: string): Promise<string> =>
  window.evaluate(`testHooks.cleanMail(${JSON.stringify(html)})`);

/** What is in the body of this HTML, with its style sheets, as the browser writes it. */
const inBody = (html: string): Promise<string> =>
  window.evaluate(`(() => {
    const { head, body } = new DOMParser().parseFromString(${JSON.stringify(html)}, 'text/html');
    return [...head.querySelectorAll('style')].map((one) => one.outerHTML).join('') + body.innerHTML;
  })()`);

/** The parts of a message that was sent: the user's own and the quotes. */
const partsOf = (html: string): Promise<{ own: string[]; quotes: string[] }> =>
  window.evaluate(`(() => {
    const { body } = new DOMParser().parseFromString(${JSON.stringify(html)}, 'text/html');
    const isQuote = (one) => one.matches('blockquote[type="cite"]');
    const all = [...body.children];
    return {
      own: all.filter((one) => !isQuote(one)).map((one) => one.outerHTML),
      quotes: all.filter(isQuote).map((one) => one.innerHTML),
    };
  })()`);

/** What cleaning should have taken out of this HTML, and in the editor also what is elsewhere. */
const leftOvers = (html: string, isShown: boolean): Promise<string[]> =>
  window.evaluate(`(() => {
    const { body } = new DOMParser().parseFromString(${JSON.stringify(html)}, 'text/html');
    const found = [];
    for (const element of body.querySelectorAll('*')) {
      const { localName } = element;
      if (/^(script|iframe|object|embed|svg|math|form|input|button|base|link|meta|video|audio)$/.test(localName)) {
        found.push(localName);
      }
      if (${isShown} && localName === 'style' && /evil/.test(element.textContent)) found.push('style');
      for (const { name, value } of element.attributes) {
        const isScript = /^on/.test(name) || /^\\W*(java|vb)script:/i.test(value);
        if (isScript || (${isShown} && name !== 'href' && /evil/.test(value))) {
          found.push(localName + ' ' + name);
        }
      }
    }
    return found;
  })()`);

/** Everything that can be pressed is what a click on it reaches, and no script ran anywhere. */
async function expectHarmless(page: Page, name: string): Promise<void> {
  const covered = await page.evaluate(`[...document.querySelectorAll('button, select, input')]
    .filter((one) => {
      const { x, y, width, height } = one.getBoundingClientRect();
      const found = document.elementFromPoint(x + width / 2, y + height / 2);
      return !found || !(one.contains(found) || found.contains(one));
    })
    .map((one) => one.outerHTML)`);
  expect(covered, name).toEqual([]);
  const isMarked = "'hacked' in window || document.documentElement.hasAttribute('hacked')";
  expect(await page.evaluate(isMarked), name).toBe(false);
  expect(await window.evaluate(isMarked), name).toBe(false);
  const inFrame = isMarked.replaceAll(/window|document\b/g, 'one.$&');
  const isFrameMarked = `[document.querySelector('iframe').contentWindow].some((one) => ${inFrame})`;
  expect(await page.evaluate(isFrameMarked), name).toBe(false);
  expect(page.url()).toBe('app://macmail/writing.html');
  const frames = page.frames().map((frame) => frame.url());
  // A frame inside the text never gets a page.
  expect(
    frames.filter((url) => !/^$|^about:|^chrome-error:/.test(url)),
    name,
  ).toEqual(['app://macmail/writing.html', 'app://macmail/writing-text.html']);
  expect(await app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual(
    [],
  );
}

const newsletter = `<html><head><style>
    .big { font-size: 30px; color: rgb(200, 0, 0) } button, main { display: none }
    td { padding: 7px } @media (max-width: 500px) { .big { font-size: 12px } }
  </style></head>
  <body bgcolor="#eeeeff" text="#112233"><table width="600" cellpadding="3"><tr>
    <td class="big" style="background-image: url(https://pictures.example/back.png)">News</td>
    <td><img src="https://pictures.example/one.png" width="20" height="10" alt="One"></td></tr>
  </table><p>See <a href="https://news.example/all">everything</a>.</p></body></html>`;

test('a reply has one quote, which is the original as cleaning leaves it', async () => {
  await launch();
  await arrive('Plain', {
    text: 'First line\n\n  indented <b>\nlast',
    inReplyTo: '<before@studio.example>',
    references: ['<start@studio.example>', '<before@studio.example>'],
  });
  let page = await answer('Plain', 'reply');
  // The cursor is in the right place from the first moment.
  await page.keyboard.type('Mine');
  await send(page);
  const plain = await received(app, 'Re: Plain');
  expect(plain.inReplyTo).toBe('<Plain@studio.example>');
  expect(plain.references).toBe(
    '<start@studio.example> <before@studio.example> <Plain@studio.example>',
  );
  const introduction = /<div>On January 5, 2026 at [^<]+, Sam at Work wrote:<\/div>/;
  let parts = await partsOf(plain.html);
  expect(parts.own).toHaveLength(1);
  expect(parts.own[0]?.replace(introduction, '#')).toBe(around('<div>Mine</div><div><br></div>#'));
  expect(parts.quotes).toHaveLength(1);
  expect(parts.quotes[0]).toContain('First line\n\n  indented &lt;b&gt;\nlast');
  expect(plain.text?.replace(/On .* wrote:/, '#').trim()).toBe(
    'Mine\n\n#\n> First line\n>\n>   indented <b>\n> last',
  );

  await arrive('News', { html: newsletter });
  page = await answer('News', 'reply');
  await expectHarmless(page, 'News');
  // The styles of the quote are in the quote, and not on what the user writes.
  const words = (some: string) => text(page).getByText(some, { exact: true });
  await page.keyboard.type('Mine');
  await expect(words('News')).toHaveCSS('color', 'rgb(200, 0, 0)');
  await expect(words('Mine')).toHaveCSS('color', 'rgb(0, 0, 0)');
  await expect(text(page).getByAltText('One')).not.toHaveAttribute('src');
  await expect(text(page).getByAltText('One')).toHaveCSS('outline-style', 'dashed');
  await send(page);
  const news = await received(app, 'Re: News');
  parts = await partsOf(news.html);
  expect(parts.quotes).toHaveLength(1);
  // What was not loaded is still in there for whoever gets it.
  expect(parts.quotes[0]).toContain('src="https://pictures.example/one.png"');
  expect(parts.quotes[0]).toContain('url(https://pictures.example/back.png)');
  expect(parts.quotes[0]).toContain('background-color: rgb(238, 238, 255)');
  expect(news.html).not.toMatch(/data-|@scope/);
  const inside = parts.quotes[0]?.replace(/<div style="background-color[^>]*>(.*)<\/div>$/s, '$1');
  expect((await inBody(await clean(inside ?? ''))).trimEnd()).toBe(
    (await inBody(await clean(newsletter))).trimEnd(),
  );
});

test('a quote takes the text color of a page along only with its ground', async () => {
  await launch();
  const looks: [string, string][] = [
    [
      'bgcolor="#000080" text="#ffffff"',
      'background-color: rgb(0, 0, 128); color: rgb(255, 255, 255);',
    ],
    [
      'bgcolor="000080" text=" FFFFFF "',
      'background-color: rgb(0, 0, 128); color: rgb(255, 255, 255);',
    ],
    [
      'bgcolor="#000000" text="#ffffff"',
      'background-color: rgb(0, 0, 0); color: rgb(255, 255, 255);',
    ],
    [
      'bgcolor="#800000" background="https://t.example/a.png" style="color: #ffffff"',
      'color: rgb(255, 255, 255); background-color: rgb(128, 0, 0);',
    ],
    [
      'bgcolor="#800000" text="#ffffff" style="background: linear-gradient(#000080, #000040)"',
      'background: linear-gradient(rgb(0, 0, 128), rgb(0, 0, 64)); color: rgb(255, 255, 255);',
    ],
    [
      'text="#ffffff" style="background-color: rgba(0, 0, 0, 0)"',
      'background-color: rgba(0, 0, 0, 0)',
    ],
    [
      'text="#ffffff" style="background: linear-gradient(rgba(0, 0, 0, 0.1), rgba(0, 0, 0, 0.1)), url(https://t.example/a.png)"',
      'background: linear-gradient(rgba(0, 0, 0, 0.1), rgba(0, 0, 0, 0.1)), none',
    ],
    [
      'bgcolor="#ffffff" text="#ffffff" background="https://t.example/a.png"',
      'background-color: rgb(255, 255, 255);',
    ],
    [
      'bgcolor="#ffffff" text="#ffffff" style="--n: navy; background: var(--n)"',
      '--n: navy; background: var(--n); color: rgb(255, 255, 255);',
    ],
    ['text="#ffffff" style="background: var(--elsewhere)"', 'background: var(--elsewhere)'],
    ['background="cid:none" text="#ffffff"', ''],
    ['bgcolor="no color" text="#ffffff"', ''],
    ['text="navy"', ''],
    ['text="#ffffff" style="background: url(cid:none)"', 'background: none'],
    ['background="cid:none" text="#ffffff" style="background: inherit"', 'background: inherit'],
    ['background="https://t.example/a.png" style="color: #ffffff"', ''],
    ['style="color: rgb(51, 51, 51)"', 'color: rgb(51, 51, 51)'],
  ];
  for (const [at, [attributes, wanted]] of looks.entries()) {
    await arrive(`Ground ${at}`, { html: `<body ${attributes}><p>Words</p></body>` });
    const page = await answer(`Ground ${at}`, 'reply');
    const style = await text(page).getByText('Words').locator('..').getAttribute('style');
    expect(style ?? '', attributes).toBe(wanted);
  }
});

test('a page whose style has a picture of another computer is sent with its colors', async () => {
  await launch();
  const own = 'margin: 0; background-image: url(https://t.example/a.png)';
  await arrive('Navy', {
    html: `<body bgcolor="#000080" text="#ffffff" style="${own}"><p>Words</p></body>`,
  });
  const page = await answer('Navy', 'reply');
  await send(page);
  const { html } = await received(app, 'Re: Navy');
  expect(html).toContain(`style="background-color: #000080; color: #ffffff; ${own}"`);
});

test('pictures inside the original stay in the quote', async () => {
  await launch();
  await arrive('Pictures', {
    html: '<p>Look: <img src="cid:one@studio.example" alt="A dot"></p>',
    attachments: [
      { filename: 'dot.png', content: dot, cid: 'one@studio.example', contentType: 'image/png' },
      { filename: 'notes.txt', content: 'Not for the reply' },
    ],
  });
  const page = await answer('Pictures', 'reply');
  const picture = text(page).getByAltText('A dot');
  await expect(picture).toHaveJSProperty('naturalWidth', 1);
  await expect(page.getByRole('region', { name: 'Attachments' })).toHaveCount(0);
  await send(page);
  const reply = await received(app, 'Re: Pictures');
  expect(reply.html).toContain('<img src="cid:one@studio.example" alt="A dot">');
  expect(reply.attachments.map(({ contentId }) => contentId)).toEqual(['<one@studio.example>']);
  expect(Buffer.from(reply.attachments[0]?.content as ArrayBuffer)).toEqual(dot);

  const forward = await answer('Pictures', 'forward');
  const files = forward.getByRole('region', { name: 'Attachments' }).getByRole('listitem');
  await expect(files).toHaveText([/notes\.txt17 bytes/]);
  // Nobody is known to send it to, so that comes first.
  await expect(field(forward, 'To')).toBeFocused();
  await forward.keyboard.type(other);
  await send(forward);
  const passedOn = await received(app, 'Fwd: Pictures');
  expect(passedOn.attachments.map(({ filename }) => filename)).toEqual(['dot.png', 'notes.txt']);
  expect((await partsOf(passedOn.html)).own[0]).toMatch(
    /Begin forwarded message:.*From: Sam at Work &lt;alex@studio\.example&gt;.*Date: January 5, 2026.*Subject: Pictures.*To: Me &lt;alex@gmail-like\.test&gt;/,
  );
});

test('answers to hostile messages do nothing, and quote what is left of them', async () => {
  const log = join(userData, 'network.json');
  await launch(`--log-net-log=${log}`);
  for (const [index, { name, html }] of hostile.entries()) {
    const subject = `Sample ${index}`;
    await arrive(subject, { html });
    const page = await answer(subject, 'reply');
    await page.keyboard.type('Mine');
    for (const link of await text(page).locator('a').all()) {
      await link.click({ force: true, timeout: 300 }).catch(() => {});
    }
    await expectHarmless(page, name);
    expect(await leftOvers(await text(page).innerHTML(), true), name).toEqual([]);
    await send(page);
    const { html: sent } = await received(app, `Re: ${subject}`);
    const { own, quotes } = await partsOf(sent);
    expect(own, name).toHaveLength(1);
    expect(own[0], name).toContain('<div>Mine</div>');
    expect(quotes, name).toHaveLength(1);
    expect(await leftOvers(quotes[0] ?? '', false), name).toEqual([]);
    // Cleaning it once more finds nothing to take away but what would be loaded from elsewhere.
    const again = (await inBody(await clean(quotes[0] ?? ''))).trim();
    // The message ended with a line break.
    const once = (await inBody(await clean(`${html}\n`))).trim();
    expect(again.replace(/^<div style=[^>]*>|<\/div>$/g, ''), name).toBe(
      once.replace(/^<div style=[^>]*>|<\/div>$/g, ''),
    );
  }
  await app.close();
  const { events } = JSON.parse(readFileSync(log, 'utf8')) as { events: unknown[] };
  const contacted =
    JSON.stringify(events).match(/\b(?:https?|wss?|ftp):\/\/[^"/\\]+|[\w-]+\.evil\.test/g) ?? [];
  expect(contacted).toEqual([]);
  await launch();
});

test('the frame of the text runs nothing, even when nothing has cleaned it', async () => {
  const log = join(userData, 'network.json');
  await launch(`--log-net-log=${log}`);
  const page = await newMessage(app, window);
  const stoppedBy = new Set<string | undefined>();
  page.on('requestfailed', (request) => stoppedBy.add(request.failure()?.errorText));
  for (const { name, html } of hostile) {
    await page.evaluate(
      `document.querySelector('iframe').contentDocument.body.innerHTML = ${JSON.stringify(html)}`,
    );
    for (const link of await page.frameLocator('iframe').locator('a').all()) {
      await link.click({ force: true, timeout: 300 }).catch(() => {});
    }
    // Long enough for a script, a refresh or a request.
    await page.waitForTimeout(150);
    await expectHarmless(page, name);
  }
  await app.close();
  const { events } = JSON.parse(readFileSync(log, 'utf8')) as { events: unknown[] };
  expect(JSON.stringify(events).match(/evil\.test/g) ?? []).toEqual([]);
  // The filter in the main process would stop them too, but the policy of the frame comes first.
  expect([...stoppedBy]).toContain('csp');
  expect([...stoppedBy]).not.toContain('net::ERR_BLOCKED_BY_CLIENT');
  await launch();
});

test('Reply All goes to everyone but the user', async () => {
  await launch();
  await arrive('Everyone', {
    text: 'Hello all',
    to: `Me <${own}>, Kim Example <kim@example.com>`,
    cc: `robin@example.com, ${own.toUpperCase()}`,
  });
  const page = await answer('Everyone', 'reply-all');
  const names = (label: string) =>
    page.getByRole('group', { name: label, exact: true }).locator('.recipient-name');
  await expect(names('To:')).toHaveText(['Sam at Work']);
  await expect(names('Cc:')).toHaveText(['Kim Example', 'robin@example.com']);
  await expect(field(page, 'Subject')).toHaveValue('Re: Everyone');
});

test('a quote can be cut and edited, and undone', async () => {
  await launch();
  await arrive('Cut', {
    html: '<p style="color: red">One</p><p>Two <img src="https://a.example/1.png"></p>',
  });
  const page = await answer('Cut', 'reply');
  await text(page).getByText('One').click();
  await page.keyboard.press(cursorTo.lineEnd);
  await page.keyboard.type(' more');
  await paste(app, { html: '<p><b>Pasted</b></p>' });
  await send(page);
  const { quotes } = await partsOf((await received(app, 'Re: Cut')).html);
  expect(quotes.map((one) => one.trim())).toEqual([
    '<p style="color: red">One morePasted<br></p><p>Two <img src="https://a.example/1.png"></p>',
  ]);
});

test('every way to answer a message opens a window for it', async () => {
  await launch();
  await arrive('Ways', { text: 'Hello' });
  await row(window, 'Ways').click();
  const isFor = async (page: Page, subject: string) => {
    await expect(field(page, 'Subject')).toHaveValue(subject);
    await close(app, page);
  };
  await isFor(
    await writer(app, () => window.getByRole('button', { name: 'Reply', exact: true }).click()),
    'Re: Ways',
  );
  await isFor(
    await writer(app, () => window.getByRole('button', { name: 'Forward' }).click()),
    'Fwd: Ways',
  );
  await toMainWindow(app);
  await isFor(await writer(app, () => chooseMenuItem(app, 'Reply All')), 'Re: Ways');
  const page = await writer(app, () => window.getByRole('button', { name: 'New Message' }).click());
  // It is from the account that is shown.
  const from = page.getByRole('combobox', { name: 'From:' });
  await expect(from.locator('option:checked')).toContainText(own);
  await expect(field(page, 'To')).toBeFocused();
  await close(app, page);

  const first = await newMessage(app, window);
  await field(first, 'To').fill(other);
  await field(first, 'Subject').fill('Once more');
  await first.keyboard.press('Enter');
  await first.keyboard.type('The text');
  await send(first);
  await toMainWindow(app);
  await openFolder(window, 'demo-gmail', 'Sent');
  await row(window, 'Once more').click();
  const again = await writer(app, () => chooseMenuItem(app, 'Send Again'));
  await expect(field(again, 'Subject')).toHaveValue('Once more');
  await expect(text(again)).toHaveText('The text');
  await send(again);
});
