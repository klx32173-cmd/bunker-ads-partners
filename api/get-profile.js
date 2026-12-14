import { ensureAdvertiserRow, getSupabaseAdmin, isAdmin, parseBody, verifyTelegramInitData } from '../lib/telegramAuth.js';
import { yookassaConfigured } from '../lib/payments.js';

// Быстрый профиль рекламодателя: проверяет подпись initData и АВТОМАТИЧЕСКИ создаёт запись в advertisers
// (upsert по Telegram ID, service_role), если её ещё нет. Фронтенд никогда не пишет в таблицы напрямую.
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }
  try {
    const body = parseBody(req);
    const auth = verifyTelegramInitData(body.initData);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });

    const supabase = getSupabaseAdmin();
    const advertiser = await ensureAdvertiserRow(supabase, auth.user);

    return res.status(200).json({
      ok: true,
      is_admin: isAdmin(auth.user),
      advertiser,
      gateways: { stars: true, ton: true, yookassa: false, robokassa: true },
    });
  } catch (err) {
    console.error('get-profile error:', err);
    return res.status(500).json({ ok: false, error: err?.message || 'PROFILE_ERROR' });
  }
}
