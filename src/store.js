'use strict';

/** Stockage en memoire (suffisant pour l'application support du TP). */
class Store {
  constructor() {
    this.reset();
  }

  reset() {
    this.accounts = new Map();
    this.payments = new Map();
    this.transactions = new Map(); // accountId -> [transaction]
    this.accountSeq = 1000;
    this.paymentSeq = 0;
  }

  nextAccountId() {
    this.accountSeq += 1;
    return `ACC-${this.accountSeq}`;
  }

  nextPaymentId() {
    this.paymentSeq += 1;
    return `PAY-${String(this.paymentSeq).padStart(6, '0')}`;
  }

  addTransaction(accountId, tx) {
    if (!this.transactions.has(accountId)) this.transactions.set(accountId, []);
    this.transactions.get(accountId).push(tx);
  }
}

const store = new Store();

module.exports = { Store, store };
