/** Invented text with every kind of formatting that src/shared/pasting.ts names. */
const picture = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

export const pastingSample = `
<h2 style="font-family: Georgia, serif">A Day at the Lake</h2>
<p style="line-height: 1.7; margin: 0 0 12px">We leave at <b>eight</b> and <i>not later</i>.
  The <u>small</u> boat is <s>broken</s> repaired. See <a href="https://example.com/lake">the map</a>.</p>
<p style="margin: 0 0 12px"><span style="color: #b3150a">Bring a coat.</span>
  <span style="background-color: #ffe680">It gets cold.</span>
  <span style="font-size: 18px">Really.</span></p>
<ul><li>Bread and cheese</li><li>A thermos of tea</li></ul>
<ol><li>Walk to the pier</li><li>Row to the island</li></ol>
<blockquote>The lake is best before noon.</blockquote>
<table><tr><td>Ferry</td><td>9:15</td></tr><tr><td>Bus</td><td>17:40</td></tr></table>
<p><img src="${picture}" alt="The pier" width="120" height="48"></p>
<p style="text-align: center">See you there!</p>`;
