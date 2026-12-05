'use strict';

// Taux indicatifs vers l'EUR (un vrai service les lirait depuis un fournisseur de change)
const RATES_TO_EUR = Object.freeze({ EUR: 1, USD: 0.92, GBP: 1.17, TND: 0.3 });
const SUPPORTED_CURRENCIES = Object.freeze(Object.keys(RATES_TO_EUR));

const FEE_RATE = 0.014; // 1,4 % de commission
const MIN_FEE_CENTS = 30; // 0,30 minimum
const FX_FEE_RATE = 0.01; // +1 % si conversion de devise

/** Tous les montants sont manipules en centimes (entiers) pour eviter les erreurs d'arrondi. */
function toCents(amount) {
  return Math.round(Number(amount) * 100);
}

function fromCents(cents) {
  return cents / 100;
}

function isSupportedCurrency(code) {
  return SUPPORTED_CURRENCIES.includes(code);
}

function convert(amountCents, from, to) {
  if (!isSupportedCurrency(from) || !isSupportedCurrency(to)) {
    throw new Error(`Unsupported currency pair ${from}/${to}`);
  }
  if (from === to) return amountCents;
  return Math.round((amountCents * RATES_TO_EUR[from]) / RATES_TO_EUR[to]);
}

function computeFee(amountCents, { crossCurrency = false } = {}) {
  const base = Math.max(MIN_FEE_CENTS, Math.round(amountCents * FEE_RATE));
  const fx = crossCurrency ? Math.round(amountCents * FX_FEE_RATE) : 0;
  return base + fx;
}

module.exports = { SUPPORTED_CURRENCIES, toCents, fromCents, isSupportedCurrency, convert, computeFee };
