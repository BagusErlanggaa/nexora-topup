'use strict';
// Toko reseller LANZ STORE ID (NEXORA). Tanpa dependensi, butuh Node.js 18+
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = __dirname, PUB = path.join(ROOT, 'public');

// ---------- .env ----------
try {
  for (const l of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}
const PORT = +process.env.PORT || 3000;
const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://mnusqmtcldkehbsoxwet.supabase.co').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_KEY || 'sb_publishable_tm9HfVnY7vs9AtaRy2uIwg_-YfASd2o';

// ---------- penyimpanan Supabase ----------
const settings = {
  storeName: 'NEXORA',
  whatsapp: '',
  logo: null,
  feeMode: 'store',
  rounding: 100,
  profit: {
    default: { mode: 'percent', value: 10 },
    byType: {},
    byService: {},
  },
  // kredensial & endpoint (dapat diatur dari Admin, fallback awal dari .env)
  apiId: process.env.API_ID || '',
  apiKey: process.env.API_KEY || '',
  baseUrl: process.env.BASE_URL || 'https://www.lanzstoreid.com/api/v1',
  qrisMode: 'static',
  qrisStatic: '00020101021126570011ID.DANA.WWW011893600915303344322602090334432260303UMI51440014ID.CO.QRIS.WWW0215ID10265549876300303UMI5204599953033605802ID5921Lanz Digital Solution6010Kota Depok6105165126304FAE1',
  qrisApiKey: process.env.QRIS_API_KEY || '',
  qrisUrl: process.env.QRIS_URL || 'https://ariepulsa.com/api/qrisgo.php',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  lastServicesSync: 0,
  // per kategori: { show: true|false (tanpa nilai = otomatis), img: "/images/xxx" }
  cats: {},
};
let orders = [];
const imgCache = new Map();

function applySettings(saved) {
  if (!saved || typeof saved !== 'object') return;
  if (saved.storeName) settings.storeName = saved.storeName;
  if (typeof saved.whatsapp === 'string') settings.whatsapp = saved.whatsapp;
  if ('logo' in saved) settings.logo = saved.logo || null;
  settings.feeMode = saved.feeMode === 'buyer' ? 'buyer' : 'store';
  if (saved.rounding) settings.rounding = +saved.rounding;
  if (saved.profit) {
    if (saved.profit.default) settings.profit.default = saved.profit.default;
    if (saved.profit.byType) settings.profit.byType = saved.profit.byType;
    if (saved.profit.byService) settings.profit.byService = saved.profit.byService;
  }
  if (typeof saved.apiId === 'string' && saved.apiId) settings.apiId = saved.apiId;
  if (typeof saved.apiKey === 'string' && saved.apiKey) settings.apiKey = saved.apiKey;
  if (typeof saved.baseUrl === 'string' && saved.baseUrl) settings.baseUrl = saved.baseUrl;
  if (['static', 'ariepulsa'].includes(saved.qrisMode)) settings.qrisMode = saved.qrisMode;
  if (typeof saved.qrisStatic === 'string' && saved.qrisStatic.trim()) settings.qrisStatic = saved.qrisStatic.trim();
  if (typeof saved.qrisApiKey === 'string' && saved.qrisApiKey) settings.qrisApiKey = saved.qrisApiKey;
  if (typeof saved.qrisUrl === 'string' && saved.qrisUrl) settings.qrisUrl = saved.qrisUrl;
  if (typeof saved.adminPassword === 'string' && saved.adminPassword) settings.adminPassword = saved.adminPassword;
  if (saved.lastServicesSync) settings.lastServicesSync = Number(saved.lastServicesSync) || 0;
  if (saved.cats) settings.cats = saved.cats;
}

const pubSettings = () => ({ ...settings, adminPassword: '', hasAdminPassword: !!settings.adminPassword });

async function sb(method, p, body, prefer) {
  const headers = {
    apikey: SUPABASE_KEY,
    Authorization: 'Bearer ' + SUPABASE_KEY,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(SUPABASE_URL + '/rest/v1' + p, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) throw new Error((data && data.message) || `Supabase HTTP ${r.status}`);
  return data;
}

const ORDER_COLS = ['code', 'created', 'expires_at', 'key', 'type', 'service_id', 'variant_id', 'category', 'name', 'target', 'zone_id', 'quantity', 'whatsapp', 'customer', 'base_total', 'sell_total', 'status', 'fee', 'pay', 'checked', 'paid_at', 'manual', 'invoice_no', 'provider_status', 'provider_cost', 'provider_error', 'attempts', 'last_try', 'synced'];

async function saveSettings() {
  try {
    await sb('POST', '/settings?on_conflict=id', { id: 'default', data: settings, updated_at: new Date().toISOString() }, 'resolution=merge-duplicates');
  } catch (e) {
    console.error('Gagal menyimpan settings ke Supabase:', e.message);
  }
}

async function saveOrder(o) {
  try {
    const row = {};
    for (const k of ORDER_COLS) if (o[k] !== undefined) row[k] = o[k];
    await sb('POST', '/orders?on_conflict=code', row, 'resolution=merge-duplicates');
  } catch (e) {
    console.error('Gagal menyimpan order ke Supabase:', e.message);
  }
}

const SERVICE_COLS = ['key', 'type', 'service_id', 'variant_id', 'category', 'name', 'base', 'per', 'stok', 'provider_status'];

async function saveServices(items) {
  try {
    const now = new Date().toISOString();
    for (let i = 0; i < items.length; i += 200) {
      const batch = items.slice(i, i + 200).map(it => {
        const row = { updated_at: now };
        for (const k of SERVICE_COLS) if (it[k] !== undefined) row[k] = it[k];
        return row;
      });
      await sb('POST', '/services?on_conflict=key', batch, 'resolution=merge-duplicates');
    }
    if (items.length) {
      await sb('DELETE', '/services?updated_at=lt.' + encodeURIComponent(now)).catch(() => {});
    }
  } catch (e) {
    console.error('Gagal menyimpan layanan ke Supabase:', e.message);
  }
}

function normOrder(o) {
  return {
    ...o,
    base_total: o.base_total != null ? Number(o.base_total) : 0,
    sell_total: o.sell_total != null ? Number(o.sell_total) : 0,
    fee: o.fee != null ? Number(o.fee) : 0,
    provider_cost: o.provider_cost != null ? Number(o.provider_cost) : null,
    expires_at: o.expires_at != null ? Number(o.expires_at) : null,
    checked: o.checked != null ? Number(o.checked) : null,
    last_try: o.last_try != null ? Number(o.last_try) : null,
    synced: o.synced != null ? Number(o.synced) : null,
  };
}

async function loadOrders() {
  const oRows = await sb('GET', '/orders?select=*&order=created.desc');
  if (Array.isArray(oRows)) orders = oRows.map(normOrder);
  return orders;
}

async function findOrder(code) {
  const rows = await sb('GET', '/orders?code=eq.' + encodeURIComponent(code) + '&select=*').catch(() => []);
  if (Array.isArray(rows) && rows[0]) {
    const o = normOrder(rows[0]);
    const idx = orders.findIndex(x => x.code === o.code);
    if (idx >= 0) orders[idx] = o; else orders.unshift(o);
    return o;
  }
  return orders.find(x => x.code === code) || null;
}

async function loadStorage() {
  const sRows = await sb('GET', '/settings?id=eq.default&select=data');
  const saved = Array.isArray(sRows) && sRows[0] ? sRows[0].data : null;
  if (saved) applySettings(saved);
  // Pastikan konfigurasi awal dari .env ikut tersimpan ke database jika belum ada
  if (!saved || !saved.apiId || !saved.qrisApiKey || !saved.adminPassword) {
    if (settings.apiId || settings.qrisApiKey || settings.adminPassword) await saveSettings();
  }
  await loadOrders();
  const svRows = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await sb('GET', `/services?select=*&order=key.asc&limit=1000&offset=${offset}`).catch(() => []);
    if (!Array.isArray(page) || !page.length) break;
    svRows.push(...page);
    if (page.length < 1000) break;
  }
  if (svRows.length) {
    cache = {
      t: 0,
      items: svRows.map(s => ({
        key: s.key,
        type: s.type,
        service_id: s.service_id != null ? Number(s.service_id) : undefined,
        variant_id: s.variant_id != null ? Number(s.variant_id) : undefined,
        category: s.category,
        name: s.name,
        base: Number(s.base),
        per: s.per != null ? Number(s.per) : 1,
        stok: s.stok != null ? Number(s.stok) : undefined,
        provider_status: s.provider_status || undefined,
      })),
    };
  }
}

// ---------- klien API LANZ ----------
async function lanz(method, p, body) {
  const base = (settings.baseUrl || 'https://www.lanzstoreid.com/api/v1').replace(/\/+$/, '');
  const r = await fetch(base + p, {
    method,
    headers: { 'X-API-ID': settings.apiId, 'X-API-KEY': settings.apiKey, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25000),
  });
  let json; try { json = await r.json(); } catch { json = { success: false, message: 'Respons provider tidak valid' }; }
  return { status: r.status, json };
}

// ---------- katalog dari database & sync ke LANZ (auto-update setiap 2x24 jam) ----------
const SYNC_INTERVAL_MS = 48 * 3600 * 1000;
let cache = { t: 0, items: [] };
let syncingServices = false;

async function syncServices() {
  if (syncingServices) throw new Error('Sinkronisasi layanan sedang berjalan, tunggu sebentar.');
  syncingServices = true;
  try {
    const { status, json } = await lanz('GET', '/services');
    if (status !== 200 || !json.data) throw new Error(json.message || 'HTTP ' + status);
    const d = json.data, out = [];
    for (const s of d.game_topup || []) {
      const cat = s.category || 'Game';
      if (s.aktif !== false && (isGame(cat) || settings.cats['game_topup|' + cat]?.show === true))
        out.push({ key: `game_topup:${s.service_id}`, type: 'game_topup', service_id: s.service_id, category: cat, name: s.name, base: +s.harga, per: 1, provider_status: s.status_provider });
    }
    for (const a of d.premium_apps || []) for (const v of a.variants || [])
      out.push({ key: `premium_app:${a.service_id}:${v.variant_id}`, type: 'premium_app', service_id: a.service_id, variant_id: v.variant_id, category: a.nama, name: v.nama, base: +v.harga, per: 1, stok: v.stok });
    cache = { t: Date.now(), items: out };
    await saveServices(out);
    settings.lastServicesSync = Date.now();
    await saveSettings();
    return out;
  } finally {
    syncingServices = false;
  }
}

async function loadItems(force) {
  if (force) return await syncServices();
  if (cache.items.length) return cache.items;
  if (settings.apiId && settings.apiKey) return await syncServices();
  return [];
}

// ---------- filter kategori: hanya game pilihan toko + aplikasi premium ----------
// Kategori "game_topup" dari provider bercampur dengan pulsa, paket data, PLN, e-money, dll.
// Hanya game di daftar ini yang tampil. Pencocokan memakai potongan nama (huruf kecil, tanpa spasi dan tanda baca).
// Game di luar daftar bisa dimunculkan manual lewat tab "Game dan gambar" di admin.
const GAMES = [
  'mobilelegends', 'freefire', 'pubg', 'honorofkings', 'valorant', 'roblox',
  'genshin', 'honkaistarrail', 'honkaiimpact', 'zenlesszonezero',
  'arenaofvalor', 'magicchess', 'callofduty', 'fcmobile', 'efootball',
  'pointblank', 'bloodstrike', 'stumbleguys', 'leagueoflegends', 'wildrift',
  'growtopia', 'undawn', 'steam', 'minecraft', 'garena',
];
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const isGame = c => { const n = slug(c); return GAMES.some(g => n.includes(g)); };
const ck = i => `${i.type}|${i.category}`;
const autoShow = i => i.type === 'premium_app' || isGame(i.category);
const shown = i => { const c = settings.cats[ck(i)]; return c && typeof c.show === 'boolean' ? c.show : autoShow(i); };
const imgOf = i => (settings.cats[ck(i)] || {}).img || null;

// ---------- profit ----------
const ruleOf = i => settings.profit.byService[i.key] || settings.profit.byType[i.type] || settings.profit.default;
function unitSell(i) {
  const r = ruleOf(i);
  let s = r.mode === 'flat' ? i.base + Number(r.value) : i.base * (1 + Number(r.value) / 100);
  s = Math.round(s * 1000) / 1000;
  const x = settings.rounding || 1;
  return Math.ceil(s / x) * x;
}
const totals = i => ({ base_total: i.base, sell_total: Math.max(i.base, unitSell(i)) });
const pubItem = i => ({ key: i.key, type: i.type, category: i.category, name: i.name, price: unitSell(i), per: i.per, min: i.min, max: i.max, stok: i.stok, provider_status: i.provider_status, img: imgOf(i) });

// ---------- util ----------
const send = (res, code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(obj)); };
const readBody = req => new Promise((ok, no) => {
  let b = ''; req.on('data', c => { b += c; if (b.length > 60000) { no(new Error('Body terlalu besar')); req.destroy(); } });
  req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch { ok({}); } });
});
const readRaw = (req, max) => new Promise((ok, no) => {
  const a = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > max) { no(new Error('Ukuran gambar maksimal 2 MB.')); req.destroy(); } else a.push(c); });
  req.on('end', () => ok(Buffer.concat(a))); req.on('error', no);
});
const normWa = s => { s = String(s || '').replace(/\D/g, ''); return s.startsWith('0') ? '62' + s.slice(1) : s; };
const hits = new Map();
const limited = (ip, max) => { const n = Date.now(), a = (hits.get(ip) || []).filter(t => n - t < 60000); a.push(n); hits.set(ip, a); return a.length > max; };
const ipOf = req => req.socket.remoteAddress || '';
const FINAL = ['success', 'failed', 'completed'];

