import {
  ADMIN_ID,
  addPartnerTurnover,
  bumpAdvertiserNumber,
  changeAdsBalance,
  ensureAdvertiserRow,
  getSupabaseAdmin,
  isAdmin,
  logAcTx,
  parseBody,
  resolveUserId,
  round2,
  verifyTelegramInitData,
} from '../lib/telegramAuth.js';
import {
  DAY_MS,
  LIVE_STATUSES,
  assertBotAdminInChannel,
  cleanChannelUsername,
  enrichOrders,
  fetchShowcase,
  findVipConflicts,
  setOrderPaused,
  stopOrder,
  upsertGameRows,
  wouldEnterShowcase,
} from '../lib/orders.js';

const MAX_ADJUST_AC = 10000000;

async function loadOrder(supabase, orderId) {
  const { data, error } = await supabase.from('ad_orders').select('*').eq('id', orderId).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('ORDER_NOT_FOUND');
  return data;
}

async function safeCount(builder) {
  try {
    const r = await builder;
    return Number(r?.count || 0);
  } catch (_) {
    return 0;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  try {
    const body = parseBody(req);
    const auth = verifyTelegramInitData(body.initData);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });

    // Жёсткая серверная проверка владельца по подписанному initData (ADMIN_ID)
    if (!isAdmin(auth.user)) {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN_ADMIN_ONLY' });
    }

    const action = String(body.action || '').trim();
    const supabase = getSupabaseAdmin();
    const adminId = ADMIN_ID;

    // ───────── 1. Сводка: касса и статистика обеих игр ─────────
    if (action === 'dashboard') {
      const since24h = new Date(Date.now() - DAY_MS).toISOString();

      const [
        { data: deposits },
        { data: ordersRaw },
        { data: vipBanners },
        { data: channels },
        { data: advertisers },
        { data: paidDeps },
        { data: gameTasks },
      ] = await Promise.all([
        supabase.from('ad_deposits').select('*').order('created_at', { ascending: false }).limit(100),
        supabase.from('ad_orders').select('*').order('created_at', { ascending: false }).limit(200),
        supabase.from('game_vip_banner').select('*').order('created_at', { ascending: false }).limit(30),
        supabase.from('channels').select('*').order('members_count', { ascending: false }),
        supabase.from('advertisers').select('user_id, username, ads_balance, total_spent_ac, total_topped_up_ac, partner_turnover_ac'),
        supabase.from('ad_deposits').select('method, total_ac').eq('status', 'paid').limit(20000),
        supabase.from('game_tasks').select('is_active, completed_count').limit(5000),
      ]);

      const stats = { stars: 0, sbp: 0, crypto: 0, total_ac: 0 };
      for (const d of paidDeps || []) {
        const amt = Number(d.total_ac || 0);
        stats.total_ac += amt;
        if (d.method === 'stars') stats.stars += amt;
        else if (d.method === 'sbp') stats.sbp += amt;
        else if (d.method === 'crypto') stats.crypto += amt;
      }

      const gamePlayers = await safeCount(supabase.from('users').select('id', { count: 'exact', head: true }));
      const gameActive24h = await safeCount(
        supabase.from('users').select('id', { count: 'exact', head: true }).gte('updated_at', since24h)
      );

      const orders = await enrichOrders(supabase, ordersRaw || []);
      const showcase = await fetchShowcase(supabase);
      const spentAc = (advertisers || []).reduce((s, a) => s + Number(a.total_spent_ac || 0), 0);
      const adBalancesAc = (advertisers || []).reduce((s, a) => s + Number(a.ads_balance || 0), 0);
      const nowMs = Date.now();

      return res.status(200).json({
        ok: true,
        analytics: {
          ...stats,
          total_ac: round2(stats.total_ac),
          active_tasks_count: (gameTasks || []).filter((t) => t.is_active).length,
          game_tasks_completed: (gameTasks || []).reduce((s, t) => s + Number(t.completed_count || 0), 0),
          connected_channels_count: (channels || []).length,
          advertisers_count: (advertisers || []).length,
          ads_balances_ac: round2(adBalancesAc),
          ads_spent_ac: round2(spentAc),
          orders_live_count: orders.filter((o) => LIVE_STATUSES.includes(o.status)).length,
          vip_live_now: (vipBanners || []).filter(
            (b) => b.is_active !== false && Date.parse(b.starts_at || 0) <= nowMs && Date.parse(b.expires_at || b.ends_at || 0) > nowMs
          ).length,
          showcase_active: showcase.activeCount,
          showcase_queued: showcase.queuedCount,
          game_players: gamePlayers,
          game_players_24h: gameActive24h,
        },
        deposits: deposits || [],
        orders,
        vip_banners: vipBanners || [],
        channels: channels || [],
        advertisers: (advertisers || [])
          .sort((a, b) => Number(b.total_spent_ac || 0) - Number(a.total_spent_ac || 0))
          .slice(0, 30),
      });
    }

    // ───────── 2. Поиск пользователя для ручной корректировки AC ─────────
    if (action === 'lookup_user') {
      const uid = await resolveUserId(supabase, body.user ?? body.user_id); // Telegram ID или @username
      const { data: adv } = await supabase.from('advertisers').select('*').eq('user_id', uid).maybeSingle();
      const { data: txs } = await supabase
        .from('ac_transactions')
        .select('*')
        .eq('user_id', uid)
        .order('created_at', { ascending: false })
        .limit(8);
      return res.status(200).json({ ok: true, user_id: uid, advertiser: adv || null, transactions: txs || [] });
    }

    // ───────── 3. Ручное начисление / списание AC по Telegram ID ─────────
    if (action === 'adjust_balance') {
      const rawUser = String(body.user ?? body.user_id ?? '').trim();
      const uid = await resolveUserId(supabase, rawUser); // Telegram ID или @username
      const typedUsername = /^\d+$/.test(rawUser) ? '' : rawUser.replace(/^@+/, '');
      let amount = round2(Number(body.amount_ac)); // + начислить / − списать
      const note = String(body.note || '').trim().slice(0, 200);
      if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > MAX_ADJUST_AC) {
        return res.status(400).json({ ok: false, error: 'INVALID_AMOUNT' });
      }

      // Начисляем только существующему пользователю (опечатка в ID не должна создавать «пустой» кошелёк)
      const [advFound, userFound] = await Promise.all([
        supabase.from('advertisers').select('user_id').eq('user_id', uid).maybeSingle(),
        supabase.from('users').select('id').eq('id', uid).maybeSingle(),
      ]);
      if (advFound.error) throw advFound.error;
      // username, найденный только через Telegram getChat, тоже считается подтверждённым
      if (/^\d+$/.test(rawUser) && !advFound.data && !userFound.data) {
        return res.status(404).json({ ok: false, error: 'USER_NOT_FOUND' });
      }

      // запись в advertisers создаётся автоматически (если пользователя ещё нет — баланс стартует с 0)
      const advRow = await ensureAdvertiserRow(supabase, { id: uid, username: typedUsername });

      // Списание больше остатка не падает с ошибкой: снимаем всё, что есть (баланс не уходит в минус)
      let clamped = false;
      if (amount < 0) {
        const available = round2(Number(advRow?.ads_balance || 0));
        if (available <= 0) return res.status(400).json({ ok: false, error: 'INSUFFICIENT_ADS_BALANCE' });
        if (Math.abs(amount) > available) {
          amount = -available;
          clamped = true;
        }
      }
      let result;
      try {
        result = await changeAdsBalance(supabase, uid, amount);
      } catch (e) {
        if (String(e.message) === 'INSUFFICIENT_ADS_BALANCE') {
          // баланс изменился между чтением и записью — повторяем с актуальным остатком
          const { data: fresh } = await supabase.from('advertisers').select('ads_balance').eq('user_id', uid).maybeSingle();
          const left = round2(Number(fresh?.ads_balance || 0));
          if (left <= 0) return res.status(400).json({ ok: false, error: 'INSUFFICIENT_ADS_BALANCE' });
          amount = -left;
          clamped = true;
          result = await changeAdsBalance(supabase, uid, amount);
        } else {
          throw e;
        }
      }
      await logAcTx(supabase, {
        user_id: uid,
        tx_type: 'admin_adjust',
        amount_ac: amount,
        balance_after: result.after,
        reference_id: `admin_${adminId}_${Date.now()}`,
        note: `Ручная корректировка админом ${adminId}${note ? `: ${note}` : ''}`,
      });
      return res.status(200).json({
        ok: true,
        user_id: uid,
        applied_ac: amount,
        clamped,
        balance_before: result.before,
        balance_after: result.after,
      });
    }

    // ───────── 4. Заявки на пополнение (СБП / Crypto — ручной режим) ─────────
    if (action === 'approve_deposit' || action === 'reject_deposit') {
      const depositId = String(body.deposit_id || '').trim();
      if (!depositId) return res.status(400).json({ ok: false, error: 'DEPOSIT_ID_REQUIRED' });

      const { data: dep } = await supabase.from('ad_deposits').select('*').eq('id', depositId).maybeSingle();
      if (!dep) return res.status(404).json({ ok: false, error: 'DEPOSIT_NOT_FOUND' });
      if (dep.status !== 'pending') return res.status(400).json({ ok: false, error: 'DEPOSIT_ALREADY_PROCESSED' });

      const nextStatus = action === 'approve_deposit' ? 'paid' : 'rejected';
      const { data: claimed, error: claimErr } = await supabase
        .from('ad_deposits')
        .update({ status: nextStatus, reviewed_by: adminId, reviewed_at: new Date().toISOString() })
        .eq('id', depositId)
        .eq('status', 'pending')
        .select('id');
      if (claimErr) throw claimErr;
      if (!claimed?.length) return res.status(400).json({ ok: false, error: 'DEPOSIT_ALREADY_PROCESSED' });

      if (action === 'reject_deposit') return res.status(200).json({ ok: true, deposit_id: depositId });

      const addAc = Number(dep.total_ac || 0);
      let balanceAfter;
      try {
        await ensureAdvertiserRow(supabase, { id: dep.user_id });
        balanceAfter = (await changeAdsBalance(supabase, dep.user_id, addAc)).after;
      } catch (e) {
        await supabase.from('ad_deposits').update({ status: 'pending', reviewed_by: null, reviewed_at: null }).eq('id', depositId);
        throw e;
      }
      await bumpAdvertiserNumber(supabase, dep.user_id, 'total_topped_up_ac', addAc).catch(() => {});
      await logAcTx(supabase, {
        user_id: dep.user_id,
        tx_type: dep.method === 'crypto' ? 'deposit_crypto' : 'deposit_sbp',
        amount_ac: addAc,
        balance_after: balanceAfter,
        reference_id: depositId,
        note: `Подтверждение пополнения (${dep.method}) админом ${adminId}`,
      });
      const { data: chRow } = await supabase.from('channels').select('id').eq('owner_id', dep.user_id).limit(1).maybeSingle();
      if (chRow?.id) await addPartnerTurnover(supabase, dep.user_id, chRow.id, addAc).catch(() => {});
      return res.status(200).json({ ok: true, deposit_id: depositId, balance_after: balanceAfter });
    }

    // ───────── 5. Модерация и управление кампаниями ─────────
    // Одобрение старых заказов из статуса pending_moderation (новые запускаются мгновенно)
    if (action === 'approve_order') {
      const order = await loadOrder(supabase, String(body.order_id || '').trim());
      if (order.status !== 'pending_moderation') return res.status(400).json({ ok: false, error: 'ORDER_NOT_PENDING' });

      const startMs = Date.parse(order.scheduled_at || '') || 0;
      const nextStatus = startMs > Date.now() + 30000 ? 'scheduled' : 'active';
      const { data: ok } = await supabase
        .from('ad_orders')
        .update({ status: nextStatus, updated_at: new Date().toISOString() })
        .eq('id', order.id)
        .eq('status', 'pending_moderation')
        .select('*');
      if (!ok?.length) return res.status(400).json({ ok: false, error: 'ORDER_NOT_PENDING' });
      await upsertGameRows(supabase, ok[0]);
      return res.status(200).json({ ok: true, order_id: order.id, status: nextStatus });
    }

    if (action === 'reject_order') {
      const order = await loadOrder(supabase, String(body.order_id || '').trim());
      const reason = String(body.reject_reason || 'Отклонено модерацией').trim().slice(0, 200);
      const r = await stopOrder(supabase, order, { refundMode: 'full', newStatus: 'rejected', reason, actorId: adminId });
      return res.status(200).json({ ok: true, order_id: order.id, ...r });
    }

    // Остановка любой кампании: refund = 'auto' (за неиспользованное) | 'full' | 'none'
    if (action === 'stop_order') {
      const order = await loadOrder(supabase, String(body.order_id || '').trim());
      const refund = ['auto', 'full', 'none'].includes(body.refund) ? body.refund : 'auto';
      const reason = String(body.reason || '').trim().slice(0, 200);
      const r = await stopOrder(supabase, order, { refundMode: refund, reason, actorId: adminId });
      return res.status(200).json({ ok: true, order_id: order.id, ...r });
    }

    if (action === 'pause_order' || action === 'resume_order') {
      const order = await loadOrder(supabase, String(body.order_id || '').trim());
      const status = await setOrderPaused(supabase, order, action === 'pause_order');
      return res.status(200).json({ ok: true, order_id: order.id, status });
    }

    // ───────── 6. Посты в канале Синдиката ─────────
    if (action === 'mark_post_published') {
      const order = await loadOrder(supabase, String(body.order_id || '').trim());
      if (order.campaign_type !== 'syndicate_post') return res.status(400).json({ ok: false, error: 'NOT_A_POST_ORDER' });
      const nowIso = new Date().toISOString();
      const { data: upd, error } = await supabase
        .from('ad_orders')
        .update({ status: 'completed', published_at: nowIso, updated_at: nowIso })
        .eq('id', order.id)
        .in('status', LIVE_STATUSES)
        .select('id');
      if (error) throw error;
      if (!upd?.length) return res.status(400).json({ ok: false, error: 'ORDER_ALREADY_FINISHED' });
      return res.status(200).json({ ok: true, order_id: order.id, published_at: nowIso });
    }

    // ───────── 6.1. Бесплатный запуск системных заданий и баннеров от имени админа (без списания AC) ─────────
    if (action === 'admin_publish') {
      const type = String(body.campaign_type || '').trim();
      if (!['tg_channel_sub', 'link_visit', 'vip_banner', 'syndicate_post'].includes(type)) {
        return res.status(400).json({ ok: false, error: 'INVALID_CAMPAIGN_TYPE' });
      }
      const title = String(body.title || '').trim().slice(0, 120);
      const description = String(body.description || '').trim().slice(0, 300);
      if (title.length < 2) return res.status(400).json({ ok: false, error: 'TITLE_REQUIRED' });

      let targetUrl = String(body.target_url || '').trim();
      if (/^(t\.me|telegram\.me)\//i.test(targetUrl)) targetUrl = `https://${targetUrl}`;
      if (targetUrl && !/^https?:\/\//i.test(targetUrl)) return res.status(400).json({ ok: false, error: 'INVALID_TARGET_URL' });
      targetUrl = targetUrl.slice(0, 500);

      let tgChannel = '';
      if (type === 'tg_channel_sub') {
        const username = cleanChannelUsername(body.tg_channel || targetUrl);
        if (!username) return res.status(400).json({ ok: false, error: 'INVALID_CHANNEL_USERNAME' });
        await assertBotAdminInChannel(username); // иначе игра не сможет проверить подписку
        tgChannel = `@${username}`;
        if (!targetUrl) targetUrl = `https://t.me/${username}`;
      } else if ((type === 'link_visit' || type === 'vip_banner') && !targetUrl) {
        return res.status(400).json({ ok: false, error: 'TARGET_URL_REQUIRED' });
      }

      const isTask = type === 'tg_channel_sub' || type === 'link_visit';
      const bid = round2(Math.min(10, Math.max(1, Number(body.bid_multiplier || 1))));
      const reward = isTask ? Math.floor(Number(body.reward_credits || 0)) : 0;
      if (isTask && (!Number.isFinite(reward) || reward <= 0 || reward > 10000000)) {
        return res.status(400).json({ ok: false, error: 'INVALID_REWARD' });
      }

      const nowMs = Date.now();
      let startMs = nowMs;
      if (body.scheduled_at) {
        startMs = Date.parse(String(body.scheduled_at));
        if (!Number.isFinite(startMs)) return res.status(400).json({ ok: false, error: 'INVALID_SCHEDULED_AT' });
        if (startMs > nowMs + 365 * DAY_MS) return res.status(400).json({ ok: false, error: 'SCHEDULED_TOO_FAR' });
        if (startMs < nowMs + 60 * 1000) startMs = nowMs;
      }

      const targetCount = isTask ? Math.min(10000000, Math.max(1, Math.floor(Number(body.target_count || 1)))) : 1;
      let vipDays = null;
      let vipStartAt = null;
      let vipEndAt = null;
      if (type === 'vip_banner') {
        vipDays = Math.floor(Number(body.vip_days || body.target_count || 1));
        if (!Number.isFinite(vipDays) || vipDays < 1 || vipDays > 30) {
          return res.status(400).json({ ok: false, error: 'INVALID_VIP_PACKAGE' });
        }
        const endMs = startMs + vipDays * DAY_MS;
        const conflicts = await findVipConflicts(supabase, startMs, endMs);
        if (conflicts.length) return res.status(409).json({ ok: false, error: 'VIP_DATES_ALREADY_BOOKED' });
        vipStartAt = new Date(startMs).toISOString();
        vipEndAt = new Date(endMs).toISOString();
      }

      let status = startMs > nowMs + 30 * 1000 ? 'scheduled' : 'active';
      if (isTask && status === 'active') {
        const sc = await fetchShowcase(supabase);
        if (!wouldEnterShowcase(sc.rows, bid, nowMs)) status = 'queued';
      }

      await ensureAdvertiserRow(supabase, { id: adminId });
      const { data: order, error: insErr } = await supabase
        .from('ad_orders')
        .insert({
          advertiser_id: adminId,
          campaign_type: type,
          title,
          description,
          target_url: targetUrl,
          tg_channel: tgChannel,
          erid: '',
          region: 'WORLD',
          audience: 'all',
          premium_only: false,
          bid_multiplier: bid,
          unit_price_ac: 0,
          target_count: targetCount,
          completed_count: 0,
          vip_days: vipDays,
          vip_start_at: vipStartAt,
          vip_end_at: vipEndAt,
          vip_start_date: vipStartAt ? vipStartAt.slice(0, 10) : null,
          vip_end_date: vipEndAt ? new Date(Date.parse(vipEndAt) - 1).toISOString().slice(0, 10) : null,
          scheduled_at: new Date(startMs).toISOString(),
          total_cost_ac: 0, // бесплатно: AC не списываются
          refunded_ac: 0,
          reward_credits: isTask ? reward : null,
          status,
        })
        .select('*')
        .single();
      if (insErr) throw insErr;

      try {
        await upsertGameRows(supabase, order);
      } catch (e) {
        await supabase.from('ad_orders').delete().eq('id', order.id);
        throw e;
      }
      return res.status(200).json({ ok: true, order_id: order.id, status, free: true });
    }

    // ───────── 7. VIP-слот «Генеральный Партнёр» (ручное управление) ─────────
    if (action === 'vip_set') {
      const title = String(body.title || '').trim().slice(0, 120);
      const description = String(body.description || '').trim().slice(0, 300);
      const rawUrl = String(body.target_url || '').trim();
      const days = Math.floor(Number(body.days));
      const startMs = Date.parse(String(body.starts_at || '')) || Date.now();
      if (title.length < 2) return res.status(400).json({ ok: false, error: 'TITLE_REQUIRED' });
      if (!/^(https?:\/\/|t\.me\/)/i.test(rawUrl)) return res.status(400).json({ ok: false, error: 'INVALID_TARGET_URL' });
      if (!Number.isFinite(days) || days < 1 || days > 30) return res.status(400).json({ ok: false, error: 'INVALID_VIP_PACKAGE' });
      const targetUrl = /^t\.me\//i.test(rawUrl) ? `https://${rawUrl}` : rawUrl;
      const endMs = startMs + days * DAY_MS;

      const { data: active } = await supabase.from('game_vip_banner').select('id, starts_at, expires_at').eq('is_active', true);
      const clash = (active || []).some(
        (b) => (Date.parse(b.starts_at || 0) || 0) < endMs && (Date.parse(b.expires_at || 0) || 0) > startMs
      );
      if (clash) return res.status(409).json({ ok: false, error: 'VIP_DATES_ALREADY_BOOKED' });

      const { data: row, error } = await supabase
        .from('game_vip_banner')
        .insert({
          advertiser_id: adminId,
          title,
          description,
          subtitle: description,
          target_url: targetUrl.slice(0, 500),
          region: 'WORLD',
          premium_only: false,
          only_premium: false,
          starts_at: new Date(startMs).toISOString(),
          ends_at: new Date(endMs).toISOString(),
          expires_at: new Date(endMs).toISOString(),
          is_active: true,
          status: 'active',
        })
        .select('*')
        .single();
      if (error) throw error;
      return res.status(200).json({ ok: true, banner: row });
    }

    if (action === 'vip_deactivate') {
      const bannerId = String(body.banner_id || '').trim();
      if (!bannerId) return res.status(400).json({ ok: false, error: 'BANNER_ID_REQUIRED' });
      const { data: banner } = await supabase.from('game_vip_banner').select('*').eq('id', bannerId).maybeSingle();
      if (!banner) return res.status(404).json({ ok: false, error: 'BANNER_NOT_FOUND' });

      if (banner.ad_order_id) {
        const order = await loadOrder(supabase, banner.ad_order_id);
        const refund = ['auto', 'full', 'none'].includes(body.refund) ? body.refund : 'auto';
        const r = await stopOrder(supabase, order, { refundMode: refund, actorId: adminId });
        return res.status(200).json({ ok: true, banner_id: bannerId, ...r });
      }
      await supabase.from('game_vip_banner').update({ is_active: false, status: 'stopped' }).eq('id', bannerId);
      return res.status(200).json({ ok: true, banner_id: bannerId });
    }

    return res.status(400).json({ ok: false, error: 'UNKNOWN_ADMIN_ACTION' });
  } catch (err) {
    const msg = err?.message || 'ADMIN_ACTION_ERROR';
    const known = /^[A-Z_]+$/.test(msg);
    if (!known) console.error('admin-action error:', err);
    return res.status(known ? 400 : 500).json({ ok: false, error: msg });
  }
}
