/**
 * What programs put on the clipboard as HTML, written by hand after the way each of them writes
 * it. All text is invented. `result` is what a reader of the source would expect to get with the
 * default choices. It is written by hand too, and never copied from what the function gives.
 */
export interface PastedSample {
  name: string;
  html: string;
  result: string;
}

/** Lines are for the eye only. */
const joined = (...lines: string[]) => lines.join('');

/** A picture of one dot. */
const dot =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const pageFont =
  'font-family: -apple-system, BlinkMacSystemFont, &quot;Segoe UI&quot;, sans-serif; font-style: normal; font-variant-ligatures: normal; letter-spacing: normal; orphans: 2; text-transform: none; widows: 2; word-spacing: 0px; -webkit-text-stroke-width: 0px; white-space: normal; background-color: rgb(255, 255, 255); text-decoration-thickness: initial;';

const webPage: PastedSample = {
  name: 'a web page',
  html: `<meta charset='utf-8'><h2 style="box-sizing: border-box; margin: 24px 0px 16px; font-size: 24px; font-weight: 600; line-height: 1.25; padding-bottom: 0.3em; border-bottom: 1px solid rgb(209, 217, 224); color: rgb(31, 35, 40); ${pageFont}">Visiting the lighthouse</h2><p style="box-sizing: border-box; margin: 0px 0px 16px; color: rgb(31, 35, 40); font-size: 16px; font-weight: 400; line-height: 1.5; text-align: justify; ${pageFont}">The tower is open <strong style="box-sizing: border-box; font-weight: 600;">from May to September</strong>. Tickets are sold
<a href="https://tickets.example.com/tower?day=1&amp;kind=all" style="box-sizing: border-box; background-color: rgba(0, 0, 0, 0); color: rgb(9, 105, 218); text-decoration: underline; text-underline-offset: 0.2rem;">online</a> only.</p><ul style="box-sizing: border-box; margin: 0px 0px 16px; padding-left: 2em; color: rgb(31, 35, 40); font-size: 16px; ${pageFont}"><li style="box-sizing: border-box;">Wear <em style="box-sizing: border-box;">warm</em> clothes</li><li style="box-sizing: border-box; margin-top: 0.25em;">Bring water<ul style="box-sizing: border-box; margin-top: 0px;"><li style="box-sizing: border-box;">but no glass</li></ul></li></ul><ol start="3" style="box-sizing: border-box; color: rgb(31, 35, 40); ${pageFont}"><li>Climb the stairs</li><li>Ring the bell</li></ol><blockquote style="box-sizing: border-box; margin: 0px 0px 16px; padding: 0px 1em; color: rgb(89, 99, 110); border-left: 0.25em solid rgb(209, 217, 224); ${pageFont}"><p style="box-sizing: border-box; margin: 0px;">The best view of the coast.</p></blockquote><p style="box-sizing: border-box; margin: 0px; ${pageFont}"><span style="color: rgb(207, 34, 46);">Closed</span> in <span style="background-color: rgb(255, 248, 197);">stormy weather</span>, and <del>on Mondays</del>.<img src="${dot}" alt="Plan of the tower" width="40" height="30" style="box-sizing: content-box;"><img src="https://pictures.example.com/tower.jpg" alt="The tower"></p><br class="Apple-interchange-newline">`,
  result: joined(
    '<div>Visiting the lighthouse</div>',
    '<div><br></div>',
    '<div>The tower is open from May to September. Tickets are sold <a href="https://tickets.example.com/tower?day=1&amp;kind=all">online</a> only.</div>',
    '<div><br></div>',
    '<ul>',
    '<li>Wear warm clothes</li>',
    '<li>Bring water<ul><li>but no glass</li></ul></li>',
    '</ul>',
    '<div>3. Climb the stairs</div>',
    '<div>4. Ring the bell</div>',
    '<div>The best view of the coast.</div>',
    '<div>Closed in stormy weather, and on Mondays.</div>',
  ),
};

