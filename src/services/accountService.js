'use strict';

const { ApiError } = require('../errors');
const { store } = require('../store');
const { isSupportedCurrency, toCents, fromCents, SUPPORTED_CURRENCIES } = require('./feeService');

function toPublic(account) {
  return {
    id: account.id,
    owner: account.owner,
    currency: account.currency,
    balance: fromCents(account.balanceCents),
    createdAt: account.createdAt,
  };
}

function createAccount({ owner, currency, initialBalance = 0 } = {}) {
  const errors = [];
  if (typeof owner !== 'string' || owner.trim().length < 2) errors.push('owner must be a string of at least 2 characters');
  if (!isSupportedCurrency(currency)) errors.push(`currency must be one of ${SUPPORTED_CURRENCIES.join(', ')}`);
  if (typeof initialBalance !== 'number' || !Number.isFinite(initialBalance) || initialBalance < 0) {
    errors.push('initialBalance must be a positive number');
  }
  if (errors.length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid account payload', errors);

  const account = {
    id: store.nextAccountId(),
    owner: owner.trim(),
    currency,
    balanceCents: toCents(initialBalance),
    createdAt: new Date().toISOString(),
  };
  store.accounts.set(account.id, account);
  return account;
}

function getAccountOrThrow(id) {
  const account = store.accounts.get(id);
  if (!account) throw new ApiError(404, 'ACCOUNT_NOT_FOUND', `Account ${id} not found`);
  return account;
}

function listTransactions(id) {
  getAccountOrThrow(id);
  return store.transactions.get(id) || [];
}

module.exports = { createAccount, getAccountOrThrow, listTransactions, toPublic };
