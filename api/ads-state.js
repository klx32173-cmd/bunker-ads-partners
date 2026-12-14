import {
  ensureAdvertiserRow,
  getSupabaseAdmin,
  isAdmin,
  parseBody,
  verifyTelegramInitData,
} from '../lib/telegramAuth.js';
import { LIVE_STATUSES, SHOWCASE_LIMIT, enrichOrders, fetchShowcase, orderWindow } from '../lib/orders.js';
import { reconcileYookassa, yookassaConfigured } from '../lib/payments.js';

// Живые счётчики сети (кэш на 30 секунд, чтобы не нагружать базу при каждом открытии)
let networkCache = { t: 0, v: null };
async function loadNetwork(supabase) {
  if (networkCache.v && Date.now() - networkCache.t < 30000) return networkCache.v;
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [players, channels, tasks] = await Promise.all([
    supabase.from('users').select('id', { count: 'exact', head: true }).gte('updated_at', since),
    supabase.from('channels').select('id', { count: 'exact', head: true }),
    supabase.from('game_tasks').select('completed_count').limit(10000),
  ]);
  const value = {
    active_players: Number(players?.count || 0),
    channels_in_league: Number(channels?.count || 0),
    contracts_completed: (tasks?.data || []).reduce((s, r) => s + Number(r.completed_count || 0), 0),
  };
  networkCache = { t: Date.now(), v: value };
  return value;
}

function buildSummary(orders) {
  const sum = {
    total_campaigns: 0,
    spent_ac: 0,
    subs_total: 0,
    clicks_total: 0,
    active_now: 0,
    queued_now: 0,
    scheduled_now: 0,
    completed_total: 0,
  };
  for (const o of orders) {
    if (o.status === 'rejected') continue;
    sum.total_campaigns += 1;
    sum.spent_ac += Math.max(0, Number(o.total_cost_ac || 0) - Number(o.refunded_ac || 0));
    if (o.campaign_type === 'tg_channel_sub') sum.subs_total += Number(o.completed_count || 0);
    if (o.campaign_type === 'link_visit') sum.clicks_total += Number(o.completed_count || 0);
    if (o.status === 'active') sum.active_now += 1;
    if (o.status === 'queued') sum.queued_now += 1;
    if (o.status === 'scheduled') sum.scheduled_now += 1;
    if (o.status === 'completed') sum.completed_total += 1;
  }
  sum.spent_ac = Number(sum.spent_ac.toFixed(2));
  return sum;
}

// Единое состояние кабинета: баланс, заказы с живым прогрессом, пополнения, каналы, витрина, сеть.
// Вся выдача — только по проверенному initData (никаких anon-ключей в клиенте).
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  try {
    const body = parseBody(req);
    const auth = verifyTelegramInitData(body.initData);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });

    const supabase = getSupabaseAdmin();
    const uid = auth.user.id;
    await ensureAdvertiserRow(supabase, auth.user);

    if (body.reconcile) await reconcileYookassa(supabase, uid);

    const [advRes, ordersRes, depositsRes, channelsRes, vipRes, network] = await Promise.all([
      supabase.from('advertisers').select('*').eq('user_id', uid).single(),
      supabase.from('ad_orders').select('*').eq('advertiser_id', uid).order('created_at', { ascending: false }).limit(1000),
      supabase.from('ad_deposits').select('*').eq('user_id', uid).order('created_at', { ascending: false }).limit(30),
      supabase
        .from('channels')
        .select('*')
        .order('members_count', { ascending: false })
        .order('created_at', { ascending: true })
        .limit(500),
      supabase
        .from('ad_orders')
        .select('vip_start_at, vip_end_at, vip_start_date, vip_end_date')
        .eq('campaign_type', 'vip_banner')
        .in('status', LIVE_STATUSES),
      loadNetwork(supabase).catch(() => ({ active_players: 0, channels_in_league: 0, contracts_completed: 0 })),
    ]);

    const allOrders = await enrichOrders(supabase, ordersRes.data || []);
    const showcase = await fetchShowcase(supabase);

    const channels = channelsRes.data || [];
    const myChannels = channels
      .map((c, i) => ({ ...c, rank: i + 1 }))
      .filter((c) => Number(c.owner_id) === Number(uid));
    const mainChannel = myChannels[0] || null;

    const now = Date.now();
    const bookedVip = (vipRes.data || [])
      .map((r) => orderWindow(r))
      .filter((w) => w.start && w.end && w.end > now)
      .map((w) => ({ start: new Date(w.start).toISOString(), end: new Date(w.end).toISOString() }));

    return res.status(200).json({
      ok: true,
      is_admin: isAdmin(auth.user), // единственный источник истины для показа «👑 АДМИН»
      server_time: new Date().toISOString(),
      advertiser: advRes.data,
      orders: allOrders.slice(0, 100),
      summary: buildSummary(allOrders),
      deposits: depositsRes.data || [],
      channel: mainChannel,
      channel_rank: mainChannel ? mainChannel.rank : null,
      my_channels: myChannels,
      booked_vip: bookedVip,
      showcase: {
        limit: SHOWCASE_LIMIT,
        active: showcase.activeCount,
        queued: showcase.queuedCount,
        min_bid: showcase.minBid,
      },
      network,
      gateways: { stars: true, ton: true, yookassa: false, robokassa: true },
    });
  } catch (err) {
    console.error('ads-state error:', err);
    return res.status(500).json({ ok: false, error: err?.message || 'STATE_ERROR' });
  }
}