const gmail: PastedSample = {
  name: 'a Gmail message',
  html: `<meta charset='utf-8'><div dir="ltr" style="color: rgb(34, 34, 34); font-family: Arial, Helvetica, sans-serif; font-size: small; font-style: normal; white-space: normal; background-color: rgb(255, 255, 255);">Hi Kim,<div><br></div><div>here is the <b>plan</b> for&nbsp;Friday:</div><div><ul><li style="margin-left: 15px;">meet at <font face="georgia, serif" size="4" color="#cc0000">nine</font></li><li style="margin-left: 15px;">leave at ten</li></ul><div>The map is <a href="https://maps.example.com/friday" target="_blank" data-saferedirecturl="https://redirect.example.com/x" style="color: rgb(17, 85, 204);">here</a>, and you can&nbsp;<a href="mailto:robin@example.com" target="_blank">write to me</a>.</div></div><div><br></div><div>Robin</div></div><br><div class="gmail_quote gmail_quote_container" style="color: rgb(34, 34, 34); font-family: Arial, Helvetica, sans-serif; font-size: small;"><div dir="ltr" class="gmail_attr">On Mon, Jan 5, 2026 at 9:00 AM Kim &lt;<a href="mailto:kim@example.com" target="_blank" style="color: rgb(17, 85, 204);">kim@example.com</a>&gt; wrote:<br></div><blockquote class="gmail_quote" style="margin: 0px 0px 0px 0.8ex; border-left: 1px solid rgb(204, 204, 204); padding-left: 1ex;"><div dir="ltr">What about Friday?<br><br>Kim</div></blockquote></div>`,
  result: joined(
    '<div>Hi Kim,</div>',
    '<div><br></div>',
    '<div>here is the plan for&nbsp;Friday:</div>',
    '<ul><li>meet at nine</li><li>leave at ten</li></ul>',
    '<div>The map is <a href="https://maps.example.com/friday">here</a>, and you can&nbsp;<a href="mailto:robin@example.com">write to me</a>.</div>',
    '<div><br></div>',
    '<div>Robin</div>',
    '<div><br></div>',
    '<div>On Mon, Jan 5, 2026 at 9:00 AM Kim &lt;<a href="mailto:kim@example.com">kim@example.com</a>&gt; wrote:</div>',
    '<div>What about Friday?</div>',
    '<div><br></div>',
    '<div>Kim</div>',
  ),
};

/** The style of a text in Google Docs, with what differs from the usual. */
const docsText = (changes: Record<string, string> = {}) =>
  Object.entries({
    'font-size': '11pt',
    'font-family': 'Arial,sans-serif',
    color: '#000000',
    'background-color': 'transparent',
    'font-weight': '400',
    'font-style': 'normal',
    'font-variant': 'normal',
    'text-decoration': 'none',
    'vertical-align': 'baseline',
    'white-space': 'pre',
    ...changes,
    'white-space-collapse': 'preserve',
  })
    .map(([name, value]) => `${name}:${value};`)
    .join('');
const docsParagraph = 'line-height:1.38;margin-top:0pt;margin-bottom:0pt;';
const docsItem = (level: number, text: string, kind = 'disc') =>
  `<li dir="ltr" style="list-style-type:${kind};${docsText()}" aria-level="${level}"><p dir="ltr" style="${docsParagraph}" role="presentation"><span style="${docsText()}">${text}</span></p></li>`;
const docsCell = (text: string) =>
  `<td style="border-left:solid #000000 1pt;border-right:solid #000000 1pt;vertical-align:top;padding:5pt 5pt 5pt 5pt;overflow:hidden;overflow-wrap:break-word;"><p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;"><span style="${docsText()}">${text}</span></p></td>`;

