// Built-in email templates.
// - "Plain" ones look like a personal email (best for cold outreach and follow-ups).
// - "Designed" ones are mobile-friendly, table-based layouts with inline styles only, so they
//   render the same in Gmail, Outlook and Apple Mail. Every colour, text, link and button can be
//   changed in the editor (click a button or image to edit it).
(() => {
  const UNSUB = '<p style="font-size:12px;color:#888"><a href="{{unsubscribe}}">Unsubscribe</a></p>';
  const plain = (body) => `${body}${UNSUB}`;

  const F = 'Arial,Helvetica,sans-serif';
  const button = (href, text, color, align = 'center') => `<p style="text-align:${align};margin:26px 0"><a class="btn-email" href="${href}" style="display:inline-block;background:${color};color:#ffffff;padding:13px 28px;border-radius:8px;text-decoration:none;font-weight:bold;font-size:15px;font-family:${F}">${text}</a></p>`;
  const hero = (color, title, sub, emoji, text = '#ffffff') => `<tr><td style="background:${color};padding:40px 36px;text-align:center;color:${text};font-family:${F}">${emoji ? `<div style="font-size:46px;line-height:1.1">${emoji}</div>` : ''}<h1 style="margin:14px 0 6px;font-size:28px;line-height:1.25;color:${text};font-family:${F}">${title}</h1>${sub ? `<p style="margin:0;font-size:16px;color:${text};opacity:.92">${sub}</p>` : ''}</td></tr>`;
  const logo = (color) => `<tr><td style="padding:22px 36px 0;font-family:${F};font-size:18px;font-weight:bold;color:${color}">[Your Company]</td></tr>`;
  const shell = ({ bg = '#f3f4f6', top = '', body, foot = 'You are receiving this email because you have an account with [Your Company].' }) =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${bg};padding:28px 12px"><tr><td align="center">`
    + `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:14px;overflow:hidden;font-family:${F};color:#1f2937">`
    + `${top}<tr><td style="padding:30px 36px;font-size:15px;line-height:1.65;color:#1f2937;font-family:${F}">${body}</td></tr>`
    + `<tr><td style="padding:18px 36px 24px;background:#f9fafb;font-size:12px;line-height:1.5;color:#9ca3af;text-align:center;font-family:${F}">${foot}<br><a href="{{unsubscribe}}" style="color:#9ca3af">Unsubscribe</a></td></tr>`
    + '</table></td></tr></table>';
  const box = (color, html) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${color};border-radius:10px;margin:18px 0"><tr><td style="padding:18px 20px;font-size:14px;line-height:1.6;font-family:${F}">${html}</td></tr></table>`;
  const divider = '<hr style="border:0;border-top:1px solid #e5e7eb;margin:24px 0">';
  const row = (a, b) => `<tr><td style="padding:6px 0;color:#6b7280">${a}</td><td style="padding:6px 0;text-align:right;font-weight:bold">${b}</td></tr>`;

  window.TRACKIFY_TEMPLATES = [
    // ---------------------------------------------------------------- designed
    { id: 'welcome', tag: 'Welcome', kind: 'designed', name: 'Welcome aboard', subject: 'Welcome to [Your Company], {{first_name}} 👋',
      html: shell({ top: hero('#FF7A18', 'Welcome, {{first_name}}!', 'We are so happy you are here.', '👋'),
        body: '<p>Hi {{first_name}},</p><p>Thanks for joining [Your Company]. Here is how to get the most out of it in your first week:</p>'
          + box('#fff7ed', '<b>1. Complete your profile</b> — it takes 2 minutes.<br><b>2. Explore [main feature]</b> — the thing our customers love most.<br><b>3. Say hi</b> — just reply to this email, a real person reads it.')
          + button('https://example.com/start', 'Get started', '#FF7A18') + '<p>Talk soon,<br>[Your name]<br><span style="color:#6b7280">[Your Company]</span></p>' }) },
    { id: 'thank-you', tag: 'Thank you', kind: 'designed', name: 'Thank you', subject: 'Thank you, {{first_name}} 💛',
      html: shell({ top: hero('#10b981', 'Thank you!', 'It means a lot to us.', '💛'),
        body: '<p>Hi {{first_name}},</p><p>We just wanted to say a big <b>thank you</b> for [your order / your support / being with us]. Customers like you are the reason we do what we do.</p><p>As a small thank-you, here is a gift for your next visit:</p>'
          + box('#ecfdf5', '<p style="margin:0;text-align:center;font-size:13px;color:#065f46">YOUR CODE</p><p style="margin:6px 0 0;text-align:center;font-size:26px;font-weight:bold;letter-spacing:3px;color:#047857">THANKYOU15</p>')
          + button('https://example.com', 'Visit us again', '#10b981') + '<p>With gratitude,<br>[Your name]</p>' }) },
    { id: 'birthday', tag: 'Birthday', kind: 'designed', name: 'Happy birthday', subject: 'Happy birthday, {{first_name}}! 🎂',
      html: shell({ bg: '#fdf2f8', top: hero('#ec4899', 'Happy Birthday, {{first_name}}!', 'Wishing you a wonderful day.', '🎂🎉'),
        body: '<p style="text-align:center">Everyone at [Your Company] wishes you a year full of joy, health and success.</p><p style="text-align:center">To celebrate, we have a little present for you:</p>'
          + box('#fce7f3', '<p style="margin:0;text-align:center;font-size:20px;font-weight:bold;color:#be185d">🎁 [Your birthday gift]</p><p style="margin:6px 0 0;text-align:center;font-size:13px;color:#9d174d">Valid for 7 days</p>')
          + button('https://example.com/gift', 'Open my gift', '#ec4899') + '<p style="text-align:center">Have an amazing day!<br>[Your Company]</p>' }) },
    { id: 'order', tag: 'Order', kind: 'designed', name: 'Order confirmation', subject: 'Your order is confirmed ✔',
      html: shell({ top: logo('#2563eb') + hero('#ffffff', 'Thanks for your order!', 'We are getting it ready.', '📦', '#111827'),
        body: '<p>Hi {{first_name}},</p><p>Your order <b>#[12345]</b> is confirmed. Here is a summary:</p>'
          + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;font-family:${F}">${row('[Product name] × 1', '$[49.00]')}${row('Shipping', '$[0.00]')}<tr><td colspan="2" style="border-top:1px solid #e5e7eb"></td></tr>${row('<b style="color:#111827">Total</b>', '$[49.00]')}</table>`
          + button('https://example.com/orders', 'Track my order', '#2563eb') + '<p style="color:#6b7280;font-size:13px">Questions? Just reply to this email.</p>' }) },
    { id: 'newsletter', tag: 'Newsletter', kind: 'designed', name: 'Monthly newsletter', subject: '[Month] news: [headline]',
      html: shell({ top: logo('#111827') + '<tr><td style="padding:18px 36px 0"><img src="https://placehold.co/528x220/FF7A18/ffffff/png?text=Your+image" alt="" style="width:100%;max-width:528px;height:auto;border-radius:10px;display:block"></td></tr>',
        body: '<h2 style="margin:0 0 8px;font-size:22px;color:#111827">[Main headline of the month]</h2><p>Hi {{first_name}}, here is what is new at [Your Company] this month.</p>'
          + button('https://example.com/blog/1', 'Read the story', '#111827', 'left') + divider
          + '<h3 style="margin:0 0 6px;font-size:17px;color:#111827">[Second story]</h3><p>A short summary of the second story in two or three lines. Keep it simple and useful.</p><p><a href="https://example.com/blog/2" style="color:#FF7A18;font-weight:bold">Read more →</a></p>' + divider
          + '<h3 style="margin:0 0 6px;font-size:17px;color:#111827">[Tip of the month]</h3><p>One practical tip your readers can use today.</p><p>See you next month,<br>[Your name]</p>' }) },
    { id: 'event', tag: 'Event', kind: 'designed', name: 'Event invitation', subject: 'You are invited: [event] on [date]',
      html: shell({ top: hero('#4f46e5', '[Event name]', '[Date] · [Time] · [Place / Online]', '📅'),
        body: '<p>Hi {{first_name}},</p><p>We would love to see you at <b>[event name]</b>. In [45] minutes you will learn:</p><ul style="padding-left:20px"><li>[What they will learn #1]</li><li>[What they will learn #2]</li><li>[What they will learn #3]</li></ul>'
          + button('https://example.com/register', 'Reserve my seat', '#4f46e5') + '<p style="text-align:center;color:#6b7280;font-size:13px">Seats are limited — free for our customers.</p>' }) },
    { id: 'reengage', tag: 'Re-engagement', kind: 'designed', name: 'We miss you', subject: 'We miss you, {{first_name}}',
      html: shell({ top: hero('#0ea5e9', 'It has been a while…', 'Here is what you missed.', '💙'),
        body: '<p>Hi {{first_name}},</p><p>We noticed you have not visited in some time, and a lot has changed:</p>'
          + box('#f0f9ff', '✨ <b>[New feature]</b> — [one line about it]<br>⚡ <b>[Improvement]</b> — [one line about it]<br>🎁 <b>[Offer]</b> — just for coming back')
          + button('https://example.com/welcome-back', 'Come back and see', '#0ea5e9') + '<p style="font-size:13px;color:#6b7280">Not interested anymore? No hard feelings — you can unsubscribe below.</p>' }) },
    { id: 'holiday', tag: 'Holiday', kind: 'designed', name: 'Season’s greetings', subject: 'Happy holidays from [Your Company] ✨',
      html: shell({ bg: '#0f172a', top: hero('#b91c1c', 'Happy Holidays!', 'Thank you for an amazing year together.', '🎄✨'),
        body: '<p>Dear {{first_name}},</p><p>As the year comes to an end, we want to thank you for your trust. We wish you and your loved ones a joyful holiday season and a happy new year.</p>'
          + box('#fef2f2', '<p style="margin:0;text-align:center"><b>Our holiday hours</b><br>[Dates we are closed] — we will reply to every message when we are back.</p>')
          + '<p>Warm wishes,<br>The [Your Company] team</p>' }) },
    { id: 'launch', tag: 'Announcement', kind: 'designed', name: 'Product launch', subject: 'New: [feature] is here',
      html: shell({ top: hero('#111827', 'Introducing [feature]', 'The easiest way to [benefit].', '🚀'),
        body: '<p>Hi {{first_name}},</p><p>You asked, we built it. <b>[Feature]</b> lets you [benefit] in seconds.</p>'
          + box('#f9fafb', '✔ [Benefit one]<br>✔ [Benefit two]<br>✔ [Benefit three]') + button('https://example.com/new', 'Try it now', '#FF7A18') + '<p>Thanks,<br>[Your name]</p>' }) },
    { id: 'feedback', tag: 'Feedback', kind: 'designed', name: 'How did we do?', subject: '{{first_name}}, how did we do?',
      html: shell({ top: hero('#f59e0b', 'How did we do?', 'Your opinion helps us improve.', '⭐', '#111827'),
        body: '<p>Hi {{first_name}},</p><p>Thanks for choosing [Your Company]. Could you take 30 seconds to tell us how it went?</p>'
          + '<p style="text-align:center;font-size:30px;letter-spacing:6px;margin:22px 0"><a href="https://example.com/review?r=5" style="text-decoration:none">⭐⭐⭐⭐⭐</a></p>'
          + button('https://example.com/review', 'Leave a quick review', '#f59e0b') + '<p>Thank you!<br>[Your name]</p>' }) },
    { id: 'offer', tag: 'Promotion', kind: 'designed', name: 'Special offer', subject: '{{first_name}}, a little something for you',
      html: shell({ top: hero('#7c3aed', '[20]% off, just for you', 'Until [date].', '🎁'),
        body: '<p>Hi {{first_name}},</p><p>As one of our customers, you get early access to our [season] offer on [products].</p>'
          + box('#f5f3ff', '<p style="margin:0;text-align:center;font-size:13px;color:#5b21b6">USE CODE</p><p style="margin:6px 0 0;text-align:center;font-size:26px;font-weight:bold;letter-spacing:3px;color:#6d28d9">[CODE20]</p>')
          + button('https://example.com/shop', 'Shop now', '#7c3aed') + '<p style="font-size:13px;color:#6b7280">[Terms of the offer].</p>' }) },
    { id: 'appointment', tag: 'Reminder', kind: 'designed', name: 'Appointment reminder', subject: 'Reminder: your appointment on [date]',
      html: shell({ top: logo('#0d9488'),
        body: '<h2 style="margin:0 0 10px;font-size:22px;color:#111827">See you soon, {{first_name}} 👋</h2><p>This is a friendly reminder of your appointment:</p>'
          + box('#f0fdfa', `<table role="presentation" width="100%" style="font-size:14px;font-family:${F}">${row('Date', '[Monday, 12 May]')}${row('Time', '[10:30]')}${row('Where', '[Address / video link]')}</table>`)
          + button('https://example.com/manage', 'Manage my appointment', '#0d9488') + '<p>See you then,<br>[Your name]</p>' }) },

    // ---------------------------------------------------------------- plain (personal style)
    { id: 'cold-intro', tag: 'Cold email', kind: 'plain', name: 'Short intro', subject: 'Quick question, {{first_name}}',
      html: plain('<p>Hi {{first_name}},</p><p>I noticed {{company}} is growing its team — congrats. We help companies like yours [result] without [pain].</p><p>Would it be worth a 15-minute call next week to see if it fits?</p><p>Best,<br>Your name</p>') },
    { id: 'case-study', tag: 'Cold email', kind: 'plain', name: 'Case study', subject: 'How [company] got [result]',
      html: plain('<p>Hi {{first_name}},</p><p>[Similar company] had the same challenge as {{company}}: [pain]. In [timeframe] they [specific result].</p><p>Here\'s the short story: <a href="https://example.com/case-study">read the case study</a>.</p><p>Would something similar be useful for you?</p><p>Best,<br>Your name</p>') },
    { id: 'follow-up', tag: 'Follow-up', kind: 'plain', name: 'Gentle follow-up', subject: '',
      html: plain('<p>Hi {{first_name}},</p><p>Just floating this back up in case it got buried. Happy to send a 2-minute video instead of a call if that\'s easier.</p><p>Best,<br>Your name</p>') },
    { id: 'value', tag: 'Follow-up', kind: 'plain', name: 'Add value', subject: '',
      html: plain('<p>Hi {{first_name}},</p><p>Thought this might help: <a href="https://example.com/guide">our 1-page guide to [topic]</a> — it\'s what [similar company] used to [result].</p><p>Worth a quick chat?</p><p>Best,<br>Your name</p>') },
    { id: 'breakup', tag: 'Follow-up', kind: 'plain', name: 'Close the loop', subject: 'Should I close your file?',
      html: plain('<p>Hi {{first_name}},</p><p>I haven\'t heard back, so I\'ll assume this isn\'t a priority right now — no problem at all. I\'ll stop following up.</p><p>If that changes, just reply to this email.</p><p>Best,<br>Your name</p>') },
    { id: 'thanks-plain', tag: 'Thank you', kind: 'plain', name: 'Personal thank-you', subject: 'Thank you, {{first_name}}',
      html: plain('<p>Hi {{first_name}},</p><p>I just wanted to personally thank you for [what they did]. It really made a difference for us.</p><p>If there\'s ever anything I can do for you, just reply here.</p><p>All the best,<br>Your name</p>') },
    { id: 'meeting', tag: 'Follow-up', kind: 'plain', name: 'After a meeting', subject: 'Great speaking today, {{first_name}}',
      html: plain('<p>Hi {{first_name}},</p><p>Thanks again for your time today. As promised, here are the next steps:</p><ul><li>[Next step 1]</li><li>[Next step 2]</li></ul><p>Here\'s the <a href="https://example.com/proposal">proposal</a> we discussed. Let me know if you have any questions.</p><p>Best,<br>Your name</p>') },
  ];
})();
