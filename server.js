'use strict';
/* ==========================================================================
   WESAM NET 🐦‍🔥 (R) - سيرفر الهوتسبت (النسخة النهائية)
   --------------------------------------------------------------------------
   شو بيعمل هاد الملف؟
   1) بيتحقق من رسالة الدفع (Jawwal Pay) وبيبيع بطاقة من المخزون.
   2) بيدير المخزون (إضافة بطاقات / عرضها) من صفحة /admin ومن بوت تيليجرام.
   3) بوت تيليجرام بأزرار: عرض البطاقات، حالة الراوتر، إضافة بطاقات، المبيعات...
   4) إشعارات: بيعة جديدة، مخزون قليل، أول تسجيل دخول للبطاقة، قرب انتهاء البطاقة،
      انقطاع الراوتر، تغيّر الـ IP العام.
   5) الراوتر بيبعت إشارات للسيرفر (سكربتات بمجلد router/).
   6) قناة بيع واتساب رسمية (Cloud API): نفس المخزون والمبيعات، وإشعاراتها على تيليجرام.

   ملاحظة: بدون أي مكتبات خارجية (Node 18 أو أحدث). كل الأسرار بمتغيرات Render
   (Environment) وليس هون بالملف.
   ========================================================================== */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/* ==========================================================================
   1) الإعدادات - كلها بتنقرأ من Render > Environment
   ========================================================================== */
const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || '';                 // باسورد صفحة /admin (إجباري)
const SELLER_LAST9 = (process.env.SELLER_NUMBER || '0599747574').replace(/\D/g, '').slice(-9); // رقمك
const REQUIRE_RECEIPT = false; // ملغي نهائياً بطلب وسام (2026-11-29): الشراء بتحقق رسالة الزبون فقط // true = لازم إشعار استلام من جوالك
const INCOMING_SECRET = process.env.INCOMING_SECRET || '';     // سر تطبيق SMS Forwarder (إشعار الاستلام)
const RECEIPT_MAX_AGE_MIN = Number(process.env.RECEIPT_MAX_AGE_MIN || 30);
const HASH_TTL_SEC = 60 * 60 * 24 * 30;                        // رسالة الدفع المستخدمة ما بتنقبل 30 يوم
const DUP_WINDOW_SEC = 10 * 60;                                 // حظر إعادة الشراء بنفس رسالة الدفع خلال 10 دقائق (طلب وسام 2026-12-10)
const SEEN_TTL_SEC = 60 * 60;                                   // تذكّر رسالة الدفع المستخدمة ساعة وحدة: بعد الـ10 دقائق وخلال الساعة الشراء بده موافقة وسام
const PEND_TTL_MS = Number(process.env.PEND_TTL_MS || 30 * 60 * 1000); // طلب الموافقة بينتهي إذا وسام ما رد خلال 30 دقيقة

const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';         // توكن بوت تيليجرام
const OWNERS = String(process.env.TELEGRAM_CHAT_ID || '')      // رقمك (ممكن أكتر من رقم بفاصلة)
  .split(',').map(s => s.trim()).filter(Boolean);
const TG_API = process.env.TG_API || 'https://api.telegram.org';
const TG_SECRET = crypto.createHash('sha256').update(TG_TOKEN || 'x').digest('hex').slice(0, 32); // سر الـ webhook

const WA_TOKEN = process.env.WHATSAPP_TOKEN || '';             // توكن واتساب Cloud API الدائم (من Meta)
const WA_PHONE_ID = process.env.WHATSAPP_PHONE_ID || '';       // معرّف رقم هاتف بوت الواتساب
const WA_VERIFY = process.env.WHATSAPP_VERIFY_TOKEN || '';     // كلمة تحقق الـ webhook (إحنا بنختارها)
const WA_SECRET = process.env.WHATSAPP_APP_SECRET || '';       // سر تطبيق Meta: للتحقق من توقيع الرسائل (اختياري)
const WA_API = process.env.WA_API || 'https://graph.facebook.com/v21.0';
const WA_ON = !!(WA_TOKEN && WA_PHONE_ID && WA_VERIFY);        // قناة الواتساب بتشتغل بس إذا اكتملت متغيراتها
/* أرقام وسام الشخصية لاستقبال الإشعارات واتساب (بدل تيليجرام، طلب 2026-12-13).
   الصيغة دولية بدون + (زي ما بتوصل من ميتا). ممكن أكتر من رقم بفاصلة عبر ADMIN_WHATSAPP. */
const WA_ADMINS = String(process.env.ADMIN_WHATSAPP || '970599747574')
  .split(',').map(x => x.replace(/\D/g, '')).filter(Boolean);
const LOW_STOCK = Number(process.env.LOW_STOCK || 3);          // نبّهني لما يضل هالعدد أو أقل بالباقة
const WARN_MIN = Number(process.env.WARN_MIN || 10);           // نبّهني قبل انتهاء البطاقة بـ X دقيقة

const ROUTER_SECRET = process.env.ROUTER_SECRET || '';         // سر سكربتات الراوتر
const OFFLINE_MIN = Number(process.env.OFFLINE_MIN || 3);      // الراوتر "منقطع" إذا ما بعت إشارة X دقيقة
const TZ_NAME = process.env.TZ_NAME || 'Asia/Hebron';          // توقيت فلسطين
const TICK_MS = Number(process.env.TICK_MS || 30000);
const NET_NAME = process.env.NET_NAME || 'R';            // اسم الشبكة بالإشعارات والسجل (R أو W)
const EVENTS_MAX = Number(process.env.EVENTS_MAX || 2000);      // حد سجل الأحداث التاريخي (دخول/شراء)          // كل قديش نفحص (للانتهاء/الانقطاع)
const TEST_FORCE_MINUTES = Number(process.env.TEST_FORCE_MINUTES || 0); // للتجربة فقط، اتركه فاضي

/* --------------------------------------------------------------------------
   الباقات: id = اسم داخلي ثابت (لا تغيّره بعد ما تبدأ البيع)
            name = الاسم اللي بيشوفه الزبون
            price = السعر بالشيكل (الزبون لازم يحوّل نفس المبلغ بالضبط)
            minutes = مدة البطاقة بالدقائق من أول تسجيل دخول (null = دائمة / بدون تنبيه انتهاء)
   لإضافة باقة: أضف سطر جديد. أمثلة جاهزة مكتوبة بالأسفل (شيل // لتفعيلها)
   -------------------------------------------------------------------------- */
const PLANS = [
  { id: 'd1',  name: '24 ساعة', price: 1,  minutes: 24 * 60 },
  { id: 'd3',  name: '3 أيام',  price: 3,  minutes: 3 * 24 * 60 },
  { id: 'd7',  name: 'أسبوع',   price: 7,  minutes: 7 * 24 * 60 },
  { id: 'd10', name: '10 أيام', price: 10, minutes: 10 * 24 * 60 },
  { id: 'd30', name: 'شهري',    price: 30, minutes: 30 * 24 * 60 }
  // { id: 'm3',   name: '3 شهور', price: 80,  minutes: 90 * 24 * 60 },
  // { id: 'life', name: 'دائمة',  price: 300, minutes: null }
];

/* ==========================================================================
   2) التخزين
   - Upstash Redis (دائم) إذا المتغيران موجودين. وإلا ملف data.json (مؤقت، بينمسح على Render).
   - الواجهة (الدوال) نفسها بالاثنين، فباقي الكود ما بيهتم أي واحد مستخدم.
   ========================================================================== */
class FileStore {
  constructor(file) {
    this.f = file;
    this.db = { stock: {}, hashes: {}, sales: [], receipts: {}, h: {}, seen: {}, pend: {}, pendHash: {}, events: [] };
    try { Object.assign(this.db, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) {}
  }
  _save() {
    try { fs.writeFileSync(this.f + '.tmp', JSON.stringify(this.db)); fs.renameSync(this.f + '.tmp', this.f); }
    catch (e) { console.error('save error', e.message); }
  }
  /* المخزون: قائمة بطاقات لكل باقة */
  async count(p) { return (this.db.stock[p] || []).length; }
  async list(p) { return (this.db.stock[p] || []).slice(); }
  async push(p, arr) { (this.db.stock[p] = this.db.stock[p] || []).push(...arr); this._save(); }
  async pop(p) { const a = this.db.stock[p] || []; const v = a.shift(); this._save(); return v || null; }
  /* حذف بطاقة من المخزون بيوزرها (بس اللي لسا ما انباعت) */
  async removeCard(p, user) {
    const a = this.db.stock[p] || [];
    const i = a.findIndex(x => { try { return JSON.parse(x).u === user; } catch (e) { return false; } });
    if (i < 0) return false;
    a.splice(i, 1); this._save(); return true;
  }
  /* منع تكرار رسالة الدفع */
  async claimHash(h, ttl) {
    const now = Date.now(), e = this.db.hashes[h];
    if (e && e > now) return false;
    this.db.hashes[h] = now + ttl * 1000; this._save(); return true;
  }
  async releaseHash(h) { delete this.db.hashes[h]; this._save(); }
  /* تذكّر رسائل الدفع المستخدمة (ساعة): القيمة وقت أول استخدام */
  async seenGet(h) { const e = (this.db.seen || {})[h]; return (e && e.exp > Date.now()) ? e.t : null; }
  async seenSet(h, t, ttl) { (this.db.seen = this.db.seen || {})[h] = { t, exp: Date.now() + ttl * 1000 }; this._save(); }
  /* طلبات شراء بانتظار موافقة وسام */
  async putPend(id, o) { (this.db.pend = this.db.pend || {})[id] = o; (this.db.pendHash = this.db.pendHash || {})[o.hash] = id; this._save(); }
  async getPend(id) { return (this.db.pend || {})[id] || null; }
  async savePend(o) { (this.db.pend = this.db.pend || {})[o.id] = o; this._save(); }
  async delPend(id) { const o = (this.db.pend || {})[id]; if (o && this.db.pendHash) delete this.db.pendHash[o.hash]; if (this.db.pend) delete this.db.pend[id]; this._save(); }
  async delPendHash(h) { if (this.db.pendHash) { delete this.db.pendHash[h]; this._save(); } }
  async pendByHash(h) { return (this.db.pendHash || {})[h] || null; }
  async listPend() { return Object.values(this.db.pend || {}); }
  /* سجل المبيعات */
  async addSale(s) { this.db.sales.unshift(s); if (this.db.sales.length > 1000) this.db.sales.length = 1000; this._save(); }
  async sales(n) { return this.db.sales.slice(0, n); }
  /* سجل تاريخي: كل تسجيل دخول وشراء (مع بصمة الجهاز) */
  async addEvent(e) { (this.db.events = this.db.events || []).unshift(e); if (this.db.events.length > EVENTS_MAX) this.db.events.length = EVENTS_MAX; this._save(); }
  async events(n) { return (this.db.events || []).slice(0, n); }
  /* إشعارات الاستلام القادمة من جوالك */
  async addReceipt(k, o) { (this.db.receipts[k] = this.db.receipts[k] || []).push(o); this._save(); }
  async popReceipt(k, maxAgeMs) {
    const a = this.db.receipts[k] || [];
    while (a.length) { const r = a.shift(); if (Date.now() - r.t <= maxAgeMs) { this._save(); return r; } }
    this._save(); return null;
  }
  /* جداول (Hash): meta = معلومات كل بطاقة، acts = تفعيلات البطاقات */
  async hGet(n, k) { return (this.db.h[n] || {})[k] || null; }
  async hSet(n, k, v) { (this.db.h[n] = this.db.h[n] || {})[k] = v; this._save(); }
  async hSetMany(n, obj) { const h = (this.db.h[n] = this.db.h[n] || {}); Object.assign(h, obj); this._save(); }
  async hSetNX(n, k, v) { const h = (this.db.h[n] = this.db.h[n] || {}); if (k in h) return false; h[k] = v; this._save(); return true; }
  async hAll(n) { return Object.assign({}, this.db.h[n] || {}); }
  async hDel(n, k) { if (this.db.h[n]) { delete this.db.h[n][k]; this._save(); } }
}

class RedisStore {
  constructor(url, token) { this.url = url; this.token = token; }
  async cmd(args) {
    const r = await fetch(this.url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(args)
    });
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j.result;
  }
  async count(p) { return Number(await this.cmd(['LLEN', 'stock:' + p])) || 0; }
  async list(p) { return (await this.cmd(['LRANGE', 'stock:' + p, 0, -1])) || []; }
  async push(p, arr) { if (arr.length) await this.cmd(['RPUSH', 'stock:' + p, ...arr]); }
  async pop(p) { return (await this.cmd(['LPOP', 'stock:' + p])) || null; }   // LPOP ذرّي: مستحيل بطاقة تنباع مرتين
  /* حذف بطاقة من المخزون بيوزرها: منجيب القائمة، منلاقي السطر الخام نفسه، ومنشيله بـ LREM */
  async removeCard(p, user) {
    const a = (await this.cmd(['LRANGE', 'stock:' + p, 0, -1])) || [];
    const raw = a.find(x => { try { return JSON.parse(x).u === user; } catch (e) { return false; } });
    if (raw === undefined) return false;
    return (await this.cmd(['LREM', 'stock:' + p, 1, raw])) > 0;
  }
  async claimHash(h, ttl) { return (await this.cmd(['SET', 'hash:' + h, '1', 'NX', 'EX', ttl])) === 'OK'; }
  async releaseHash(h) { await this.cmd(['DEL', 'hash:' + h]); }
  async seenGet(h) { const v = await this.cmd(['GET', 'seen:' + h]); return v ? Number(v) : null; }
  async seenSet(h, t, ttl) { await this.cmd(['SET', 'seen:' + h, String(t), 'EX', ttl]); }
  async putPend(id, o) { await this.cmd(['SET', 'pend:' + id, JSON.stringify(o)]); await this.cmd(['SET', 'pendhash:' + o.hash, id]); await this.cmd(['SADD', 'pendids', id]); }
  async getPend(id) { const v = await this.cmd(['GET', 'pend:' + id]); return v ? JSON.parse(v) : null; }
  async savePend(o) { await this.cmd(['SET', 'pend:' + o.id, JSON.stringify(o)]); }
  async delPend(id) { const o = await this.getPend(id); if (o) await this.cmd(['DEL', 'pendhash:' + o.hash]); await this.cmd(['DEL', 'pend:' + id]); await this.cmd(['SREM', 'pendids', id]); }
  async delPendHash(h) { await this.cmd(['DEL', 'pendhash:' + h]); }
  async pendByHash(h) { return (await this.cmd(['GET', 'pendhash:' + h])) || null; }
  async listPend() { const ids = (await this.cmd(['SMEMBERS', 'pendids'])) || []; const out = []; for (const id of ids) { const o = await this.getPend(id); if (o) out.push(o); else await this.cmd(['SREM', 'pendids', id]); } return out; }
  async addSale(s) { await this.cmd(['LPUSH', 'sales', JSON.stringify(s)]); await this.cmd(['LTRIM', 'sales', 0, 999]); }
  async sales(n) { return ((await this.cmd(['LRANGE', 'sales', 0, n - 1])) || []).map(x => JSON.parse(x)); }
  /* سجل تاريخي: كل تسجيل دخول وشراء (مع بصمة الجهاز) */
  async addEvent(e) { await this.cmd(['LPUSH', 'events', JSON.stringify(e)]); await this.cmd(['LTRIM', 'events', 0, EVENTS_MAX - 1]); }
  async events(n) { return ((await this.cmd(['LRANGE', 'events', 0, n - 1])) || []).map(x => { try { return JSON.parse(x); } catch (err) { return null; } }).filter(Boolean); }
  async addReceipt(k, o) { await this.cmd(['RPUSH', 'rcpt:' + k, JSON.stringify(o)]); await this.cmd(['EXPIRE', 'rcpt:' + k, 86400]); }
  async popReceipt(k, maxAgeMs) {
    for (let i = 0; i < 30; i++) {
      const v = await this.cmd(['LPOP', 'rcpt:' + k]);
      if (!v) return null;
      const r = JSON.parse(v);
      if (Date.now() - r.t <= maxAgeMs) return r;
    }
    return null;
  }
  async hGet(n, k) { return (await this.cmd(['HGET', n, k])) || null; }
  async hSet(n, k, v) { await this.cmd(['HSET', n, k, v]); }
  async hSetMany(n, obj) { const a = []; for (const k in obj) a.push(k, obj[k]); if (a.length) await this.cmd(['HSET', n, ...a]); }
  async hSetNX(n, k, v) { return (await this.cmd(['HSETNX', n, k, v])) === 1; }
  async hAll(n) {
    const r = (await this.cmd(['HGETALL', n])) || [];
    if (!Array.isArray(r)) return r;
    const o = {}; for (let i = 0; i < r.length; i += 2) o[r[i]] = r[i + 1]; return o;
  }
  async hDel(n, k) { await this.cmd(['HDEL', n, k]); }
}