const googleDocs: PastedSample = {
  name: 'Google Docs',
  html: `<meta charset='utf-8'><meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-00000000-7fff-0000-0000-000000000000"><h1 dir="ltr" style="line-height:1.38;margin-top:20pt;margin-bottom:6pt;"><span style="${docsText({ 'font-size': '20pt' })}">Garden plan</span></h1><p dir="ltr" style="${docsParagraph}"><span style="${docsText()}">The </span><span style="${docsText({ 'font-weight': '700' })}">north bed</span><span style="${docsText()}"> gets </span><span style="${docsText({ 'font-style': 'italic' })}">shade</span><span style="${docsText()}">, see </span><a href="https://garden.example.org/beds" style="text-decoration:none;"><span style="${docsText({ color: '#1155cc', 'text-decoration': 'underline', '-webkit-text-decoration-skip': 'none', 'text-decoration-skip-ink': 'none' })}">the map</span></a><span style="${docsText()}">.</span></p><br><p dir="ltr" style="line-height:1.38;text-align: center;margin-top:0pt;margin-bottom:0pt;"><span style="${docsText({ 'background-color': '#ffff00' })}">Water it</span><span style="${docsText()}"> </span><span style="${docsText({ 'text-decoration': 'underline' })}">twice</span><span style="${docsText()}"> </span><span style="${docsText({ 'text-decoration': 'line-through' })}">a week</span><span style="${docsText({ color: '#ff0000', 'font-family': "'Courier New',monospace" })}"> a day</span></p><ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">${docsItem(1, 'Beans')}<ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">${docsItem(2, 'climbing ones', 'circle')}</ul>${docsItem(1, 'Peas')}</ul><ol style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">${docsItem(1, 'Dig', 'decimal')}<ol style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">${docsItem(2, 'deep', 'lower-alpha')}${docsItem(2, 'wide', 'lower-alpha')}</ol>${docsItem(1, 'Sow', 'decimal')}</ol><ul style="margin-top:0;margin-bottom:0;padding-inline-start:28px;"><li dir="ltr" role="checkbox" aria-checked="false" style="list-style-type:none;${docsText()}" aria-level="1"><img src="${dot}" width="17.599px" height="17.599px" alt="unchecked" aria-roledescription="checkbox" style="margin-right:3px;" /><p dir="ltr" style="${docsParagraph}display:inline-block;vertical-align:top;" role="presentation"><span style="${docsText()}">Buy seeds</span></p></li></ul><br><div dir="ltr" style="margin-left:0pt;" align="left"><table style="border:none;border-collapse:collapse;"><colgroup><col width="120" /><col width="120" /></colgroup><tbody><tr style="height:0pt">${docsCell('Bed')}${docsCell('Plant')}</tr><tr style="height:0pt">${docsCell('North')}${docsCell('Ferns')}</tr></tbody></table></div></b><br class="Apple-interchange-newline">`,
  result: joined(
    '<div>Garden plan</div>',
    '<div><br></div>',
    '<div>The north bed gets shade, see <a href="https://garden.example.org/beds">the map</a>.</div>',
    '<div><br></div>',
    '<div>Water it twice a week a day</div>',
    '<ul><li>Beans<ul><li>climbing ones</li></ul></li><li>Peas</li></ul>',
    '<div>1. Dig</div>',
    '<div>&nbsp;&nbsp;&nbsp;&nbsp;a. deep</div>',
    '<div>&nbsp;&nbsp;&nbsp;&nbsp;b. wide</div>',
    '<div>2. Sow</div>',
    '<ul><li>Buy seeds</li></ul>',
    '<div><br></div>',
    '<div>Bed&nbsp;\t&nbsp;Plant</div>',
    '<div>North&nbsp;\t&nbsp;Ferns</div>',
  ),
};

