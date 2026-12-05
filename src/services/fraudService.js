'use strict';

const HIGH_AMOUNT_CENTS = 500000; // 5 000
const VERY_HIGH_AMOUNT_CENTS = 900000; // 9 000
const REJECT_THRESHOLD = 70;

/**
 * Score de risque anti-fraude (0-100) calcule localement par regles.
 * >= 70 : paiement rejete.
 */
async function assessRisk({ amountCents, crossCurrency = false, cardBrand = null }) {
  let score = 0;
  const reasons = [];

  if (amountCents >= HIGH_AMOUNT_CENTS) {
    score += 40;
    reasons.push('HIGH_AMOUNT');
  }
  if (amountCents >= VERY_HIGH_AMOUNT_CENTS) {
    score += 30;
    reasons.push('VERY_HIGH_AMOUNT');
  }
  if (crossCurrency) {
    score += 15;
    reasons.push('CROSS_CURRENCY');
  }
  if (cardBrand === 'UNKNOWN') {
    score += 25;
    reasons.push('UNKNOWN_CARD_BRAND');
  }

  score = Math.min(score, 100);
  return { score, reasons, decision: score >= REJECT_THRESHOLD ? 'REJECT' : 'APPROVE' };
}

module.exports = { assessRisk, REJECT_THRESHOLD };