function statusLabel(o) {
  if (o.status === 'waiting_payment') return 'Menunggu pembayaran';
  if (o.status === 'expired') return 'Pembayaran kedaluwarsa';
  if (o.status === 'rejected') return 'Dibatalkan';
  if (o.status === 'paid') return 'Pembayaran diterima, sedang diteruskan';
  return { pending: 'Menunggu diproses', processing: 'Sedang diproses', success: 'Selesai', completed: 'Selesai', failed: 'Gagal, dana akan dikembalikan' }[o.provider_status] || 'Sedang diproses';
}
const pubOrder = o => ({ code: o.code, created: o.created, name: o.name, category: o.category, target: o.target, zone_id: o.zone_id, total: o.sell_total, status: o.status, provider_status: o.provider_status, label: statusLabel(o),
  pay: o.status === 'waiting_payment' ? { mode: o.pay?.mode || 'ariepulsa', link_qr: o.pay.link_qr, link_payment: o.pay.link_payment, total: o.pay.total, expires_at: o.expires_at } : undefined });

async function syncOrder(o) {
  if (!o.invoice_no || FINAL.includes(o.provider_status)) return;
  if (o.synced && Date.now() - o.synced < 15000) return;
  o.synced = Date.now();
  const { json } = await lanz('GET', '/order/' + encodeURIComponent(o.invoice_no));
  if (json && json.success && json.data && json.data.status) { o.provider_status = json.data.status; await saveOrder(o); }
}

