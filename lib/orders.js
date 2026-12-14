// lib/orders.js — общая логика кампаний: запись в игру, возвраты, остановка, живой прогресс
import { changeAdsBalance, ensureAdvertiserRow, getBotId, logAcTx, round2, tgApi } from './telegramAuth.js';

export const LIVE_STATUSES = ['pending_moderation', 'scheduled', 'queued', 'active', 'paused'];
export const SHOWCASE_LIMIT = 10; // максимум одновременных контрактных заданий в игре
export const AUDIENCES = ['all', 'premium', 'active', 'leveled'];

const ts = (v) => {
  const n = Date.parse(v || '');
  return Number.isFinite(n) ? n : 0;
};

// Строка game_tasks претендует на витрину игры (одинаковые правила на сервере и в игре)
function isShowcaseEligible(row, nowMs) {
  if (row.is_active === false) return false;
  const st = String(row.status || 'active').toLowerCase();
  if (st !== 'active' && st !== 'queued') return false;
  if (row.starts_at && ts(row.starts_at) > nowMs) return false;
  if (row.expires_at && ts(row.expires_at) > 0 && ts(row.expires_at) <= nowMs) return false;
  if (Number(row.target_count) > 0 && Number(row.completed_count || 0) >= Number(row.target_count)) return false;
  return true;
}

// Витрина: bid_multiplier DESC, created_at ASC — первые 10 показываются, остальные «в очереди»
export function rankShowcase(rows, nowMs = Date.now()) {
  const eligible = (rows || [])
    .filter((r) => isShowcaseEligible(r, nowMs))
    .sort(
      (a, b) =>
        Number(b.bid_multiplier || 1) - Number(a.bid_multiplier || 1) ||
        ts(a.created_at) - ts(b.created_at) ||
        String(a.id).localeCompare(String(b.id))
    );
  const top = eligible.slice(0, SHOWCASE_LIMIT);
  return {
    eligible,
    activeIds: new Set(top.map((r) => String(r.id))),
    activeCount: top.length,
    queuedCount: Math.max(0, eligible.length - top.length),
    minBid: top.length >= SHOWCASE_LIMIT ? Number(top[top.length - 1].bid_multiplier || 1) : null,
  };
}

export async function fetchShowcase(supabase) {
  const { data } = await supabase
    .from('game_tasks')
    .select('id, ad_order_id, bid_multiplier, created_at, is_active, status, starts_at, expires_at, target_count, completed_count')
    .limit(5000);
  const rows = data || [];
  return { rows, ...rankShowcase(rows) };
}

export function wouldEnterShowcase(rows, bidMultiplier, nowMs = Date.now()) {
  const fake = {
    id: '__new__',
    bid_multiplier: Number(bidMultiplier || 1),
    created_at: new Date(nowMs + 1).toISOString(), // при равной ставке новый заказ всегда позже существующих (created_at ASC)
    is_active: true,
    status: 'active',
    target_count: 0,
    completed_count: 0,
  };
  return rankShowcase([...(rows || []), fake], nowMs).activeIds.has('__new__');
}
export const DAY_MS = 86400000;

export function rewardCredits(campaignType, bidMultiplier) {
  const mult = Number(bidMultiplier || 1);
  if (campaignType === 'tg_channel_sub') return Math.round(3000 * mult);
  if (campaignType === 'syndicate_post') return Math.round(4000 * mult);
  return Math.round(2000 * mult);
}

// Основная игра понимает только типы: tg_channel | tg_bot | external_link
export function toGameTaskType(campaignType, targetUrl) {
  if (campaignType === 'tg_channel_sub') return 'tg_channel';
  if (/t\.me\/[A-Za-z0-9_]*bot(?:[/?]|$)/i.test(String(targetUrl || ''))) return 'tg_bot';
  return 'external_link';
}