const store = (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN)
  ? new RedisStore(process.env.UPSTASH_REDIS_REST_URL, process.env.UPSTASH_REDIS_REST_TOKEN)
  : new FileStore(process.env.DATA_FILE || path.join(__dirname, 'data.json'));
console.log('Storage:', store instanceof RedisStore ? 'Upstash Redis (دائم)' : 'File (مؤقت!)');

/* ==========================================================================
   3) أدوات عامة (وقت، نصوص، حماية)
   ========================================================================== */
/* تاريخ + ساعة بتوقيت فلسطين، مثال: 22/11/2026, 14:30:05 */
function fmtDT(ms) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ_NAME, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).format(new Date(ms));
}
/* مدة بالعربي، مثال: 2 يوم و 3 ساعة و 10 دقيقة */
function fmtDur(ms) {
  ms = Math.max(0, ms);
  const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60, p = [];
  if (d) p.push(d + ' يوم'); if (h) p.push(h + ' ساعة'); if (mm || !p.length) p.push(mm + ' دقيقة');
  return p.join(' و ');
}
/* تهريب HTML (لأن رسائل تيليجرام بصيغة HTML والزبون ممكن يكتب أي شي) */
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

/* مقارنة آمنة للأسرار (ضد هجمات التوقيت) */
function eq(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
function isAdmin(req) { return !!ADMIN_KEY && eq(req.headers['x-admin-key'] || '', ADMIN_KEY); }
function isRouter(req, b) { return !!ROUTER_SECRET && eq(req.headers['x-secret'] || b.secret || '', ROUTER_SECRET); }

/* حد المحاولات لكل IP */
const ipHits = new Map();
function limited(ip, max, windowMs) {
  const now = Date.now();
  const a = (ipHits.get(ip) || []).filter(t => now - t < windowMs);
  a.push(now); ipHits.set(ip, a);
  return a.length > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of ipHits) if (!v.some(t => now - t < 3600000)) ipHits.delete(k); }, 600000).unref();

/* ==========================================================================
   4) تحليل رسالة جوال باي
   الصيغة المطلوبة: تم تحويل ILS 6.00 الى 00970599747574 رصيدك الحالي ILS 94.00
   ========================================================================== */
function normalize(s) {
  return String(s || '')
    .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x660))   // أرقام عربية -> إنجليزية
    .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x6F0))
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')           // رموز اتجاه مخفية
    .replace(/\u066b/g, '.').replace(/\u066c/g, ',')
    .replace(/\s+/g, ' ').trim();
}
/* بصمة رسالة الدفع لحظر تكرار نفس الرسالة خلال نافذة زمنية قصيرة */
function smsDupHash(message) {
  return 'dup10:' + crypto.createHash('sha256').update(normalize(message)).digest('hex');
}
const SMS_RE = /تم\s*تحويل\s*ILS\s*([\d,]+(?:\.\d+)?)\s*(?:الى|إلى|الي)\s*\+?(\d{9,15})\s*رصيدك\s*الحالي\s*ILS\s*([\d,]+(?:\.\d+)?)/i;
function num(x) { return parseFloat(String(x).replace(/,/g, '')); }
/* رسالة الاستلام اللي بتوصل جوالك: استلمت مبلغ ILS 1.00 من <رقم أو اسم> رصيدك الحالي ILS 5.00 */
const RCPT_RE = /استلمت\s*مبلغ\s*ILS\s*([\d,]+(?:\.\d+)?)\s*من\s*(.+?)\s*رصيدك\s*الحالي\s*ILS\s*([\d,]+(?:\.\d+)?)/i;
function parseSms(raw) {
  const s = normalize(raw);
  if (!s) return { ok: false, error: 'الصق رسالة الدفع كاملة' };
  if (s.length > 300) return { ok: false, error: 'الرسالة طويلة، الصق رسالة التحويل فقط' };
  const m = s.match(SMS_RE);
  if (!m) return { ok: false, error: 'الرسالة غير صحيحة. افتح تطبيق الرسائل ثم اختر المرسل JAWWAL PAY ثم قم بنسخ رسالة التحويل وقم بلصقها' };
  const amount = num(m[1]), balance = num(m[3]);
  if (!isFinite(amount) || !isFinite(balance) || amount <= 0 || balance < 0) return { ok: false, error: 'أرقام الرسالة غير صالحة' };
  return { ok: true, amount, to: m[2].slice(-9), balance };
}

/* ==========================================================================
   5) إدارة البطاقات
   ========================================================================== */
/* قراءة نص البطاقات. كل سطر = بطاقة.
   الأشكال المقبولة:  user pass   |   user,pass   |   user:pass   |   user (يوزر = باسورد)
   - أي حروف وأرقام ورموز وأي طول (لحد 64 حرف).
   - اليوزر لحد أول فاصل (مسافة , ; : |)، وكل الباقي باسورد (فالباسورد ممكن يحتوي رموز). */
function parseCards(text) {
  const cards = [], bad = [], seen = new Set();
  String(text || '').split(/\r?\n/).forEach(line => {
    const t = line.trim(); if (!t) return;
    const m = t.match(/^(\S+?)(?:[\s,;:|]+(.+))?$/);
    if (!m) { bad.push(t); return; }
    const u = m[1], p = (m[2] || u).trim();
    if (u.length > 64 || p.length > 64) { bad.push(t); return; }
    if (seen.has(u)) return;
    seen.add(u); cards.push({ u, p });
  });
  return { cards, bad };
}

/* كل اليوزرات المعروفة (بالمخزون + انباعت + مضافة سابقاً) لمنع التكرار */
async function knownUsers() {
  const set = new Set(Object.keys(await store.hAll('meta')));
  for (const pl of PLANS) (await store.list(pl.id)).forEach(x => { try { set.add(JSON.parse(x).u); } catch (e) {} });
  (await store.sales(1000)).forEach(s => set.add(s.user));
  return set;
}

/* إضافة بطاقات لباقة (بتستخدم من /admin ومن تيليجرام) */
async function addCards(planId, text) {
  const { cards, bad } = parseCards(text);
  const known = await knownUsers();
  const fresh = [], dup = [];
  for (const c of cards) { if (known.has(c.u)) dup.push(c.u); else { known.add(c.u); fresh.push(c); } }
  await store.push(planId, fresh.map(c => JSON.stringify(c)));
  const meta = {}; fresh.forEach(c => { meta[c.u] = JSON.stringify({ plan: planId, pass: c.p }); });
  await store.hSetMany('meta', meta);               // نربط كل يوزر بباقته (لنعرف مدته عند التفعيل)
  return { added: fresh.length, dup: dup.length, bad: bad.length, stock: await store.count(planId) };
}

/* حذف بطاقة من مخزون باقتها (بيوزرها) + تنظيف الـ meta تبعها. برجع true إذا كانت موجودة وانحذفت */
async function deleteCard(planId, user) {
  const u = String(user || '').trim();
  if (!u) return false;
  const removed = await store.removeCard(planId, u);
  if (removed) { try { await store.hDel('meta', u); } catch (e) {} }
  return removed;
}

/* دوّر على بطاقة بالـ meta (طلب واحد) + هل لسا بمخزون باقتها (ما انباعت)؟ */
async function lookupCard(user) {
  const m = await store.hGet('meta', user);
  if (!m) return null;
  try {
    const o = JSON.parse(m);
    const inStock = (await store.list(o.plan)).some(x => { try { return JSON.parse(x).u === user; } catch (e) { return false; } });
    return { plan: o.plan, pass: o.pass, inStock };
  } catch (e) { return null; }
}

/* عند تشغيل السيرفر: نكمّل meta لأي بطاقة قديمة (بالمخزون أو بالمبيعات) ما إلها سجل */
async function migrateMeta() {
  const meta = await store.hAll('meta'), add = {};
  for (const pl of PLANS) for (const x of await store.list(pl.id)) {
    try { const c = JSON.parse(x); if (!meta[c.u]) add[c.u] = JSON.stringify({ plan: pl.id, pass: c.p }); } catch (e) {}
  }
  for (const s of await store.sales(1000)) {
    if (meta[s.user] || add[s.user]) continue;
    const pl = PLANS.find(p => p.name === s.plan);
    if (pl) add[s.user] = JSON.stringify({ plan: pl.id, pass: s.pass || '' });
  }
  await store.hSetMany('meta', add);
}

/* ==========================================================================
   6) تيليجرام: إرسال + أزرار + أوامر
   ========================================================================== */