// ---------- payment gateway QRISGO ----------
const busy = new Set();
async function qris(action, fields) {
  if (!settings.qrisApiKey) return { status: false, data: { pesan: 'QRIS API Key belum diatur di Admin.' } };
  const url = settings.qrisUrl || 'https://ariepulsa.com/api/qrisgo.php';
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    },
    body: new URLSearchParams({ api_key: settings.qrisApiKey, action, ...fields }),
    signal: AbortSignal.timeout(30000),
  });
  const txt = await r.text();
  try { return JSON.parse(txt); } catch {}
  const idx = txt.indexOf('{');
  if (idx >= 0) { try { return JSON.parse(txt.slice(idx)); } catch {} }
  const snippet = txt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  console.error('QRIS non-JSON:', r.status, txt.slice(0, 300));
  return { status: false, data: { pesan: `Respons gateway tidak valid (HTTP ${r.status}${snippet ? ': ' + snippet : ''})` } };
}
function parsePay(j) {
  const s = String((j.data && (j.data.status || j.data.status_deposit)) || '').toLowerCase();
  if (/succ|sukses|berhasil|paid|lunas/.test(s)) return 'paid';
  if (/fail|gagal|expire|kadaluarsa|cancel|batal/.test(s)) return 'dead';
  return 'pending';
}
async function fulfill(o) {
  if (o.status !== 'paid' || o.invoice_no || busy.has(o.code)) return { ok: false, error: 'Pesanan tidak bisa dikirim.' };
  busy.add(o.code);
  try {
    const body = { tipe_produk: o.type, service_id: o.service_id, target: o.target };
    if (o.zone_id) body.zone_id = o.zone_id;
    if (o.type === 'premium_app') body.variant_id = o.variant_id;
    const { status, json } = await lanz('POST', '/order', body);
    if (json.success && json.data && (status === 201 || status === 200)) {
      Object.assign(o, { status: 'processing', invoice_no: json.data.invoice_no, provider_status: json.data.status || 'pending', provider_cost: json.data.total_harga, provider_error: null });
      await saveOrder(o); return { ok: true };
    }
    o.attempts = (o.attempts || 0) + 1; o.last_try = Date.now();
    o.provider_error = (status === 402 ? 'Saldo LS tidak cukup. ' : '') + (json.message || 'HTTP ' + status); await saveOrder(o);
    return { ok: false, error: o.provider_error, status };
  } catch (e) {
    o.attempts = (o.attempts || 0) + 1; o.last_try = Date.now(); o.provider_error = e.message; await saveOrder(o);
    return { ok: false, error: e.message };
  } finally { busy.delete(o.code); }
}
function crc16ccitt(str) {
  let crc = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xFFFF;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function buildDynamicQris(staticStr, amount) {
  let s = String(staticStr || '').replace(/\s+/g, '');
  if (!s.startsWith('000201')) throw new Error('String QRIS statis tidak valid.');
  if (s.slice(-8, -4) === '6304') s = s.slice(0, -8);
  s = s.replace('010211', '010212');
  const amt = String(Math.round(Number(amount)));
  const tag54 = '54' + String(amt.length).padStart(2, '0') + amt;
  const idx58 = s.indexOf('5802');
  if (idx58 === -1) throw new Error('Format QRIS tidak memiliki tag negara (5802).');
  const payload = s.slice(0, idx58) + tag54 + s.slice(idx58) + '6304';
  return payload + crc16ccitt(payload);
}

async function checkPay(o) {
  if (o.status !== 'waiting_payment' || (o.checked && Date.now() - o.checked < 4000)) return;
  o.checked = Date.now();
  if (o.pay && o.pay.mode === 'static') {
    if (Date.now() > o.expires_at + 120000) { o.status = 'expired'; await saveOrder(o); }
    return;
  }
  const j = await qris('status-deposit', { kode_deposit: o.code });
  if (j.status !== true) return;
  const st = parsePay(j);
  if (st === 'paid') { o.status = 'paid'; o.paid_at = new Date().toISOString(); await saveOrder(o); await fulfill(o); }
  else if (st === 'dead' || Date.now() > o.expires_at + 120000) { o.status = 'expired'; await saveOrder(o); }
}
let polling = false;

// ---------- API publik ----------
async function pub(req, res, u, p, m) {
  if (p === '/api/public' && m === 'GET') {
    try {
      const items = (await loadItems()).filter(shown);
      return send(res, 200, { store: { name: settings.storeName, whatsapp: settings.whatsapp, logo: settings.logo || null }, items: items.map(pubItem) });
    } catch (e) { return send(res, 502, { error: 'Katalog belum bisa dimuat: ' + e.message }); }
  }
  if (p === '/api/orders' && m === 'POST') {
    if (limited(ipOf(req), 8)) return send(res, 429, { error: 'Terlalu banyak permintaan, coba lagi sebentar.' });
    const b = await readBody(req);
    const items = await loadItems().catch(() => []);
    const it = items.find(x => x.key === b.key);
    if (!it || !shown(it)) return send(res, 404, { error: 'Layanan tidak ditemukan.' });
    const target = String(b.target || '').trim().slice(0, 300), zone = String(b.zone_id || '').trim().slice(0, 20);
    const wa = normWa(b.whatsapp), name = String(b.name || '').trim().slice(0, 60);
    if (!target) return send(res, 422, { error: it.type === 'game_topup' ? 'ID game wajib diisi.' : 'Email atau kontak akun wajib diisi.' });
    if (wa.length < 9 || wa.length > 16) return send(res, 422, { error: 'Nomor WhatsApp tidak valid.' });
    if (it.type === 'premium_app' && it.stok === 0) return send(res, 422, { error: 'Stok varian ini habis.' });
    const t = totals(it);
    if (t.sell_total < 1000) return send(res, 422, { error: 'Nominal di bawah minimum pembayaran QRIS (Rp1.000).' });
    const code = 'ORD-' + crypto.randomBytes(4).toString('hex').toUpperCase();
    let fee = 0, pay;
    if (settings.qrisMode === 'static') {
      if (!settings.qrisStatic) return send(res, 502, { error: 'QRIS statis belum diatur di Admin.' });
      let qrisText;
      try { qrisText = buildDynamicQris(settings.qrisStatic, t.sell_total); }
      catch (e) { return send(res, 502, { error: e.message }); }
      const link_qr = 'https://api.qrserver.com/v1/create-qr-code/?size=300x300&margin=12&data=' + encodeURIComponent(qrisText);
      pay = { mode: 'static', link_qr, link_payment: null, total: t.sell_total };
    } else {
      const g = await qris('get-deposit', { jumlah: String(t.sell_total), reff_id: code, type_fee: settings.feeMode === 'buyer' ? '1' : '2' }).catch(e => ({ status: false, data: { pesan: e.message } }));
      if (g.status !== true) { console.error('QRIS gagal:', g); return send(res, 502, { error: 'QRIS belum bisa dibuat: ' + ((g.data && g.data.pesan) || 'gateway bermasalah') }); }
      const d = g.data || {}, paid = [d.total_bayar, d.jumlah_bayar, d.total, d.jumlah].map(Number).find(n => n > t.sell_total);
      fee = settings.feeMode === 'store' ? 150 + Math.ceil(t.sell_total * 0.01) : 0;
      pay = { mode: 'ariepulsa', link_qr: d.link_qr, link_payment: d.link_payment, total: settings.feeMode === 'buyer' ? paid || null : null };
    }
    const o = {
      code, created: new Date().toISOString(), expires_at: Date.now() + 15 * 60000,
      key: it.key, type: it.type, service_id: it.service_id, variant_id: it.variant_id, category: it.category, name: it.name,
      target, zone_id: zone, quantity: 1, whatsapp: wa, customer: name, ...t, status: 'waiting_payment',
      fee, pay,
    };
    orders.unshift(o); await saveOrder(o);
    return send(res, 201, { order: pubOrder(o) });
  }
  const mo = p.match(/^\/api\/orders\/([A-Z0-9-]+)$/i);
  if (mo && m === 'GET') {
    if (limited(ipOf(req), 30)) return send(res, 429, { error: 'Terlalu banyak permintaan.' });
    const o = await findOrder(mo[1].toUpperCase());
    if (!o || normWa(u.searchParams.get('wa')) !== o.whatsapp) return send(res, 404, { error: 'Pesanan tidak ditemukan. Cek kode dan nomor WhatsApp.' });
    await checkPay(o).catch(() => {});
    await syncOrder(o).catch(() => {});
    return send(res, 200, { order: pubOrder(o) });
  }
  if (p === '/api/cron' && m === 'GET') {
    await loadOrders().catch(() => {});
    let checked = 0, fulfilled = 0;
    for (const o of orders.filter(x => x.status === 'waiting_payment')) { await checkPay(o).catch(() => {}); checked++; }
    for (const o of orders.filter(x => x.status === 'paid' && !x.invoice_no && (x.attempts || 0) < 10)) { await fulfill(o).catch(() => {}); fulfilled++; }
    if (settings.apiId && settings.apiKey && (!settings.lastServicesSync || Date.now() - settings.lastServicesSync >= SYNC_INTERVAL_MS)) {
      await syncServices().catch(() => {});
    }
    return send(res, 200, { ok: true, checked, fulfilled });
  }
  return send(res, 404, { error: 'Tidak ditemukan' });
}

// ---------- admin (stateless HMAC token agar aman di serverless Vercel) ----------
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const cookieOf = req => Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map(c => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; }));
const tokenSecret = () => (settings.adminPassword || '') + '|' + SUPABASE_KEY;
const makeToken = () => {
  const exp = Date.now() + 12 * 3600e3;
  const sig = crypto.createHmac('sha256', tokenSecret()).update(String(exp)).digest('hex');
  return `${exp}.${sig}`;
};
const isAdmin = req => {
  const t = cookieOf(req).adm;
  if (!t || !t.includes('.')) return false;
  const [expStr, sig] = t.split('.');
  const exp = Number(expStr);
  if (!exp || exp <= Date.now() || !sig) return false;
  const expected = crypto.createHmac('sha256', tokenSecret()).update(expStr).digest('hex');
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
};
const cleanRule = r => { if (!r) return null; const v = Number(r.value); return ['percent', 'flat'].includes(r.mode) && isFinite(v) && v >= 0 ? { mode: r.mode, value: v } : null; };
const adminOrder = o => ({ ...o, label: statusLabel(o) });
const realCost = o => (o.provider_cost != null ? o.provider_cost : o.base_total) + (o.fee || 0);

