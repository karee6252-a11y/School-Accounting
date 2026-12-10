/**
 * Vercel Serverless — إرسال Web Push للأدمن
 * يحتاج: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
 */
const webpush = require('web-push');

// مفتاح الويب العام لمشروع Firebase (نفس اللي في firebase-config.js — مش سر)
const FIREBASE_WEB_API_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyBI76EQVpd21sgAHKMBmdDCKLJU9s8RrXQ';

// خدمات الـ Push الحقيقية بس — عشان الـ API ما يتستخدمش يبعت طلبات لأي سيرفر
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /^android\.googleapis\.com$/];

function isPushEndpoint(ep) {
  try {
    const u = new URL(String(ep));
    return u.protocol === 'https:' && PUSH_HOSTS.some(re => re.test(u.hostname));
  } catch { return false; }
}

function setCors(req, res) {
  // نفس الموقع بس (الصفحات بتنادي /api/notify-admins من نفس الدومين)
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host && origin.replace(/^https?:\/\//, '') === host) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

// التحقق من توكن Firebase بتاع المستخدم اللي باعت الإشعار
async function verifyIdToken(idToken) {
  if (!idToken) return null;
  try {
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_WEB_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    });
    if (!r.ok) return null;
    const j = await r.json();
    const u = j && j.users && j.users[0];
    return u && u.email ? String(u.email).toLowerCase() : null;
  } catch { return null; }
}

module.exports = async function handler(req, res) {
  setCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || 'mailto:admin@schools-system.com';

  if (!publicKey || !privateKey) {
    return res.status(503).json({
      error: 'Push not configured',
      hint: 'Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY on Vercel',
    });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  body = body || {};

  const auth = String(req.headers.authorization || '');
  const callerEmail = await verifyIdToken(auth.startsWith('Bearer ') ? auth.slice(7) : '');
  const ALLOWED_DOMAINS = ['schools-system.com', 'bristol-school.com', 'cardiff-school.com',
    'stanford-school.com', 'stanford1-school.com', 'stanford2-school.com'];
  if (!callerEmail || !ALLOWED_DOMAINS.includes(callerEmail.split('@')[1])) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const title = String(body.title || 'إشعار جديد').slice(0, 120);
  const text = String(body.body || '').slice(0, 300);
  let url = String(body.url || '/admin.html').slice(0, 200);
  if (!url.startsWith('/') || url.startsWith('//')) url = '/admin.html';   // روابط داخل الموقع بس
  const subscriptions = Array.isArray(body.subscriptions) ? body.subscriptions : [];

  if (!subscriptions.length) {
    return res.status(400).json({ error: 'No subscriptions' });
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);

  const payload = JSON.stringify({ title, body: text, url });
  const results = await Promise.allSettled(
    subscriptions.slice(0, 40).map((sub) => {
      if (!sub || !isPushEndpoint(sub.endpoint)) return Promise.reject(new Error('invalid sub'));
      return webpush.sendNotification(sub, payload);
    })
  );

  const sent = results.filter((r) => r.status === 'fulfilled').length;
  const failed = results.length - sent;

  return res.status(200).json({ ok: true, sent, failed });
};
