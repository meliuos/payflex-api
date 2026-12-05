'use strict';

const { ApiError } = require('../errors');
const { store } = require('../store');
const { logger } = require('../logger');
const { getAccountOrThrow } = require('./accountService');
const { validateCard, detectBrand, maskPan, normalize } = require('./cardService');
const { toCents, fromCents, convert, computeFee } = require('./feeService');
const { assessRisk } = require('./fraudService');

const MAX_AMOUNT_CENTS = 100000000; // 1 000 000

function validateInput(input) {
  const errors = [];
  const { fromAccountId, toAccountId, amount, currency, card } = input || {};
  if (typeof fromAccountId !== 'string' || !fromAccountId) errors.push('fromAccountId is required');
  if (typeof toAccountId !== 'string' || !toAccountId) errors.push('toAccountId is required');
  if (fromAccountId && fromAccountId === toAccountId) errors.push('fromAccountId and toAccountId must differ');
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    errors.push('amount must be a positive number');
  } else if (Math.abs(toCents(amount) - amount * 100) > 1e-6) {
    errors.push('amount must have at most 2 decimals');
  } else if (toCents(amount) > MAX_AMOUNT_CENTS) {
    errors.push('amount exceeds the maximum allowed (1000000)');
  }
  if (typeof currency !== 'string') errors.push('currency is required');
  if (card !== undefined) errors.push(...validateCard(card).errors);
  if (errors.length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid payment payload', errors);
}

function toPublic(payment) {
  return {
    id: payment.id,
    status: payment.status,
    fromAccountId: payment.fromAccountId,
    toAccountId: payment.toAccountId,
    amount: fromCents(payment.amountCents),
    currency: payment.currency,
    fee: fromCents(payment.feeCents),
    creditedAmount: fromCents(payment.creditedCents),
    creditedCurrency: payment.creditedCurrency,
    risk: payment.risk,
    card: payment.card,
    createdAt: payment.createdAt,
  };
}

async function createPayment(input) {
  validateInput(input);
  const from = getAccountOrThrow(input.fromAccountId);
  const to = getAccountOrThrow(input.toAccountId);

  if (input.currency !== from.currency) {
    throw new ApiError(400, 'CURRENCY_MISMATCH', `Payment currency must match source account currency (${from.currency})`);
  }

  const amountCents = toCents(input.amount);
  const crossCurrency = from.currency !== to.currency;
  const feeCents = computeFee(amountCents, { crossCurrency });
  const creditedCents = convert(amountCents, from.currency, to.currency);
  // Seule la version masquee de la carte est conservee, jamais le PAN ni le CVV
  const card = input.card
    ? { brand: detectBrand(input.card.number), last4: normalize(input.card.number).slice(-4), masked: maskPan(input.card.number) }
    : null;

  const risk = await assessRisk({ amountCents, crossCurrency, cardBrand: card ? card.brand : null });

  const payment = {
    id: store.nextPaymentId(),
    status: 'PENDING',
    fromAccountId: from.id,
    toAccountId: to.id,
    amountCents,
    currency: from.currency,
    feeCents,
    creditedCents,
    creditedCurrency: to.currency,
    risk,
    card,
    createdAt: new Date().toISOString(),
  };

  if (risk.decision === 'REJECT') {
    payment.status = 'REJECTED';
    store.payments.set(payment.id, payment);
    logger.warn('payment.rejected', { paymentId: payment.id, riskScore: risk.score, reasons: risk.reasons });
    throw new ApiError(403, 'PAYMENT_REJECTED', 'Payment rejected by fraud screening', toPublic(payment));
  }

  if (from.balanceCents < amountCents + feeCents) {
    throw new ApiError(422, 'INSUFFICIENT_FUNDS', `Insufficient funds on ${from.id}`);
  }

  from.balanceCents -= amountCents + feeCents;
  to.balanceCents += creditedCents;
  payment.status = 'COMPLETED';
  store.payments.set(payment.id, payment);
  store.addTransaction(from.id, { paymentId: payment.id, type: 'DEBIT', amount: -fromCents(amountCents + feeCents), currency: from.currency, at: payment.createdAt });
  store.addTransaction(to.id, { paymentId: payment.id, type: 'CREDIT', amount: fromCents(creditedCents), currency: to.currency, at: payment.createdAt });

  logger.info('payment.completed', { paymentId: payment.id, amount: fromCents(amountCents), currency: from.currency, card: card && card.masked });
  return payment;
}

function getPaymentOrThrow(id) {
  const payment = store.payments.get(id);
  if (!payment) throw new ApiError(404, 'PAYMENT_NOT_FOUND', `Payment ${id} not found`);
  return payment;
}

module.exports = { createPayment, getPaymentOrThrow, toPublic };
