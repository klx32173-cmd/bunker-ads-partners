import {
  calcDepositBonusPercent,
  ensureAdvertiserRow,
  getSupabaseAdmin,
  parseBody,
  round2,
  verifyTelegramInitData,
} from './telegramAuth.js';
import { EMPTY_PAYMENT_REFS, TON_PAYMENT_TTL_MS, TON_WALLET_ADDRESS, getTonRubRate } from './payments.js';

// Создаёт заявку на оплату в TON: сервер фиксирует курс, сумму в TON и уникальный memo
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  try {
    const body = parseBody(req);
    const auth = verifyTelegramInitData(body.initData);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });

    const baseAc = Math.floor(Number(body.base_ac || 0));
    if (!Number.isFinite(baseAc) || baseAc < 100 || baseAc > 1000000) {
      return res.status(400).json({ ok: false, error: 'INVALID_BASE_AC_AMOUNT' });
    }

    const rate = await getTonRubRate(); // ₽ за 1 TON; 1 AC = 1 ₽
    const tonAmount = Math.ceil((baseAc / rate) * 1000) / 1000; // округляем вверх до 0.001 TON
    const amountNano = Math.round(tonAmount * 1e9);
    const bonusPercent = calcDepositBonusPercent(baseAc);
    const bonusAc = round2((baseAc * bonusPercent) / 100);
    const totalAc = round2(baseAc + bonusAc);

    const supabase = getSupabaseAdmin();
    await ensureAdvertiserRow(supabase, auth.user);

    const memo = `AC_${auth.user.id}_${Date.now()}`;
    const expiresAt = new Date(Date.now() + TON_PAYMENT_TTL_MS).toISOString();

    const { data: dep, error } = await supabase
      .from('ad_deposits')
      .insert({
        ...EMPTY_PAYMENT_REFS,
        user_id: auth.user.id,
        method: 'crypto',
        provider: 'ton',
        base_ac: baseAc,
        bonus_percent: bonusPercent,
        bonus_ac: bonusAc,
        total_ac: totalAc,
        memo,
        ton_amount: tonAmount,
        ton_rate: rate,
        expires_at: expiresAt,
        status: 'pending',
      })
      .select('*')
      .single();
    if (error) throw error;

    const q = `amount=${amountNano}&text=${encodeURIComponent(memo)}`;
    return res.status(200).json({
      ok: true,
      deposit_id: dep.id,
      memo,
      address: TON_WALLET_ADDRESS,
      ton_amount: tonAmount,
      amount_nano: amountNano,
      rate,
      base_ac: baseAc,
      bonus_percent: bonusPercent,
      total_ac: totalAc,
      expires_at: expiresAt,
      ton_link: `ton://transfer/${TON_WALLET_ADDRESS}?${q}`,
      tonkeeper_link: `https://app.tonkeeper.com/transfer/${TON_WALLET_ADDRESS}?${q}`,
    });
  } catch (err) {
    const msg = err?.message || 'TON_PAYMENT_ERROR';
    const known = /^[A-Z_]+$/.test(msg);
    if (!known) console.error('create-ton-payment error:', err);
    return res.status(known ? 503 : 500).json({ ok: false, error: known ? msg : 'TON_PAYMENT_ERROR' });
  }
}