const wordStyles = `<style>
<!--
 /* Font Definitions */
 @font-face
	{font-family:Wingdings;
	panose-1:5 0 0 0 0 0 0 0 0 0;
	mso-font-charset:2;
	mso-font-signature:0 268435456 0 0 -2147483648 0;}
@font-face
	{font-family:Aptos;
	mso-font-alt:Calibri;}
 /* Style Definitions */
 p.MsoNormal, li.MsoNormal, div.MsoNormal
	{mso-style-unhide:no;
	mso-style-qformat:yes;
	mso-style-parent:"";
	margin:0cm;
	mso-pagination:widow-orphan;
	font-size:12.0pt;
	font-family:"Aptos",sans-serif;
	mso-ascii-font-family:Aptos;
	mso-fareast-font-family:Aptos;
	mso-bidi-font-family:"Times New Roman";
	mso-font-kerning:1.0pt;}
h1
	{mso-style-priority:9;
	mso-style-link:"Heading 1 Char";
	margin-top:18.0pt;
	margin-right:0cm;
	margin-bottom:4.0pt;
	margin-left:0cm;
	page-break-after:avoid;
	mso-outline-level:1;
	font-size:20.0pt;
	font-family:"Aptos Display",sans-serif;
	color:#0F4761;
	font-weight:normal;}
p.MsoListParagraph, li.MsoListParagraph, div.MsoListParagraph
	{mso-style-priority:34;
	margin-top:0cm;
	margin-right:0cm;
	margin-bottom:0cm;
	margin-left:36.0pt;
	mso-add-space:auto;
	font-size:12.0pt;
	font-family:"Aptos",sans-serif;}
p.MsoListParagraphCxSpFirst, li.MsoListParagraphCxSpFirst, div.MsoListParagraphCxSpFirst
	{mso-style-type:export-only;
	margin:0cm;
	margin-left:36.0pt;
	font-size:12.0pt;
	font-family:"Aptos",sans-serif;}
p.MsoListParagraphCxSpMiddle, li.MsoListParagraphCxSpMiddle, div.MsoListParagraphCxSpMiddle
	{mso-style-type:export-only;
	margin:0cm;
	margin-left:36.0pt;
	font-size:12.0pt;
	font-family:"Aptos",sans-serif;}
p.MsoListParagraphCxSpLast, li.MsoListParagraphCxSpLast, div.MsoListParagraphCxSpLast
	{mso-style-type:export-only;
	margin:0cm;
	margin-left:36.0pt;
	font-size:12.0pt;
	font-family:"Aptos",sans-serif;}
a:link, span.MsoHyperlink
	{mso-style-priority:99;
	color:#467886;
	mso-themecolor:hyperlink;
	text-decoration:underline;
	text-underline:single;}
span.Loud
	{mso-style-name:Loud;
	font-weight:bold;
	color:#C00000;}
.MsoChpDefault
	{mso-style-type:export-only;
	mso-default-props:yes;
	font-family:"Aptos",sans-serif;}
@page WordSection1
	{size:612.0pt 792.0pt;
	margin:72.0pt 72.0pt 72.0pt 72.0pt;}
div.WordSection1
	{page:WordSection1;}
 /* List Definitions */
 @list l0
	{mso-list-id:1000000001;
	mso-list-type:hybrid;
	mso-list-template-ids:-1 67698689 67698691;}
@list l0:level1
	{mso-level-number-format:bullet;
	mso-level-text:\uf0b7;
	font-family:Symbol;}
@list l1:level1
	{mso-level-tab-stop:none;
	mso-level-number-position:left;
	text-indent:-18.0pt;}
ol
	{margin-bottom:0cm;}
ul
	{margin-bottom:0cm;}
-->
</style>`;

/** A paragraph that is the item of a list, the way Word writes it. */
const wordItem = (place: string, list: string, marker: string, text: string) =>
  `<p class=MsoListParagraph${place} style='text-indent:-18.0pt;mso-list:${list}'><!--[if !supportLists]--><span
style='font-family:Symbol;mso-fareast-font-family:Symbol;mso-bidi-font-family:
Symbol'><span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
</span></span></span><!--[endif]-->${text}<o:p></o:p></p>

`;

