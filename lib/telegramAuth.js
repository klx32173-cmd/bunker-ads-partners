// lib/telegramAuth.js
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

export const ADMIN_ID = 1758464326;
export const BOT_USERNAME = 'CryptoBunkerGameBot';

function envFirst(...names) {
  for (const n of names) {
    const v = (process.env[n] || '').trim().replace(/^["']|["']$/g, '');
    if (v) return v;
  }
  return '';
}

// Токен бота: принимаем несколько популярных названий переменной. Сам токен в код НЕ вшиваем.
export function getBotToken() {
  return envFirst('BOT_TOKEN', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_TOKEN', 'TG_BOT_TOKEN');
}

export function getSupabaseAdmin() {
  const url = envFirst('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL').replace(/\/+$/, '');
  const serviceKey = envFirst('SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SERVICE_KEY');
  const anonKey = envFirst('SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY');
  // Основной ключ — service_role; anon используется только как резерв (требует прав из supabase_fix.sql)
  const key = serviceKey || anonKey;
  if (!url) throw new Error('SUPABASE_URL is missing');
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is missing');
  if (!serviceKey) {
    console.warn('SUPABASE_SERVICE_ROLE_KEY is not set: falling back to SUPABASE_ANON_KEY');
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function verifyTelegramInitData(initDataRaw, maxAgeSec = 86400) {
  const botToken = getBotToken();
  if (!botToken) {
    return { ok: false, error: 'BOT_TOKEN_NOT_CONFIGURED' };
  }
  if (!initDataRaw || typeof initDataRaw !== 'string') {
    return { ok: false, error: 'MISSING_INIT_DATA' };
  }

  const params = new URLSearchParams(initDataRaw);
  const hash = params.get('hash');
  if (!hash) {
    return { ok: false, error: 'MISSING_HASH' };
  }

  const authDate = Number(params.get('auth_date') || 0);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!authDate || Math.abs(nowSec - authDate) > maxAgeSec) {
    return { ok: false, error: 'INIT_DATA_EXPIRED' };
  }

  const pairs = [];
  for (const [k, v] of params.entries()) {
    if (k !== 'hash') {
      pairs.push(`${k}=${v}`);
    }
  }
  pairs.sort((a, b) => a.localeCompare(b));
  const dataCheckString = pairs.join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();

  const calculatedHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  const bufA = Buffer.from(calculatedHash, 'utf8');
  const bufB = Buffer.from(hash, 'utf8');
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return { ok: false, error: 'INVALID_INIT_DATA_SIGNATURE' };
  }

  let user = null;
  const userJson = params.get('user');
  if (userJson) {
    try {
      user = JSON.parse(userJson);
    } catch (_) {
      return { ok: false, error: 'INVALID_USER_JSON' };
    }
  }

  if (!user || !Number(user.id)) {
    return { ok: false, error: 'MISSING_USER' };
  }

  return {
    ok: true,
    user: {
      id: Number(user.id),
      username: user.username || '',
      first_name: user.first_name || '',
      last_name: user.last_name || '',
      language_code: user.language_code || 'en',
      is_premium: Boolean(user.is_premium),
    },
  };
}

export async function ensureAdvertiserRow(supabase, tgUser) {
  const uid = Number(tgUser.id);
  const lang = ['ru', 'uk', 'be', 'kk'].includes(
    String(tgUser.language_code || '').split(/[-_]/)[0].toLowerCase()
  )
    ? 'ru'
    : 'en';

  const { data: existing, error: selErr } = await supabase
    .from('advertisers')
    .select('*')
    .eq('user_id', uid)
    .maybeSingle();

  if (selErr) throw selErr;

  if (!existing) {
    // upsert по Telegram ID без перезаписи существующего баланса (ON CONFLICT DO NOTHING)
    const { error: upErr } = await supabase.from('advertisers').upsert(
      {
        user_id: uid,
        username: tgUser.username || '',
        first_name: tgUser.first_name || '',
        lang,
        ads_balance: 0,
      },
      { onConflict: 'user_id', ignoreDuplicates: true }
    );
    if (upErr) throw upErr;
    const { data: created, error: reErr } = await supabase
      .from('advertisers')
      .select('*')
      .eq('user_id', uid)
      .single();
    if (reErr) throw reErr;
    return created;
  }

  if (
    (tgUser.username && existing.username !== tgUser.username) ||
    (tgUser.first_name && existing.first_name !== tgUser.first_name)
  ) {
    await supabase
      .from('advertisers')
      .update({
        username: tgUser.username || existing.username,
        first_name: tgUser.first_name || existing.first_name,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', uid);
  }

  return existing;
}

export function calcPartnerPercent(turnoverAc) {
  const t = Number(turnoverAc || 0);
  if (t >= 50000) return 20;
  if (t >= 15000) return 15;
  return 10;
}

export function calcDepositBonusPercent(baseAc) {
  const amt = Number(baseAc || 0);
  if (amt >= 50000) return 15;
  if (amt >= 15000) return 10;
  if (amt >= 5000) return 5;
  return 0;
}

// ─────────────────────────────────────────────────────────────
// ДОПОЛНЕНИЯ (общие хелперы для всех api/*.js)
// ─────────────────────────────────────────────────────────────

export function isAdmin(user) {
  return Number(user?.id) === ADMIN_ID;
}

export function parseBody(req) {
  return typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
}

export function round2(n) {
  return Number(Number(n || 0).toFixed(2));
}

export async function tgApi(method, payload = {}) {
  const token = getBotToken();
  const resp = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return resp.json().catch(() => ({ ok: false, description: 'BAD_TELEGRAM_RESPONSE' }));
}

let cachedBotId = null;
export async function getBotId() {
  if (cachedBotId) return cachedBotId;
  const me = await tgApi('getMe', {});
  cachedBotId = me?.result?.id || null;
  return cachedBotId;
}

/**
 * Атомарное (compare-and-swap) изменение числового поля рекламодателя.
 * Защищает от гонок: двойной клик, повторный webhook, параллельные запросы.
 */
export async function bumpAdvertiserNumber(supabase, userId, field, delta, { allowNegative = false } = {}) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const { data: adv, error } = await supabase
      .from('advertisers')
      .select(`user_id, ${field}`)
      .eq('user_id', Number(userId))
      .maybeSingle();
    if (error) throw error;
    if (!adv) throw new Error('ADVERTISER_NOT_FOUND');

    const before = Number(adv[field] || 0);
    const after = round2(before + Number(delta));
    if (after < 0 && !allowNegative) throw new Error('INSUFFICIENT_ADS_BALANCE');

    // compare-and-swap; NULL в колонке сравниваем через IS NULL (иначе eq.null никогда не совпадёт)
    let q = supabase
      .from('advertisers')
      .update({ [field]: after, updated_at: new Date().toISOString() })
      .eq('user_id', Number(userId));
    q = adv[field] === null || adv[field] === undefined ? q.is(field, null) : q.eq(field, adv[field]);
    const { data: upd, error: updErr } = await q.select('user_id');
    if (updErr) throw updErr;
    if (upd && upd.length) return { before, after };
  }
  throw new Error('BALANCE_CONFLICT_RETRY');
}

export function changeAdsBalance(supabase, userId, deltaAc, opts) {
  return bumpAdvertiserNumber(supabase, userId, 'ads_balance', deltaAc, opts);
}

export async function logAcTx(supabase, row) {
  try {
    const { error } = await supabase.from('ac_transactions').insert(row);
    if (error) console.error('ac_transactions insert failed:', error.message);
  } catch (e) {
    console.error('ac_transactions insert failed:', e?.message || e);
  }
}

/**
 * Партнёрский оборот Лиги Синдикатов: увеличивает оборот владельца канала
 * и пересчитывает ставку 10% -> 15% -> 20% в таблице channels.
 */
export async function addPartnerTurnover(supabase, userId, channelId, amountAc) {
  const add = round2(amountAc);
  if (!(add > 0)) return null;

  const { after: turnover } = await bumpAdvertiserNumber(supabase, userId, 'partner_turnover_ac', add);
  const pct = calcPartnerPercent(turnover);
  const earned = round2(turnover * (pct / 100));

  const { data: ch } = await supabase
    .from('channels')
    .select('id, total_turnover')
    .eq('id', channelId)
    .maybeSingle();
  if (ch) {
    await supabase
      .from('channels')
      .update({
        total_turnover: round2(Number(ch.total_turnover || 0) + add),
        partner_percent: pct,
        partner_ac_earned: earned,
        updated_at: new Date().toISOString(),
      })
      .eq('id', channelId);
  }
  return { turnover, pct, earned };
}


// Админ вводит Telegram ID или @username: username ищем среди рекламодателей и игроков основной игры
export async function resolveUserId(supabase, raw) {
  const s = String(raw ?? '').trim();
  if (!s) throw new Error('INVALID_USER_ID');
  if (/^\d+$/.test(s)) {
    const id = Number(s);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('INVALID_USER_ID');
    return id;
  }
  const uname = s.replace(/^@+/, '');
  if (!/^[A-Za-z0-9_]{3,64}$/.test(uname)) throw new Error('INVALID_USER_ID');
  const pattern = uname.replace(/[\\%_]/g, (m) => `\\${m}`);

  // 1) рекламодатели BUNKER ADS
  try {
    const { data: adv } = await supabase.from('advertisers').select('user_id').ilike('username', pattern).limit(1).maybeSingle();
    if (adv?.user_id) return Number(adv.user_id);
  } catch (_) {}
  // 2) игроки «Крипто-Бункера»: колонка username, затем state_json.username
  try {
    const { data: u1 } = await supabase.from('users').select('id').ilike('username', pattern).limit(1).maybeSingle();
    if (u1?.id) return Number(u1.id);
  } catch (_) {}
  try {
    const { data: u2 } = await supabase.from('users').select('id').ilike('state_json->>username', pattern).limit(1).maybeSingle();
    if (u2?.id) return Number(u2.id);
  } catch (_) {}
  // 3) резерв: Telegram может знать публичный @username (работает не для всех аккаунтов)
  try {
    const chat = await tgApi('getChat', { chat_id: `@${uname}` });
    if (chat?.ok && chat.result?.type === 'private' && Number(chat.result.id) > 0) return Number(chat.result.id);
  } catch (_) {}
  throw new Error('USERNAME_NOT_FOUND');
}