async function tg(method, params) {
  if (!TG_TOKEN) return null;
  try {
    const r = await fetch(TG_API + '/bot' + TG_TOKEN + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params)
    });
    return await r.json();
  } catch (e) { console.error('tg', method, e.message); return null; }
}
/* تقسيم الرسائل الطويلة (حد تيليجرام 4096 حرف) */
function chunks(text, max) {
  const out = []; let cur = '';
  for (const line of String(text).split('\n')) {
    if ((cur + '\n' + line).length > max && cur) { out.push(cur); cur = line; } else cur = cur ? cur + '\n' + line : line;
  }
  if (cur) out.push(cur); return out;
}
/* إرسال رسالة لشخص (الأزرار بتنحط على آخر جزء) */
async function say(chat, text, markup) {
  if (String(chat).indexOf('wa:') === 0) return waSay(String(chat).slice(3), text, markup);
  const parts = chunks(text, 3800);
  for (let i = 0; i < parts.length; i++) {
    await tg('sendMessage', {
      chat_id: chat, text: parts[i], parse_mode: 'HTML', disable_web_page_preview: true,
      reply_markup: i === parts.length - 1 ? markup : undefined
    });
  }
}
/* إشعار لكل أصحاب البوت (إنت): تيليجرام + واتساب */
async function notify(text, markup) {
  for (const o of OWNERS) await say(o, text, markup);
  if (WA_ON) for (const a of WA_ADMINS) await waNotify(a, text, markup);
}
/* تحويل تنسيق تيليجرام HTML لتنسيق واتساب */
function waFmt(text) {
  return String(text)
    .replace(/<b>([\s\S]*?)<\/b>/g, '*$1*')
    .replace(/<code>([\s\S]*?)<\/code>/g, '`$1`')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
/* إشعار واتساب لوسام؛ أزرار الموافقة/الرفض بتتحول لأزرار رد واتساب بنفس callback_data */
/* قالب معاملة Utility المعتمد (wesam_txn_alert): بيوصّل برا نافذة 24 ساعة بدون وسيلة دفع.
   متغيراته: نوع المعاملة، المبلغ، الوقت — بدون أزرار، فقرار الموافقة/الرفض بيضل تيليغرام
   أو واتساب داخل النافذة. القوالب القديمة wesam_admin_* انحذفت 2026-12-16. */
async function waTxnTemplate(to, body) {
  const type = String(body).split('\n')[0].replace(/\*/g, '').replace(/^[^\p{L}\p{N}]+/u, '').trim().slice(0, 60) || 'إشعار';
  const m = String(body).match(/(\d+(?:\.\d+)?)\s*(?:شيكل|ILS)/);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Gaza', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  return waCall({ messaging_product: 'whatsapp', to, type: 'template',
    template: { name: 'wesam_txn_alert', language: { code: 'ar' },
      components: [{ type: 'body', parameters: [
        { type: 'text', text: type },
        { type: 'text', text: m ? m[1] : '-' },
        { type: 'text', text: time } ] }] } });
}
async function waNotify(to, text, markup) {
  const btns = [];
  const rows = (markup && markup.inline_keyboard) || [];
  for (const row of rows) for (const b of row)
    if (/^(ok|no):/.test(b.callback_data || '')) btns.push({ type: 'reply', reply: { id: b.callback_data, title: b.text.slice(0, 20) } });
  const body = waFmt(text).slice(0, 4000);
  if (btns.length) {
    const j = await waCall({ messaging_product: 'whatsapp', to, type: 'interactive',
      interactive: { type: 'button', body: { text: body }, action: { buttons: btns.slice(0, 3) } } });
    if (j) return;
    /* نافذة الـ24 ساعة مسكّرة: قالب المعاملة بينبّهه واتساب، والقرار نفسه من تيليغرام */
    const t = await waTxnTemplate(to, body);
    if (t) return;
    return waText(to, body);
  }
  const j2 = await waText(to, body);
  if (j2) return;
  /* نافذة الـ24 ساعة مسكّرة: قالب المعاملة المعتمد بيوصّل بأي وقت */
  await waTxnTemplate(to, body);
}

/* هل هاد الرقم رقم وسام الشخصي؟ (بيقبل صيغة 970/972) */
function isWaAdmin(to) {
  return WA_ADMINS.includes(to) || WA_ADMINS.includes('970' + String(to).slice(-9)) || WA_ADMINS.includes('972' + String(to).slice(-9));
}
/* إرسال واجهة الإدارة واتساب: نفس نصوص وأزرار تيليجرام، الأزرار بتتحول لقائمة واتساب */
async function waSay(to, text, markup) {
  const body = waFmt(text).slice(0, 4000);
  const btns = [];
  for (const row of ((markup && markup.inline_keyboard) || []))
    for (const b of row) if (b.callback_data) btns.push(b);
  if (!btns.length) return waText(to, body);
  if (btns.length <= 3) {
    const j = await waCall({ messaging_product: 'whatsapp', to, type: 'interactive',
      interactive: { type: 'button', body: { text: body },
        action: { buttons: btns.map(b => ({ type: 'reply', reply: { id: b.callback_data, title: b.text.slice(0, 20) } })) } } });
    if (j) return;
  } else {
    const j = await waCall({ messaging_product: 'whatsapp', to, type: 'interactive',
      interactive: { type: 'list', body: { text: body },
        action: { button: 'اختر', sections: [{ title: 'الإدارة', rows: btns.slice(0, 10).map(b => ({ id: b.callback_data, title: b.text.slice(0, 24) })) }] } } });
    if (j) return;
  }
  return waText(to, body + '\n\n' + btns.map(b => '• ' + b.text).join('\n'));
}

/* الأزرار */
const BTN_MENU = { text: '🏠 القائمة', callback_data: 'menu' };
const KB_MAIN = { inline_keyboard: [
  [{ text: '📦 البطاقات المتاحة', callback_data: 'cards' }],
  [{ text: '📡 حالة الراوتر', callback_data: 'status' }, { text: '🟢 البطاقات المفعّلة', callback_data: 'active' }],
  [{ text: '➕ إضافة بطاقات', callback_data: 'add' }, { text: '🗑 حذف بطاقة', callback_data: 'del' }],
  [{ text: '📊 آخر المبيعات', callback_data: 'sales' }]
] };
/* أزرار الباقات: prefix = c: (عرض) أو a: (إضافة) أو d: (حذف) */
function kbPlans(prefix, withAll) {
  const rows = []; let row = [];
  PLANS.forEach(p => { row.push({ text: p.name, callback_data: prefix + p.id }); if (row.length === 2) { rows.push(row); row = []; } });
  if (row.length) rows.push(row);
  if (withAll) rows.push([{ text: '📋 كل الأقسام', callback_data: prefix + 'all' }]);
  rows.push([BTN_MENU]);
  return { inline_keyboard: rows };
}

/* نص ملخص المخزون */
async function stockText() {
  const lines = []; let total = 0;
  for (const pl of PLANS) {
    const n = await store.count(pl.id); total += n;
    lines.push((n === 0 ? '🚨' : n <= LOW_STOCK ? '⚠️' : '📦') + ' ' + esc(pl.name) + ': <b>' + n + '</b>');
  }
  lines.push('━━━━━━━━━━━');
  lines.push('📊 <b>المجموع: ' + total + ' بطاقة</b>');
  return lines.join('\n');
}
async function showMenu(chat) {
  await say(chat, '✦ ━━━━━ <b>WESAM NET 🐦‍🔥 (R)</b> ━━━━━ ✦\n🏠 <b>القائمة الرئيسية</b>\n\n📦 <b>مخزون البطاقات:</b>\n' + await stockText() + '\n\n👇 اختر من الأزرار', KB_MAIN);
}

/* عرض البطاقات المتاحة مع الباسوردات */
async function showCards(chat, planId) {
  const list = planId === 'all' ? PLANS : PLANS.filter(p => p.id === planId);
  for (let i = 0; i < list.length; i++) {
    const pl = list[i];
    const cards = (await store.list(pl.id)).map(x => JSON.parse(x));
    let t = '📦 ━━ <b>' + esc(pl.name) + '</b> ━━ (' + pl.price + ' شيكل) — <b>' + cards.length + '</b> بطاقة\n';
    t += cards.length ? cards.map(c => '<code>' + esc(c.u) + (c.p !== c.u ? '  ' + esc(c.p) : '') + '</code>').join('\n') : '(فاضي)';
    const last = i === list.length - 1;
    const kb = last ? { inline_keyboard: [
      planId !== 'all' ? [{ text: '➕ إضافة لهذه الباقة', callback_data: 'a:' + pl.id }, { text: '🗑 حذف من هذه الباقة', callback_data: 'd:' + pl.id }] : [], [BTN_MENU]
    ].filter(r => r.length) } : undefined;
    await say(chat, t, kb);
  }
}

/* قائمة حذف تفاعلية: كل بطاقات الباقة قدامك، وجنب كل وحدة زر 🗑 — اضغطه بتنحذف وبتتحدث القائمة */
async function showDeleteList(chat, planId) {
  const pl = PLANS.find(p => p.id === planId); if (!pl) return showMenu(chat);
  const cards = (await store.list(planId)).map(x => JSON.parse(x));
  if (!cards.length) return say(chat, '🗑 باقة <b>' + esc(pl.name) + '</b> فاضية — ما في بطاقات للحذف.', { inline_keyboard: [[BTN_MENU]] });
  const rows = [];
  for (const c of cards.slice(0, String(chat).indexOf('wa:') === 0 ? 8 : 50)) {
    const cb = 'x:' + planId + ':' + c.u;
    if (cb.length > 64) continue;   // حد تيليجرام لبيانات الزر — اليوزر الطويل بينحذف بالكتابة
    rows.push([{ text: '🗑 ' + c.u + (c.p !== c.u ? '  /  ' + c.p : ''), callback_data: cb }]);
  }
  rows.push([{ text: '✍️ حذف بيوزر مكتوب', callback_data: 'w:' + planId }]);
  rows.push([BTN_MENU]);
  let t = '🗑 <b>حذف من باقة ' + esc(pl.name) + '</b> — ' + cards.length + ' بطاقة بالمخزون\nاضغط 🗑 جنب البطاقة اللي بدك تحذفها:';
  const cap = String(chat).indexOf('wa:') === 0 ? 8 : 50;
  if (cards.length > cap) t += '\n(ظاهر أول ' + cap + ' بطاقات بس — احذف وبتتحدث القائمة)';
  return say(chat, t, { inline_keyboard: rows });
}

/* حالة الراوتر (بتتحدث من إشارات سكربت الراوتر) */
/* router = إشارات جهاز المراقبة (صفحة /monitor) أو سكربت الراوتر - هاي اللي بتحدد متصل/منقطع
   portal = آخر مرة زبون فتح صفحة الدخول (بنعرف منها IP العام وعنوان الهوتسبت) */
const router = { t: 0, ip: '', hsIp: '', wanIp: '', uptime: 0, clients: '', offlineNotified: false, portal: { t: 0, ip: '', host: '' } };
function statusText() {
  const now = Date.now(), L = ['📡 ━━━ <b>حالة الراوتر</b> ━━━', ''];
  const hs = router.hsIp || router.portal.host;
  if (router.t) {
    const online = now - router.t <= OFFLINE_MIN * 60000;
    L.push(online ? '🟢 <b>متصل بالإنترنت</b>' : '🔴 <b>غير متصل</b> (آخر إشارة قبل ' + fmtDur(now - router.t) + ')');
    L.push('🌍 IP العام: ' + routerAddr(router.ip || router.portal.ip));
    if (router.wanIp) L.push('🔌 IP الـ WAN على الراوتر: <code>' + esc(router.wanIp) + '</code>');
    if (router.clients !== '') L.push('👥 الأجهزة بالهوتسبت (تقريبي): ' + esc(router.clients));
    if (router.uptime) L.push('⏱ الراوتر شغال منذ: ' + fmtDur(router.uptime * 1000));
    L.push('🕐 آخر إشارة: ' + fmtDT(router.t));
  } else {
    L.push('⚪ حالة الاتصال غير متاحة: ما في جهاز مراقبة شغّال', '(افتح صفحة /monitor على جهاز متصل بالهوتسبت)');
    if (router.portal.ip) L.push('🌍 آخر IP عام شفته من زبون: ' + routerAddr(router.portal.ip));
  }
  L.push('📶 عنوان الهوتسبت: <code>' + esc(hs || '-') + '</code>');
  if (router.portal.t) L.push('👥 آخر زبون فتح صفحة الدخول: ' + fmtDT(router.portal.t));
  L.push('', '🗓 الآن: <b>' + fmtDT(now) + '</b>');
  return L.join('\n');
}

/* حالة تيليجرام "بانتظار بطاقات": بعد ضغط زر إضافة بنستنى رسالتك فيها البطاقات */
const pending = new Map();

