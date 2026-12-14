import { getSupabaseAdmin, parseBody, verifyTelegramInitData } from '../lib/telegramAuth.js';
import { stopOrder } from '../lib/orders.js';

// Остановка собственной кампании рекламодателя + возврат неиспользованного остатка AC
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  try {
    const body = parseBody(req);
    const auth = verifyTelegramInitData(body.initData);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });

    const orderId = String(body.order_id || '').trim();
    if (!orderId) return res.status(400).json({ ok: false, error: 'ORDER_ID_REQUIRED' });

    const supabase = getSupabaseAdmin();
    const { data: order, error } = await supabase
      .from('ad_orders')
      .select('*')
      .eq('id', orderId)
      .eq('advertiser_id', auth.user.id)
      .maybeSingle();
    if (error) throw error;
    if (!order) return res.status(404).json({ ok: false, error: 'ORDER_NOT_FOUND' });

    const result = await stopOrder(supabase, order, { refundMode: 'auto', actorId: auth.user.id });
    const { data: adv } = await supabase.from('advertisers').select('*').eq('user_id', auth.user.id).single();

    return res.status(200).json({ ok: true, order_id: orderId, ...result, advertiser: adv });
  } catch (err) {
    const msg = err?.message || 'STOP_FAILED';
    const known = /^[A-Z_]+$/.test(msg);
    if (!known) console.error('stop-order error:', err);
    return res.status(known ? 400 : 500).json({ ok: false, error: known ? msg : 'STOP_FAILED' });
  }
}
