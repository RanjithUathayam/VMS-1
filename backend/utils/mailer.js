const nodemailer = require('nodemailer');

// Kept short: the vendor is waiting on the login screen while the mail is handed over.
const SMTP_TIMEOUT_MS = 5000;

const EMAIL_PATTERN = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;

/** Returns the trimmed address if `value` is exactly one well-formed email address, otherwise null. */
function parseEmail(value) {
    if (typeof value !== 'string') return null;
    const email = value.trim();
    return email.length <= 254 && EMAIL_PATTERN.test(email) ? email : null;
}

let transporter;
function getTransporter() {
    if (!process.env.SMTP_HOST) return null;
    if (!transporter) {
        const port = parseInt(process.env.SMTP_PORT, 10) || 587;
        transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port,
            secure: port === 465, // 465 = TLS from the start; 587/25 upgrade via STARTTLS
            auth: process.env.SMTP_USER
                ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD }
                : undefined,
            connectionTimeout: SMTP_TIMEOUT_MS,
            greetingTimeout: SMTP_TIMEOUT_MS,
            socketTimeout: SMTP_TIMEOUT_MS,
        });
    }
    return transporter;
}

/**
 * Emails the login OTP. Skips silently when the address is missing or malformed.
 * Never throws: a mail problem must not block the WhatsApp login. Returns true only if sent.
 */
async function sendOtpEmail(address, otp) {
    const to = parseEmail(address);
    if (!to) return false;

    const transport = getTransporter();
    if (!transport) {
        console.error('[send-otp:email] SMTP_HOST is not configured — email not sent.');
        return false;
    }

    try {
        await transport.sendMail({
            from: process.env.SMTP_FROM || process.env.SMTP_USER,
            to,
            subject: 'Your DWP login OTP',
            text: `Your OTP for Digital Warehouse Platform login is ${otp}.\n\n`
                + 'It is valid for 5 minutes. Do not share it with anyone.\n'
                + 'If you did not request this, please ignore this email.',
        });
        return true;
    } catch (err) {
        console.error('[send-otp:email] send failed:', err);
        return false;
    }
}

module.exports = { parseEmail, sendOtpEmail };