async function onCallback(chat, data) {
  if (data.startsWith('ok:')) return decidePend(chat, data.slice(3), true);
  if (data.startsWith('no:')) return decidePend(chat, data.slice(3), false);
  if (data === 'menu') { pending.delete(chat); return showMenu(chat); }
  if (data === 'cards') return say(chat, '📦 اختر القسم:', kbPlans('c:', true));
  if (data.startsWith('c:')) return showCards(chat, data.slice(2));
  if (data === 'status') return say(chat, statusText(), { inline_keyboard: [[{ text: '🔄 تحديث', callback_data: 'status' }, BTN_MENU]] });
  if (data === 'active') {
    const now = Date.now();
    const list = Object.values(acts).filter(r => !r.exp || r.exp > now).sort((a, b) => (a.exp || 9e15) - (b.exp || 9e15)).slice(0, 40);
    const t = list.length ? list.map(r => '👤 <code>' + esc(r.user) + '</code> — ' + esc(r.planName) + ' — ' + (r.exp ? 'باقي ' + fmtDur(r.exp - now) : 'دائمة')).join('\n') : 'ما في بطاقات مفعّلة حالياً';
    return say(chat, '🟢 ━━━ <b>البطاقات المفعّلة</b> ━━━ (' + list.length + ')\n\n' + t, { inline_keyboard: [[BTN_MENU]] });
  }
  if (data === 'sales') {
    const s = await store.sales(10);
    const t = s.length ? s.map(x => '🕐 ' + fmtDT(x.t) + '\n📦 ' + esc(x.plan) + ' | <code>' + esc(x.user) + '</code> <code>' + esc(x.pass || '') + '</code>').join('\n\n') : 'ما في مبيعات بعد';
    return say(chat, '📊 ━━━ <b>آخر المبيعات</b> ━━━\n\n' + t, { inline_keyboard: [[BTN_MENU]] });
  }
  if (data === 'add') return say(chat, '➕ لأي باقة بدك تضيف بطاقات؟', kbPlans('a:', false));
  if (data.startsWith('a:')) {
    const pl = PLANS.find(p => p.id === data.slice(2)); if (!pl) return;
    pending.set(chat, pl.id);
    return say(chat, '➕ إضافة بطاقات لباقة <b>' + esc(pl.name) + '</b>\n\nأرسل البطاقات بالرسالة الجاية، <b>كل بطاقة بسطر</b>:\n<code>user1 pass1\nuser2 pass2\nabc123 xyz789</code>\n(بطاقة بكود واحد؟ اكتبه لحاله)\nأي حروف وأرقام وأي طول (حتى 64).',
      { inline_keyboard: [[{ text: '❌ إلغاء', callback_data: 'menu' }]] });
  }
  if (data === 'del') return say(chat, '🗑 من أي باقة بدك تحذف بطاقة؟', kbPlans('d:', false));
  if (data.startsWith('d:')) return showDeleteList(chat, data.slice(2));
  if (data.startsWith('w:')) {
    const pl = PLANS.find(p => p.id === data.slice(2)); if (!pl) return;
    pending.set(chat, 'del:' + pl.id);
    return say(chat, '🗑 حذف بطاقات من باقة <b>' + esc(pl.name) + '</b>\n\nأرسل <b>يوزر</b> البطاقة اللي بدك تحذفها بالرسالة الجاية (يوزر واحد أو عدة يوزرات، كل واحد بسطر).\n⚠️ الحذف من المخزون بس — البطاقة اللي انباعت ما بتنحذف من هون.',
      { inline_keyboard: [[{ text: '❌ إلغاء', callback_data: 'menu' }]] });
  }
  if (data.startsWith('x:')) {
    const rest = data.slice(2), i = rest.indexOf(':');
    if (i < 0) return;
    const planId = rest.slice(0, i), user = rest.slice(i + 1);
    const pl = PLANS.find(p => p.id === planId); if (!pl) return;
    const deleted = await deleteCard(planId, user);
    await say(chat, deleted ? '✅ انحذفت البطاقة <code>' + esc(user) + '</code> من باقة <b>' + esc(pl.name) + '</b>' : '⚠️ البطاقة <code>' + esc(user) + '</code> مش موجودة بمخزون <b>' + esc(pl.name) + '</b>');
    return showDeleteList(chat, planId);
  }
}

async function onText(chat, text) {
  if (text.startsWith('/')) { pending.delete(chat); return showMenu(chat); }
  const pend = pending.get(chat);
  if (!pend) return showMenu(chat);
  /* وضع الحذف: القيمة del:<planId> — كل سطر يوزر بطاقة بدنا نشيلها من مخزون هالباقة */
  if (String(pend).startsWith('del:')) {
    const planId = String(pend).slice(4);
    const pl = PLANS.find(p => p.id === planId); if (!pl) { pending.delete(chat); return showMenu(chat); }
    const users = text.split(/\r?\n/).map(s => s.trim().split(/[\s,;:|]+/)[0]).filter(Boolean);
    let deleted = 0; const missing = [];
    for (const u of users) { if (await deleteCard(planId, u)) deleted++; else missing.push(u); }
    pending.delete(chat);
    return say(chat, '🗑 باقة <b>' + esc(pl.name) + '</b>: انحذفت <b>' + deleted + '</b> بطاقة' +
      (missing.length ? '\n⚠️ ما لقيت بالمخزون: ' + missing.map(u => '<code>' + esc(u) + '</code>').join('، ') : '') +
      '\n📦 المخزون الآن: <b>' + await store.count(planId) + '</b>',
      { inline_keyboard: [[{ text: '🗑 حذف أخرى', callback_data: 'd:' + planId }], [BTN_MENU]] });
  }
  const planId = pend;
  const pl = PLANS.find(p => p.id === planId);
  const r = await addCards(planId, text);
  pending.delete(chat);
  await say(chat, '✅ تمت إضافة <b>' + r.added + '</b> بطاقة لباقة ' + esc(pl.name) +
    (r.dup ? '\n⚠️ تجاهلت ' + r.dup + ' مكررة (موجودة أو انباعت سابقاً)' : '') +
    (r.bad ? '\n⚠️ تجاهلت ' + r.bad + ' سطر غير صالح' : '') +
    '\n📦 المخزون الآن: <b>' + r.stock + '</b>',
    { inline_keyboard: [[{ text: '➕ إضافة أخرى', callback_data: 'a:' + planId }], [BTN_MENU]] });
}

/* استقبال تحديثات تيليجرام (من الـ webhook) - بس أنت مسموح */
async function onTelegram(u) {
  const cb = u.callback_query, msg = u.message;
  const chat = cb ? cb.message && cb.message.chat.id : msg && msg.chat.id;
  const from = cb ? cb.from.id : msg && msg.from && msg.from.id;
  if (!chat) return;
  if (!OWNERS.includes(String(from))) { if (msg) await say(chat, '⛔ غير مصرّح لك'); return; }
  if (cb) { await tg('answerCallbackQuery', { callback_query_id: cb.id }); return onCallback(chat, cb.data || ''); }
  if (msg && msg.text) return onText(chat, msg.text.trim());
}

/* تسجيل الـ webhook تلقائياً عند تشغيل السيرفر */
async function setupTelegram() {
  if (!TG_TOKEN) { console.log('Telegram: غير مفعّل (ما في TELEGRAM_BOT_TOKEN)'); return; }
  const base = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
  if (!base) { console.log('Telegram: ما لقيت رابط السيرفر (PUBLIC_URL)، الأزرار ما رح تشتغل لكن الإشعارات شغالة'); return; }
  const r = await tg('setWebhook', { url: base.replace(/\/$/, '') + '/tg', secret_token: TG_SECRET, allowed_updates: ['message', 'callback_query'] });
  console.log('Telegram webhook:', r && r.ok ? 'OK' : JSON.stringify(r));
  await tg('setMyCommands', { commands: [{ command: 'menu', description: 'القائمة الرئيسية' }] });
}

/* ==========================================================================
   6ب) واتساب: قناة بيع رسمية (WhatsApp Cloud API)
   نفس مخزون البطاقات ونفس تحقق رسالة جوال باي تبع /api/buy، وكل بيعة
   بتوصل إشعارها لتيليجرام. الزبون: بيختار الباقة -> بيحوّل جوال باي ->
   بيلصق رسالة التحويل -> بتوصله البطاقة بنفس المحادثة.
   ========================================================================== */
const WA_SESS_TTL = 30 * 60 * 1000;                            // جلسة الشراء بتنتهي بعد 30 دقيقة
const waSess = new Map();                                      // رقم الزبون -> { planId, t }
const waSeen = new Set();                                      // معرّفات رسائل انعالجت (ميتا ممكن يعيد إرسال الحدث)

/* طلب إرسال لواتساب (رسالة نصية / تفاعلية / تعليم كمقروء) */
async function waCall(payload) {
  try {
    const r = await fetch(WA_API + '/' + WA_PHONE_ID + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + WA_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) { console.error('wa send', r.status, JSON.stringify(j)); return null; }
    return j;
  } catch (e) { console.error('wa send', e.message); return null; }
}
async function waText(to, text) {
  return waCall({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } });
}
/* قائمة الباقات التفاعلية؛ إذا فشلت بنرجع لقائمة مرقّمة بالنص */
async function waShowPlans(to) {
  const rows = [];
  for (const pl of PLANS) {
    const n = await store.count(pl.id);
    rows.push({ id: 'plan:' + pl.id, title: pl.name + ' — ' + pl.price + ' شيكل', description: n > 0 ? 'متوفرة' : 'نفدت حالياً' });
  }
  const j = await waCall({
    messaging_product: 'whatsapp', to, type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: 'أهلاً بك في WESAM NET 🐦‍🔥 (R) 🌐\nاختر باقة النت اللي بدك تشتريها:' },
      action: { button: 'عرض الباقات', sections: [{ title: 'باقات النت', rows }] }
    }
  });
  if (j) return;
  let t = 'أهلاً بك في WESAM NET 🐦‍🔥 (R) 🌐\nاختر باقة النت — رد برقم الباقة:\n';
  PLANS.forEach((pl, i) => { t += (i + 1) + ') ' + pl.name + ' — ' + pl.price + ' شيكل\n'; });
  await waText(to, t.trim());
}
/* اختيار باقة: بنحفظ الجلسة وبنبعت تعليمات الدفع */
async function waPickPlan(to, plan) {
  if ((await store.count(plan.id)) === 0)
    return waText(to, 'نفدت بطاقات باقة «' + plan.name + '» حالياً 😔\nاكتب «قائمة» لعرض باقي الباقات.');
  waSess.set(to, { planId: plan.id, t: Date.now() });
  return waText(to, '📦 الباقة: ' + plan.name + ' — ' + plan.price + ' شيكل\n\n💳 حوّل ' + plan.price + ' شيكل عبر Jawwal Pay إلى الرقم:\n0' + SELLER_LAST9 + '\n\nثم الصق هنا رسالة تأكيد التحويل اللي وصلتك من JAWWAL PAY، وبعد تأكيد الدفع بوصلك البطاقة.\n(للإلغاء اكتب: الغاء)');
}
/* تنفيذ شراء واتساب: نفس فحوصات /api/buy (الصيغة + المبلغ + رقم البائع + المخزون) */
async function waBuy(to, plan, message) {
  const sms = parseSms(message);
  if (!sms.ok) return waText(to, '❌ ' + sms.error + '\n\nأعد لصق الرسالة كاملة، أو اكتب «الغاء» للرجوع للقائمة.');
  if (Math.abs(sms.amount - plan.price) > 0.001)
    return waText(to, '❌ المبلغ بالرسالة (' + sms.amount.toFixed(2) + ' ILS) لا يطابق سعر الباقة (' + plan.price.toFixed(2) + ' ILS).\nحوّل المبلغ الصحيح والصق الرسالة من جديد، أو اكتب «الغاء».');
  if (sms.to !== SELLER_LAST9)
    return waText(to, '❌ المبلغ محوّل لرقم غير رقم البائع.\nرقمنا: 0' + SELLER_LAST9 + '\nحوّل للرقم الصحيح والصق الرسالة، أو اكتب «الغاء».');
  if ((await store.count(plan.id)) === 0) {
    waSess.delete(to);
    return waText(to, 'نفدت بطاقات هذه الباقة حالياً 😔\nاكتب «قائمة» لاختيار باقة ثانية.');
  }
  /* أمان الشراء: كل شراء بده موافقة وسام قبل تسليم البطاقة (طلب 2026-12-17)؛ تكرار الرسالة خلال 10 دقائق محظور */
  const gate = await dupGate({ message, plan, channel: 'wa', to, amount: sms.amount, balance: sms.balance });
  if (gate.action === 'block') {
    await logEvent('buy_blocked', { plan: plan.name, price: plan.price, channel: 'wa', to, fp: null });
    notify(eventText({ title: '⚠️ <b>محاولة شراء واتساب برسالة مكررة (محظورة)</b>', planName: plan.name, price: plan.price,
      channelLine: '📱 القناة: واتساب — الزبون: <code>' + esc(to) + '</code>',
      extra: ['💳 رسالة الدفع:\n<code>' + esc(normalize(message).slice(0, 200)) + '</code>'] }));
    return waText(to, 'عذرا حدث خطأ، تواصل مع وسام');
  }
  if (gate.action === 'wait') { waSess.delete(to); return waText(to, '⏳ جاري تجهيز بطاقتك، يرجى الانتظار لحظات...'); }
  const hash = gate.hash;
  /* سحب البطاقة من المخزون (ذرّي: مستحيل تنباع مرتين) */
  const raw = await store.pop(plan.id);
  if (!raw) { await store.releaseHash(hash); waSess.delete(to); return waText(to, 'نفدت بطاقات هذه الباقة حالياً 😔\nاكتب «قائمة» لاختيار باقة ثانية.'); }
  const card = JSON.parse(raw);
  await store.addSale({ t: Date.now(), plan: plan.name, price: plan.price, balance: sms.balance, user: card.u, pass: card.p,
                        msg: normalize(message).slice(0, 300), ip: 'واتساب ' + to, receipt: false });
  await logEvent('buy', { user: card.u, plan: plan.name, price: plan.price, channel: 'wa', to, device: '', fp: null });
  await markUsed(hash);
  waSess.delete(to);
  /* إشعارات تيليجرام: البيعة + تحذير المخزون (زي بيعات الويب بالضبط) */
  const left = await store.count(plan.id);
  notify(eventText({ title: '💰 <b>بيعة جديدة</b>', user: card.u, pass: card.p, planName: plan.name, price: plan.price,
    channelLine: '📱 القناة: واتساب — الزبون: <code>' + esc(to) + '</code>', boughtAt: Date.now(), activatedAt: 0,
    extra: ['💳 رسالة الدفع:\n<code>' + esc(normalize(message).slice(0, 300)) + '</code>',
      '💵 رصيد الزبون بعد الدفع: ' + sms.balance.toFixed(2) + ' ILS'] }));
  if (left <= LOW_STOCK) {
    notify(routerText(left === 0 ? '🚨 <b>نفد مخزون باقة</b>' : '⚠️ <b>مخزون قليل</b>',
      ['📦 الباقة: ' + esc(plan.name), '🕐 الآن: ' + fmtDT(Date.now()), '🎫 المتبقي: <b>' + left + '</b> بطاقة'], {}),
      { inline_keyboard: [[{ text: '➕ إضافة بطاقات لهذه الباقة', callback_data: 'a:' + plan.id }]] });
  }
  return waText(to, '✅ تم الشراء بنجاح!\n📦 الباقة: ' + plan.name + '\n👤 اليوزر: ' + card.u + '\n🔑 الباسورد: ' + card.p + '\n\nاتصل بشبكة الواي فاي وسجّل دخول بهاي البيانات.\nشكراً لثقتك بـ WESAM NET 🐦‍🔥 (R) 🙏');
}
/* ==========================================================================
   أمان الشراء (طلب وسام 2026-12-17): كل شراء بده موافقته قبل تسليم البطاقة
   - شراء جديد (رسالة دفع جديدة): انتظار موافقة وسام (أزرار ✅/❌)،
     والزبون بيشوف «جاري تجهيز بطاقتك» لحد ما يوافق أو يرفض أو تنتهي المهلة
   - تكرار نفس الرسالة خلال 10 دقائق من استخدام/رفض سابق: حظر + «عذرا حدث خطأ، تواصل مع وسام»
   - تكرار بعد 10 دقائق وخلال ساعة من آخر استخدام ناجح: انتظار موافقة مع تنبيه إنها مستخدمة من قبل
   - المهلة 30 دقيقة: إذا وسام ما رد بينتهي الطلب والزبون بيوصله خطأ عام
   ========================================================================== */
