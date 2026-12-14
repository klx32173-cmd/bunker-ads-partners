import { parseBody } from '../lib/telegramAuth.js';
import createHandler from '../lib/tonCreate.js';
import verifyHandler from '../lib/tonVerify.js';

// Один serverless-эндпоинт вместо двух (лимит 12 функций на тарифе Hobby):
//   { action: 'create', base_ac }      — создать заявку на оплату в TON
//   { action: 'verify', deposit_id }   — проверить перевод и зачислить AC
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }
  let action = '';
  try {
    action = String(parseBody(req).action || '').toLowerCase();
  } catch (e) {
    return res.status(400).json({ ok: false, error: 'INVALID_BODY' });
  }
  if (action === 'verify') return verifyHandler(req, res);
  if (action === 'create') return createHandler(req, res);
  return res.status(400).json({ ok: false, error: 'UNKNOWN_ACTION' });
}
