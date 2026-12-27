/** Invented messages of the kinds that people get, to be looked at in light and in dark. */

/** A drawing of dark lines on nothing, as many logos are: a ring and three lines. */
export const darkLogo =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAYCAYAAAC8/X7cAAAAc0lEQVR42mNgGAVDDIhIaPwfcg4mhIeswwetR8hx/KDxBKmOIlY9JYFCUuCQo2nQeICS5EBIL909QGnyG/D0P+oBKiUhqqVhSs2gS7E8pGNgNA8MNg8MZD1Ad09QuyYe8m2hkd0aHRb9gWHRIxs2feLBDgBLL4qufQJ31AAAAABJRU5ErkJggg==';

export const samples: Record<string, string> = {
  newsletter: `<html><head><style>
    body { margin: 0; background-color: #f4f4f7; font-family: Helvetica, Arial, sans-serif }
    .header { background: #14213d; color: #ffffff; padding: 24px }
    .header p { color: #c9d3ea }
    .card { background: #fff; border: 1px solid #e2e2e8; border-radius: 6px; padding: 16px; margin: 16px }
    .card h2 { color: #14213d; margin: 0 0 8px; font-size: 18px }
    .card p { color: #51545e }
    .tag { background-color: #fdf0d5; color: #7a4b00; padding: 2px 8px; border-radius: 9px }
    @media (min-width: 200px) { .note { background-color: #eaf4ff; color: #0b3d75; padding: 12px } }
    .foot { color: #6b6e76; font-size: 12px; text-align: center }
    </style></head><body>
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table width="560" cellpadding="0" cellspacing="0"><tr><td class="header">
      <h1>The Garden Letter</h1><p>What to sow in the last week of winter</p></td></tr>
    <tr><td><div class="card"><span class="tag">New</span><h2>Beans that like the cold</h2>
      <p>Three kinds that can go out before the last frost. <a href="https://garden.example/beans">Read more</a></p></div>
      <div class="card"><h2>A bed made of old doors</h2><p>Kim built one in an afternoon.</p>
      <p class="note">Tip: sand the paint off first.</p></div></td></tr>
    <tr><td class="foot"><p>You get this because you asked for it. <a href="https://garden.example/stop" style="color:#6b6e76">Stop</a></p></td></tr>
    </table></td></tr></table></body></html>`,

  receipt: `<body style="margin:0;padding:24px;background:#ffffff;font:14px Arial,sans-serif;color:#333333">
    <h2 style="font-weight:normal">Your receipt from Corner Books</h2>
    <p style="color:#767676">Order 1042, paid with a card that ends in 0000</p>
    <table width="100%" style="border-collapse:collapse">
    <tr style="background-color:#f7f7f7"><th align="left" style="padding:8px;color:#666">Item</th><th align="right" style="padding:8px;color:#666">Price</th></tr>
    <tr><td style="padding:8px;border-bottom:1px solid #eeeeee">A short history of maps</td><td align="right" style="padding:8px;border-bottom:1px solid #eeeeee">18.00</td></tr>
    <tr><td style="padding:8px;border-bottom:1px solid #eeeeee">Pencils <span style="color:#767676">(12)</span></td><td align="right" style="padding:8px;border-bottom:1px solid #eeeeee">6.50</td></tr>
    <tr><td style="padding:8px"><b>Total</b></td><td align="right" style="padding:8px"><b style="color:#000">24.50</b></td></tr></table>
    <p style="color:#737373;font-size:12px">Questions? Write to <a href="mailto:help@books.example">help@books.example</a>.</p></body>`,

  letter: `<html><body><div>Hello Kim,</div><div><br></div>
    <div>thank you for the pictures. The one of the <b>harbor</b> is my favorite, and I would like to
    use it for the <i>invitation</i>. Is Thursday still fine for you?</div><div><br></div>
    <div><span style="background-color: rgb(255, 255, 0)">Please bring the keys.</span>
    <font color="#ff0000">Do not forget them!</font></div><div><br></div>
    <div style="color: rgb(0, 0, 0)">Robin</div>
    <div style="font-family: Georgia, serif; font-size: 13px"><span style="color: #0b5394"><b>Robin Example</b></span><br>
    <span style="color: #6aa84f">Harbor Tours</span> <span style="color: #666666">| +00 000 0000</span><br>
    <a href="https://harbor.example/" style="color: #1155cc">harbor.example</a></div></body></html>`,

  spreadsheet: `<style type="text/css"><!-- td { border: 1px solid #cccccc; } br { mso-data-placement: same-cell; } --></style>
    <table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1"
      style="table-layout:fixed;font-size:10pt;font-family:Arial;width:0px;border-collapse:collapse;border:none">
    <colgroup><col width="140"><col width="90"><col width="90"></colgroup><tbody>
    <tr style="height:21px"><td style="overflow:hidden;padding:2px 3px;background-color:#4a86e8;font-weight:bold;color:#000000">Tour</td>
      <td style="padding:2px 3px;background-color:#4a86e8;color:#000000">Guests</td><td style="padding:2px 3px;background-color:#4a86e8;color:#000000">State</td></tr>
    <tr style="height:21px"><td style="padding:2px 3px">Harbor</td><td style="padding:2px 3px;text-align:right">14</td>
      <td style="padding:2px 3px;background-color:#d9ead3;color:#274e13">full</td></tr>
    <tr style="height:21px"><td style="padding:2px 3px;background-color:#f3f3f3">Lighthouse</td><td style="padding:2px 3px;background-color:#f3f3f3;text-align:right">3</td>
      <td style="padding:2px 3px;background-color:#f4cccc;color:#990000">too few</td></tr>
    <tr style="height:21px"><td style="border-top:2px solid #000000;padding:2px 3px"><b>Total</b></td>
      <td style="border-top:2px solid #000000;padding:2px 3px;text-align:right">17</td><td style="border-top:2px solid #000000;background-color:#ff9900">wait</td></tr>
    </tbody></table>`,

  old: `<html><body bgcolor="#FFFFFF" text="#000000" link="#0000CC" vlink="#551A8B">
    <center><table border="0" width="500" bgcolor="000066" cellpadding="6"><tr><td>
      <font face="Arial" size="5" color="white"><b>Village Chess Club</b></font></td></tr></table>
    <table border="1" bordercolor="#000066" width="500" cellpadding="6"><tr bgcolor="LightYellow"><td>
      <font face="Arial" size="2" color="#660000">The next evening is on Friday at eight.</font></td></tr>
      <tr><td bgcolor="#CCCCCC"><font face="Arial" size="2">Bring a board if you have one.</font></td></tr>
      <tr><td><font face="Arial" size="2" color="gray">See <a href="https://chess.example/">our page</a>
      or ask <font color="green">Pat</font>.</font></td></tr></table><hr color="#000066" width="500"></center></body></html>`,

  notification: `<body style="background-color:#eef1f5;margin:0;padding:30px 0;font-family:sans-serif">
    <div style="max-width:480px;margin:0 auto;background:#fff;border-radius:8px;border:1px solid #dadce0;padding:28px;text-align:center">
    <img src="${darkLogo}" width="96" height="48" alt="Tasks">
    <h1 style="font-size:20px;color:#202124">Pat gave you a task</h1>
    <p style="color:#5f6368">“Count the chairs” is due on Monday.</p>
    <p><a href="https://tasks.example/1" style="display:inline-block;background-color:#1967d2;color:#ffffff;text-decoration:none;padding:10px 24px;border-radius:4px">Open the task</a></p>
    <p><a href="https://tasks.example/2" style="background:#222;border:12px solid #222;border-left-width:24px;border-right-width:24px;color:#fff;text-decoration:none;border-radius:4px;display:inline-block">Say no</a></p>
    <p style="font-size:12px;color:#5f6368">Tasks Example, 1 Example Street</p></div></body>`,
};
