import { getSupabaseAdmin, parseBody, verifyTelegramInitData } from './telegramAuth.js';
import { TON_WALLET_ADDRESS, fetchTonIncoming, finalizeDeposit, txComment } from './payments.js';

// «Проверить перевод»: ищет входящую транзакцию на кошелёк по memo через Toncenter
// и один раз зачисляет AC (защита от повторного использования tx_hash).
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  try {
    const body = parseBody(req);
    const auth = verifyTelegramInitData(body.initData);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });

    const supabase = getSupabaseAdmin();
    let query = supabase
      .from('ad_deposits')
      .select('*')
      .eq('user_id', auth.user.id)
      .eq('provider', 'ton');
    query = body.deposit_id
      ? query.eq('id', String(body.deposit_id))
      : query.eq('status', 'pending').order('created_at', { ascending: false }).limit(1);
    const { data: rows, error } = await query;
    if (error) throw error;
    const dep = rows?.[0];
    if (!dep) return res.status(404).json({ ok: false, error: 'DEPOSIT_NOT_FOUND' });
    if (dep.status === 'paid') return res.status(200).json({ ok: true, already_paid: true, total_ac: dep.total_ac });
    if (dep.status !== 'pending') return res.status(400).json({ ok: false, error: 'DEPOSIT_ALREADY_PROCESSED' });

    const txs = await fetchTonIncoming(TON_WALLET_ADDRESS, 100);
    const expectedNano = Math.round(Number(dep.ton_amount) * 1e9);
    const createdSec = Math.floor(Date.parse(dep.created_at) / 1000) - 120;
    const expiresSec = Math.floor(Date.parse(dep.expires_at) / 1000);

    const match = txs.find((tx) => {
      const msg = tx.in_msg;
      if (!msg || !msg.value) return false;
      if (txComment(msg) !== dep.memo) return false;
      const utime = Number(tx.utime || 0);
      if (utime < createdSec || utime > expiresSec) return false; // платёж должен быть сделан в срок заявки
      return Number(msg.value) >= expectedNano * 0.995;
    });

    if (!match) {
      return res.status(404).json({
        ok: false,
        error: 'TON_PAYMENT_NOT_FOUND',
        expired: Date.now() > Date.parse(dep.expires_at),
      });
    }

    const txHash = String(match.transaction_id?.hash || '');
    if (!txHash) return res.status(502).json({ ok: false, error: 'TONCENTER_UNAVAILABLE' });

    // tx_hash уникален в БД: одну транзакцию нельзя зачесть дважды
    const { data: used } = await supabase.from('ad_deposits').select('id').eq('tx_hash', txHash).maybeSingle();
    if (used && String(used.id) !== String(dep.id)) {
      return res.status(409).json({ ok: false, error: 'PAYMENT_ALREADY_USED' });
    }

    const r = await finalizeDeposit(supabase, dep, {
      claimPatch: { tx_hash: txHash },
      txType: 'deposit_crypto',
      note: `TON ${dep.ton_amount} (${dep.memo}) -> +${dep.total_ac} AC (бонус ${dep.bonus_percent || 0}%)`,
    });
    if (r.duplicate) return res.status(200).json({ ok: true, already_paid: true });

    return res.status(200).json({ ok: true, total_ac: dep.total_ac, balance_after: r.balance_after });
  } catch (err) {
    const msg = err?.message || 'TON_VERIFY_ERROR';
    const known = /^[A-Z_]+$/.test(msg);
    if (!known) console.error('verify-ton-payment error:', err);
    return res.status(known ? 502 : 500).json({ ok: false, error: known ? msg : 'TON_VERIFY_ERROR' });
  }
}
