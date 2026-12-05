'use strict';

const BRANDS = [
  { name: 'VISA', pattern: /^4\d{12}(\d{3})?$/ },
  { name: 'MASTERCARD', pattern: /^(5[1-5]\d{14}|2(2[2-9]\d|[3-6]\d{2}|7[01]\d|720)\d{12})$/ },
  { name: 'AMEX', pattern: /^3[47]\d{13}$/ },
];

function normalize(number) {
  return String(number ?? '').replace(/[\s-]/g, '');
}

/** Algorithme de Luhn (controle de cle des numeros de carte). */
function isLuhnValid(number) {
  const digits = normalize(number);
  if (!/^\d{12,19}$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

function detectBrand(number) {
  const digits = normalize(number);
  const brand = BRANDS.find((b) => b.pattern.test(digits));
  return brand ? brand.name : 'UNKNOWN';
}

/** Seuls les 4 derniers chiffres sont conserves (exigence PCI-DSS). */
function maskPan(number) {
  const digits = normalize(number);
  if (digits.length < 4) return '****';
  return `**** **** **** ${digits.slice(-4)}`;
}

/** Une carte "MM/YY" est valable jusqu'au dernier jour du mois indique. */
function isExpired(expiry, now = new Date()) {
  const m = /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(String(expiry ?? ''));
  if (!m) return true;
  const firstDayAfterExpiry = new Date(Date.UTC(2000 + Number(m[2]), Number(m[1]), 1));
  return now >= firstDayAfterExpiry;
}

function validateCard(card, now) {
  if (!card || typeof card !== 'object') return { valid: false, errors: ['card must be an object'] };
  const errors = [];
  if (!isLuhnValid(card.number)) errors.push('card number is invalid');
  if (isExpired(card.expiry, now)) errors.push('card is expired or expiry is not MM/YY');
  if (!/^\d{3,4}$/.test(String(card.cvv ?? ''))) errors.push('cvv is invalid');
  return { valid: errors.length === 0, errors };
}

module.exports = { normalize, isLuhnValid, detectBrand, maskPan, isExpired, validateCard };
