// lib/payments.js — общая логика зачисления AC для TON и ЮKassa (Stars и ручные заявки — в своих файлах)
import {
  addPartnerTurnover,
  bumpAdvertiserNumber,
  changeAdsBalance,
  ensureAdvertiserRow,
  logAcTx,
  round2,
  tgApi,
} from './telegramAuth.js';

// До подтверждения платежа все внешние ссылки заявки — строго NULL (не пустая строка!):
// иначе несколько pending-заявок конфликтуют в уникальных индексах (tx_hash, charge_id, ...)
export const EMPTY_PAYMENT_REFS = Object.freeze({
  tx_hash: null,
  telegram_charge_id: null,
  provider_payment_id: null,
  memo: null,
});

export const TON_WALLET_ADDRESS = (process.env.TON_WALLET_ADDRESS || 'UQAV_4aE7jEDlw8EYBb-mu5WTKbPPZ8vSj2_GnqejD8K1u_k').trim();
export const TON_PAYMENT_TTL_MS = 60 * 60 * 1000;

export function yookassaConfigured() {
  return Boolean((process.env.YOOKASSA_SHOP_ID || '').trim() && (process.env.YOOKASSA_SECRET_KEY || '').trim());
}

function yookassaAuth() {
  const id = (process.env.YOOKASSA_SHOP_ID || '').trim();
  const key = (process.env.YOOKASSA_SECRET_KEY || '').trim();
  return `Basic ${Buffer.from(`${id}:${key}`).toString('base64')}`;
}

export async function yookassaRequest(method, path, body, idempotenceKey) {
  const headers = { Authorization: yookassaAuth(), 'Content-Type': 'application/json' };
  if (idempotenceKey) headers['Idempotence-Key'] = String(idempotenceKey);
  const resp = await fetch(`https://api.yookassa.ru/v3${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok, status: resp.status, data };
}

// Платёж ЮKassa подходит к заявке: оплачен, RUB, сумма = base_ac (1 AC = 1 ₽)
export function yookassaPaymentMatches(dep, payment) {
  return (
    payment?.status === 'succeeded' &&
    payment?.paid === true &&
    payment?.amount?.currency === 'RUB' &&
    Math.abs(Number(payment?.amount?.value) - Number(dep.base_ac)) < 0.005
  );
}

/**
 * Идемпотентное зачисление заявки на пополнение:
 * захват pending -> paid (уникальные индексы на tx_hash / provider_payment_id защищают от повторов),
 * атомарное начисление AC, оборот партнёрки, транзакция и уведомление пользователю.
 */
export async function finalizeDeposit(supabase, dep, { claimPatch = {}, txType, note }) {
  const { data: claimed, error } = await supabase
    .from('ad_deposits')
    .update({ status: 'paid', reviewed_at: new Date().toISOString(), ...claimPatch })
    .eq('id', dep.id)
    .eq('status', 'pending')
    .select('*');
  if (error) {
    if (error.code === '23505') throw new Error('PAYMENT_ALREADY_USED');
    throw error;
  }
  if (!claimed || !claimed.length) return { duplicate: true };

  const totalAc = Number(dep.total_ac || 0);
  let balanceAfter;
  try {
    await ensureAdvertiserRow(supabase, { id: dep.user_id });
    balanceAfter = (await changeAdsBalance(supabase, dep.user_id, totalAc)).after;
  } catch (creditErr) {
    const revert = { status: 'pending', reviewed_at: null };
    for (const k of Object.keys(claimPatch)) revert[k] = null;
    await supabase.from('ad_deposits').update(revert).eq('id', dep.id);
    throw creditErr;
  }

  try {
    await bumpAdvertiserNumber(supabase, dep.user_id, 'total_topped_up_ac', totalAc);
    await logAcTx(supabase, {
      user_id: dep.user_id,
      tx_type: txType,
      amount_ac: totalAc,
      balance_after: balanceAfter,
      reference_id: String(dep.id),
      note,
    });
    const { data: chRow } = await supabase.from('channels').select('id').eq('owner_id', dep.user_id).limit(1).maybeSingle();
    if (chRow?.id) await addPartnerTurnover(supabase, dep.user_id, chRow.id, totalAc);
    await tgApi('sendMessage', {
      chat_id: dep.user_id,
      text: `✅ Пополнение подтверждено!\nНачислено: <b>+${round2(totalAc)} AC</b> (бонус +${dep.bonus_percent || 0}%).\nТекущий баланс: <b>${balanceAfter} AC</b>.`,
      parse_mode: 'HTML',
    });
  } catch (postErr) {
    console.error('finalizeDeposit post-credit step failed:', postErr?.message || postErr);
  }

  return { ok: true, balance_after: balanceAfter };
}

// Если вебхук ЮKassa не дошёл — сверяем статус pending-платежей пользователя напрямую
export async function reconcileYookassa(supabase, userId) {
  if (!yookassaConfigured()) return;
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data: pend } = await supabase
    .from('ad_deposits')
    .select('*')
    .eq('user_id', userId)
    .eq('provider', 'yookassa')
    .eq('status', 'pending')
    .not('provider_payment_id', 'is', null)
    .gte('created_at', since)
    .limit(3);
  for (const dep of pend || []) {
    try {
      const r = await yookassaRequest('GET', `/payments/${encodeURIComponent(dep.provider_payment_id)}`);
      if (r.ok && yookassaPaymentMatches(dep, r.data)) {
        await finalizeDeposit(supabase, dep, {
          claimPatch: {},
          txType: 'deposit_sbp',
          note: `ЮKassa ${dep.provider_payment_id}: +${dep.total_ac} AC (бонус ${dep.bonus_percent || 0}%)`,
        });
      }
    } catch (e) {
      console.error('reconcileYookassa failed:', e?.message || e);
    }
  }
}

// ───────── TON ─────────
export async function getTonRubRate() {
  const manual = Number(process.env.TON_RUB_RATE || 0);
  try {
    const resp = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=the-open-network&vs_currencies=rub');
    const j = await resp.json();
    const live = Number(j?.['the-open-network']?.rub || 0);
    if (live > 0) return live;
  } catch (_) {}
  if (manual > 0) return manual;
  throw new Error('TON_RATE_UNAVAILABLE');
}

export function txComment(msg) {
  if (!msg) return '';
  if (typeof msg.message === 'string' && msg.message.trim()) return msg.message.trim();
  const text = msg.msg_data?.text;
  if (text) {
    try {
      return Buffer.from(text, 'base64').toString('utf8').trim();
    } catch (_) {}
  }
  return '';
}

export async function fetchTonIncoming(address, limit = 100) {
  const base = (process.env.TONCENTER_URL || 'https://toncenter.com').replace(/\/+$/, '');
  const headers = {};
  if (process.env.TONCENTER_API_KEY) headers['X-API-Key'] = process.env.TONCENTER_API_KEY;
  const resp = await fetch(`${base}/api/v2/getTransactions?address=${encodeURIComponent(address)}&limit=${limit}`, { headers });
  const data = await resp.json().catch(() => null);
  if (!resp.ok || !data?.ok || !Array.isArray(data.result)) throw new Error('TONCENTER_UNAVAILABLE');
  return data.result;
}