async function dupGate(o) {
  const hash = smsDupHash(o.message);
  const existId = await store.pendByHash(hash);
  if (existId) { const p = await store.getPend(existId); if (p && p.status === 'wait') return { action: 'wait', id: existId }; }
  if (!(await store.claimHash(hash, DUP_WINDOW_SEC))) {
    const eid = await store.pendByHash(hash);
    if (eid) { const p = await store.getPend(eid); if (p && p.status === 'wait') return { action: 'wait', id: eid }; }
    return { action: 'block', hash };
  }
  const seen = await store.seenGet(hash);
  if (seen) await store.releaseHash(hash);   // رسالة مستخدمة من قبل: ما منحظر أثناء الانتظار؛ طلب الموافقة نفسه بيمنع التكرار
  const id = crypto.randomBytes(6).toString('hex');
  const pend = { id, hash, planId: o.plan.id, planName: o.plan.name, price: o.plan.price,
    channel: o.channel, to: o.to || '', ip: o.publicIp || o.ip || '', deviceIp: cleanIp(o.deviceIp), publicIp: cleanIp(o.publicIp || o.ip), mac: o.mac || '', fp: o.fp || null, msg: normalize(o.message).slice(0, 300),
    amount: o.amount, balance: o.balance, reason: seen ? 'reused' : 'new', firstUse: seen || 0, t: Date.now(),
    exp: Date.now() + PEND_TTL_MS, status: 'wait', card: null, decidedAt: 0 };
  await store.putPend(id, pend);
  await logEvent('buy_pending', { plan: pend.planName, price: pend.price, channel: pend.channel, to: pend.to, ip: pend.ip, deviceIp: pend.deviceIp, publicIp: pend.publicIp, mac: pend.mac, device: deviceLabel(pend.fp), fp: pend.fp, reason: pend.reason });
  notify(eventText({ title: seen ? '🟡 <b>طلب شراء برسالة دفع مستخدمة من قبل — بده موافقتك</b>'
                                 : '🟡 <b>طلب شراء جديد — بده موافقتك</b>',
    cardLine: '👤 البطاقة: لسه ما تسلّمت — بانتظار موافقتك',
    planName: pend.planName, price: pend.price,
    channelLine: pend.channel === 'wa' ? '📱 القناة: واتساب — الزبون: <code>' + esc(pend.to) + '</code>' : '📱 القناة: صفحة الشبكة',
    now: pend.t, boughtAt: pend.t, activatedAt: 0,
    fp: pend.fp, deviceIp: pend.deviceIp, publicIp: pend.publicIp, mac: pend.mac,
    extra: ['💳 رسالة الدفع:\n<code>' + esc(pend.msg) + '</code>',
      '💵 رصيد الزبون بعد الدفع: ' + Number(pend.balance).toFixed(2) + ' ILS',
      seen ? '🕐 أول استخدام للرسالة: ' + fmtDT(pend.firstUse) : '',
      '⏳ الزبون بيستنى «جاري تجهيز بطاقتك» — إذا ما رديت خلال 30 دقيقة بينتهي الطلب لحاله.',
      'تأكد إن التحويلة وصلتك فعلاً قبل ما توافق.'] }),
    { inline_keyboard: [[{ text: '✅ موافق', callback_data: 'ok:' + id }, { text: '❌ رفض', callback_data: 'no:' + id }]] });
  return { action: 'wait', id };
}
/* بعد كل بيعة ناجحة: جدّد تذكّر الرسالة ساعة من هلقيت */
async function markUsed(hash) { await store.seenSet(hash, Date.now(), SEEN_TTL_SEC); }
/* قرار وسام على طلب معلّق (من أزرار تيليجرام) */
async function decidePend(chat, id, approve, reply) {
  reply = reply || ((t) => say(chat, t));
  const pend = await store.getPend(id);
  if (!pend || pend.status !== 'wait') return reply('⚠️ هالطلب ما عاد موجود أو انتهى.');
  const pl = PLANS.find(x => x.id === pend.planId);
  if (!approve) {
    pend.status = 'no'; pend.decidedAt = Date.now();
    await store.savePend(pend); await store.delPendHash(pend.hash);
    await store.claimHash(pend.hash, DUP_WINDOW_SEC);   // حظر إعادة المحاولة 10 دقائق
    if (pend.channel === 'wa') await waText(pend.to, 'عذرا حدث خطأ، تواصل مع وسام');
    return reply(eventText({ title: '❌ <b>رفضت طلب الشراء</b>', planName: pend.planName, price: pend.price,
      channelLine: pend.channel === 'wa' ? '📱 القناة: واتساب — الزبون: <code>' + esc(pend.to) + '</code>' : '📱 القناة: صفحة الشبكة',
      boughtAt: pend.t, activatedAt: 0, fp: pend.fp, deviceIp: pend.deviceIp, publicIp: pend.publicIp, mac: pend.mac,
      extra: ['الزبون وصله «عذرا حدث خطأ، تواصل مع وسام».'] }));
  }
  const raw = await store.pop(pend.planId);
  if (!raw) return reply('🚨 وافقت بس مخزون باقة <b>' + esc(pend.planName) + '</b> فاضي! ضيف بطاقات وارجع اضغط موافق — الزبون لسا بيستنى.');
  const card = JSON.parse(raw);
  pend.status = 'ok'; pend.card = card; pend.decidedAt = Date.now();
  await store.savePend(pend); await store.delPendHash(pend.hash);
  await store.claimHash(pend.hash, DUP_WINDOW_SEC);
  await markUsed(pend.hash);
  await store.addSale({ t: Date.now(), plan: pend.planName, price: pend.price, balance: pend.balance,
    user: card.u, pass: card.p, msg: pend.msg, ip: pend.channel === 'wa' ? 'واتساب ' + pend.to : pend.ip, receipt: false });
  await logEvent('buy', { user: card.u, plan: pend.planName, price: pend.price, channel: pend.channel, to: pend.to || '', ip: pend.ip || '', deviceIp: pend.deviceIp || '', publicIp: pend.publicIp || '', mac: pend.mac || '', device: deviceLabel(pend.fp), fp: pend.fp || null, approved: true });
  if (pend.channel === 'wa')
    await waText(pend.to, '✅ تم الشراء بنجاح!\n📦 الباقة: ' + pend.planName + '\n👤 اليوزر: ' + card.u + '\n🔑 الباسورد: ' + card.p + '\n\nاتصل بشبكة الواي فاي وسجّل دخول بهاي البيانات.\nشكراً لثقتك بنا 🙏');
  const left = await store.count(pend.planId);
  if (left <= LOW_STOCK) notify(routerText(left === 0 ? '🚨 <b>نفد مخزون باقة</b>' : '⚠️ <b>مخزون قليل</b>',
      ['📦 الباقة: ' + esc(pend.planName), '🕐 الآن: ' + fmtDT(Date.now()), '🎫 المتبقي: <b>' + left + '</b> بطاقة'], {}),
    { inline_keyboard: [[{ text: '➕ إضافة بطاقات لهذه الباقة', callback_data: 'a:' + pend.planId }]] });
  return reply(eventText({ title: '✅ <b>وافقت — انبعتت البطاقة للزبون</b>', user: card.u, pass: card.p,
    planName: pend.planName, price: pend.price,
    channelLine: pend.channel === 'wa' ? '📱 القناة: واتساب — الزبون: <code>' + esc(pend.to) + '</code>' : '📱 القناة: صفحة الشبكة',
    boughtAt: Date.now(), activatedAt: 0, fp: pend.fp, deviceIp: pend.deviceIp, publicIp: pend.publicIp, mac: pend.mac }));
}
/* إنهاء الطلبات المعلّقة اللي خلصت مهلتها + تنظيف القديمة */
async function sweepPend() {
  const now = Date.now();
  for (const pend of await store.listPend()) {
    if (pend.status === 'wait' && pend.exp <= now) {
      pend.status = 'expired'; pend.decidedAt = now;
      await store.savePend(pend); await store.delPendHash(pend.hash);
      if (pend.channel === 'wa') await waText(pend.to, 'عذرا حدث خطأ، تواصل مع وسام');
      notify(eventText({ title: '⌛ <b>انتهت مهلة طلب موافقة بدون رد</b>', planName: pend.planName, price: pend.price,
        channelLine: pend.channel === 'wa' ? '📱 القناة: واتساب — الزبون: <code>' + esc(pend.to) + '</code>' : '📱 القناة: صفحة الشبكة',
        boughtAt: pend.t, activatedAt: 0, fp: pend.fp, deviceIp: pend.deviceIp, publicIp: pend.publicIp, mac: pend.mac,
        extra: ['الزبون وصله «عذرا حدث خطأ، تواصل مع وسام».'] }));
    } else if (pend.status !== 'wait' && pend.decidedAt && now - pend.decidedAt > 10 * 60000) {
      await store.delPend(pend.id);
    }
  }
}

/* معالجة أحداث واتساب الواصلة من الـ webhook */
async function onWhatsApp(body) {
  for (const entry of body.entry || []) for (const ch of entry.changes || []) {
    const msgs = (ch.value && ch.value.messages) || [];
    for (const m of msgs) {
      if (!m.id || waSeen.has(m.id)) continue;                 // تجاهل إعادة الإرسال من ميتا
      waSeen.add(m.id); if (waSeen.size > 500) waSeen.clear();
      const to = m.from;
      waCall({ messaging_product: 'whatsapp', status: 'read', message_id: m.id }).catch(() => {});
      if (limited('wa:' + to, 60, 10 * 60 * 1000)) continue;   // حد محاولات لكل زبون
      let text = '', pickId = '';
      if (m.type === 'text') text = (m.text && m.text.body || '').trim();
      else if (m.type === 'interactive') {
        const r = m.interactive.list_reply || m.interactive.button_reply || {};
        pickId = r.id || ''; text = r.title || '';
      }
      else if (m.type === 'button') {           /* زر قالب الموافقة: الحمولة ok:/no: */
        pickId = (m.button && m.button.payload) || ''; text = (m.button && m.button.text) || '';
      } else { await waText(to, 'ابعت رسالتك كنص من فضلك 🙏'); continue; }
      /* وسام نفسه: نفس واجهة إدارة تيليجرام كاملة على واتساب (قائمة/مخزون/بطاقات/إضافة/حذف/مبيعات/حالة) */
      if (isWaAdmin(to)) {
        const chat = 'wa:' + to;
        if (pickId) await onCallback(chat, pickId);
        else await onText(chat, text);
        continue;
      }
      /* اختيار باقة (من القائمة أو برقمها) بيقدّم على أي حالة */
      let plan = null;
      if (pickId.indexOf('plan:') === 0) plan = PLANS.find(x => x.id === pickId.slice(5));
      else if (/^\d+$/.test(text)) plan = PLANS[Number(text) - 1];
      if (plan) { await waPickPlan(to, plan); continue; }
      /* أوامر الرجوع للقائمة */
      const low = text.replace(/\s+/g, '');
      if (low === 'الغاء' || low === 'قائمة' || low === 'القائمة' || low === 'ابدأ' || low === 'مرحبا' || low === 'هلا') {
        waSess.delete(to); await waShowPlans(to); continue;
      }
      /* جلسة شراء شغالة؟ الرسالة لازم تكون رسالة الدفع */
      const s = waSess.get(to);
      if (s && Date.now() - s.t < WA_SESS_TTL) {
        const pl = PLANS.find(x => x.id === s.planId);
        if (pl) { await waBuy(to, pl, text); continue; }
      }
      waSess.delete(to);
      await waShowPlans(to);
    }
  }
}

/* ==========================================================================
   7) التفعيلات (أول تسجيل دخول) + تنبيهات الانتهاء + مراقبة الراوتر
   ========================================================================== */
let acts = {};            // كل البطاقات اللي تفعّلت (بالذاكرة + محفوظة بالتخزين)
const startedAt = Date.now();
async function loadActs() {
  const all = await store.hAll('acts'); acts = {};
  for (const k in all) { try { acts[k] = JSON.parse(all[k]); } catch (e) {} }
}