export function cleanChannelUsername(raw) {
  const s = String(raw || '')
    .trim()
    .replace(/^https?:\/\/(t\.me|telegram\.me|telegram\.dog)\//i, '')
    .replace(/^\/+/, '')
    .replace(/^@+/, '')
    .split(/[/?]/)[0]
    .trim();
  return /^[a-zA-Z0-9_]{4,64}$/.test(s) ? s : '';
}

// Окно показа VIP: новые заказы хранят vip_start_at/vip_end_at, старые — только даты
export function orderWindow(order) {
  let start = Date.parse(order.vip_start_at || '');
  let end = Date.parse(order.vip_end_at || '');
  if (!Number.isFinite(start) && order.vip_start_date) start = Date.parse(`${order.vip_start_date}T00:00:00Z`);
  if (!Number.isFinite(end) && order.vip_end_date) end = Date.parse(`${order.vip_end_date}T23:59:59Z`) + 1000;
  return {
    start: Number.isFinite(start) ? start : null,
    end: Number.isFinite(end) ? end : null,
  };
}

export function computeRefundAc(order, completedCount, nowMs = Date.now()) {
  const total = Number(order.total_cost_ac || 0);
  const already = Number(order.refunded_ac || 0);
  let used = 0;

  if (order.campaign_type === 'tg_channel_sub' || order.campaign_type === 'link_visit') {
    const done = Math.min(Number(order.target_count || 0), Number(completedCount || 0));
    used = done * Number(order.unit_price_ac || 0);
  } else if (order.campaign_type === 'vip_banner') {
    const { start, end } = orderWindow(order);
    if (start && end && end > start) {
      if (nowMs <= start) used = 0;
      else if (nowMs >= end) used = total;
      else {
        const days = Math.max(1, Math.round((end - start) / DAY_MS));
        used = Math.min(total, Math.ceil((nowMs - start) / DAY_MS) * (total / days));
      }
    }
  } else if (order.campaign_type === 'syndicate_post') {
    used = order.published_at ? total : 0;
  }
  return round2(Math.max(0, total - used - already));
}

// VIP-слот «Генеральный Партнёр»: единственный, поэтому окна по времени не должны пересекаться
export async function findVipConflicts(supabase, startMs, endMs, excludeId = null) {
  const { data, error } = await supabase
    .from('ad_orders')
    .select('id, created_at, vip_start_at, vip_end_at, vip_start_date, vip_end_date, status')
    .eq('campaign_type', 'vip_banner')
    .in('status', LIVE_STATUSES);
  if (error) throw error;
  return (data || []).filter((r) => {
    if (excludeId && String(r.id) === String(excludeId)) return false;
    const w = orderWindow(r);
    if (!w.start || !w.end) return false;
    return w.start < endMs && w.end > startMs;
  });
}

// Игра проверяет подписку ботом, поэтому бот обязан быть администратором канала
export async function assertBotAdminInChannel(username) {
  const chat = await tgApi('getChat', { chat_id: `@${username}` });
  if (!chat?.ok || !chat.result) throw new Error('CHANNEL_NOT_FOUND_OR_INACCESSIBLE');
  if (chat.result.type !== 'channel' && chat.result.type !== 'supergroup') throw new Error('TARGET_IS_NOT_A_CHANNEL');
  const botId = await getBotId();
  const m = await tgApi('getChatMember', { chat_id: chat.result.id, user_id: botId });
  const st = m?.result?.status || '';
  if (st !== 'administrator' && st !== 'creator') throw new Error('BOT_NOT_CHANNEL_ADMIN');
  return chat.result;
}

export async function upsertGameRows(supabase, order) {
  const nowIso = new Date().toISOString();
  const audience = AUDIENCES.includes(order.audience) ? order.audience : order.premium_only ? 'premium' : 'all';
  const premium = audience === 'premium';

  if (order.campaign_type === 'vip_banner') {
    const { start, end } = orderWindow(order);
    const startsAt = start ? new Date(start).toISOString() : nowIso;
    const endsAt = end ? new Date(end).toISOString() : new Date(Date.now() + DAY_MS).toISOString();
    const { error } = await supabase.from('game_vip_banner').upsert(
      {
        ad_order_id: order.id,
        advertiser_id: order.advertiser_id,
        title: order.title,
        description: order.description || '',
        subtitle: order.description || '',
        target_url: order.target_url || '',
        tg_channel: order.tg_channel || '',
        erid: order.erid || '',
        region: order.region || 'WORLD',
        premium_only: premium,
        only_premium: premium,
        starts_at: startsAt,
        ends_at: endsAt,
        expires_at: endsAt,
        is_active: true,
        status: 'active',
      },
      { onConflict: 'ad_order_id' }
    );
    if (error) throw error;
    return;
  }

  if (order.campaign_type === 'syndicate_post') return; // пост публикуется админом вручную

  const username = cleanChannelUsername(order.tg_channel);
  const { error } = await supabase.from('game_tasks').upsert(
    {
      ad_order_id: order.id,
      advertiser_id: order.advertiser_id,
      task_type: toGameTaskType(order.campaign_type, order.target_url),
      title: order.title,
      description: order.description || '',
      target_url: order.target_url || '',
      tg_channel: order.tg_channel || '',
      channel_username: username,
      chat_id: username ? `@${username}` : '',
      erid: order.erid || '',
      region: order.region || 'WORLD',
      audience,
      premium_only: premium,
      only_premium: premium,
      bid_multiplier: Number(order.bid_multiplier || 1),
      reward_credits: Number(order.reward_credits) > 0 ? Math.round(Number(order.reward_credits)) : rewardCredits(order.campaign_type, order.bid_multiplier),
      reward_bnkr: 0,
      target_count: Number(order.target_count || 1),
      completed_count: Number(order.completed_count || 0),
      starts_at: order.scheduled_at || nowIso,
      scheduled_at: order.scheduled_at || nowIso,
      is_active: true,
      status: order.status === 'queued' ? 'queued' : 'active',
      updated_at: nowIso,
    },
    { onConflict: 'ad_order_id' }
  );
  if (error) throw error;
}

export async function setGameRowsActive(supabase, orderId, active) {
  const patch = { is_active: Boolean(active), status: active ? 'active' : 'stopped' };
  for (let i = 0; i < 2; i += 1) {
    const r1 = await supabase.from('game_tasks').update({ ...patch, updated_at: new Date().toISOString() }).eq('ad_order_id', orderId);
    const r2 = await supabase.from('game_vip_banner').update(patch).eq('ad_order_id', orderId);
    if (!r1.error && !r2.error) return true;
  }
  return false;
}

export async function getLiveCompleted(supabase, order) {
  let completed = Number(order.completed_count || 0);
  const { data } = await supabase
    .from('game_tasks')
    .select('completed_count')
    .eq('ad_order_id', order.id)
    .maybeSingle();
  if (data) completed = Math.max(completed, Number(data.completed_count || 0));
  return completed;
}

/**
 * Остановка кампании с возвратом остатка AC.
 * refundMode: 'auto' — за неиспользованное, 'full' — всё, 'none' — без возврата.
 * Защита от двойного возврата: сначала «захватываем» заказ условным UPDATE по статусу.
 */
export async function stopOrder(supabase, order, { refundMode = 'auto', newStatus = 'stopped', reason = '', actorId = null } = {}) {
  const nowIso = new Date().toISOString();
  const patch = { status: newStatus, stopped_at: nowIso, updated_at: nowIso };
  if (reason) patch.reject_reason = reason;

  const { data: claimed, error } = await supabase
    .from('ad_orders')
    .update(patch)
    .eq('id', order.id)
    .in('status', LIVE_STATUSES)
    .select('*');
  if (error) throw error;
  if (!claimed || !claimed.length) throw new Error('ORDER_ALREADY_FINISHED');

  const completed = await getLiveCompleted(supabase, order);
  let refund = 0;
  if (refundMode === 'full') refund = round2(Math.max(0, Number(order.total_cost_ac || 0) - Number(order.refunded_ac || 0)));
  else if (refundMode === 'auto') refund = computeRefundAc(order, completed);

  let balanceAfter = null;
  if (refund > 0) {
    try {
      await ensureAdvertiserRow(supabase, { id: order.advertiser_id });
      const r = await changeAdsBalance(supabase, order.advertiser_id, refund);
      balanceAfter = r.after;
      await supabase
        .from('ad_orders')
        .update({ refunded_ac: round2(Number(order.refunded_ac || 0) + refund) })
        .eq('id', order.id);
      await logAcTx(supabase, {
        user_id: order.advertiser_id,
        tx_type: newStatus === 'rejected' ? 'campaign_reject_refund' : 'campaign_stop_refund',
        amount_ac: refund,
        balance_after: balanceAfter,
        reference_id: String(order.id),
        note: `Возврат остатка AC (${newStatus})${actorId ? ` · инициатор ${actorId}` : ''}${reason ? ` · ${reason}` : ''}`,
      });
    } catch (e) {
      // возврат не прошёл — возвращаем заказ в исходное состояние, чтобы можно было повторить
      await supabase.from('ad_orders').update({ status: order.status, stopped_at: null }).eq('id', order.id);
      throw e;
    }
  }

  await setGameRowsActive(supabase, order.id, false);
  return { refunded_ac: refund, balance_after: balanceAfter, completed_count: completed };
}

export async function setOrderPaused(supabase, order, paused) {
  const nowIso = new Date().toISOString();
  if (paused) {
    const { data, error } = await supabase
      .from('ad_orders')
      .update({ status: 'paused', updated_at: nowIso })
      .eq('id', order.id)
      .in('status', ['active', 'scheduled', 'queued'])
      .select('id');
    if (error) throw error;
    if (!data?.length) throw new Error('ORDER_NOT_PAUSABLE');
    await supabase.from('game_tasks').update({ is_active: false, updated_at: nowIso }).eq('ad_order_id', order.id);
    await supabase.from('game_vip_banner').update({ is_active: false }).eq('ad_order_id', order.id);
    return 'paused';
  }
  const startMs = Date.parse(order.scheduled_at || '') || 0;
  const next = startMs > Date.now() + 30000 ? 'scheduled' : 'active';
  const { data, error } = await supabase
    .from('ad_orders')
    .update({ status: next, updated_at: nowIso })
    .eq('id', order.id)
    .eq('status', 'paused')
    .select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('ORDER_NOT_PAUSED');
  await supabase.from('game_tasks').update({ is_active: true, updated_at: nowIso }).eq('ad_order_id', order.id);
  await supabase.from('game_vip_banner').update({ is_active: true }).eq('ad_order_id', order.id);
  return next;
}

/**
 * Добавляет живой прогресс из game_tasks, вычисляет отображаемый статус
 * (Активна / В очереди / Запланирована / Завершена) по витрине из 10 контрактов
 * и лениво синхронизирует статусы в БД.
 */
export async function enrichOrders(supabase, orders) {
  const list = Array.isArray(orders) ? orders : [];
  const ids = list.map((o) => o.id);
  const taskMap = {};
  for (let i = 0; i < ids.length; i += 80) {
    const { data } = await supabase
      .from('game_tasks')
      .select('id, ad_order_id, completed_count, status')
      .in('ad_order_id', ids.slice(i, i + 80));
    for (const r of data || []) taskMap[String(r.ad_order_id)] = r;
  }
  const showcase = await fetchShowcase(supabase);

  const now = Date.now();
  const toComplete = [];
  const statusChanges = { active: [], queued: [] };

  const out = list.map((o) => {
    const t = taskMap[String(o.id)];
    const completed = Math.max(Number(o.completed_count || 0), Number(t?.completed_count || 0));
    let status = o.status;
    const isTask = o.campaign_type === 'tg_channel_sub' || o.campaign_type === 'link_visit';
    const { end } = orderWindow(o);
    const startMs = Date.parse(o.scheduled_at || '') || 0;

    if (LIVE_STATUSES.includes(status) && status !== 'paused') {
      if (isTask && Number(o.target_count) > 0 && completed >= Number(o.target_count)) {
        status = 'completed';
        toComplete.push(o.id);
      } else if (o.campaign_type === 'vip_banner' && end && now >= end) {
        status = 'completed';
        toComplete.push(o.id);
      } else if (isTask && t) {
        status = startMs > now + 30000 ? 'scheduled' : showcase.activeIds.has(String(t.id)) ? 'active' : 'queued';
      } else if (status === 'scheduled' && startMs <= now) {
        status = 'active';
      }
      if (status !== o.status && (status === 'active' || status === 'queued')) statusChanges[status].push(o.id);
    }

    return {
      ...o,
      status,
      completed_count: completed,
      refundable_ac: LIVE_STATUSES.includes(status) ? computeRefundAc(o, completed, now) : 0,
    };
  });

  try {
    const nowIso = new Date().toISOString();
    if (toComplete.length) {
      await supabase.from('ad_orders').update({ status: 'completed', updated_at: nowIso }).in('id', toComplete).in('status', LIVE_STATUSES);
    }
    for (const next of ['active', 'queued']) {
      const chunk = statusChanges[next];
      if (!chunk.length) continue;
      await supabase.from('ad_orders').update({ status: next, updated_at: nowIso }).in('id', chunk).in('status', ['scheduled', 'queued', 'active']);
      await supabase.from('game_tasks').update({ status: next, updated_at: nowIso }).in('ad_order_id', chunk);
    }
  } catch (_) {}

  return out;
}
