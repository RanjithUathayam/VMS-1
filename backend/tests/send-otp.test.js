const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const nodemailer = require('nodemailer');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.INTERAKT_API_TOKEN = 'test-token';
process.env.SMTP_HOST = 'smtp.test';

// Stub the database, WhatsApp and SMTP so no real message or query is ever sent.
let mailAddres, whatsappOk, smtpOk, mails, whatsapps;
const request = { input: () => request, query: async () => ({ recordset: [{ CardCode: 'V1', MailAddres: mailAddres }] }) };
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { pool: { request: () => request }, sql: {} } };
nodemailer.createTransport = () => ({
    sendMail: async (mail) => {
        if (!smtpOk) throw new Error('smtp down');
        mails.push(mail);
    },
});
const realFetch = global.fetch;
global.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.interakt.ai/')) return realFetch(url, options);
    whatsapps.push(JSON.parse(options.body));
    return { ok: whatsappOk, status: whatsappOk ? 200 : 500 };
};

const { parseEmail } = require('../utils/mailer');
const app = express().use(express.json()).use('/', require('../api/auth'));
let server, phone = 9000000000;
test.before(() => new Promise((resolve) => { server = app.listen(0, resolve); }));
test.after(() => { server.close(); global.fetch = realFetch; });

async function sendOtp(address, { whatsapp = true, smtp = true } = {}) {
    mailAddres = address; whatsappOk = whatsapp; smtpOk = smtp; mails = []; whatsapps = [];
    const res = await realFetch(`http://127.0.0.1:${server.address().port}/send-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mobileNumber: String(phone++) }),
    });
    return { status: res.status, body: await res.json() };
}

test('parseEmail accepts one well-formed address only', () => {
    assert.equal(parseEmail('  ravi.k@example.co.in '), 'ravi.k@example.co.in');
    for (const bad of [null, undefined, '', '-', 'Gandhi Street,', 'a@b', 'a@@b.com', 'a b@c.com', 'a@b..com',
        '.a@b.com', 'a@-b.com', 'a@b.com,c@d.com', 'a@b.com;c@d.com', 'a@b.com\r\nBcc: x@y.com', 'A <a@b.com>']) {
        assert.equal(parseEmail(bad), null, String(bad));
    }
});

test('valid address: same OTP goes to WhatsApp and email', async () => {
    const { status, body } = await sendOtp('ravi@example.com');
    assert.equal(status, 200);
    assert.match(body.message, /WhatsApp and your registered email/);
    assert.equal(mails[0].to, 'ravi@example.com');
    const otp = whatsapps[0].template.bodyValues[0];
    assert.ok(mails[0].text.includes(otp));
    assert.ok(!JSON.stringify(body).includes(otp));
});

test('missing or invalid address: email skipped, WhatsApp still sent', async () => {
    for (const address of [null, '-', 'Gandhi Street,']) {
        const { status, body } = await sendOtp(address);
        assert.equal(status, 200);
        assert.equal(body.message, 'An OTP has been sent to WhatsApp.');
        assert.equal(mails.length, 0);
    }
});

test('one channel failing does not block the other; both failing is an error', async () => {
    assert.equal((await sendOtp('ravi@example.com', { smtp: false })).body.message, 'An OTP has been sent to WhatsApp.');
    assert.equal((await sendOtp('ravi@example.com', { whatsapp: false })).body.message, 'An OTP has been sent to your registered email.');
    assert.equal((await sendOtp('ravi@example.com', { whatsapp: false, smtp: false })).status, 500);
    assert.equal((await sendOtp('-', { whatsapp: false })).status, 500);
});
