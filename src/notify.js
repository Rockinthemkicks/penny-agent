// Phone summary: Gmail (same App Password setup as the forecast email) and/or Telegram.
import { env } from './config.js';

export async function notify(subject, text) {
  const sent = [];
  if (env.gmailUser && env.gmailAppPassword && env.emailTo) {
    const { default: nodemailer } = await import('nodemailer');
    const t = nodemailer.createTransport({ service: 'gmail', auth: { user: env.gmailUser, pass: env.gmailAppPassword } });
    await t.sendMail({ from: env.gmailUser, to: env.emailTo, subject, text });
    sent.push('email');
  }
  if (env.telegramToken && env.telegramChat) {
    const r = await fetch(`https://api.telegram.org/bot${env.telegramToken}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.telegramChat, text: `${subject}\n\n${text}`.slice(0, 4000) }),
    });
    if (r.ok) sent.push('telegram');
  }
  if (!sent.length) console.log('(no email/Telegram secrets set; summary printed only)');
  return sent;
}