/* تخمين نوع الجهاز من User-Agent (للإشعار فقط) */
function devName(ua) {
  ua = String(ua || '');
  if (/iPhone/i.test(ua)) return 'iPhone'; if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android'; if (/Windows/i.test(ua)) return 'Windows';
  if (/Macintosh|Mac OS/i.test(ua)) return 'Mac'; if (/Linux/i.test(ua)) return 'Linux';
  return '';
}


/* ==========================================================================
   بصمة جهاز المتصفح (بتيجي من صفحة البورتال مع طلب الشراء/تسجيل الدخول)
   - السيرفر ما بيثق بالزبون: قائمة بيضاء للحقول + حدود طول/قيم لكل حقل.
   - fpId بينحسب بالسيرفر من الحقول الثابتة، فبيضل نفس الجهاز معروف حتى
     لو تغيّر الـ IP أو الـ MAC (MAC العشوائي بالأندرويد/آيفون).
   ========================================================================== */
function cleanStr(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max || 120); }
function cleanNum(v, min, max) { const n = Number(v); return (isFinite(n) && n >= min && n <= max) ? n : null; }
function sanitizeFp(raw, uaHeader) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  const fp = {
    ua: cleanStr(raw.ua || uaHeader, 300),
    platform: cleanStr(raw.platform, 60),
    lang: cleanStr(raw.lang, 40),
    langs: cleanStr(Array.isArray(raw.langs) ? raw.langs.join(',') : raw.langs, 120),
    screen: cleanStr(raw.screen, 30),
    avail: cleanStr(raw.avail, 30),
    colorDepth: cleanNum(raw.colorDepth, 1, 64),
    dpr: cleanNum(raw.dpr, 0.1, 10),
    tz: cleanStr(raw.tz, 60),
    tzOffset: cleanNum(raw.tzOffset, -900, 900),
    cores: cleanNum(raw.cores, 1, 256),
    mem: cleanNum(raw.mem, 0.1, 1024),
    touch: cleanNum(raw.touch, 0, 50),
    vendor: cleanStr(raw.vendor, 60),
    conn: cleanStr(raw.conn, 60),
    canvas: /^[a-f0-9]{8,64}$/i.test(String(raw.canvas || '')) ? String(raw.canvas).toLowerCase() : '',
    webgl: cleanStr(raw.webgl, 160)
  };
  if (!fp.ua && !fp.canvas && !fp.screen) return null;   // ما في بصمة أصلاً (شراء واتساب / سكربت راوتر)
  fp.fpId = crypto.createHash('sha256')
    .update(JSON.stringify([fp.ua, fp.platform, fp.screen, fp.canvas, fp.webgl, fp.cores, fp.mem, fp.tz]))
    .digest('hex').slice(0, 16);
  return fp;
}
/* اسم/نوع الجهاز من البصمة أو الـ User-Agent (موديل الأندرويد إن ظهر) */
function deviceLabel(fp, fallback) {
  const ua = (fp && fp.ua) || '';
  let dev = '';
  const m = ua.match(/Android[^;)]*;\s*([^;)]+)\)/i);
  if (m) dev = 'Android — ' + m[1].replace(/\s*Build\/.*$/i, '').trim();
  else if (/iPhone/i.test(ua)) dev = 'iPhone';
  else if (/iPad/i.test(ua) || ((fp && fp.platform) === 'MacIntel' && fp && fp.touch > 1)) dev = 'iPad';
  else if (/Windows/i.test(ua)) dev = 'Windows';
  else if (/Macintosh|Mac OS/i.test(ua)) dev = 'Mac';
  else if (/Linux/i.test(ua)) dev = 'Linux';
  else dev = fallback || '';
  let br = '';
  if (/Edg\//.test(ua)) br = 'Edge';
  else if (/SamsungBrowser/i.test(ua)) br = 'Samsung Internet';
  else if (/Firefox|FxiOS/i.test(ua)) br = 'Firefox';
  else if (/OPR\/|Opera/i.test(ua)) br = 'Opera';
  else if (/CriOS|Chrome/i.test(ua)) br = 'Chrome';
  else if (/Safari/i.test(ua)) br = 'Safari';
  return [dev, br].filter(Boolean).join(' · ');
}
/* سطور البصمة بصيغة إشعار تيليغرام (HTML) — كل قيمة مهربّة بـ esc */
function fpText(fp) {
  if (!fp) return '';
  const L = ['🧬 <b>بصمة الجهاز:</b> <code>' + esc(fp.fpId) + '</code>'];
  if (fp.canvas) L.push('🎨 Canvas: <code>' + esc(fp.canvas) + '</code>');
  if (fp.screen) L.push('🖥 الشاشة: ' + esc(fp.screen) + (fp.avail ? ' (متاح ' + esc(fp.avail) + ')' : '') +
    (fp.dpr ? ' ×' + fp.dpr : '') + (fp.colorDepth ? ' — ' + fp.colorDepth + 'bit' : ''));
  if (fp.platform || fp.vendor) L.push('⚙️ المنصة: ' + esc([fp.platform, fp.vendor].filter(Boolean).join(' · ')));
  if (fp.cores || fp.mem) L.push('🧠 المعالج: ' + (fp.cores ? fp.cores + ' نواة' : '؟') + (fp.mem ? ' — ذاكرة ~' + fp.mem + 'GB' : ''));
  if (fp.lang || fp.tz) L.push('🌍 اللغة: ' + esc(fp.lang || '-') + (fp.langs ? ' (' + esc(fp.langs) + ')' : '') +
    (fp.tz ? ' — المنطقة: ' + esc(fp.tz) : ''));
  if (fp.touch != null) L.push('👆 لمس: ' + fp.touch + ' نقطة');
  if (fp.conn) L.push('📶 الاتصال: ' + esc(fp.conn));
  if (fp.webgl) L.push('🎮 GPU: ' + esc(fp.webgl));
  if (fp.ua) L.push('🧭 UA: <code>' + esc(fp.ua) + '</code>');
  return L.join('\n') + '\n';
}
/* ==========================================================================
   تنسيق إشعارات تيليغرام المرتب بأقسام (طلب وسام 2026-12-17):
   بطاقة/باقة/الآن/شراء/تفعيل/انتهاء، ثم قسم الجهاز، ثم بصمة/IP/MAC
   ========================================================================== */
function deviceSection(fp, fallback) {
  const dev = deviceLabel(fp, fallback);
  if (!fp && !dev) return '';
  const ua = (fp && fp.ua) || '';
  let model = '', os = '';
  const m = ua.match(/Android\s*([\d.]*)[^;)]*;\s*([^;)]+)/i);
  if (m) { os = 'أندرويد' + (m[1] ? ' ' + m[1] : ''); model = m[2].replace(/\s*Build\/.*$/i, '').trim(); }
  else if (/iPhone/i.test(ua)) { model = 'iPhone'; const v = ua.match(/OS ([\d_]+)/); os = 'iOS' + (v ? ' ' + v[1].replace(/_/g, '.') : ''); }
  else if (dev) model = dev.split(' · ')[0];
  const browser = dev.indexOf(' · ') >= 0 ? dev.split(' · ')[1] : '';
  const L = ['', '📱 <b>الجهاز</b>'];
  const line1 = [model, os].filter(Boolean).join(' · ');
  if (line1) L.push(esc(line1));
  const line2 = [browser, fp && fp.screen ? 'شاشة ' + fp.screen : '',
    fp && fp.cores ? fp.cores + ' نواة' : '', fp && fp.mem ? 'ذاكرة ~' + fp.mem + 'GB' : ''].filter(Boolean).join(' · ');
  if (line2) L.push(esc(line2));
  const line3 = [fp && fp.webgl ? 'GPU: ' + fp.webgl : '', fp && fp.conn ? 'اتصال ' + fp.conn : '',
    fp && (fp.lang || fp.tz) ? [fp.lang, fp.tz].filter(Boolean).join(' / ') : ''].filter(Boolean).join(' · ');
  if (line3) L.push(esc(line3));
  return L.join('\n') + '\n';
}
/* وقت شراء البطاقة من سجل المبيعات + وقت أول تفعيل من acts (0 = غير معروف) */
async function cardTimes(user) {
  let boughtAt = 0;
  try { for (const s of await store.sales(1000)) if (s.user === user) { boughtAt = s.t || 0; break; } } catch (e) {}
  const act = acts[user];
  return { boughtAt, activatedAt: act ? (act.t || 0) : 0 };
}
/* فصل عناوين الشبكة (طلب وسام 2026-12-19): MAC + IP الجهاز المحلي + IP العام.
   IP الجهاز بييجي فعلياً من رابط CoovaChilli (?ip=) أو سكربت conup
   (FRAMED_IP_ADDRESS)؛ IP العام هو اللي بيشوفه السيرفر من الطلب أو آخر
   IP عام معروف للراوتر. غير المتاح بيظهر «غير متاح» وما بينخترع. */
function cleanIp(v) {
  let x = cleanStr(v, 45).replace(/^::ffff:/i, '');
  const m = x.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d+)?$/);
  if (m) return m.slice(1).every(o => Number(o) <= 255) ? m.slice(1).join('.') : '';
  return /^[0-9a-f:]+$/i.test(x) && x.includes(':') ? x : '';
}
function isPrivateIp(v) {
  const m = cleanIp(v).match(/^(\d+)\.(\d+)\./); if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) ||
         (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}
function netInfo(o) {
  o = o || {};
  const legacy = cleanIp(o.ip);
  return {
    mac: cleanStr(o.mac, 20),
    deviceIp: cleanIp(o.deviceIp || o.cip) || (isPrivateIp(legacy) ? legacy : ''),
    publicIp: cleanIp(o.publicIp) || (legacy && !isPrivateIp(legacy) ? legacy : '') ||
              cleanIp(router.ip) || cleanIp(router.portal && router.portal.ip)
  };
}
function netLines(o) {
  const n = netInfo(o);
  return [
    '🔌 MAC: ' + (n.mac ? '<code>' + esc(n.mac) + '</code>' : 'غير متاح'),
    '📱 IP الجهاز: ' + (n.deviceIp ? '<code>' + esc(n.deviceIp) + '</code>' : 'غير متاح'),
    '🌍 IP العام: ' + (n.publicIp ? routerAddr(n.publicIp) : 'غير متاح')
  ];
}
function eventText(o) {
  const now = o.now || Date.now();
  const L = [o.title + ' — شبكة ' + NET_NAME, '━━━━━━━━━━'];
  if (o.cardLine) L.push(o.cardLine);
  if (o.user) L.push('👤 البطاقة: <code>' + esc(o.user) + '</code>');
  if (o.pass) L.push('🔑 الباسورد: <code>' + esc(o.pass) + '</code>');
  if (o.planName) L.push('📦 الباقة: ' + esc(o.planName) + (o.price != null ? ' (' + o.price + ' شيكل)' : ''));
  if (o.channelLine) L.push(o.channelLine);
  L.push('🕐 الآن: ' + fmtDT(now));
  L.push('🛒 شراء البطاقة: ' + (o.boughtAt ? fmtDT(o.boughtAt) : 'غير معروف'));
  L.push('✅ تفعيل البطاقة: ' + (o.activatedAt ? fmtDT(o.activatedAt) : 'لسه ما تفعلت'));
  if (o.exp) L.push('⏳ تنتهي: ' + fmtDT(o.exp) + (o.exp > now ? ' (باقي ' + fmtDur(o.exp - now) + ')' : ' (منتهية)'));
  else if (o.noExp) L.push('♾ بدون تاريخ انتهاء');
  (o.extra || []).forEach(x => { if (x) L.push(x); });
  let t = L.join('\n') + '\n' + deviceSection(o.fp, o.dev);
  const tail = ['🧬 البصمة: ' + (o.fp && o.fp.fpId ? '<code>' + esc(o.fp.fpId) + '</code>' : 'غير متاح')]
    .concat(netLines(o));
  t += '\n' + tail.join('\n');
  return t;
}
/* عنوان الراوتر العام قابل للنسخ بضغطة مع بورت الإدارة (طلب وسام 2026-12-17) */
function routerAddr(ip) {
  const v = cleanStr(ip, 45).replace(/:\d+$/, '');
  return v ? '<code>' + esc(v) + ':8080</code>' : '<code>-</code>';
}
function routerText(title, lines, net) {
  const L = lines.filter(Boolean);
  if (net) {   // إشعار راوتر: MAC/IP الجهاز/IP العام دايماً، بدون تكرار IP العام إن كان بالسطور
    const nl = netLines(net);
    L.push(nl[0], nl[1]);
    if (!L.join('\n').includes(':8080')) L.push(nl[2]);
  }
  return [title + ' — شبكة ' + NET_NAME, '━━━━━━━━━━'].concat(L).join('\n');
}
/* حفظ حدث بالسجل التاريخي (ما بيوقف الشراء/الدخول لو فشل الحفظ) */
async function logEvent(type, o) {
  const e = Object.assign({ t: Date.now(), net: NET_NAME, type }, o || {});
  try { await store.addEvent(e); } catch (err) { console.error('logEvent', err.message); }
  return e;
}
/* منع إشعارين لنفس الدخول: صفحة البورتال (بصمة) وسكربت الراوتر conup (MAC)
   بيبعتوا لنفس تسجيل الدخول. منبعت إشعار واحد خلال 3 دقائق، إلا إذا الأول
   كان بدون بصمة ووصلت البصمة بعدها. السجل التاريخي بيحفظ الاثنين دايماً. */