// Deteksi tipe gambar dari byte awal file, bukan dari header yang dikirim browser
function imgMime(b) {
  if (b.length > 8 && b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
async function dropImg(url) {
  if (!url || !url.startsWith('/images/')) return;
  const id = url.slice('/images/'.length);
  imgCache.delete(id);
  await sb('DELETE', '/images?id=eq.' + encodeURIComponent(id)).catch(() => {});
}

async function adm(req, res, u, p, m) {
  if (p === '/admin/api/login' && m === 'POST') {
    if (limited(ipOf(req), 6)) return send(res, 429, { error: 'Terlalu banyak percobaan login.' });
    const b = await readBody(req);
    if (!settings.adminPassword) return send(res, 403, { error: 'Password admin belum diatur.' });
    if (!crypto.timingSafeEqual(sha(b.password), sha(settings.adminPassword))) return send(res, 401, { error: 'Password salah.' });
    const t = makeToken();
    return send(res, 200, { ok: true }, { 'Set-Cookie': `adm=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200` });
  }
  if (!isAdmin(req)) return send(res, 401, { error: 'Belum login' });
  if (p === '/admin/api/logout') { return send(res, 200, { ok: true }, { 'Set-Cookie': 'adm=; Max-Age=0; Path=/' }); }

  if (p === '/admin/api/summary') {
    if (process.env.VERCEL) await loadOrders().catch(() => {});
    const bal = await lanz('GET', '/balance').catch(e => ({ json: { success: false, message: e.message } }));
    const live = orders.filter(o => o.status === 'processing' && o.provider_status !== 'failed');
    return send(res, 200, {
      balance: bal.json.success ? bal.json.data : null, balanceError: bal.json.success ? null : bal.json.message,
      waiting: orders.filter(o => o.status === 'waiting_payment').length, processing: orders.filter(o => o.status === 'processing' && !FINAL.includes(o.provider_status)).length,
      done: orders.filter(o => ['success', 'completed'].includes(o.provider_status)).length,
      revenue: live.reduce((s, o) => s + o.sell_total, 0), profit: live.reduce((s, o) => s + o.sell_total - realCost(o), 0),
      servicesCount: cache.items.length, lastServicesSync: settings.lastServicesSync || null,
    });
  }
  if (p === '/admin/api/services/sync' && m === 'POST') {
    try {
      const items = await syncServices();
      return send(res, 200, { ok: true, count: items.length, lastSync: settings.lastServicesSync });
    } catch (e) {
      return send(res, 502, { error: 'Gagal sync layanan: ' + e.message });
    }
  }
  if (p === '/admin/api/catalog') {
    const items = (await loadItems(u.searchParams.get('refresh') === '1')).filter(shown);
    return send(res, 200, { items: items.map(i => ({ ...pubItem(i), base: i.base, rule: settings.profit.byService[i.key] || null })) });
  }
  // daftar kategori (game / aplikasi) beserta status tampil dan gambar
  if (p === '/admin/api/categories' && m === 'GET') {
    const items = await loadItems(u.searchParams.get('refresh') === '1'), map = new Map();
    for (const i of items) {
      const k = ck(i); if (!map.has(k)) map.set(k, { key: k, type: i.type, category: i.category, count: 0, auto: autoShow(i), show: shown(i), img: imgOf(i), override: typeof (settings.cats[k] || {}).show === 'boolean' });
      map.get(k).count++;
    }
    return send(res, 200, { cats: [...map.values()].sort((a, b) => a.category.localeCompare(b.category, 'id')) });
  }
  if (p === '/admin/api/categories' && m === 'PUT') {
    const b = await readBody(req), k = String(b.key || '');
    if (!k.includes('|')) return send(res, 422, { error: 'Kategori tidak valid.' });
    const c = settings.cats[k] || (settings.cats[k] = {});
    if (typeof b.show === 'boolean') c.show = b.show; else delete c.show; // null = kembali ke otomatis
    if (!c.show && c.show !== false && !c.img) delete settings.cats[k];
    await saveSettings(); return send(res, 200, { ok: true });
  }
  // upload gambar (kategori atau logo toko): body = file mentah (png, jpg, webp), maksimal 2 MB, disimpan di Supabase
  if (p === '/admin/api/upload' && m === 'POST') {
    const k = String(u.searchParams.get('key') || '');
    if (k !== 'store:logo' && !k.includes('|')) return send(res, 422, { error: 'Kategori tidak valid.' });
    let buf; try { buf = await readRaw(req, 2 * 1024 * 1024); } catch (e) { return send(res, 413, { error: e.message }); }
    const mime = imgMime(buf);
    if (!mime) return send(res, 415, { error: 'Format harus PNG, JPG, atau WebP.' });
    const id = crypto.randomBytes(8).toString('hex');
    await sb('POST', '/images?on_conflict=id', { id, mime, data: buf.toString('base64'), updated_at: new Date().toISOString() }, 'resolution=merge-duplicates');
    imgCache.set(id, { mime, buf });
    const imgUrl = '/images/' + id;
    if (k === 'store:logo') {
      await dropImg(settings.logo);
      settings.logo = imgUrl;
    } else {
      const c = settings.cats[k] || (settings.cats[k] = {});
      await dropImg(c.img);
      c.img = imgUrl;
    }
    await saveSettings();
    return send(res, 200, { img: imgUrl });
  }
  if (p === '/admin/api/image' && m === 'DELETE') {
    const k = String(u.searchParams.get('key') || '');
    if (k === 'store:logo') {
      await dropImg(settings.logo);
      settings.logo = null;
      await saveSettings();
    } else {
      const c = settings.cats[k];
      if (c) { await dropImg(c.img); delete c.img; if (typeof c.show !== 'boolean') delete settings.cats[k]; await saveSettings(); }
    }
    return send(res, 200, { ok: true });
  }
  // IP keluar server (yang dilihat LANZ) dan tes koneksi ke provider, untuk daftar whitelist IP
  if (p === '/admin/api/ip' && m === 'GET') {
    const getIp = async url => { try { const r = await fetch(url, { signal: AbortSignal.timeout(6000) }); return (await r.text()).trim().slice(0, 60) || null; } catch { return null; } };
    const [v4, v6, bal] = await Promise.all([getIp('https://api.ipify.org'), getIp('https://api6.ipify.org'), lanz('GET', '/balance').catch(e => ({ status: 0, json: { success: false, message: e.message } }))]);
    return send(res, 200, { v4, v6, vercel: !!process.env.VERCEL, region: process.env.VERCEL_REGION || null,
      lanz: { ok: !!bal.json.success, status: bal.status, message: bal.json.success ? 'Terhubung ke LANZ.' : (bal.json.message || 'Gagal terhubung') } });
  }
  if (p === '/admin/api/settings' && m === 'GET') return send(res, 200, pubSettings());
  if (p === '/admin/api/settings' && m === 'PUT') {
    const b = await readBody(req);
    if (typeof b.storeName === 'string') settings.storeName = b.storeName.slice(0, 60) || settings.storeName;
    if (typeof b.whatsapp === 'string') settings.whatsapp = normWa(b.whatsapp);
    if (['buyer', 'store'].includes(b.feeMode)) settings.feeMode = b.feeMode;
    if ([1, 100, 500, 1000].includes(+b.rounding)) settings.rounding = +b.rounding;
    if (typeof b.apiId === 'string') settings.apiId = b.apiId.trim();
    if (typeof b.apiKey === 'string') settings.apiKey = b.apiKey.trim();
    if (typeof b.baseUrl === 'string' && b.baseUrl.trim()) settings.baseUrl = b.baseUrl.trim().replace(/\/+$/, '');
    if (['static', 'ariepulsa'].includes(b.qrisMode)) settings.qrisMode = b.qrisMode;
    if (typeof b.qrisStatic === 'string') settings.qrisStatic = b.qrisStatic.replace(/\s+/g, '');
    if (typeof b.qrisApiKey === 'string') settings.qrisApiKey = b.qrisApiKey.trim();
    if (typeof b.qrisUrl === 'string' && b.qrisUrl.trim()) settings.qrisUrl = b.qrisUrl.trim();
    if (typeof b.adminPassword === 'string' && b.adminPassword.trim()) settings.adminPassword = b.adminPassword.trim();
    if (b.profit) {
      const d = cleanRule(b.profit.default); if (d) settings.profit.default = d;
      if (b.profit.byType) for (const t of ['game_topup', 'premium_app']) {
        if (!(t in b.profit.byType)) continue;
        const r = cleanRule(b.profit.byType[t]); if (r) settings.profit.byType[t] = r; else delete settings.profit.byType[t];
      }
      if (b.profit.byService) for (const [k, v] of Object.entries(b.profit.byService)) {
        const r = cleanRule(v); if (r) settings.profit.byService[k] = r; else delete settings.profit.byService[k];
      }
    }
    await saveSettings(); return send(res, 200, pubSettings());
  }
  if (p === '/admin/api/orders') {
    if (process.env.VERCEL) await loadOrders().catch(() => {});
    return send(res, 200, { orders: orders.map(adminOrder) });
  }

  const mo = p.match(/^\/admin\/api\/orders\/([A-Z0-9-]+)\/(approve|reject|sync)$/i);
  if (mo && m === 'POST') {
    const o = await findOrder(mo[1].toUpperCase());
    if (!o) return send(res, 404, { error: 'Pesanan tidak ditemukan' });
    if (mo[2] === 'sync') { o.synced = 0; await syncOrder(o); return send(res, 200, { order: adminOrder(o) }); }
    if (mo[2] === 'reject') {
      if (o.status !== 'waiting_payment') return send(res, 409, { error: 'Hanya pesanan yang belum dibayar yang bisa ditolak.' });
      o.status = 'rejected'; await saveOrder(o); qris('cancel-deposit', { kode_deposit: o.code }).catch(() => {});
      return send(res, 200, { order: adminOrder(o) });
    }
    if (o.status === 'waiting_payment') { o.status = 'paid'; o.paid_at = new Date().toISOString(); o.manual = true; await saveOrder(o); }
    if (o.status !== 'paid') return send(res, 409, { error: 'Pesanan ini sudah diproses.' });
    const r = await fulfill(o);
    return r.ok ? send(res, 200, { order: adminOrder(o) }) : send(res, r.status === 402 ? 402 : 400, { error: r.error });
  }
  return send(res, 404, { error: 'Tidak ditemukan' });
}

// ---------- static & gambar dari Supabase ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon' };
async function serveImg(res, id) {
  let item = imgCache.get(id);
  if (!item) {
    const rows = await sb('GET', '/images?id=eq.' + encodeURIComponent(id) + '&select=mime,data').catch(() => []);
    if (!Array.isArray(rows) || !rows[0]) { res.writeHead(404); return res.end('Not found'); }
    item = { mime: rows[0].mime, buf: Buffer.from(rows[0].data, 'base64') };
    imgCache.set(id, item);
  }
  res.writeHead(200, { 'Content-Type': item.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=31536000, immutable' });
  res.end(item.buf);
}
function serve(res, p) {
  if (p === '/') p = '/index.html'; else if (p === '/admin') p = '/admin.html';
  const f = path.normalize(path.join(PUB, p));
  if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(f).pipe(res);
}

let initPromise = null;
function ensureInit() {
  if (!initPromise) {
    initPromise = loadStorage().catch(e => {
      initPromise = null;
      console.error('! Gagal memuat data dari Supabase:', e.message);
    });
  }
  return initPromise;
}

async function handler(req, res) {
  try {
    await ensureInit();
    const u = new URL(req.url, 'http://x'), p = decodeURIComponent(u.searchParams.get('__p') || u.pathname), m = req.method;
    if (p.startsWith('/api/')) return await pub(req, res, u, p, m);
    if (p.startsWith('/admin/api/')) return await adm(req, res, u, p, m);
    if (p.startsWith('/images/') && m === 'GET') return await serveImg(res, p.slice('/images/'.length));
    return serve(res, p);
  } catch (e) { console.error(e); if (!res.headersSent) send(res, 500, { error: 'Terjadi kesalahan di server.' }); }
}

async function start() {
  await ensureInit();
  console.log(`Supabase terhubung (${orders.length} pesanan, ${cache.items.length} layanan dimuat)`);
  if (settings.apiId && settings.apiKey && (!settings.lastServicesSync || Date.now() - settings.lastServicesSync >= SYNC_INTERVAL_MS)) {
    syncServices().then(items => console.log(`Auto-sync layanan selesai (${items.length} layanan)`)).catch(e => console.error('! Auto-sync layanan gagal:', e.message));
  }
  setInterval(() => {
    if (settings.apiId && settings.apiKey && (!settings.lastServicesSync || Date.now() - settings.lastServicesSync >= SYNC_INTERVAL_MS)) {
      syncServices().then(items => console.log(`Auto-sync 48 jam selesai (${items.length} layanan)`)).catch(e => console.error('! Auto-sync 48 jam gagal:', e.message));
    }
  }, 3600000);
  setInterval(async () => {
    if (polling) return; polling = true;
    try {
      for (const o of orders.filter(x => x.status === 'waiting_payment')) await checkPay(o).catch(() => {});
      for (const o of orders.filter(x => x.status === 'paid' && !x.invoice_no && (x.attempts || 0) < 10 && Date.now() - (x.last_try || 0) > 60000)) await fulfill(o);
    } finally { polling = false; }
  }, 8000);
  http.createServer(handler).listen(PORT, () => console.log(`NEXORA berjalan di http://localhost:${PORT}  |  Admin: http://localhost:${PORT}/admin`));
}

if (require.main === module) start();
module.exports = handler;