const word: PastedSample = {
  name: 'Word for Mac',
  html: `<html xmlns:v="urn:schemas-microsoft-com:vml"
xmlns:o="urn:schemas-microsoft-com:office:office"
xmlns:w="urn:schemas-microsoft-com:office:word"
xmlns:m="http://schemas.microsoft.com/office/2004/12/omml"
xmlns="http://www.w3.org/TR/REC-html40">

<head>
<meta http-equiv=Content-Type content="text/html; charset=utf-8">
<meta name=ProgId content=Word.Document>
<meta name=Generator content="Microsoft Word 15">
<link rel=File-List href="clip_filelist.xml">
<!--[if gte mso 9]><xml>
 <o:OfficeDocumentSettings>
  <o:AllowPNG/>
 </o:OfficeDocumentSettings>
</xml><![endif]-->
${wordStyles}
<!--[if gte mso 10]>
<style>
 table.MsoNormalTable
	{mso-style-name:"Table Normal";}
</style>
<![endif]-->
</head>

<body lang=EN-US link="#467886" vlink="#96607D" style='tab-interval:36.0pt;
word-wrap:break-word'>
<!--StartFragment-->

<h1>The harbour wall<o:p></o:p></h1>

<p class=MsoNormal>The wall was built in <b style='mso-bidi-font-weight:normal'>two
parts</b><span style='mso-spacerun:yes'>  </span>and is described <a
href="https://harbour.example.com/wall"><span style='mso-bidi-font-weight:bold'>on
this page</span></a>.<span style='mso-spacerun:yes'> </span>It is <span
class=Loud>not</span> safe.<o:p></o:p></p>

<p class=MsoNormal><o:p>&nbsp;</o:p></p>

<p class=MsoNormal align=right style='text-align:right;line-height:150%'><i>Bring
<span style='background:yellow;mso-highlight:yellow'>boots</span></i>, <u>gloves</u><s>
and a hat</s>.<o:p></o:p></p>

${wordItem('CxSpFirst', 'l0 level1 lfo1', '\uf0b7', 'Stones')}${wordItem('CxSpMiddle', 'l0 level2 lfo1', 'o', 'grey ones')}${wordItem('CxSpMiddle', 'l0 level3 lfo1', '\uf0a7', 'and small')}${wordItem('CxSpMiddle', 'l0 level1 lfo1', '\uf0b7', 'Sand')}${wordItem('CxSpMiddle', 'l1 level1 lfo2', '1.', 'Measure')}${wordItem('CxSpMiddle', 'l1 level2 lfo2', 'a.', 'the height')}${wordItem('CxSpLast', 'l1 level1 lfo2', '2.', 'Build')}<p class=MsoNormal><span style='display:none;mso-hide:all'>A note to myself</span>Done.<o:p></o:p></p>

<!--EndFragment-->
</body>

</html>
`,
  result: joined(
    '<div>The harbour wall</div>',
    '<div><br></div>',
    '<div>The wall was built in two parts&nbsp; and is described <a href="https://harbour.example.com/wall">on this page</a>. It is not safe.</div>',
    '<div><br></div>',
    '<div>Bring boots, gloves and a hat.</div>',
    '<ul>',
    '<li>Stones<ul><li>grey ones<ul><li>and small</li></ul></li></ul></li>',
    '<li>Sand</li>',
    '</ul>',
    '<div>1. Measure</div>',
    '<div>&nbsp;&nbsp;&nbsp;&nbsp;a. the height</div>',
    '<div>2. Build</div>',
    '<div>Done.</div>',
  ),
};

const cocoa: PastedSample = {
  name: 'Apple Notes',
  html: `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">
<html>
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<meta http-equiv="Content-Style-Type" content="text/css">
<title></title>
<meta name="Generator" content="Cocoa HTML Writer">
<meta name="CocoaVersion" content="2575.4">
<style type="text/css">
p.p1 {margin: 0.0px 0.0px 0.0px 0.0px; font: 28.0px '.AppleSystemUIFont'; color: #0e0e0e}
p.p2 {margin: 0.0px 0.0px 0.0px 0.0px; font: 14.0px '.AppleSystemUIFont'; color: #0e0e0e; min-height: 17.0px}
p.p3 {margin: 0.0px 0.0px 0.0px 0.0px; font: 14.0px '.AppleSystemUIFont'; color: #0e0e0e}
li.li3 {margin: 0.0px 0.0px 0.0px 0.0px; font: 14.0px '.AppleSystemUIFont'; color: #0e0e0e}
span.s1 {font-family: '.SFUI-Bold'; font-weight: bold; font-style: normal; font-size: 28.00px}
span.s2 {font-family: '.SFUI-Regular'; font-weight: normal; font-style: normal; font-size: 14.00px}
span.s3 {font-family: '.SFUI-RegularItalic'; font-style: italic; font-size: 14.00px}
span.s4 {font-family: 'Helvetica Neue'; font-size: 9.00px; text-decoration: underline}
span.Apple-tab-span {white-space:pre}
ul.ul1 {list-style-type: disc}
ol.ol1 {list-style-type: decimal}
</style>
</head>
<body>
<p class="p1"><span class="s1">Boat trip</span></p>
<p class="p2"><span class="s2"></span><br></p>
<p class="p3"><span class="s2">We sail on <span class="Apple-converted-space"> </span>Sunday.<span class="Apple-converted-space">&nbsp;</span>Bring <span class="s3">oilskins</span>.</span></p>
<p class="p3"><span class="s2">Skipper:<span class="Apple-tab-span">	</span>Robin</span></p>
<p class="p2"><span class="s2"></span><br></p>
<ul class="ul1">
<li class="li3"><span class="s2">Rope</span></li>
<li class="li3"><span class="s2">Charts</span></li>
<ul class="ul1">
<li class="li3"><span class="s2">the <a href="https://charts.example.com/bay"><span class="s4">new one</span></a></span></li>
</ul>
</ul>
<ol class="ol1">
<li class="li3"><span class="s2">Rig the boat</span></li>
<li class="li3"><span class="s2">Cast off</span></li>
</ol>
<ul class="ul1">
<li class="li3"><input type="checkbox" checked><span class="s2">Pay the harbour</span></li>
</ul>
</body>
</html>
`,
  result: joined(
    '<div>Boat trip</div>',
    '<div><br></div>',
    '<div>We sail on&nbsp; Sunday. Bring oilskins.</div>',
    '<div>Skipper:&nbsp;\t&nbsp;Robin</div>',
    '<div><br></div>',
    '<ul>',
    '<li>Rope</li>',
    '<li>Charts<ul><li>the <a href="https://charts.example.com/bay">new one</a></li></ul></li>',
    '</ul>',
    '<div>1. Rig the boat</div>',
    '<div>2. Cast off</div>',
    '<ul><li>Pay the harbour</li></ul>',
  ),
};

