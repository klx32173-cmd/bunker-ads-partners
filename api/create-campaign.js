import {
  changeAdsBalance,
  ensureAdvertiserRow,
  getBotId,
  getSupabaseAdmin,
  logAcTx,
  parseBody,
  round2,
  tgApi,
  verifyTelegramInitData,
} from '../lib/telegramAuth.js';
import {
  AUDIENCES,
  DAY_MS,
  LIVE_STATUSES,
  cleanChannelUsername,
  assertBotAdminInChannel,
  fetchShowcase,
  findVipConflicts,
  orderWindow,
  upsertGameRows,
  wouldEnterShowcase,
} from '../lib/orders.js';

const VALID_REGIONS = new Set(['WORLD', 'CIS', 'EU', 'US', 'ASIA']);
const VIP_PRICES = { 1: 10000, 3: 27000, 7: 55000 };

function sanitizeUrl(raw) {
  let u = String(raw || '').trim();
  if (!u) return '';
  if (/^(t\.me|telegram\.me)\//i.test(u)) u = `https://${u}`;
  if (!/^https?:\/\//i.test(u)) throw new Error('INVALID_TARGET_URL');
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('x');
    return parsed.toString().slice(0, 500);
  } catch (_) {
    throw new Error('INVALID_TARGET_URL');
  }
}

function calculateCampaign(input, nowMs) {
  const campaignType = String(input.campaign_type || '').trim();
  const region = VALID_REGIONS.has(String(input.region || '').toUpperCase())
    ? String(input.region).toUpperCase()
    : 'WORLD';
  // Таргетинг аудитории: all | premium | active («живые») | leveled («прокачанные»), любой кроме all = +50%
  const rawAudience = String(input.audience || '').toLowerCase();
  const audience = AUDIENCES.includes(rawAudience) ? rawAudience : input.premium_only ? 'premium' : 'all';
  const premiumOnly = audience === 'premium';
  const premiumMult = audience === 'all' ? 1.0 : 1.5;

  const rawBid = Number(input.bid_multiplier ?? 1.0);
  const bidMultiplier = Number(Math.min(2.0, Math.max(1.0, Number.isFinite(rawBid) ? rawBid : 1.0)).toFixed(2));

  const needsSchedule = campaignType === 'vip_banner' || campaignType === 'syndicate_post';
  let startMs = nowMs;
  if (input.scheduled_at) {
    startMs = Date.parse(String(input.scheduled_at));
    if (!Number.isFinite(startMs)) throw new Error('INVALID_SCHEDULED_AT');
    if (startMs < nowMs - 10 * 60 * 1000) throw new Error('SCHEDULED_IN_PAST');
    if (startMs > nowMs + 120 * DAY_MS) throw new Error('SCHEDULED_TOO_FAR');
    if (startMs < nowMs + 60 * 1000) startMs = nowMs; // «сразу»
  } else if (needsSchedule) {
    throw new Error('SCHEDULED_AT_REQUIRED');
  }
  const scheduledAtIso = new Date(startMs).toISOString();
  const status = startMs > nowMs + 30 * 1000 ? 'scheduled' : 'active';

  const base = {
    campaign_type: campaignType,
    region,
    audience,
    premium_only: premiumOnly,
    bid_multiplier: bidMultiplier,
    vip_days: null,
    vip_start_date: null,
    vip_end_date: null,
    vip_start_at: null,
    vip_end_at: null,
    scheduled_at: scheduledAtIso,
    status,
  };

  if (campaignType === 'tg_channel_sub' || campaignType === 'link_visit') {
    const isSub = campaignType === 'tg_channel_sub';
    const minVol = isSub ? 500 : 1000;
    const targetCount = Math.min(10000000, Math.max(minVol, Math.floor(Number(input.target_count || minVol))));
    const unitPriceAc = Number(((isSub ? 3 : 1.5) * premiumMult * bidMultiplier).toFixed(4));
    return { ...base, unit_price_ac: unitPriceAc, target_count: targetCount, total_cost_ac: round2(targetCount * unitPriceAc) };
  }

  if (campaignType === 'vip_banner') {
    const vipDays = Number(input.vip_days);
    if (!Object.prototype.hasOwnProperty.call(VIP_PRICES, vipDays)) throw new Error('INVALID_VIP_PACKAGE');
    const endMs = startMs + vipDays * DAY_MS;
    const total = round2(VIP_PRICES[vipDays] * premiumMult * bidMultiplier);
    return {
      ...base,
      unit_price_ac: total,
      target_count: 1,
      vip_days: vipDays,
      vip_start_at: new Date(startMs).toISOString(),
      vip_end_at: new Date(endMs).toISOString(),
      vip_start_date: new Date(startMs).toISOString().slice(0, 10),
      vip_end_date: new Date(endMs - 1).toISOString().slice(0, 10),
      total_cost_ac: total,
    };
  }

  if (campaignType === 'syndicate_post') {
    const total = round2(5000 * premiumMult * bidMultiplier);
    return { ...base, unit_price_ac: total, target_count: 1, total_cost_ac: total };
  }

  throw new Error('INVALID_CAMPAIGN_TYPE');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  let chargedAc = 0;
  let chargedUser = null;
  let createdOrderId = null;
  const supabase = (() => {
    try {
      return getSupabaseAdmin();
    } catch (_) {
      return null;
    }
  })();

  try {
    if (!supabase) throw new Error('SUPABASE_NOT_CONFIGURED');
    const body = parseBody(req);
    const auth = verifyTelegramInitData(body.initData);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });

    const title = String(body.title || '').trim().slice(0, 120);
    const description = String(body.description || '').trim().slice(0, 300);
    const erid = String(body.erid || '').trim().slice(0, 120);
    if (title.length < 2) return res.status(400).json({ ok: false, error: 'TITLE_REQUIRED' });

    const nowMs = Date.now();
    const calc = calculateCampaign(body, nowMs);

    let tgChannel = '';
    let targetUrl = sanitizeUrl(body.target_url);
    if (calc.campaign_type === 'tg_channel_sub') {
      const username = cleanChannelUsername(body.tg_channel || targetUrl);
      if (!username) return res.status(400).json({ ok: false, error: 'INVALID_CHANNEL_USERNAME' });

      // Реклама на подписчиков — только на ПОДТВЕРЖДЁННЫЙ канал этого пользователя из Лиги Синдикатов
      const { data: ownChannel } = await supabase
        .from('channels')
        .select('id, channel_username')
        .ilike('channel_username', username)
        .eq('owner_id', auth.user.id)
        .maybeSingle();
      if (!ownChannel) {
        return res.status(400).json({
          ok: false,
          error: 'CHANNEL_NOT_VERIFIED',
          message: 'Сначала подключите и подтвердите канал (бот @CryptoBunkerGameBot — администратор)',
        });
      }
      await assertBotAdminInChannel(username); // игра проверяет подписку ботом — он обязан быть админом
      tgChannel = `@${ownChannel.channel_username}`;
      targetUrl = `https://t.me/${ownChannel.channel_username}`;
    } else {
      const username = cleanChannelUsername(body.tg_channel);
      tgChannel = username ? `@${username}` : '';
      if ((calc.campaign_type === 'link_visit' || calc.campaign_type === 'vip_banner') && !targetUrl) {
        return res.status(400).json({ ok: false, error: 'TARGET_URL_REQUIRED' });
      }
    }

    // Витрина игры: максимум 10 контрактов одновременно (bid_multiplier DESC, created_at ASC)
    const isTaskCampaign = calc.campaign_type === 'tg_channel_sub' || calc.campaign_type === 'link_visit';
    if (isTaskCampaign && calc.status === 'active') {
      const showcase = await fetchShowcase(supabase);
      if (!wouldEnterShowcase(showcase.rows, calc.bid_multiplier, nowMs)) calc.status = 'queued';
    }

    const adv = await ensureAdvertiserRow(supabase, auth.user);
    if (Number(adv.ads_balance || 0) < calc.total_cost_ac) {
      return res.status(400).json({
        ok: false,
        error: 'INSUFFICIENT_ADS_BALANCE',
        ads_balance: Number(adv.ads_balance || 0),
        required_ac: calc.total_cost_ac,
      });
    }

    // VIP: единственный слот «Генеральный Партнёр» — запрет пересечения по времени
    if (calc.campaign_type === 'vip_banner') {
      const conflicts = await findVipConflicts(supabase, Date.parse(calc.vip_start_at), Date.parse(calc.vip_end_at));
      if (conflicts.length) {
        return res.status(409).json({
          ok: false,
          error: 'VIP_DATES_ALREADY_BOOKED',
          message: 'Выбранное время VIP-закрепа уже занято',
        });
      }
    }

    // 1) Атомарное списание AC (compare-and-swap)
    let balanceAfter;
    try {
      balanceAfter = (await changeAdsBalance(supabase, auth.user.id, -calc.total_cost_ac)).after;
    } catch (e) {
      if (String(e.message) === 'INSUFFICIENT_ADS_BALANCE') {
        return res.status(400).json({ ok: false, error: 'INSUFFICIENT_ADS_BALANCE', required_ac: calc.total_cost_ac });
      }
      throw e;
    }
    chargedAc = calc.total_cost_ac;
    chargedUser = auth.user.id;

    // 2) Заказ
    const { data: order, error: ordErr } = await supabase
      .from('ad_orders')
      .insert({
        advertiser_id: auth.user.id,
        campaign_type: calc.campaign_type,
        title,
        description,
        target_url: targetUrl,
        tg_channel: tgChannel,
        erid,
        region: calc.region,
        audience: calc.audience,
        premium_only: calc.premium_only,
        bid_multiplier: calc.bid_multiplier,
        unit_price_ac: calc.unit_price_ac,
        target_count: calc.target_count,
        completed_count: 0,
        vip_days: calc.vip_days,
        vip_start_date: calc.vip_start_date,
        vip_end_date: calc.vip_end_date,
        vip_start_at: calc.vip_start_at,
        vip_end_at: calc.vip_end_at,
        scheduled_at: calc.scheduled_at,
        total_cost_ac: calc.total_cost_ac,
        refunded_ac: 0,
        status: calc.status,
      })
      .select('*')
      .single();
    if (ordErr) throw ordErr;
    createdOrderId = order.id;

    // 3) Повторная проверка гонки за VIP-слот (кто создан раньше — тот и выигрывает)
    if (calc.campaign_type === 'vip_banner') {
      const rivals = await findVipConflicts(supabase, Date.parse(calc.vip_start_at), Date.parse(calc.vip_end_at), order.id);
      const lost = rivals.some(
        (r) => String(r.created_at) < String(order.created_at) || (String(r.created_at) === String(order.created_at) && String(r.id) < String(order.id))
      );
      if (lost) throw Object.assign(new Error('VIP_DATES_ALREADY_BOOKED'), { code: 'VIP_RACE' });
    }

    // 4) Мгновенная запись в общую базу игры (game_tasks / game_vip_banner)
    await upsertGameRows(supabase, order);

    await logAcTx(supabase, {
      user_id: auth.user.id,
      tx_type: 'campaign_charge',
      amount_ac: -calc.total_cost_ac,
      balance_after: balanceAfter,
      reference_id: String(order.id),
      note: `Запуск кампании «${title}» (${calc.campaign_type})`,
    });

    const { data: updatedAdv } = await supabase.from('advertisers').select('*').eq('user_id', auth.user.id).single();
    return res.status(200).json({ ok: true, order, advertiser: updatedAdv, status: calc.status });
  } catch (err) {
    // Компенсация: возвращаем списанные AC и удаляем недосозданный заказ
    try {
      if (supabase && createdOrderId) {
        await supabase.from('game_tasks').delete().eq('ad_order_id', createdOrderId);
        await supabase.from('game_vip_banner').delete().eq('ad_order_id', createdOrderId);
        await supabase.from('ad_orders').delete().eq('id', createdOrderId);
      }
      if (supabase && chargedAc > 0 && chargedUser) {
        await changeAdsBalance(supabase, chargedUser, chargedAc);
      }
    } catch (rollbackErr) {
      console.error('create-campaign rollback failed:', rollbackErr?.message || rollbackErr);
    }
    const msg = err?.message || 'CAMPAIGN_CREATE_FAILED';
    const status = err?.code === 'VIP_RACE' ? 409 : /^[A-Z_]+$/.test(msg) ? 400 : 500;
    if (status === 500) console.error('create-campaign error:', err);
    return res.status(status).json({ ok: false, error: status === 500 ? 'CAMPAIGN_CREATE_FAILED' : msg });
  }
}
