const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');

const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || '';
const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
const WHATSAPP_TEMPLATE_NAME = process.env.WHATSAPP_TEMPLATE_NAME || '';
const WHATSAPP_TEMPLATE_LANG = process.env.WHATSAPP_TEMPLATE_LANG || 'en_US';
const ALERT_WEBHOOK_URL = process.env.ALERT_WEBHOOK_URL || '';
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || '';
const PRO_MONTHLY_INR = Number(process.env.PRO_MONTHLY_INR || 99);
const PRO_YEARLY_INR = Number(process.env.PRO_YEARLY_INR || 799);
const TZ_OFFSET_MINUTES = Number(process.env.TZ_OFFSET_MINUTES ?? 330);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function createDefaultStore() {
  return {
    activeUserId: null,
    users: [],
    metrics: { installs: 0 },
  };
}

function normalizeWhatsappDigits(raw) {
  const digits = String(raw || '').replace(/\D/g, '').replace(/^0+/, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `91${digits}`;
  if (digits.length >= 10 && digits.length <= 15) return digits;
  return String(raw || '').replace(/\D/g, '');
}

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_FILE)) {
    fs.writeFileSync(STORE_FILE, JSON.stringify(createDefaultStore(), null, 2), 'utf8');
  }
}

function normalizeUser(u) {
  const type = u?.type === 'shop' ? 'shop' : 'home';
  return {
    id: String(u?.id || `usr_${Date.now()}`),
    type,
    accountName: String(u?.accountName || (type === 'shop' ? 'My Shop' : 'My Home')),
    whatsappNumber: normalizeWhatsappDigits(u?.whatsappNumber || ''),
    pin: String(u?.pin || ''),
    defaultReminderDays: Number(u?.defaultReminderDays || (type === 'shop' ? 15 : 3)),
    alertTime: /^\d{2}:\d{2}$/.test(String(u?.alertTime || '')) ? u.alertTime : '09:00',
    notificationsEnabled: u?.notificationsEnabled !== false,
    lastAlertDate: String(u?.lastAlertDate || ''),
    lastAlertSignature: String(u?.lastAlertSignature || ''),
    alertLogs: Array.isArray(u?.alertLogs) ? u.alertLogs.slice(0, 30) : [],
    isPro: Boolean(u?.isPro),
    proPlan: String(u?.proPlan || ''),
    createdAt: String(u?.createdAt || new Date().toISOString()),
    items: Array.isArray(u?.items) ? u.items : [],
    history: Array.isArray(u?.history) ? u.history : [],
  };
}

function deduplicateUsers(rawUsers) {
  const map = new Map();
  for (const raw of rawUsers) {
    const u = normalizeUser(raw);
    const key = `${u.whatsappNumber}|${u.type}`;
    const existing = map.get(key);
    if (!existing || u.items.length > existing.items.length) {
      map.set(key, u);
    }
  }
  return Array.from(map.values());
}

function normalizeStore(raw) {
  if (!raw || typeof raw !== 'object') return createDefaultStore();
  const users = Array.isArray(raw.users) ? deduplicateUsers(raw.users) : [];
  const activeExists = users.some((u) => u.id === raw.activeUserId);
  return {
    activeUserId: activeExists ? raw.activeUserId : null,
    users,
    metrics: {
      installs: Number(raw.metrics?.installs || 0),
    },
  };
}

function readStore() {
  ensureStore();
  try {
    return normalizeStore(JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')));
  } catch {
    return createDefaultStore();
  }
}

function writeStore(data) {
  ensureStore();
  const clean = normalizeStore(data);
  fs.writeFileSync(STORE_FILE, JSON.stringify(clean, null, 2), 'utf8');
  return clean;
}

// ---------- Date & Expiry Helpers (IST / Configured Offset) ----------
function getZonedParts(now = new Date()) {
  const shifted = new Date(now.getTime() + TZ_OFFSET_MINUTES * 60000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hhmm: `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`,
    dateKey: `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`,
    todayUtcMs: Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()),
  };
}

function localDateKey(date = new Date()) {
  return getZonedParts(date).dateKey;
}

