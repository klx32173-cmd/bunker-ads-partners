import {
  BOT_USERNAME,
  calcPartnerPercent,
  ensureAdvertiserRow,
  getBotId,
  getSupabaseAdmin,
  parseBody,
  round2,
  tgApi,
  verifyTelegramInitData,
} from '../lib/telegramAuth.js';
import { cleanChannelUsername } from '../lib/orders.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  try {
    const body = parseBody(req);
    const auth = verifyTelegramInitData(body.initData);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });

    const username = cleanChannelUsername(body.channel_username || body.channelUsername);
    if (!username) return res.status(400).json({ ok: false, error: 'INVALID_CHANNEL_USERNAME' });

    // 1. getChat — канал существует и публичный
    const chatRes = await tgApi('getChat', { chat_id: `@${username}` });
    if (!chatRes?.ok || !chatRes?.result) {
      return res.status(400).json({
        ok: false,
        error: 'CHANNEL_NOT_FOUND_OR_INACCESSIBLE',
        details: chatRes?.description || 'getChat failed',
      });
    }
    const chat = chatRes.result;
    if (chat.type !== 'channel' && chat.type !== 'supergroup') {
      return res.status(400).json({ ok: false, error: 'TARGET_IS_NOT_A_CHANNEL' });
    }

    // 2. Бот должен быть администратором канала.
    // Примечание: getChatAdministrators НЕ возвращает ботов, поэтому статус бота берём через getChatMember.
    const botId = await getBotId();
    const botMember = await tgApi('getChatMember', { chat_id: chat.id, user_id: botId });
    const botStatus = botMember?.result?.status || '';
    if (botStatus !== 'administrator' && botStatus !== 'creator') {
      return res.status(403).json({
        ok: false,
        error: 'BOT_NOT_CHANNEL_ADMIN',
        message: `Добавьте @${BOT_USERNAME} в администраторы канала с правом просмотра участников`,
      });
    }

    // 3. Пользователь (по проверенному initData) — creator или administrator канала
    let userIsOwnerOrAdmin = false;
    const adminsRes = await tgApi('getChatAdministrators', { chat_id: chat.id });
    if (adminsRes?.ok && Array.isArray(adminsRes.result)) {
      userIsOwnerOrAdmin = adminsRes.result.some(
        (a) => Number(a?.user?.id) === Number(auth.user.id) && (a.status === 'creator' || a.status === 'administrator')
      );
    }
    if (!userIsOwnerOrAdmin) {
      const um = await tgApi('getChatMember', { chat_id: chat.id, user_id: auth.user.id });
      const st = um?.result?.status || '';
      userIsOwnerOrAdmin = st === 'creator' || st === 'administrator';
    }
    if (!userIsOwnerOrAdmin) {
      return res.status(403).json({
        ok: false,
        error: 'USER_NOT_CHANNEL_OWNER_OR_ADMIN',
        message: 'Подключить можно только канал, где вы являетесь создателем или администратором',
      });
    }

    let membersCount = 0;
    const countRes = await tgApi('getChatMemberCount', { chat_id: chat.id });
    if (countRes?.ok && typeof countRes.result === 'number') membersCount = countRes.result;

    const supabase = getSupabaseAdmin();
    const adv = await ensureAdvertiserRow(supabase, auth.user);
    const pct = calcPartnerPercent(adv.partner_turnover_ac);
    const earnedAc = round2(Number(adv.partner_turnover_ac || 0) * (pct / 100));

    const { data: existing } = await supabase
      .from('channels')
      .select('*')
      .eq('channel_username', username)
      .maybeSingle();

    if (existing?.owner_id && Number(existing.owner_id) !== Number(auth.user.id)) {
      return res.status(409).json({ ok: false, error: 'CHANNEL_OWNED_BY_ANOTHER_USER' });
    }

    const payload = {
      channel_username: username,
      channel_title: chat.title || username,
      tg_chat_id: String(chat.id),
      owner_id: auth.user.id,
      members_count: membersCount,
      partner_percent: pct,
      partner_ac_earned: earnedAc,
      updated_at: new Date().toISOString(),
    };

    let saved;
    if (existing?.id) {
      const { data, error } = await supabase.from('channels').update(payload).eq('id', existing.id).select('*').single();
      if (error) throw error;
      saved = data;
    } else {
      const { data, error } = await supabase.from('channels').insert(payload).select('*').single();
      if (error) throw error;
      saved = data;
    }

    // Рейтинг Лиги — как в игре: по числу участников, затем по дате подключения
    const { data: all } = await supabase
      .from('channels')
      .select('id')
      .order('members_count', { ascending: false })
      .order('created_at', { ascending: true })
      .limit(500);
    const rankIdx = (all || []).findIndex((c) => Number(c.id) === Number(saved.id));

    return res.status(200).json({
      ok: true,
      channel: saved,
      channel_rank: rankIdx >= 0 ? rankIdx + 1 : null,
      invite_link: `https://t.me/${BOT_USERNAME}/bunker?startapp=league_${saved.id}`,
      partner: {
        turnover_ac: Number(adv.partner_turnover_ac || 0),
        partner_percent: pct,
        partner_ac_earned: earnedAc,
        claimed_ac: Number(adv.partner_claimed_ac || 0),
      },
    });
  } catch (err) {
    console.error('verify-league-channel error:', err);
    return res.status(500).json({ ok: false, error: err?.message || 'SERVER_ERROR' });
  }
}
