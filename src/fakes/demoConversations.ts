import type { Conversation, DemoMessage } from './demoMail.ts';
import type { Person } from './mime.ts';

export const gmailUser: Person = { name: 'Alex Marlow', address: 'alex@gmail-like.test' };
export const zohoUser: Person = { name: 'Alex Marlow', address: 'alex@studio.example' };

const mara: Person = { name: 'Mara Lindqvist', address: 'mara@example.com' };
const tomas: Person = { name: 'Tomás Ibarra', address: 'tomas@harbour.example' };
const yoko: Person = { name: '田中 陽子', address: 'yoko@kiln.example' };
const oleg: Person = { name: 'Олег Сидоренко', address: 'oleg@ferry.test' };
const nour: Person = { name: 'نور حداد', address: 'nour@garden.example' };
const priya: Person = { name: 'Priya Raman', address: 'priya@studio.example' };
const jonas: Person = { name: 'Jonas Weiß', address: 'jonas@print-works.example' };
const lena: Person = { name: 'Lena Okafor', address: 'lena@harbour.example' };
const ferry: Person = { name: 'Island Ferries', address: 'bookings@ferry.test' };
const shop: Person = { name: 'Paper & Thread', address: 'orders@paper-thread.example' };
const library: Person = { name: 'Town Library', address: 'desk@library.example' };
const weekly: Person = { name: 'Harbour Weekly', address: 'news@harbour.example' };
const digest: Person = { name: 'Type Digest', address: 'digest@type.example' };
const prints: Person = { name: 'Small Press Prints', address: 'news@small-press.example' };
const hosting: Person = { name: 'Cloudberry Hosting', address: 'billing@cloudberry.example' };
const prize: Person = { name: 'PRIZE OFFICE', address: 'winner@lucky.test' };

/** A blue square of one pixel. */
const picture = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==',
  'base64',
);
const table = Buffer.from('item,amount\r\npaper,120\r\ntwine,35\r\npostage,18\r\n');
const calendar = Buffer.from(
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Island Ferries//EN\r\nEND:VCALENDAR\r\n',
);

/** A newsletter that came every week, the newest one unread. */
function everyWeek(
  from: Person,
  title: string,
  firstHoursAgo: number,
  topics: readonly string[],
): Conversation[] {
  return topics.map((topic, week) => ({
    subject: `${title}: ${topic}`,
    others: [],
    place: week < 3 ? 'inbox' : 'archive',
    messages: [
      {
        from,
        hoursAgo: firstHoursAgo + week * 7 * 24,
        unread: week === 0,
        text: `${topic}\n\nThis week in short, and what is coming up next.`,
        html: `<h1>${topic}</h1><p>This week in short, and <a href="https://news.example/${week}">what is coming up next</a>.</p>`,
      },
    ],
  }));
}

const one = (
  subject: string,
  message: DemoMessage,
  rest: Partial<Omit<Conversation, 'messages'>> = {},
): Conversation => ({ subject, others: [], ...rest, messages: [message] });