const excel: PastedSample = {
  name: 'Excel',
  html: `<html xmlns:v="urn:schemas-microsoft-com:vml"
xmlns:o="urn:schemas-microsoft-com:office:office"
xmlns:x="urn:schemas-microsoft-com:office:excel"
xmlns="http://www.w3.org/TR/REC-html40">

<head>
<meta http-equiv=Content-Type content="text/html; charset=utf-8">
<meta name=ProgId content=Excel.Sheet>
<meta name=Generator content="Microsoft Excel 15">
<style>
<!--table
	{mso-displayed-decimal-separator:"\\.";
	mso-displayed-thousand-separator:"\\,";}
@page
	{margin:.75in .7in .75in .7in;
	mso-header-margin:.3in;}
tr
	{mso-height-source:auto;}
col
	{mso-width-source:auto;}
br
	{mso-data-placement:same-cell;}
td
	{padding-top:1px;
	padding-right:1px;
	padding-left:1px;
	mso-ignore:padding;
	color:black;
	font-size:12.0pt;
	font-weight:400;
	font-style:normal;
	text-decoration:none;
	font-family:"Aptos Narrow", sans-serif;
	mso-font-charset:0;
	mso-number-format:General;
	text-align:general;
	vertical-align:bottom;
	border:none;
	white-space:nowrap;
	mso-rotate:0;}
.xl65
	{font-weight:700;
	text-align:center;
	border-bottom:.5pt solid windowtext;
	background:#D9E2F3;
	mso-pattern:black none;}
.xl66
	{mso-number-format:"_\\(\\0022$\\0022* \\#\\,\\#\\#0\\.00_\\)\\;_\\(\\0022$\\0022* \\\\\\(\\#\\,\\#\\#0\\.00\\\\\\)\\;_\\(\\@_\\)";}
.xl67
	{color:red;
	font-style:italic;
	white-space:normal;}
-->
</style>
</head>

<body link="#467886" vlink="#96607D">

<table border=0 cellpadding=0 cellspacing=0 width=261 style='border-collapse:
 collapse;width:195pt'>
<!--StartFragment-->
 <col width=87 span=3 style='width:65pt'>
 <tr height=21 style='height:16.0pt'>
  <td height=21 class=xl65 width=87 style='height:16.0pt;width:65pt'>Item</td>
  <td class=xl65 width=87 style='border-left:none;width:65pt'>Price</td>
  <td class=xl65 width=87 style='border-left:none;width:65pt'>Note</td>
 </tr>
 <tr height=21 style='height:16.0pt'>
  <td height=21 style='height:16.0pt'>Paint</td>
  <td class=xl66><span style='mso-spacerun:yes'> </span>$ 12.50 </td>
  <td class=xl67 width=87 style='width:65pt'>white<br>
    or grey</td>
 </tr>
 <tr height=21 style='height:16.0pt'>
  <td height=21 style='height:16.0pt'></td>
  <td></td>
  <td></td>
 </tr>
 <tr height=21 style='height:16.0pt'>
  <td colspan=2 height=21 style='height:16.0pt;mso-ignore:colspan'>Total of all</td>
  <td align=right>12.5</td>
 </tr>
 <tr height=0 style='display:none'>
  <td height=0>Hidden row</td>
 </tr>
 <tr height=21 style='height:16.0pt'>
  <td height=21 style='height:16.0pt'></td>
  <td></td>
  <td></td>
 </tr>
<!--EndFragment-->
</table>

</body>

</html>
`,
  result: joined(
    '<div>Item&nbsp;\t&nbsp;Price&nbsp;\t&nbsp;Note</div>',
    '<div>Paint&nbsp;\t&nbsp;$ 12.50&nbsp;\t&nbsp;white or grey</div>',
    '<div><br></div>',
    '<div>Total of all&nbsp;\t&nbsp;12.5</div>',
  ),
};