const lastLoginNotify = new Map();
const lastLoginInfo = new Map();   // آخر بصمة/MAC/IP لنفس الدخول، لدمجهم بإشعار واحد مكتمل
function shouldNotifyLogin(user, hasFp, hasMac, hasDeviceIp) {
  const now = Date.now(), prev = lastLoginNotify.get(user);
  if (!prev || now - prev.t > 180000) { lastLoginNotify.set(user, { t: now, fp: !!hasFp, mac: !!hasMac, dip: !!hasDeviceIp }); return true; }
  if ((hasFp && !prev.fp) || (hasMac && !prev.mac) || (hasDeviceIp && !prev.dip)) {
    prev.fp = prev.fp || !!hasFp; prev.mac = prev.mac || !!hasMac; prev.dip = prev.dip || !!hasDeviceIp; prev.t = now; return true;
  }
  return false;
}

/* بتنادى لما يوزر يسجّل دخول (من صفحة الدخول أو من سكربت الراوتر) إنو يوزر سجّل دخول. بتتصرف فقط أول مرة لكل يوزر */
async function onLogin(user, mac, deviceIp, publicIp, device, fp, source) {
  if (!user) return false;
  const info = await lookupCard(user);
  const plan = info && PLANS.find(p => p.id === info.plan);
  const t = Date.now();
  const minutes = TEST_FORCE_MINUTES || (plan && plan.minutes) || 0;
  deviceIp = cleanIp(deviceIp); publicIp = cleanIp(publicIp);
  const rec = { user, plan: plan ? plan.id : null, planName: plan ? plan.name : 'غير معروفة', t,
                exp: minutes ? t + minutes * 60000 : null, mac: mac || '', ip: deviceIp || publicIp || '',
                deviceIp, publicIp, warned: false, done: false };
  const first = await store.hSetNX('acts', user, JSON.stringify(rec));   // أول مرة = تفعيل وبدء عدّاد الانتهاء
  if (first) acts[user] = rec;
  const exp = first ? rec.exp : (acts[user] && acts[user].exp);
  const dev = deviceLabel(fp, device);
  await logEvent('login', { user, plan: rec.planName, mac: mac || '', ip: deviceIp || publicIp || '',
                            deviceIp, publicIp, device: dev, fp: fp || null, source: source || '', first: !!first });
  const prevInfo = lastLoginInfo.get(user);
  const fresh = prevInfo && (t - prevInfo.t <= 180000) ? prevInfo : null;
  const effFp = fp || (fresh && fresh.fp) || null;
  const effMac = mac || (fresh && fresh.mac) || '';
  const effDeviceIp = deviceIp || (fresh && fresh.deviceIp) || '';
  const effPublicIp = publicIp || (fresh && fresh.publicIp) || '';
  const effDev = fp ? dev : ((fresh && fresh.dev) || dev);
  lastLoginInfo.set(user, { t, fp: effFp, mac: effMac, deviceIp: effDeviceIp, publicIp: effPublicIp, dev: effDev });
  if (acts[user] && ((effMac && !acts[user].mac) || (effDeviceIp && !acts[user].deviceIp) || (effPublicIp && !acts[user].publicIp))) {
    // MAC/IP وصل متأخر من الراوتر أو البورتال: احفظه لإشعارات الانتهاء
    if (effMac) acts[user].mac = effMac;
    if (effDeviceIp) { acts[user].deviceIp = effDeviceIp; acts[user].ip = effDeviceIp; }
    if (effPublicIp) acts[user].publicIp = effPublicIp;
    try { await store.hSet('acts', user, JSON.stringify(acts[user])); } catch (e) { console.error(e.message); }
  }
  if (!shouldNotifyLogin(user, !!effFp, !!effMac, !!effDeviceIp)) return first;   // نفس الدخول وصل من مصدر ثاني (بورتال + راوتر)
  const times = await cardTimes(user);
  notify(eventText({ title: first ? '🟢 <b>تم تفعيل بطاقة (أول تسجيل دخول)</b>' : '🔵 <b>تسجيل دخول</b>',
    user, pass: info && info.pass, planName: rec.planName, price: plan ? plan.price : null,
    now: t, boughtAt: times.boughtAt, activatedAt: first ? t : times.activatedAt,
    exp: exp || 0, noExp: !exp, fp: effFp, dev: effDev, deviceIp: effDeviceIp, publicIp: effPublicIp, mac: effMac,
    extra: [info && info.inStock ? '🚨 <b>تنبيه:</b> هذه البطاقة ما انباعت عبر السيرفر (لسا بالمخزون)! ممكن حدا خمّنها.' : ''] }));
  return first;
}

/* فحص دوري: قرب انتهاء البطاقات + انتهاؤها + انقطاع الراوتر */
async function tick() {
  const now = Date.now();
  try { await sweepPend(); } catch (e) { console.error('sweepPend', e.message); }
  for (const rec of Object.values(acts)) {
    if (!rec.exp || rec.done) continue;
    const left = rec.exp - now; let changed = false;
    if (left > 0 && left <= WARN_MIN * 60000 && !rec.warned) {
      rec.warned = true; changed = true;
      const timesW = await cardTimes(rec.user);
      notify(eventText({ title: '⏳ <b>بطاقة بدها تخلص</b>', user: rec.user, planName: rec.planName,
        boughtAt: timesW.boughtAt, activatedAt: rec.t || timesW.activatedAt, exp: rec.exp, ip: rec.ip, deviceIp: rec.deviceIp, publicIp: rec.publicIp, mac: rec.mac }));
    }
    if (left <= 0) {
      rec.done = true; rec.warned = true; changed = true;
      if (-left < 6 * 3600000) {
        const timesE = await cardTimes(rec.user);
        notify(eventText({ title: '⌛ <b>انتهت بطاقة</b>', user: rec.user, planName: rec.planName,
          boughtAt: timesE.boughtAt, activatedAt: rec.t || timesE.activatedAt, exp: rec.exp, ip: rec.ip, deviceIp: rec.deviceIp, publicIp: rec.publicIp, mac: rec.mac }));
      }
    }
    if (changed) { try { await store.hSet('acts', rec.user, JSON.stringify(rec)); } catch (e) { console.error(e.message); } }
  }
  if (router.t && !router.offlineNotified && now - router.t > OFFLINE_MIN * 60000 && now - startedAt > OFFLINE_MIN * 60000) {
    router.offlineNotified = true;
    notify(routerText('🔴 <b>الراوتر انقطع!</b>',
      ['🕐 الآن: ' + fmtDT(now), '📡 آخر إشارة: ' + fmtDT(router.t), '🌍 آخر IP عام: ' + routerAddr(router.ip)],
      { publicIp: router.ip }));
  }
}

/* ==========================================================================
   8) HTTP: أدوات
   ========================================================================== */
function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 50000) { reject(new Error('too big')); req.destroy(); } });
    req.on('end', () => resolve(d));
    req.on('error', reject);
  });
}
/* بيقبل JSON أو form-encoded (لأن سكربتات الراوتر و SMS Forwarder بيبعتوا أشكال مختلفة) */
async function bodyObj(req) {
  const raw = await readBody(req);
  try { return JSON.parse(raw); } catch (e) {}
  const o = {}; new URLSearchParams(raw).forEach((v, k) => { o[k] = v; }); return o;
}

/* ==========================================================================
   9) المسارات (API)
   ========================================================================== */