export const gmailConversations: readonly Conversation[] = [
  {
    subject: 'Walk on Saturday?',
    others: [mara, tomas],
    messages: [
      { from: mara, hoursAgo: 30, text: 'The forecast looks good. Shall we do the cliff path?' },
      { from: tomas, hoursAgo: 28, text: 'Count me in. I can bring lunch.' },
      { from: gmailUser, hoursAgo: 27, text: 'Yes! I will take the early bus.' },
      { from: mara, hoursAgo: 2, text: 'Then we meet at nine by the lighthouse.', unread: true },
      { from: tomas, hoursAgo: 0.5, text: 'Nine it is. Bring a coat.', unread: true },
    ],
  },
  {
    subject: '来月の陶芸教室について',
    others: [yoko],
    messages: [
      {
        from: yoko,
        hoursAgo: 75,
        text: 'こんにちは。来月の教室は第二土曜日です。ご参加いただけますか。',
      },
      { from: gmailUser, hoursAgo: 70, text: 'はい、ぜひ参加します。ありがとうございます。' },
      {
        from: yoko,
        hoursAgo: 5,
        text: '写真を送ります。お楽しみに。',
        files: [{ name: 'kiln.png', type: 'image/png', content: picture }],
        unread: true,
      },
    ],
  },
  {
    subject: 'Билеты на паром',
    others: [oleg],
    labels: ['Travel'],
    messages: [
      { from: oleg, hoursAgo: 200, text: 'Привет! Я нашёл билеты на пятницу. Брать?' },
      { from: gmailUser, hoursAgo: 198, text: 'Привет! Да, бери, пожалуйста.' },
      { from: oleg, hoursAgo: 190, text: 'Готово. Отплываем в восемь утра.', flagged: true },
    ],
  },
  one(
    'Your booking: Friday 08:00',
    {
      from: ferry,
      hoursAgo: 189,
      text: 'Two foot passengers, Friday at 08:00. Please be at the pier 20 minutes early.',
      html: '<h2>Friday 08:00</h2><p>Two foot passengers. Please be at the pier <b>20 minutes early</b>.</p>',
      files: [{ name: 'sailing.ics', type: 'text/calendar', content: calendar }],
      flagged: true,
    },
    { labels: ['Travel', 'Receipts'] },
  ),
  one(
    'Your order is on its way',
    {
      from: shop,
      hoursAgo: 50,
      text: 'We sent your paper and twine today.',
      html: '<table><tr><td>Paper</td><td>120</td></tr><tr><td>Twine</td><td>35</td></tr></table>',
      files: [{ name: 'order.csv', type: 'text/csv', content: table }],
    },
    { labels: ['Receipts'] },
  ),
  one(
    'Receipt for your order',
    { from: shop, hoursAgo: 96, text: 'Thank you for your order. The total was 173.' },
    { place: 'archive', labels: ['Receipts'] },
  ),
  {
    subject: 'وصفة خبز الزعتر',
    others: [nour],
    messages: [
      { from: nour, hoursAgo: 120, text: 'مرحبا! هذه وصفة الخبز التي سألت عنها.', flagged: true },
      { from: gmailUser, hoursAgo: 110, text: 'Thank you! I will bake it on Sunday.' },
    ],
  },
  one('A book you reserved is here', {
    from: library,
    hoursAgo: 8,
    text: '"Knots and How to Tie Them" is waiting at the desk until the end of next week.',
    unread: true,
  }),
  one(
    'Your library card was renewed',
    { from: library, hoursAgo: 900, text: 'Your card is valid for another year.' },
    { place: 'archive' },
  ),
  {
    subject: 'Moving the piano',
    others: [lena, tomas],
    place: 'archive',
    messages: [
      { from: lena, hoursAgo: 1100, text: 'Does anyone know four strong people?' },
      { from: tomas, hoursAgo: 1098, text: 'I know three, and I am free on Sunday.' },
      { from: gmailUser, hoursAgo: 1090, text: 'That makes four with me.' },
      { from: lena, hoursAgo: 1080, text: 'You are wonderful. There will be cake.' },
    ],
  },
  {
    subject: 'Garden plan',
    others: [nour, mara],
    messages: [
      {
        from: nour,
        hoursAgo: 340,
        text: '- beans by the wall\n- herbs near the door\n- a bench in the shade',
        html: '<ul><li>beans by the wall</li><li>herbs near the door</li><li>a bench in the shade</li></ul>',
      },
      { from: mara, hoursAgo: 330, text: 'I have a spare bench. It needs paint.' },
      { from: gmailUser, hoursAgo: 320, text: 'I have paint. It needs a bench.' },
    ],
  },
  {
    subject: 'Photos from the regatta',
    others: [tomas],
    place: 'archive',
    messages: [
      {
        from: tomas,
        hoursAgo: 1500,
        text: 'Two for now, the rest when I am home.',
        files: [
          { name: 'start.png', type: 'image/png', content: picture },
          { name: 'finish.png', type: 'image/png', content: picture },
        ],
      },
      { from: gmailUser, hoursAgo: 1490, text: 'The second one is going on my wall.' },
    ],
  },
  one('Quiz night moves to Thursday', {
    from: lena,
    hoursAgo: 20,
    text: 'The hall is taken on Wednesday, so we meet a day later. Same time, same terrible jokes.',
    cc: [mara],
    unread: true,
  }),
  one(
    'Notes for the speech',
    { from: gmailUser, hoursAgo: 12, text: 'Thank everyone. Keep it short. Mention the boat.' },
    { place: 'drafts', others: [lena] },
  ),
  one(
    'Re: Bicycle for sale',
    { from: gmailUser, hoursAgo: 60, text: 'Is it still available? I could come by on' },
    { place: 'drafts', others: [jonas] },
  ),
  one(
    'YOU HAVE WON',
    {
      from: prize,
      hoursAgo: 15,
      text: 'Claim your prize today.',
      html: '<p style="font-size:40px">Claim your <a href="https://lucky.test/claim">prize</a> today.</p>',
      unread: true,
    },
    { place: 'spam' },
  ),
  one(
    'Last warning about your prize',
    { from: prize, hoursAgo: 90, text: 'You have not claimed your prize yet.', unread: true },
    { place: 'spam' },
  ),
  one(
    'Sale ends tonight',
    { from: shop, hoursAgo: 160, text: 'Everything blue is half price.' },
    { place: 'trash' },
  ),
  one(
    'Old parking permit',
    { from: library, hoursAgo: 400, text: 'Your permit has ended. You can throw it away.' },
    { place: 'trash' },
  ),
  ...everyWeek(weekly, 'Harbour Weekly', 26, [
    'The ferry gets a new coat of paint',
    'Seals are back at the breakwater',
    'Market day moves to the square',
    'A short history of the lighthouse',
    'Who feeds the harbour cat?',
    'Tide tables for the spring',
    'The choir looks for a bass',
    'Storm takes the old jetty',
    'Fishing nets turned into bags',
    'The bakery opens on Sundays',
    'Winter swimming for beginners',
    'A new bell for the chapel',
  ]),
  ...everyWeek(digest, 'Type Digest', 100, [
    'Numbers that line up',
    'Why the long s went away',
    'Reading in the dark',
    'Small capitals, large opinions',
    'Letters cut in stone',
    'The width of a dash',
    'Hand-painted signs',
    'Ink traps explained',
    'One alphabet, two directions',
    'Borrowed punctuation',
  ]),
];