const googleSheets: PastedSample = {
  name: 'Google Sheets',
  html: `<meta charset='utf-8'><google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;}br {mso-data-placement:same-cell;}--></style><table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" style="table-layout:fixed;font-size:10pt;font-family:Arial;width:0px;border-collapse:collapse;border:none" data-sheets-root="1" data-sheets-baot="1"><colgroup><col width="100"/><col width="100"/></colgroup><tbody><tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-weight:bold;">Station</td><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-weight:bold;">Page</td></tr><tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;">Hill</td><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;text-decoration:underline;color:#1155cc;" data-sheets-hyperlink="https://hill.example.net/"><a class="in-cell-link" href="https://hill.example.net/" target="_blank">hill.example.net</a></td></tr><tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;"></td><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;text-align:right;color:#ff9900;">7</td></tr></tbody></table>`,
  result: joined(
    '<div>Station&nbsp;\t&nbsp;Page</div>',
    '<div>Hill&nbsp;\t&nbsp;<a href="https://hill.example.net/">hill.example.net</a></div>',
    '<div>&nbsp;\t&nbsp;7</div>',
  ),
};

const chat: PastedSample = {
  name: 'a chat',
  html: `<meta charset='utf-8'><span style="color: rgb(29, 28, 29); font-family: Slack-Lato, Lato, appleLogo, sans-serif; font-size: 15px; font-variant-ligatures: common-ligatures; font-weight: 400; white-space: normal; background-color: rgb(248, 248, 248); display: inline !important; float: none;">The build is<span> </span></span><b data-stringify-type="bold" style="box-sizing: inherit; color: rgb(29, 28, 29); font-family: Slack-Lato, Lato, appleLogo, sans-serif; font-size: 15px; font-weight: 700;">green</b><span style="color: rgb(29, 28, 29); font-size: 15px; font-weight: 400;"><span> </span>again, see<span> </span></span><a target="_blank" class="c-link" data-stringify-link="https://build.example.com/77" delay="150" href="https://build.example.com/77" rel="noopener noreferrer" style="box-sizing: inherit; color: rgba(18, 100, 163, 1); text-decoration: none;">run 77</a><span class="c-mrkdwn__br" data-stringify-type="paragraph-break" style="box-sizing: inherit; display: block; height: unset;"></span><i data-stringify-type="italic" style="box-sizing: inherit;">Next:</i><ul data-stringify-type="unordered-list" data-list-tree="true" class="p-rich_text_list p-rich_text_list__bullet" data-indent="0" data-border="0" style="box-sizing: inherit; margin: 0px; padding: 0px; list-style-type: none;"><li data-stringify-indent="0" data-stringify-border="0" style="box-sizing: inherit; margin-bottom: 0px; list-style-type: none;">tag the release</li><li data-stringify-indent="0" data-stringify-border="0" style="box-sizing: inherit; margin-bottom: 0px; list-style-type: none;">run<span> </span><code data-stringify-type="code" class="c-mrkdwn__code" style="box-sizing: inherit; font-family: Monaco, Menlo, Consolas, &quot;Courier New&quot;, monospace !important; font-size: 12px; white-space: pre-wrap; color: rgb(192, 19, 67); border: 1px solid rgba(29, 28, 29, 0.13);">npm  test</code></li></ul>`,
  result: joined(
    '<div>The build is green again, see <a href="https://build.example.com/77">run 77</a></div>',
    '<div>Next:</div>',
    '<ul><li>tag the release</li><li>run npm&nbsp; test</li></ul>',
  ),
};

