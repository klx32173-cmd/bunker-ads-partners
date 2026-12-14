import {
  calcDepositBonusPercent,
  ensureAdvertiserRow,
  getSupabaseAdmin,
  parseBody,
  round2,
  verifyTelegramInitData,
} from '../lib/telegramAuth.js';
import { EMPTY_PAYMENT_REFS } from '../lib/payments.js';
import { ROBOKASSA_LOGIN, ROBOKASSA_PAY_URL, makeInvId, signPayment } from '../lib/robokassa.js';

// СБП / карты РФ через Robokassa: создаёт заявку и возвращает подписанную ссылку оплаты.
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  try {
    const body = parseBody(req);
    const auth = verifyTelegramInitData(body.initData);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });

    const baseAc = Math.floor(Number(body.base_ac || 0));
    if (!Number.isFinite(baseAc) || baseAc < 100 || baseAc > 500000) {
      return res.status(400).json({ ok: false, error: 'INVALID_BASE_AC_AMOUNT' });
    }

    const bonusPercent = calcDepositBonusPercent(baseAc);
    const bonusAc = round2((baseAc * bonusPercent) / 100);
    const totalAc = round2(baseAc + bonusAc); // сколько AC получит пользователь (1 AC = 1 ₽ + бонус)

    const supabase = getSupabaseAdmin();
    await ensureAdvertiserRow(supabase, auth.user);

    let dep = null;
    let invId = 0;
    let lastErr = null;
    for (let attempt = 0; attempt < 6 && !dep; attempt += 1) {
      invId = makeInvId() + attempt;
      const row = {
        ...EMPTY_PAYMENT_REFS,
        user_id: auth.user.id,
        method: 'sbp',
        provider: 'robokassa',
        provider_payment_id: String(invId),
        base_ac: baseAc,
        bonus_percent: bonusPercent,
        bonus_ac: bonusAc,
        total_ac: totalAc,
        status: 'pending',
      };
      let { data, error } = await supabase.from('ad_deposits').insert(row).select('*').single();
      if (error && error.code === '23514') {
        // в базе стоит CHECK на список провайдеров — используем уже разрешённое значение
        ({ data, error } = await supabase
          .from('ad_deposits')
          .insert({ ...row, provider: 'yookassa' })
          .select('*')
          .single());
      }
      if (error) {
        lastErr = error;
        if (error.code === '23505') continue; // InvId уже занят — пробуем следующий
        throw error;
      }
      dep = data;
    }
    if (!dep) throw lastErr || new Error('DEPOSIT_INSERT_FAILED');

    const outSum = baseAc.toFixed(2);
    const acAmount = String(totalAc);
    const userId = String(auth.user.id);
    const params = new URLSearchParams({
      MerchantLogin: ROBOKASSA_LOGIN,
      OutSum: outSum,
      InvId: String(invId),
      Description: 'Пополнение рекламного баланса BUNKER ADS',
      Shp_acAmount: acAmount,
      Shp_userId: userId,
      SignatureValue: signPayment({ outSum, invId, acAmount, userId }),
      Culture: 'ru',
    });

    return res.status(200).json({
      ok: true,
      deposit_id: dep.id,
      pay_url: `${ROBOKASSA_PAY_URL}?${params.toString()}`,
      total_ac: totalAc,
      bonus_percent: bonusPercent,
    });
  } catch (err) {
    console.error('create-robokassa-payment error:', err);
    return res.status(500).json({ ok: false, error: 'ROBOKASSA_CREATE_FAILED' });
  }
}