function daysUntil(expiryStr) {
  if (!expiryStr || !/^\d{4}-\d{2}-\d{2}$/.test(expiryStr)) return 9999;
  const [y, m, d] = expiryStr.split('-').map(Number);
  const expUtcMs = Date.UTC(y, m - 1, d);
  const { todayUtcMs } = getZonedParts();
  return Math.round((expUtcMs - todayUtcMs) / 86400000);
}

function getUrgentItemsForUser(user) {
  const defaultDays = Number(user.defaultReminderDays || (user.type === 'shop' ? 15 : 3));
  return (user.items || [])
    .map((item) => {
      const left = daysUntil(item.expiryDate);
      const threshold = Number(item.remindDays ?? defaultDays);
      if (left < 0) return { item, left, status: `Expired ${Math.abs(left)}d ago` };
      if (left === 0) return { item, left, status: 'Expires Today!' };
      if (left <= threshold) return { item, left, status: `${left}d left` };
      return null;
    })
    .filter(Boolean)
    .sort((a, b) => a.left - b.left);
}

// ---------- Automatic WhatsApp / Webhook Delivery ----------
async function sendWhatsAppCloudMessage(toDigits, messageText, templateVars = null) {
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_NUMBER_ID || !toDigits) {
    return { sent: false, channel: 'whatsapp-cloud', reason: 'WhatsApp Cloud API credentials not configured' };
  }
  const url = `https://graph.facebook.com/v21.0/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
  let payload;

  if (WHATSAPP_TEMPLATE_NAME) {
    const templateObj = {
      name: WHATSAPP_TEMPLATE_NAME,
      language: { code: WHATSAPP_TEMPLATE_LANG },
    };
    if (WHATSAPP_TEMPLATE_NAME !== 'hello_world' && Array.isArray(templateVars) && templateVars.length > 0) {
      templateObj.components = [
        {
          type: 'body',
          parameters: templateVars.map((v) => ({ type: 'text', text: String(v).slice(0, 500) })),
        },
      ];
    }
    payload = {
      messaging_product: 'whatsapp',
      to: toDigits,
      type: 'template',
      template: templateObj,
    };
  } else {
    payload = {
      messaging_product: 'whatsapp',
      to: toDigits,
      type: 'text',
      text: { body: messageText },
    };
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text();
    return { sent: false, channel: 'whatsapp-cloud', reason: errText };
  }
  return { sent: true, channel: 'whatsapp-cloud' };
}

async function sendWebhookAlert(payload) {
  if (!ALERT_WEBHOOK_URL) return { sent: false };
  try {
    const res = await fetch(ALERT_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { sent: res.ok, channel: 'webhook' };
  } catch (err) {
    return { sent: false, channel: 'webhook', reason: err.message };
  }
}

async function supabaseFetch(restPath, options = {}) {
  const authHeaders = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    'Content-Type': 'application/json',
  };
  if (SUPABASE_SERVICE_ROLE_KEY.startsWith('eyJ')) {
    authHeaders.Authorization = `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`;
  }

  const res = await fetch(`${SUPABASE_URL}/rest/v1/${restPath}`, {
    ...options,
    headers: {
      ...authHeaders,
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    throw new Error(`Supabase HTTP ${res.status}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function runSupabaseExpirySweep(forceUserId = null) {
  const now = new Date();
  const { dateKey: today, hhmm: currentHHMM } = getZonedParts(now);
  const triggered = [];

  const accounts = await supabaseFetch('sg_accounts?select=*');
  const activeItems = await supabaseFetch('sg_items?status=eq.active&select=*');
  const itemsByAcc = new Map();
  for (const row of activeItems || []) {
    if (!itemsByAcc.has(row.account_id)) itemsByAcc.set(row.account_id, []);
    itemsByAcc.get(row.account_id).push({
      id: row.id,
      name: row.name,
      expiryDate: row.expiry_date,
      remindDays: row.remind_days,
    });
  }

  for (const acc of accounts || []) {
    if (!acc.notifications_enabled) continue;
    if (forceUserId && acc.id !== forceUserId) continue;

    const alreadySentToday = acc.last_alert_date === today;
    const dueByClock = currentHHMM >= (acc.alert_time || '09:00');
    if (!forceUserId && (alreadySentToday || !dueByClock)) continue;

    const userShape = {
      type: acc.account_type,
      defaultReminderDays: acc.default_reminder_days,
      items: itemsByAcc.get(acc.id) || [],
    };
    const urgent = getUrgentItemsForUser(userShape);
    if (urgent.length === 0) continue;

    const lines = urgent.slice(0, 8).map((u) => `• ${u.item.name} (${u.status}, Exp: ${u.item.expiryDate})`);
    const prefix = acc.account_type === 'shop' ? '🏪 ShelfGuard Shop Stock Alert' : '🏠 ShelfGuard Home Reminder';
    const msg = `${prefix} (${acc.account_name}):\n${lines.join('\n')}`;
    const summaryInline = urgent.slice(0, 5).map((u) => `${u.item.name} (${u.status})`).join(', ');

    const waResult = await sendWhatsAppCloudMessage(acc.whatsapp_number, msg, [acc.account_name, summaryInline]);
    const webhookResult = await sendWebhookAlert({
      userId: acc.id,
      accountName: acc.account_name,
      accountType: acc.account_type,
      whatsappNumber: acc.whatsapp_number,
      urgentCount: urgent.length,
      message: msg,
    });

    const deliveryChannels = ['browser-push'];
    if (waResult.sent) deliveryChannels.push('whatsapp-cloud');
    if (webhookResult.sent) deliveryChannels.push('webhook');

    await supabaseFetch(`sg_accounts?id=eq.${acc.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ last_alert_date: today }),
    });
    await supabaseFetch('sg_alert_logs', {
      method: 'POST',
      body: JSON.stringify({
        id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        account_id: acc.id,
        item_count: urgent.length,
        summary: urgent.slice(0, 3).map((u) => `${u.item.name} (${u.status})`).join(', '),
        channels: deliveryChannels,
        whatsapp_auto_sent: waResult.sent,
      }),
    });

    triggered.push({ userId: acc.id, urgentCount: urgent.length, channels: deliveryChannels });
  }

  return { checkedAt: now.toISOString(), source: 'supabase', triggered };
}

async function runScheduledExpirySweep(forceUserId = null) {
  if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
    try {
      return await runSupabaseExpirySweep(forceUserId);
    } catch (err) {
      console.error('Supabase sweep error:', err.message);
    }
  }

  const store = readStore();
  const now = new Date();
  const { dateKey: today, hhmm: currentHHMM } = getZonedParts(now);
  let changed = false;
  const triggered = [];

  for (const user of store.users) {
    if (!user.notificationsEnabled) continue;
    if (forceUserId && user.id !== forceUserId) continue;

    const alreadySentToday = user.lastAlertDate === today;
    const dueByClock = currentHHMM >= (user.alertTime || '09:00');
    if (!forceUserId && (alreadySentToday || !dueByClock)) continue;

    const urgent = getUrgentItemsForUser(user);
    if (urgent.length === 0) continue;

    const lines = urgent.slice(0, 8).map((u) => `• ${u.item.name} (${u.status}, Exp: ${u.item.expiryDate})`);
    const prefix = user.type === 'shop' ? '🏪 ShelfGuard Shop Stock Alert' : '🏠 ShelfGuard Home Reminder';
    const msg = `${prefix} (${user.accountName}):\n${lines.join('\n')}`;
    const summaryInline = urgent.slice(0, 5).map((u) => `${u.item.name} (${u.status})`).join(', ');

    const waResult = await sendWhatsAppCloudMessage(user.whatsappNumber, msg, [user.accountName, summaryInline]);
    const webhookResult = await sendWebhookAlert({
      userId: user.id,
      accountName: user.accountName,
      accountType: user.type,
      whatsappNumber: user.whatsappNumber,
      urgentCount: urgent.length,
      message: msg,
      items: urgent.map((u) => ({ name: u.item.name, expiryDate: u.item.expiryDate, status: u.status })),
    });

    const deliveryChannels = ['browser-push'];
    if (waResult.sent) deliveryChannels.push('whatsapp-cloud');
    if (webhookResult.sent) deliveryChannels.push('webhook');

    user.lastAlertDate = today;
    user.alertLogs = [
      {
        id: `log_${Date.now()}`,
        sentAt: new Date().toISOString(),
        itemCount: urgent.length,
        summary: urgent.slice(0, 3).map((u) => `${u.item.name} (${u.status})`).join(', '),
        channels: deliveryChannels,
        whatsappAutoSent: waResult.sent,
      },
      ...(user.alertLogs || []),
    ].slice(0, 30);

    changed = true;
    triggered.push({ userId: user.id, urgentCount: urgent.length, channels: deliveryChannels });
  }

  if (changed) {
    writeStore(store);
  }
  return { checkedAt: now.toISOString(), triggered };
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(JSON.stringify(payload));
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1e6) reject(new Error('Payload too large'));
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

async function readBody(req) {
  const raw = await readRawBody(req);
  return raw ? JSON.parse(raw) : {};
}

function timingSafeHexEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function activateProAccount(accountId, plan = 'monthly', paymentId = '') {
  const cleanId = String(accountId || '').trim();
  const cleanPlan = plan === 'yearly' ? 'yearly' : 'monthly';
  if (!cleanId) return { ok: false, error: 'Missing accountId' };

  if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
    try {
      await supabaseFetch(`sg_accounts?id=eq.${encodeURIComponent(cleanId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_pro: true, pro_plan: cleanPlan }),
      });
    } catch (err) {
      console.error('Supabase Pro activation error:', err.message);
    }
  }

  const store = readStore();
  const match = store.users.find((u) => u.id === cleanId);
  if (match) {
    match.isPro = true;
    match.proPlan = cleanPlan;
    match.proPaymentId = String(paymentId || '');
    writeStore(store);
  }
  return { ok: true, isPro: true, plan: cleanPlan, paymentId: String(paymentId || '') };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    return res.end();
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      service: 'ShelfGuard',
      supabaseConfigured: Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY),
      whatsappCloudConfigured: Boolean(WHATSAPP_TOKEN && WHATSAPP_PHONE_NUMBER_ID),
      razorpayConfigured: Boolean(RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET),
      webhookConfigured: Boolean(ALERT_WEBHOOK_URL),
      time: new Date().toISOString(),
    });
  }

  if (pathname === '/api/store' && req.method === 'GET') {
    return sendJson(res, 200, readStore());
  }

  if (pathname === '/api/store' && req.method === 'PUT') {
    try {
      const next = await readBody(req);
      const saved = writeStore(next);
      return sendJson(res, 200, { ok: true, store: saved });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/metrics/install' && req.method === 'POST') {
    const store = readStore();
    store.metrics = { installs: Number(store.metrics?.installs || 0) + 1 };
    writeStore(store);
    return sendJson(res, 200, { ok: true, installs: store.metrics.installs });
  }

  if (pathname === '/api/alerts/sweep' && (req.method === 'POST' || req.method === 'GET')) {
    const body = req.method === 'POST' ? await readBody(req).catch(() => ({})) : {};
    const result = await runScheduledExpirySweep(body.userId || null);
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (pathname === '/api/whatsapp/test' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    const to = normalizeWhatsappDigits(body.to || '');
    if (!to) return sendJson(res, 400, { ok: false, error: 'Valid WhatsApp number required in "to"' });
    const result = await sendWhatsAppCloudMessage(
      to,
      body.message || '✅ ShelfGuard test alert: Your WhatsApp expiry notifications are connected!',
      [body.accountName || 'ShelfGuard', 'Test Expiry Alert Connected']
    );
    return sendJson(res, result.sent ? 200 : 400, { ok: result.sent, ...result });
  }

  if (pathname === '/api/payments/create-order' && req.method === 'POST') {
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
      return sendJson(res, 400, { ok: false, error: 'Razorpay credentials not configured on server' });
    }
    const body = await readBody(req).catch(() => ({}));
    const accountId = String(body.accountId || '').trim();
    const plan = body.plan === 'yearly' ? 'yearly' : 'monthly';
    if (!accountId) return sendJson(res, 400, { ok: false, error: 'accountId is required' });

    const amountPaise = Math.round((plan === 'yearly' ? PRO_YEARLY_INR : PRO_MONTHLY_INR) * 100);
    const auth = Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString('base64');
    try {
      const rpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: amountPaise,
          currency: 'INR',
          receipt: `sg_${Date.now()}`,
          notes: { accountId, plan },
        }),
      });
      const order = await rpRes.json().catch(() => ({}));
      if (!rpRes.ok || !order.id) {
        return sendJson(res, 400, { ok: false, error: order?.error?.description || 'Failed to create Razorpay order' });
      }
      return sendJson(res, 200, {
        ok: true,
        keyId: RAZORPAY_KEY_ID,
        orderId: order.id,
        amount: order.amount,
        currency: order.currency || 'INR',
        plan,
      });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/payments/verify' && req.method === 'POST') {
    if (!RAZORPAY_KEY_SECRET) {
      return sendJson(res, 400, { ok: false, error: 'Razorpay secret not configured on server' });
    }
    const body = await readBody(req).catch(() => ({}));
    const orderId = String(body.razorpay_order_id || '').trim();
    const paymentId = String(body.razorpay_payment_id || '').trim();
    const sig = String(body.razorpay_signature || '').trim();
    const accountId = String(body.accountId || '').trim();
    const plan = body.plan === 'yearly' ? 'yearly' : 'monthly';

    if (!orderId || !paymentId || !sig || !accountId) {
      return sendJson(res, 400, { ok: false, error: 'Missing Razorpay verification fields' });
    }

    const expected = crypto.createHmac('sha256', RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
    if (!timingSafeHexEqual(expected, sig)) {
      return sendJson(res, 403, { ok: false, error: 'Invalid payment signature' });
    }

    const activated = await activateProAccount(accountId, plan, paymentId);
    return sendJson(res, 200, activated);
  }

  if (pathname === '/api/payments/razorpay-webhook' && req.method === 'POST') {
    if (!RAZORPAY_WEBHOOK_SECRET) {
      return sendJson(res, 400, { ok: false, error: 'RAZORPAY_WEBHOOK_SECRET not configured' });
    }
    const raw = await readRawBody(req).catch(() => '');
    const sig = req.headers['x-razorpay-signature'] || '';
    const expected = crypto.createHmac('sha256', RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
    if (!timingSafeHexEqual(expected, sig)) {
      return sendJson(res, 403, { ok: false, error: 'Invalid webhook signature' });
    }
    try {
      const evt = JSON.parse(raw || '{}');
      const eventName = evt.event || '';
      if (eventName === 'payment.captured' || eventName === 'order.paid') {
        const payEntity = evt.payload?.payment?.entity || {};
        const orderEntity = evt.payload?.order?.entity || {};
        const notes = { ...(orderEntity.notes || {}), ...(payEntity.notes || {}) };
        const noteAccountId = notes.accountId || notes.account_id;
        if (noteAccountId) {
          await activateProAccount(noteAccountId, notes.plan || 'monthly', payEntity.id || '');
        }
      }
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  const mappedPath = pathname === '/' ? 'index.html' : pathname === '/admin' ? 'admin.html' : pathname;
  let filePath = path.join(PUBLIC_DIR, mappedPath);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

function getLanUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const iface of Object.values(nets)) {
    for (const addr of iface || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        urls.push(`http://${addr.address}:${port}`);
      }
    }
  }
  return urls;
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ShelfGuard Desktop: http://localhost:${PORT}`);
  const lanUrls = getLanUrls(PORT);
  lanUrls.forEach((u) => console.log(`ShelfGuard Mobile (Same Wi-Fi): ${u}`));
  runScheduledExpirySweep().catch(() => {});
  setInterval(() => {
    runScheduledExpirySweep().catch(() => {});
  }, 60 * 1000);
});
