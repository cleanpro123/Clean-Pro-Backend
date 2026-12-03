const nodemailer = require('nodemailer');
const env = require('../../config/env');
const logger = require('../../config/logger');

// Two ways to send:
//   1. Resend (RESEND_API_KEY set) — plain HTTPS, works on hosts that block
//      outbound SMTP ports (e.g. Render's free plan). Used in production.
//   2. SMTP via nodemailer (EMAIL_USER + EMAIL_APP_PASSWORD) — local/dev fallback.
// With neither configured the message is only logged (dev convenience).

const RESEND_URL = 'https://api.resend.com/emails';
const SEND_TIMEOUT_MS = 15_000;

class EmailSendError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'EmailSendError';
    this.code = 'EMAIL_SEND_FAILED';
    this.cause = cause;
  }
}

async function sendViaResend({ to, subject, text, html }) {
  let res;
  try {
    res = await fetch(RESEND_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.email.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: env.email.from, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch (err) {
    throw new EmailSendError(`Resend request failed: ${err.message}`, err);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new EmailSendError(`Resend rejected the email (${res.status}): ${body.message || body.name || 'unknown error'}`);
  }
  return { messageId: body.id };
}

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  if (!env.email.user || !env.email.pass) return null;
  transporter = nodemailer.createTransport({
    host: env.email.host,
    port: env.email.port,
    secure: env.email.secure,
    auth: { user: env.email.user, pass: env.email.pass },
    // Fail in seconds (not nodemailer's 2-minute default) if the port is blocked.
    connectionTimeout: SEND_TIMEOUT_MS,
    greetingTimeout: SEND_TIMEOUT_MS,
    socketTimeout: SEND_TIMEOUT_MS,
  });
  return transporter;
}

async function sendViaSmtp(tx, { to, subject, text, html }) {
  try {
    return await tx.sendMail({ from: env.email.from, to, subject, text, html });
  } catch (err) {
    throw new EmailSendError(`SMTP send failed: ${err.message}`, err);
  }
}

async function sendMail({ to, subject, text, html }) {
  const mail = { to, subject, text, html };
  let info;
  try {
    if (env.email.resendApiKey) {
      info = await sendViaResend(mail);
    } else {
      const tx = getTransporter();
      if (!tx) {
        logger.warn(
          { to, subject, text },
          'Email not configured (RESEND_API_KEY or EMAIL_USER / EMAIL_APP_PASSWORD missing) — skipping real send'
        );
        return { skipped: true };
      }
      info = await sendViaSmtp(tx, mail);
    }
  } catch (err) {
    logger.error({ err, to, subject }, 'Email send failed');
    throw err;
  }
  logger.info({ to, subject, messageId: info.messageId }, 'Email sent');
  return info;
}

function otpEmail(code, ttlMinutes) {
  const subject = 'Your Clean Pro verification code';
  const text = `Your Clean Pro verification code is ${code}. It expires in ${ttlMinutes} minutes.`;
  const html = `
  <div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:440px;margin:0 auto;padding:24px;color:#0f172a">
    <div style="text-align:center;margin-bottom:16px">
      <div style="display:inline-block;background:#1B6FC4;color:#fff;font-weight:800;font-size:18px;border-radius:14px;padding:10px 16px">Clean Pro</div>
    </div>
    <h2 style="font-size:18px;margin:0 0 8px">Verify your email</h2>
    <p style="font-size:14px;color:#475569;margin:0 0 20px">Use this code to finish creating your Clean Pro account. It expires in ${ttlMinutes} minutes.</p>
    <div style="font-size:34px;font-weight:800;letter-spacing:10px;text-align:center;background:#EAF4FF;color:#1B6FC4;border-radius:14px;padding:18px 0">${code}</div>
    <p style="font-size:12px;color:#94a3b8;margin:20px 0 0">If you didn't request this, you can safely ignore this email.</p>
  </div>`;
  return { subject, text, html };
}

module.exports = { sendMail, otpEmail, EmailSendError };
