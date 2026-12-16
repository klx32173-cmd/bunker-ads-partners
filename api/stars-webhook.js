import {
  addPartnerTurnover,
  bumpAdvertiserNumber,
  changeAdsBalance,
  ensureAdvertiserRow,
  getSupabaseAdmin,
  logAcTx,
  parseBody,
  tgApi,
} from '../lib/telegramAuth.js';

function parsePayload(raw) {
  try {
    const obj = JSON.parse(String(raw || ''));
    const id = obj?.d || obj?.deposit_id || null;
    return { depositId: id ? String(id) : null };
  } catch (_) {
    return { depositId: null };
  }
}

// Один бот = один webhook. Платежи основной игры (строковые payload) пересылаем в её webhook.
async function forwardToGame(update) {
  const url = (process.env.GAME_WEBHOOK_URL || '').trim();
  if (!url) {
    console.warn('stars-webhook: GAME_WEBHOOK_URL is not set, game payment update was not forwarded');
    return;
  }
  const headers = { 'Content-Type': 'application/json' };
  const secret = (process.env.GAME_WEBHOOK_SECRET || '').trim();
  if (secret) headers['x-telegram-bot-api-secret-token'] = secret;
  await fetch(url, { method: 'POST', headers, body: JSON.stringify(update) });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  const expectedSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (!expectedSecret || req.headers['x-telegram-bot-api-secret-token'] !== expectedSecret) {
    return res.status(401).json({ ok: false, error: 'INVALID_WEBHOOK_SECRET' });
  }

  try {
    const update = parseBody(req);
    const supabase = getSupabaseAdmin();

    // 1. pre_checkout_query: подтверждаем только корректные счета
    if (update.pre_checkout_query) {
      const q = update.pre_checkout_query;
      const meta = parsePayload(q.invoice_payload);

      if (meta.depositId) {
        const { data: dep } = await supabase.from('ad_deposits').select('*').eq('id', meta.depositId).maybeSingle();
        const valid =
          dep &&
          dep.status === 'pending' &&
          Number(dep.user_id) === Number(q.from?.id) &&
          Number(dep.stars_amount) === Number(q.total_amount) &&
          q.currency === 'XTR';
        await tgApi('answerPreCheckoutQuery', {
          pre_checkout_query_id: q.id,
          ok: Boolean(valid),
          ...(valid ? {} : { error_message: 'Счёт недействителен или уже оплачен. Создайте новый.' }),
        });
      } else {
        // платёж основной игры — подтверждаем сразу (до истечения 10 секунд)
        await tgApi('answerPreCheckoutQuery', { pre_checkout_query_id: q.id, ok: true });
      }
      return res.status(200).json({ ok: true });
    }

    // 2. successful_payment
    const payment = update.message?.successful_payment;
    if (!payment || !update.message?.from?.id) return res.status(200).json({ ok: true });

    const meta = parsePayload(payment.invoice_payload);
    if (!meta.depositId) {
      await forwardToGame(update);
      return res.status(200).json({ ok: true, forwarded: true });
    }

    const tgUser = update.message.from;
    const chargeId = String(payment.telegram_payment_charge_id || '');
    const starsPaid = Number(payment.total_amount || 0);

    // Защита от повторной доставки webhook
    if (chargeId) {
      const { data: dupe } = await supabase
        .from('ad_deposits')
        .select('id, status')
        .eq('telegram_charge_id', chargeId)
        .maybeSingle();
      if (dupe?.status === 'paid') return res.status(200).json({ ok: true, duplicate: true });
    }

    const { data: dep } = await supabase.from('ad_deposits').select('*').eq('id', meta.depositId).maybeSingle();
    if (!dep) {
      console.error('stars-webhook: deposit not found', meta.depositId, chargeId);
      return res.status(200).json({ ok: true, error: 'DEPOSIT_NOT_FOUND' });
    }
    if (Number(dep.user_id) !== Number(tgUser.id) || Number(dep.stars_amount) !== starsPaid) {
      console.error('stars-webhook: payment does not match deposit', dep.id, chargeId);
      return res.status(200).json({ ok: true, error: 'DEPOSIT_MISMATCH' });
    }

    // Атомарный «захват» заявки: только один обработчик переведёт pending -> paid
    const { data: claimed, error: claimErr } = await supabase
      .from('ad_deposits')
      .update({ status: 'paid', telegram_charge_id: chargeId, reviewed_at: new Date().toISOString() })
      .eq('id', dep.id)
      .eq('status', 'pending')
      .select('*');
    if (claimErr) throw claimErr;
    if (!claimed || !claimed.length) return res.status(200).json({ ok: true, duplicate: true });

    const totalAc = Number(dep.total_ac || 0);
    let nextBalance;
    try {
      await ensureAdvertiserRow(supabase, tgUser);
      nextBalance = (await changeAdsBalance(supabase, dep.user_id, totalAc)).after;
    } catch (creditErr) {
      // не начислили — открываем заявку обратно, Telegram повторит доставку
      await supabase
        .from('ad_deposits')
        .update({ status: 'pending', telegram_charge_id: null })
        .eq('id', dep.id);
      throw creditErr;
    }

    try {
      await bumpAdvertiserNumber(supabase, dep.user_id, 'total_topped_up_ac', totalAc);
      await logAcTx(supabase, {
        user_id: dep.user_id,
        tx_type: 'deposit_stars',
        amount_ac: totalAc,
        balance_after: nextBalance,
        reference_id: String(dep.id),
        note: `Оплата ${starsPaid} ⭐️ -> +${totalAc} AC (бонус ${dep.bonus_percent || 0}%)`,
      });

      const { data: chRow } = await supabase
        .from('channels')
        .select('id')
        .eq('owner_id', dep.user_id)
        .limit(1)
        .maybeSingle();
      if (chRow?.id) await addPartnerTurnover(supabase, dep.user_id, chRow.id, totalAc);

      await tgApi('sendMessage', {
        chat_id: dep.user_id,
        text: `✅ Оплата ${starsPaid} ⭐️ подтверждена!\nНачислено: <b>+${totalAc} AC</b> (бонус +${dep.bonus_percent || 0}%).\nТекущий баланс: <b>${nextBalance} AC</b>.`,
        parse_mode: 'HTML',
      });
    } catch (postErr) {
      console.error('stars-webhook post-credit step failed:', postErr?.message || postErr);
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('stars-webhook error:', err);
    return res.status(500).json({ ok: false, error: err?.message || 'WEBHOOK_ERROR' });
  }
}