async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

  /* CORS: يسمح لصفحة الدخول (على الراوتر) تتصل بالسيرفر */
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Admin-Key, X-Secret');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  /* فحص الصحة (UptimeRobot بيعمل ping عليه) */
  if (p === '/' || p === '/health') return send(res, 200, { ok: true, service: 'wesam-tech-hotspot' });

  /* --- الباقات + هل في بطاقات متاحة (بتستخدمها صفحة الدخول) --- */
  if (p === '/api/plans' && req.method === 'GET') {
    const plans = [];
    for (const pl of PLANS) plans.push({ id: pl.id, name: pl.name, price: pl.price, available: (await store.count(pl.id)) > 0 });
    return send(res, 200, { ok: true, seller: '0' + SELLER_LAST9, plans });
  }

  /* --- شراء بطاقة --- */
  if (p === '/api/buy' && req.method === 'POST') {
    /* ملاحظة: كل زبائن الهوتسبت بيظهروا للسيرفر بنفس الـ IP (IP الراوتر)، فالحد لازم يكون واسع */
    if (limited(ip, 40, 10 * 60 * 1000)) return send(res, 429, { ok: false, error: 'محاولات كتيرة، جرّب بعد شوي' });
    const b = await bodyObj(req);
    const plan = PLANS.find(x => x.id === b.planId);
    if (!plan) return send(res, 400, { ok: false, error: 'باقة غير صحيحة' });

    /* (أ) فحص الرسالة: الصيغة + المبلغ + رقمك */
    const sms = parseSms(b.message);
    if (!sms.ok) return send(res, 400, { ok: false, error: sms.error });
    if (Math.abs(sms.amount - plan.price) > 0.001)
      return send(res, 400, { ok: false, error: 'المبلغ بالرسالة (' + sms.amount.toFixed(2) + ' ILS) لا يطابق سعر الباقة (' + plan.price.toFixed(2) + ' ILS)' });
    if (sms.to !== SELLER_LAST9)
      return send(res, 400, { ok: false, error: 'المبلغ محوّل لرقم غير رقم البائع' });
    if ((await store.count(plan.id)) === 0)
      return send(res, 409, { ok: false, error: 'نفدت بطاقات هذه الباقة حالياً، تواصل مع وسام' });

    /* (ب) أمان الشراء: كل شراء بده موافقة وسام قبل تسليم البطاقة؛ تكرار الرسالة خلال 10 دقائق محظور */
    const fp = sanitizeFp(b.fp, req.headers['user-agent']);
    const mac = cleanStr(b.mac, 20);
    const deviceIp = cleanIp(b.deviceIp || b.cip);   // IP الجهاز المحلي من رابط CoovaChilli (?ip=)
    const gate = await dupGate({ message: b.message, plan, channel: 'portal', ip, publicIp: ip, deviceIp, mac, fp, amount: sms.amount, balance: sms.balance });
    if (gate.action === 'block') {
      await logEvent('buy_blocked', { plan: plan.name, price: plan.price, channel: 'portal', ip, deviceIp, publicIp: ip, mac, device: deviceLabel(fp), fp });
      notify(eventText({ title: '⚠️ <b>محاولة شراء برسالة مكررة (محظورة)</b>', planName: plan.name, price: plan.price,
        channelLine: '📱 القناة: صفحة الشبكة', fp, deviceIp, publicIp: ip, mac,
        extra: ['💳 رسالة الدفع:\n<code>' + esc(normalize(b.message).slice(0, 200)) + '</code>'] }));
      return send(res, 409, { ok: false, error: 'عذرا حدث خطأ، تواصل مع وسام' });
    }
    if (gate.action === 'wait')
      return send(res, 200, { ok: false, pending: true, id: gate.id, error: 'جاري تجهيز بطاقتك' });
    const hash = gate.hash;

    /* (ج) تأكيد الاستلام من جوالك (إذا مفعّل REQUIRE_RECEIPT) */
    let receipt = null;
    if (REQUIRE_RECEIPT) {
      receipt = await store.popReceipt(sms.amount.toFixed(2), RECEIPT_MAX_AGE_MIN * 60000);
      if (!receipt) {
        await store.releaseHash(hash);
        notify(eventText({ title: '⏳ <b>زبون دفع بس ما وصل إشعار استلام</b>', planName: plan.name, price: plan.price,
          channelLine: '📱 القناة: صفحة الشبكة', boughtAt: Date.now(), activatedAt: 0, fp, deviceIp, publicIp: ip, mac,
          extra: ['💳 رسالة الدفع:\n<code>' + esc(normalize(b.message).slice(0, 200)) + '</code>',
            'إذا الدفعة وصلتك فعلاً، أعطه بطاقة يدوي.'] }));
        return send(res, 402, { ok: false, error: 'لم يصلنا تأكيد استلام الدفعة بعد. انتظر دقيقة وحاول مرة ثانية' });
      }
    }

    /* (د) سحب البطاقة من المخزون (السحب بيحذفها فوراً = ما بتنباع لحدا ثاني) */
    const raw = await store.pop(plan.id);
    if (!raw) {
      await store.releaseHash(hash);
      if (receipt) await store.addReceipt(sms.amount.toFixed(2), receipt);
      return send(res, 409, { ok: false, error: 'نفدت بطاقات هذه الباقة حالياً، تواصل مع وسام' });
    }
    const card = JSON.parse(raw);
    await store.addSale({ t: Date.now(), plan: plan.name, price: plan.price, balance: sms.balance, user: card.u, pass: card.p,
                          msg: normalize(b.message).slice(0, 300), ip, receipt: !!receipt });
    await logEvent('buy', { user: card.u, plan: plan.name, price: plan.price, channel: 'portal', ip, deviceIp, publicIp: ip, mac, device: deviceLabel(fp), fp });
    await markUsed(hash);

    /* (هـ) إشعارات تيليجرام: البيعة + تحذير المخزون */
    const left = await store.count(plan.id);
    notify(eventText({ title: '💰 <b>بيعة جديدة</b>', user: card.u, pass: card.p, planName: plan.name, price: plan.price,
      channelLine: '📱 القناة: صفحة الشبكة', boughtAt: Date.now(), activatedAt: 0, fp, deviceIp, publicIp: ip, mac,
      extra: ['💳 رسالة الدفع:\n<code>' + esc(normalize(b.message).slice(0, 300)) + '</code>',
        '💵 رصيد الزبون بعد الدفع: ' + sms.balance.toFixed(2) + ' ILS',
        receipt ? '✅ تم تأكيد الاستلام من جوالك' + (receipt.from ? ' (المرسل: <code>' + esc(receipt.from) + '</code>)' : '') : ''] }));
    if (left <= LOW_STOCK) {
      notify(routerText(left === 0 ? '🚨 <b>نفد مخزون باقة</b>' : '⚠️ <b>مخزون قليل</b>',
      ['📦 الباقة: ' + esc(plan.name), '🕐 الآن: ' + fmtDT(Date.now()), '🎫 المتبقي: <b>' + left + '</b> بطاقة'], {}),
        { inline_keyboard: [[{ text: '➕ إضافة بطاقات لهذه الباقة', callback_data: 'a:' + plan.id }]] });
    }
    return send(res, 200, { ok: true, plan: plan.name, username: card.u, password: card.p });
  }

  /* حالة طلب شراء بانتظار موافقة وسام (صفحة الشبكة بتسأل كل كم ثانية) */
  if (p === '/api/buy/status' && req.method === 'GET') {
    const pend = await store.getPend(u.searchParams.get('id') || '');
    if (!pend) return send(res, 200, { ok: false, status: 'gone', error: 'عذرا حدث خطأ، تواصل مع وسام' });
    if (pend.status === 'wait') return send(res, 200, { ok: false, status: 'wait', error: 'جاري تجهيز بطاقتك' });
    if (pend.status === 'ok') return send(res, 200, { ok: true, status: 'ok', plan: pend.planName, username: pend.card.u, password: pend.card.p });
    return send(res, 200, { ok: false, status: pend.status, error: 'عذرا حدث خطأ، تواصل مع وسام' });
  }

  /* --- webhook: إشعار استلام الدفعة من جوالك (آيفون: Shortcuts / أندرويد: SMS Forwarder) ---
     الرسالة المتوقعة (بتوصلك من جوال باي):
       استلمت مبلغ ILS 1.00 من 00970599935624 رصيدك الحالي ILS 5.00
       استلمت مبلغ ILS 1.00 من ريم معين الخياط رصيدك الحالي ILS 36.00
     (بعد "من" ممكن يكون رقم أو اسم). السيرفر بيحفظ المبلغ والمرسل، وبيسحب منه إشعار عند كل شراء. */
  if (p === '/api/incoming' && req.method === 'POST') {
    const b = await bodyObj(req);
    const secret = req.headers['x-secret'] || b.secret || u.searchParams.get('secret') || '';
    if (!INCOMING_SECRET || !eq(secret, INCOMING_SECRET)) return send(res, 401, { ok: false });
    const msg = normalize(b.message || b.text || b.body || '').slice(0, 300);
    const m = msg.match(RCPT_RE);
    if (!m) {
      if (/استلمت/.test(msg)) notify(routerText('⚠️ <b>وصلت رسالة استلام بصيغة غير معروفة</b>',
        ['🕐 الآن: ' + fmtDT(Date.now()), '💳 الرسالة:\n<code>' + esc(msg) + '</code>',
         'ما انحسبت كدفعة. ابعتها للمطوّر لنضبط الصيغة.'], {}));
      return send(res, 200, { ok: true, ignored: 'format' });
    }
    const amount = num(m[1]), from = m[2].slice(0, 60), balance = num(m[3]);
    const rh = crypto.createHash('sha256').update('rc|' + amount.toFixed(2) + '|' + from + '|' + balance.toFixed(2)).digest('hex');
    if (!(await store.claimHash(rh, 86400))) return send(res, 200, { ok: true, ignored: 'duplicate' });   // نفس الرسالة انبعتت مرتين
    await store.addReceipt(amount.toFixed(2), { t: Date.now(), from, balance });
    notify(routerText('💵 <b>وصلتك دفعة</b>',
      ['💰 المبلغ: ' + amount.toFixed(2) + ' ILS', '👤 من: <code>' + esc(from) + '</code>',
       '💳 رصيدك الآن: ' + balance.toFixed(2) + ' ILS', '🕐 الآن: ' + fmtDT(Date.now())], {}));
    return send(res, 200, { ok: true });
  }

  /* --- من الراوتر: إشارة حياة (كل دقيقة) --- */
  if (p === '/api/hs/heartbeat' && req.method === 'POST') {
    const b = await bodyObj(req);
    if (!isRouter(req, b)) return send(res, 401, { ok: false });
    const prevIp = router.ip, wasOffline = router.offlineNotified;
    router.t = Date.now(); router.ip = ip;                            // IP العام = كما يشوفه السيرفر
    if (b.hs_ip) router.hsIp = String(b.hs_ip).slice(0, 45);
    if (b.wan_ip) router.wanIp = String(b.wan_ip).slice(0, 45);
    if (b.uptime) router.uptime = Number(b.uptime) || 0;
    if (b.clients != null) router.clients = String(b.clients).slice(0, 8);
    router.offlineNotified = false;
    if (wasOffline) notify(routerText('🟢 <b>الراوتر رجع اتصل</b>',
      ['🕐 الآن: ' + fmtDT(router.t), '🌍 IP العام: ' + routerAddr(ip)], { publicIp: ip }));
    else if (prevIp && prevIp !== ip) notify(routerText('🔄 <b>تغيّر IP العام للراوتر</b>',
      ['🕐 الآن: ' + fmtDT(router.t), '🌍 القديم: ' + routerAddr(prevIp), '🌍 الجديد: ' + routerAddr(ip)], { publicIp: ip }));
    return send(res, 200, { ok: true });
  }

  /* --- من صفحة الدخول: زبون فتح الصفحة (بنعرف IP العام + عنوان الهوتسبت) --- */
  if (p === '/api/hs/ping' && req.method === 'POST') {
    const b = await bodyObj(req);
    router.portal = { t: Date.now(), ip, host: String(b.host || '').slice(0, 60) };
    return send(res, 200, { ok: true });
  }

  /* --- من صفحة الدخول: الزبون ضغط "اتصال" (بنتأكد إنو اليوزر والباسورد بطاقة حقيقية) ---
     الرد دايماً نفسه (ok) حتى ما يصير هاد الـ API وسيلة لتخمين الباسوردات */
  if (p === '/api/portal/login' && req.method === 'POST') {
    const b = await bodyObj(req);
    send(res, 200, { ok: true });
    if (limited('pl:' + ip, 100, 10 * 60 * 1000)) return;
    const user = String(b.user || '').slice(0, 64), pass = String(b.pass || '').slice(0, 64);
    if (!user) return;
    const info = await lookupCard(user);
    if (info && info.pass && eq(info.pass, pass))
      await onLogin(user, cleanStr(b.mac, 20), cleanIp(b.deviceIp || b.cip), ip, devName(req.headers['user-agent']), sanitizeFp(b.fp, req.headers['user-agent']), 'portal');
    return;
  }

  /* --- صفحة المراقبة (تفتحها على جهاز متصل بالهوتسبت) --- */
  if (p === '/monitor') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'monitor.html')));
  }

  /* --- من الراوتر: يوزر سجّل دخول (CoovaChilli conup) - اختياري، بس إذا صار عندك صلاحية على الراوتر --- */
  if (p === '/api/hs/login' && req.method === 'POST') {
    const b = await bodyObj(req);
    if (!isRouter(req, b)) return send(res, 401, { ok: false });
    const first = await onLogin(String(b.user || '').slice(0, 64), String(b.mac || '').slice(0, 20), cleanIp(b.deviceIp || b.ip), ip, '', null, 'router');
    return send(res, 200, { ok: true, first });
  }

  /* --- واتساب webhook (Cloud API): تحقق GET + أحداث POST --- */
  if (p === '/wa') {
    if (!WA_ON) return send(res, 404, { ok: false });
    if (req.method === 'GET') {
      const q = u.searchParams;
      if (q.get('hub.mode') === 'subscribe' && eq(q.get('hub.verify_token') || '', WA_VERIFY)) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end(q.get('hub.challenge') || '');
      }
      return send(res, 403, { ok: false });
    }
    if (req.method === 'POST') {
      const raw = await readBody(req);
      if (WA_SECRET) {                                          // التحقق من توقيع ميتا إذا السر مضبوط
        const sig = 'sha256=' + crypto.createHmac('sha256', WA_SECRET).update(raw).digest('hex');
        if (!eq(req.headers['x-hub-signature-256'] || '', sig)) return send(res, 401, { ok: false });
      }
      send(res, 200, { ok: true });                             // نرد فوراً، والمعالجة بالخلفية
      try { onWhatsApp(JSON.parse(raw)).catch(e => console.error('wa handler', e)); } catch (e) { console.error('wa parse', e.message); }
      return;
    }
  }

  /* --- تيليجرام webhook --- */
  if (p === '/tg' && req.method === 'POST') {
    if (!TG_TOKEN || !eq(req.headers['x-telegram-bot-api-secret-token'] || '', TG_SECRET)) return send(res, 401, { ok: false });
    const upd = await bodyObj(req);
    send(res, 200, { ok: true });                                     // نرد فوراً، والمعالجة بالخلفية
    onTelegram(upd).catch(e => console.error('tg handler', e));
    return;
  }

  /* --- صفحة المدير + API المدير --- */
  if (p === '/admin') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'admin.html')));
  }
  if (p === '/api/admin/summary' && req.method === 'GET') {
    if (!isAdmin(req)) return send(res, 401, { ok: false });
    const stock = {}, cards = {};
    for (const pl of PLANS) { cards[pl.id] = (await store.list(pl.id)).map(x => JSON.parse(x)); stock[pl.id] = cards[pl.id].length; }
    const actsList = Object.values(acts).sort((a, b) => b.t - a.t).slice(0, 100);
    return send(res, 200, { ok: true, plans: PLANS, stock, cards, sales: await store.sales(100), acts: actsList, events: await store.events(50), router });
  }
  /* سجل تاريخي مفلتر: ?user= أو ?mac= أو ?fp= (fpId) أو ?type=login|buy و ?limit= */
  if (p === '/api/admin/events' && req.method === 'GET') {
    if (!isAdmin(req)) return send(res, 401, { ok: false });
    const q = u.searchParams;
    const limit = Math.min(Math.max(Number(q.get('limit')) || 100, 1), 500);
    let evs = await store.events(EVENTS_MAX);
    if (q.get('user')) evs = evs.filter(e => e.user === q.get('user'));
    if (q.get('mac')) evs = evs.filter(e => (e.mac || '').toLowerCase() === q.get('mac').toLowerCase());
    if (q.get('fp')) evs = evs.filter(e => e.fp && e.fp.fpId === q.get('fp'));
    if (q.get('type')) evs = evs.filter(e => e.type === q.get('type'));
    return send(res, 200, { ok: true, net: NET_NAME, events: evs.slice(0, limit) });
  }
  if (p === '/api/admin/cards' && req.method === 'POST') {
    if (!isAdmin(req)) return send(res, 401, { ok: false });
    const b = await bodyObj(req);
    const plan = PLANS.find(x => x.id === b.planId);
    if (!plan) return send(res, 400, { ok: false, error: 'باقة غير صحيحة' });
    const r = await addCards(plan.id, b.text);
    return send(res, 200, { ok: true, added: r.added, dup: r.dup, bad: r.bad, stock: r.stock });
  }
  if (p === '/api/admin/cards/delete' && req.method === 'POST') {
    if (!isAdmin(req)) return send(res, 401, { ok: false });
    const b = await bodyObj(req);
    const plan = PLANS.find(x => x.id === b.planId);
    if (!plan) return send(res, 400, { ok: false, error: 'باقة غير صحيحة' });
    const deleted = await deleteCard(plan.id, b.user);
    return send(res, 200, { ok: true, deleted, stock: await store.count(plan.id) });
  }

  send(res, 404, { ok: false });
}

/* ==========================================================================
   10) تشغيل السيرفر
   ========================================================================== */
if (require.main === module) (async () => {
  try { await loadActs(); await migrateMeta(); } catch (e) { console.error('startup', e.message); }
  http.createServer((req, res) => {
    handle(req, res).catch(e => { console.error(e); if (!res.headersSent) send(res, 500, { ok: false, error: 'خطأ بالسيرفر' }); });
  }).listen(PORT, () => console.log('Server on', PORT));
  setupTelegram();
  console.log('WhatsApp:', WA_ON ? 'مفعّلة (Cloud API)' : 'غير مفعّلة (ناقص متغيرات WHATSAPP_*)');
  setInterval(() => tick().catch(e => console.error('tick', e.message)), TICK_MS).unref();
})();

/* للاختبارات المحلية فقط (ما بيأثر على التشغيل) */
module.exports = { sanitizeFp, fpText, deviceLabel, deviceSection, eventText, routerAddr, routerText, netLines, netInfo, cleanIp, isPrivateIp, cardTimes, shouldNotifyLogin, logEvent, store, NET_NAME };
