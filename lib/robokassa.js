// lib/robokassa.js — общая логика Robokassa (СБП и карты РФ). Файл с «_» не считается serverless-функцией.
import crypto from 'node:crypto';

// Значения по умолчанию прописаны по запросу владельца; переменные окружения Vercel имеют приоритет.
export const ROBOKASSA_LOGIN = (process.env.ROBOKASSA_LOGIN || 'bunker_ads').trim();
export const ROBOKASSA_PASS1 = (process.env.ROBOKASSA_PASS1 || 'aJuN4EO4e6cQ3HmecRw0').trim();
export const ROBOKASSA_PASS2 = (process.env.ROBOKASSA_PASS2 || 'hil3wKfUJ3hp59XMD4ww').trim();
export const ROBOKASSA_PAY_URL = 'https://auth.robokassa.ru/Merchant/Index.aspx';

export function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex');
}

// Подпись ссылки оплаты: Login:OutSum:InvId:Pass1:Shp_acAmount=..:Shp_userId=..
export function signPayment({ outSum, invId, acAmount, userId }) {
  return sha256Hex(
    `${ROBOKASSA_LOGIN}:${outSum}:${invId}:${ROBOKASSA_PASS1}:Shp_acAmount=${acAmount}:Shp_userId=${userId}`
  );
}

// Подпись Result URL: OutSum:InvId:Pass2 + все Shp_* параметры по алфавиту
export function expectedResultSignature(params) {
  const shp = Object.keys(params)
    .filter((k) => /^shp_/i.test(k))
    .sort((a, b) => a.localeCompare(b))
    .map((k) => `${k}=${params[k]}`);
  return sha256Hex([params.OutSum, params.InvId, ROBOKASSA_PASS2, ...shp].join(':'));
}

export function safeEqualHex(a, b) {
  const x = Buffer.from(String(a || '').toLowerCase());
  const y = Buffer.from(String(b || '').toLowerCase());
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Числовой InvId (до 2 147 483 647): секунды × 10 + случайная цифра; при коллизии заявка пересоздаётся
export function makeInvId() {
  return (Math.floor(Date.now() / 1000) - 1790000000) * 10 + Math.floor(Math.random() * 10);
}
