import {
  calcDepositBonusPercent,
  ensureAdvertiserRow,
  getSupabaseAdmin,
  parseBody,
  verifyTelegramInitData,
} from '../lib/telegramAuth.js';
import { EMPTY_PAYMENT_REFS } from '../lib/payments.js';

// Курс: 1 ⭐️ Telegram Stars = 2 AC => starsAmount = ceil(baseAc / 2)
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  try {
    const body = parseBody(req);
    const auth = verifyTelegramInitData(body.initData);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });

    const baseAc = Math.floor(Number(body.base_ac || 0));
    if (!Number.isFinite(baseAc) || baseAc < 100 || baseAc > 5000000) {
      return res.status(400).json({ ok: false, error: 'INVALID_BASE_AC_AMOUNT' });
    }

    const starsAmount = Math.max(1, Math.ceil(baseAc / 2));
    const bonusPercent = calcDepositBonusPercent(baseAc);
    const bonusAc = Number(((baseAc * bonusPercent) / 100).toFixed(2));
    const totalAc = Number((baseAc + bonusAc).toFixed(2));

    const supabase = getSupabaseAdmin();
    await ensureAdvertiserRow(supabase, auth.user);

    const { data: depositRow, error: depErr } = await supabase
      .from('ad_deposits')
      .insert({
        ...EMPTY_PAYMENT_REFS,
        user_id: auth.user.id,
        method: 'stars',
        base_ac: baseAc,
        bonus_percent: bonusPercent,
        bonus_ac: bonusAc,
        total_ac: totalAc,
        stars_amount: starsAmount,
        status: 'pending',
      })
      .select('*')
      .single();
    if (depErr) throw depErr;

    const botToken = (process.env.BOT_TOKEN || '').trim();
    // Лимит Telegram на payload — 128 байт, поэтому только id заявки; суммы вебхук берёт из БД
    const payload = JSON.stringify({ d: depositRow.id });

    const tgResp = await fetch(`https://api.telegram.org/bot${botToken}/createInvoiceLink`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: `BUNKER ADS: ${baseAc} AC`.slice(0, 32), // лимит Telegram на title — 32 символа
        description: `Пополнение рекламного баланса на ${totalAc} AC${bonusPercent > 0 ? ` (бонус +${bonusPercent}%)` : ''}. Курс 1 ⭐️ = 2 AC`.slice(0, 255),
        payload,
        currency: 'XTR',
        prices: [{ label: `${totalAc} AC`.slice(0, 32), amount: starsAmount }],
      }),
    });

    const tgData = await tgResp.json().catch(() => null);
    if (!tgData?.ok || !tgData?.result) {
      await supabase.from('ad_deposits').delete().eq('id', depositRow.id).eq('status', 'pending');
      return res.status(502).json({
        ok: false,
        error: 'TELEGRAM_INVOICE_FAILED',
        details: tgData?.description || 'createInvoiceLink error',
      });
    }

    return res.status(200).json({
      ok: true,
      deposit_id: depositRow.id,
      stars_amount: starsAmount,
      base_ac: baseAc,
      bonus_percent: bonusPercent,
      bonus_ac: bonusAc,
      total_ac: totalAc,
      invoice_link: tgData.result,
    });
  } catch (err) {
    console.error('create-stars-invoice error:', err);
    return res.status(500).json({ ok: false, error: err?.message || 'INVOICE_ERROR' });
  }
}