const codeEditor: PastedSample = {
  name: 'a code editor',
  html: `<meta charset='utf-8'><div style="color: #d4d4d4;background-color: #1e1e1e;font-family: Menlo, Monaco, 'Courier New', monospace;font-weight: normal;font-size: 12px;line-height: 18px;white-space: pre;"><div><span style="color: #c586c0;">if</span><span style="color: #d4d4d4;"> (count &lt; </span><span style="color: #b5cea8;">10</span><span style="color: #d4d4d4;">) {</span></div><div><span style="color: #d4d4d4;">    </span><span style="color: #dcdcaa;">add</span><span style="color: #d4d4d4;">(count);  </span><span style="color: #6a9955;font-style: italic;">// one more</span></div><div><span style="color: #d4d4d4;">}</span></div><br><div><span style="color: #dcdcaa;">done</span><span style="color: #d4d4d4;">();</span></div></div>`,
  result: joined(
    '<div>if (count &lt; 10) {</div>',
    '<div>&nbsp;&nbsp;&nbsp; add(count);&nbsp; // one more</div>',
    '<div>}</div>',
    '<div><br></div>',
    '<div>done();</div>',
  ),
};

const byHand: PastedSample = {
  name: 'HTML by hand',
  html: `<h3>Bread</h3>
<p>Mix <b>flour</b> and <i>water</i>.
   Wait an hour.</p>
<p>Then:
<ol type="I">
  <li>knead
  <li>bake
    <ul>
      <li>hot
    </ul>
</ol>
<dl><dt>Yeast</dt><dd>5 g</dd></dl>
<p>More at <a href="bread.html">my page</a> or
<a name="end" href="https://bread.example.com">bread.example.com</a>.</p>
<pre>
flour   500
water   350
</pre>
<center>Enjoy</center>
`,
  result: joined(
    '<div>Bread</div>',
    '<div><br></div>',
    '<div>Mix flour and water. Wait an hour.</div>',
    '<div><br></div>',
    '<div>Then:</div>',
    '<div><br></div>',
    '<div>I. knead</div>',
    '<div>II. bake</div>',
    '<ul><li>hot</li></ul>',
    '<div>Yeast</div>',
    '<div>5 g</div>',
    '<div><br></div>',
    '<div>More at my page or <a href="https://bread.example.com/">bread.example.com</a>.</div>',
    '<div><br></div>',
    '<div>flour&nbsp;&nbsp; 500</div>',
    '<div>water&nbsp;&nbsp; 350</div>',
    '<div>Enjoy</div>',
  ),
};

/** What Chromium copies from the frame that shows a plain text message. */
const messageText =
  'color: rgb(0, 0, 0); font-family: system-ui; font-size: 13px; font-style: normal; font-weight: 400; letter-spacing: normal; text-align: start; text-indent: 0px; white-space-collapse: preserve; text-wrap-mode: wrap; background-color: rgb(255, 255, 255); display: inline !important; float: none;';
const thisApp: PastedSample = {
  name: 'this app',
  html: `<meta charset='utf-8'><span style="${messageText}">Hello Kim,

the photos are at </span><a href="https://photos.example.com/may" style="font-family: system-ui; font-size: 13px; white-space-collapse: preserve; text-wrap-mode: wrap; color: rgb(0, 102, 204);">https://photos.example.com/may</a><span style="${messageText}">
  - the boat
  - the pier

Robin</span>`,
  result: joined(
    '<div>Hello Kim,</div>',
    '<div><br></div>',
    '<div>the photos are at <a href="https://photos.example.com/may">https://photos.example.com/may</a></div>',
    '<div>&nbsp; - the boat</div>',
    '<div>&nbsp; - the pier</div>',
    '<div><br></div>',
    '<div>Robin</div>',
  ),
};

export const pastedSamples: PastedSample[] = [
  webPage,
  gmail,
  googleDocs,
  word,
  cocoa,
  excel,
  googleSheets,
  chat,
  codeEditor,
  byHand,
  thisApp,
];