/** Its pictures are on the web server at this address, and not in the message. */
export const picturesFrom = (address: string): Conversation =>
  one('New prints this month', {
    from: prints,
    hoursAgo: 60,
    text: 'Three new prints are in the shop: a poster, a set of cards and a banner.',
    html:
      `<img src="${address}/banner.png" width="600" height="160" alt="">` +
      '<h2>Three new prints</h2><p>A poster, a set of cards and a banner. All of them are ' +
      'printed by hand.</p>' +
      `<p><img src="${address}/poster.png" width="180" height="240" alt="The poster"> ` +
      `<img src="${address}/cards.png" width="180" height="240" alt="The cards"></p>`,
  });

export const zohoConversations: readonly Conversation[] = [
  {
    subject: 'Poster proofs',
    others: [jonas, priya],
    messages: [
      {
        from: jonas,
        hoursAgo: 52,
        text: 'The first proof is attached. The blue came out darker than on screen.',
        files: [{ name: 'proof-1.png', type: 'image/png', content: picture }],
      },
      { from: priya, hoursAgo: 49, text: 'I like the darker blue. Can the title be larger?' },
      { from: zohoUser, hoursAgo: 48, text: 'Agreed on both. Let us see a second proof.' },
      {
        from: jonas,
        hoursAgo: 3,
        text: 'Here is the second one.',
        files: [{ name: 'proof-2.png', type: 'image/png', content: picture }],
        unread: true,
      },
      { from: priya, hoursAgo: 1, text: 'Perfect. Ship it.', unread: true, flagged: true },
    ],
  },
  {
    subject: 'Угода про друк',
    others: [oleg],
    messages: [
      { from: oleg, hoursAgo: 150, text: 'Доброго дня! Надсилаю умови для осіннього каталогу.' },
      { from: zohoUser, hoursAgo: 146, text: 'Дякую, перегляну завтра.' },
      { from: oleg, hoursAgo: 100, text: 'Чи є запитання щодо паперу?', flagged: true },
    ],
  },
  {
    subject: '展覧会のご案内',
    others: [yoko],
    messages: [
      {
        from: yoko,
        hoursAgo: 40,
        text: '秋の展覧会にご招待します。',
        html: '<p>秋の<b>展覧会</b>にご招待します。</p>',
        unread: true,
      },
    ],
  },
  {
    subject: 'Budget for the autumn catalogue',
    others: [lena, priya],
    messages: [
      {
        from: lena,
        hoursAgo: 260,
        text: 'The numbers so far are attached.',
        files: [{ name: 'budget.csv', type: 'text/csv', content: table }],
      },
      { from: zohoUser, hoursAgo: 255, text: 'Postage looks low. Did we count the samples?' },
      { from: lena, hoursAgo: 250, text: 'We did not. I will add 40.' },
      { from: priya, hoursAgo: 245, text: 'Then it still fits. Go ahead.' },
    ],
  },
  one('Invoice for this month', {
    from: hosting,
    hoursAgo: 16,
    text: 'Your invoice is ready. It is paid automatically on the 28th.',
    html: '<p>Your invoice is ready.</p><p>It is paid automatically on the <b>28th</b>.</p>',
    unread: true,
  }),
  one(
    'Planned maintenance on Sunday',
    { from: hosting, hoursAgo: 700, text: 'Your sites may be slow for ten minutes.' },
    { place: 'archive' },
  ),
  {
    subject: 'Workshop in the garden',
    others: [nour],
    messages: [
      { from: nour, hoursAgo: 66, text: 'هل يناسبكم يوم الثلاثاء؟ We can use the long table.' },
      { from: zohoUser, hoursAgo: 65, text: 'Tuesday is good. We will be six people.' },
      { from: nour, hoursAgo: 60, text: 'Six chairs and one long table, then.' },
    ],
  },
  {
    subject: 'New logo, round three',
    others: [priya],
    messages: [
      { from: priya, hoursAgo: 430, text: 'Three drafts. My favourite is the second.' },
      { from: zohoUser, hoursAgo: 428, text: 'Mine too, with the thinner line.' },
      {
        from: priya,
        hoursAgo: 420,
        text: 'Like this?',
        files: [{ name: 'logo.png', type: 'image/png', content: picture }],
      },
      { from: zohoUser, hoursAgo: 418, text: 'Exactly like this.' },
    ],
  },
  one('Keys to the storeroom', {
    from: tomas,
    hoursAgo: 11,
    text: 'I left them with the café next door. Ask for the blue envelope.',
    unread: true,
    flagged: true,
  }),
  {
    subject: 'Holiday dates',
    others: [priya, lena],
    place: 'archive',
    messages: [
      { from: priya, hoursAgo: 1300, text: 'I would like the first two weeks of the month.' },
      { from: lena, hoursAgo: 1290, text: 'Then I take the last two.' },
      { from: zohoUser, hoursAgo: 1280, text: 'Both are in the calendar.' },
    ],
  },
  one(
    'Offer for the shop window',
    { from: zohoUser, hoursAgo: 22, text: 'Dear Mara, here is what we could do with the window:' },
    { place: 'drafts', others: [mara] },
  ),
  one(
    'Thank you for your order',
    { from: zohoUser, hoursAgo: 2000, text: 'Hello, thank you for your order. It leaves us on ' },
    { place: 'templates' },
  ),
  one(
    'Renew the domain name',
    { from: hosting, hoursAgo: 300, text: 'Your domain name ends next month.' },
    { place: 'snoozed' },
  ),
  one(
    'Better ranking guaranteed',
    {
      from: prize,
      hoursAgo: 33,
      text: 'First place in every search, or your money back.',
      unread: true,
    },
    { place: 'spam' },
  ),
  one(
    'Old price list',
    { from: jonas, hoursAgo: 800, text: 'Please use the new one from now on.' },
    { place: 'trash' },
  ),
  ...everyWeek(digest, 'Type Digest', 76, [
    'Numbers that line up',
    'Why the long s went away',
    'Reading in the dark',
    'Small capitals, large opinions',
    'Letters cut in stone',
    'The width of a dash',
    'Hand-painted signs',
    'Ink traps explained',
    'One alphabet, two directions',
    'Borrowed punctuation',
  ]),
  ...everyWeek(hosting, 'Status report', 30, [
    'all systems normal',
    'one slow evening',
    'new servers in the north',
    'backups tested',
    'all systems normal, again',
    'a cable was cut and mended',
    'faster certificates',
    'quiet week',
    'we moved a rack',
    'all lights green',
    'thank you for your patience',
    'a year in numbers',
  ]),
];
