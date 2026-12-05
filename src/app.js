'use strict';

const express = require('express');
const { ApiError } = require('./errors');
const { logger } = require('./logger');
const accounts = require('./services/accountService');
const payments = require('./services/paymentService');
const statements = require('./services/statementService');
const { version } = require('../package.json');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  // Journal d'acces (les donnees sensibles sont masquees par le logger)
  app.use((req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      if (req.path === '/health') return;
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      logger.info('http.request', { method: req.method, path: req.path, status: res.statusCode, durationMs: Math.round(ms * 100) / 100 });
    });
    next();
  });

  app.get('/health', (req, res) => {
    res.json({ status: 'UP', service: 'payflex-api', version });
  });

  app.post('/api/accounts', (req, res) => {
    res.status(201).json(accounts.toPublic(accounts.createAccount(req.body)));
  });

  app.get('/api/accounts/:id', (req, res) => {
    res.json(accounts.toPublic(accounts.getAccountOrThrow(req.params.id)));
  });

  app.get('/api/accounts/:id/transactions', (req, res) => {
    const items = accounts.listTransactions(req.params.id);
    res.json({ accountId: req.params.id, count: items.length, items });
  });

  // Releve mensuel (JSON ou CSV) - v1.2
  app.get('/api/accounts/:id/statement', (req, res) => {
    const statement = statements.buildStatement(req.params.id, req.query.period);
    if (req.query.format === 'csv') return res.type('text/csv').send(statements.toCsv(statement));
    return res.json(statement);
  });

  app.post('/api/payments', async (req, res) => {
    const payment = await payments.createPayment(req.body);
    res.status(201).json(payments.toPublic(payment));
  });

  app.get('/api/payments/:id', (req, res) => {
    res.json(payments.toPublic(payments.getPaymentOrThrow(req.params.id)));
  });

  app.use((req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.path} not found` } });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ApiError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'MALFORMED_JSON', message: 'Request body is not valid JSON' } });
    }
    logger.error('unhandled.error', { message: err.message });
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } });
  });

  return app;
}

/** Comptes de demonstration utilises par les tests de charge. */
function seedDemoData() {
  const alice = accounts.createAccount({ owner: 'Alice Martin', currency: 'EUR', initialBalance: 10000000 });
  const bob = accounts.createAccount({ owner: 'Bob Durand', currency: 'EUR', initialBalance: 10000000 });
  return [alice.id, bob.id];
}

module.exports = { createApp, seedDemoData };
