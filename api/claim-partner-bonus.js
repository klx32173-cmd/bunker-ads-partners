import {
  calcPartnerPercent,
  ensureAdvertiserRow,
  getSupabaseAdmin,
  logAcTx,
  parseBody,
  round2,
  verifyTelegramInitData,
} from '../lib/telegramAuth.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  try {
    const body = parseBody(req);
    const auth = verifyTelegramInitData(body.initData);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });

    const supabase = getSupabaseAdmin();
    await ensureAdvertiserRow(supabase, auth.user);

    // compare-and-swap: повторный клик / параллельные запросы не могут получить бонус дважды
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { data: adv, error: selErr } = await supabase
        .from('advertisers')
        .select('*')
        .eq('user_id', auth.user.id)
        .single();
      if (selErr) throw selErr;

      const turnoverAc = Number(adv.partner_turnover_ac || 0);
      const pct = calcPartnerPercent(turnoverAc);
      const totalEarnedAc = round2(turnoverAc * (pct / 100));
      const alreadyClaimedAc = Number(adv.partner_claimed_ac || 0);
      const claimableAc = round2(Math.max(0, totalEarnedAc - alreadyClaimedAc));

      if (claimableAc <= 0) {
        return res.status(400).json({ ok: false, error: 'NOTHING_TO_CLAIM', claimable_ac: 0, partner_percent: pct });
      }

      const nextBalance = round2(Number(adv.ads_balance || 0) + claimableAc);
      const nextClaimed = round2(alreadyClaimedAc + claimableAc);

      const { data: upd, error: updErr } = await supabase
        .from('advertisers')
        .update({
          ads_balance: nextBalance,
          partner_claimed_ac: nextClaimed,
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', auth.user.id)
        .eq('ads_balance', adv.ads_balance)
        .eq('partner_claimed_ac', adv.partner_claimed_ac)
        .select('*');
      if (updErr) throw updErr;
      if (!upd || !upd.length) continue; // кто-то изменил строку — повторяем

      await supabase
        .from('channels')
        .update({ partner_percent: pct, partner_ac_earned: totalEarnedAc, updated_at: new Date().toISOString() })
        .eq('owner_id', auth.user.id);

      await logAcTx(supabase, {
        user_id: auth.user.id,
        tx_type: 'partner_bonus_claim',
        amount_ac: claimableAc,
        balance_after: nextBalance,
        reference_id: `partner_${auth.user.id}_${Date.now()}`,
        note: `Перевод партнёрского бонуса Лиги Синдикатов (${pct}% от оборота ${turnoverAc} AC)`,
      });

      return res.status(200).json({
        ok: true,
        claimed_now_ac: claimableAc,
        partner_percent: pct,
        advertiser: upd[0],
      });
    }

    return res.status(409).json({ ok: false, error: 'CLAIM_CONFLICT_RETRY' });
  } catch (err) {
    console.error('claim-partner-bonus error:', err);
    return res.status(500).json({ ok: false, error: err?.message || 'CLAIM_FAILED' });
  }
}
