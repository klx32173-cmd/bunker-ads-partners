import { getSupabaseAdmin } from '../lib/telegramAuth.js';
import { finalizeDeposit } from '../lib/payments.js';
import { expectedResultSignature, safeEqualHex } from '../lib/robokassa.js';

function readParams(req) {
  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = Object.fromEntries(new URLSearchParams(body));
    } catch (_) {
      body = {};
    }
  }
  const out = {};
  for (const [k, v] of Object.entries({ ...(req.query || {}), ...(body || {}) })) {
    out[k] = Array.isArray(v) ? String(v[0]) : String(v ?? '');
  }
  return out;
}

const text = (res, code, msg) => res.status(code).setHeader('Content-Type', 'text/plain; charset=utf-8').send(msg);

// Result URL Robokassa: проверяет подпись (Pass2), идемпотентно начисляет AC, отвечает OK{InvId}
export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') return text(res, 405, 'method not allowed');

  try {
    const p = readParams(req);
    const invId = String(p.InvId || '');
    if (!p.OutSum || !invId || !p.SignatureValue) return text(res, 400, 'bad request');

    if (!safeEqualHex(p.SignatureValue, expectedResultSignature(p))) return text(res, 400, 'bad sign');

    const supabase = getSupabaseAdmin();
    const { data: dep } = await supabase
      .from('ad_deposits')
      .select('*')
      .eq('provider_payment_id', invId)
      .maybeSingle();
    if (!dep) return text(res, 404, 'deposit not found');

    if (dep.status === 'paid') return text(res, 200, `OK${invId}`); // повторное уведомление — не начисляем второй раз

    const sumOk = Math.abs(Number(p.OutSum) - Number(dep.base_ac)) < 0.005;
    const userOk = String(p.Shp_userId || '') === String(dep.user_id);
    const acOk = Math.abs(Number(p.Shp_acAmount) - Number(dep.total_ac)) < 0.005;
    if (!sumOk || !userOk || !acOk) {
      console.error('robokassa-result: mismatch', invId, p.OutSum, p.Shp_userId, p.Shp_acAmount);
      return text(res, 400, 'mismatch');
    }

    await finalizeDeposit(supabase, dep, {
      claimPatch: {},
      txType: 'deposit_sbp',
      note: `Robokassa InvId ${invId}: +${dep.total_ac} AC (бонус ${dep.bonus_percent || 0}%)`,
    });
    return text(res, 200, `OK${invId}`);
  } catch (err) {
    console.error('robokassa-result error:', err);
    return text(res, 500, 'error'); // Robokassa повторит уведомление
  }
}
