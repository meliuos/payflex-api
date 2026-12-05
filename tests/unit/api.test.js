'use strict';

const request = require('supertest');
const { createApp, seedDemoData } = require('../../src/app');
const { store } = require('../../src/store');
const { logger } = require('../../src/logger');

const app = createApp();
const VISA_TEST = { number: '4111111111111111', expiry: '12/30', cvv: '123' };

async function createAccount(body) {
  const res = await request(app).post('/api/accounts').send(body).expect(201);
  return res.body;
}

beforeAll(() => {
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'error').mockImplementation(() => {});
});

beforeEach(() => store.reset());

describe('GET /health', () => {
  it('renvoie UP', async () => {
    const res = await request(app).get('/health').expect(200);
    expect(res.body).toMatchObject({ status: 'UP', service: 'payflex-api' });
  });
});

describe('Comptes', () => {
  it('cree puis lit un compte', async () => {
    const acc = await createAccount({ owner: 'Alice', currency: 'EUR', initialBalance: 1000 });
    expect(acc).toMatchObject({ id: 'ACC-1001', owner: 'Alice', currency: 'EUR', balance: 1000 });
    const res = await request(app).get(`/api/accounts/${acc.id}`).expect(200);
    expect(res.body.balance).toBe(1000);
  });

  it('applique un solde initial nul par defaut', async () => {
    const acc = await createAccount({ owner: 'Zoe', currency: 'GBP' });
    expect(acc.balance).toBe(0);
  });

  it('valide le payload', async () => {
    const res = await request(app).post('/api/accounts').send({ owner: 'A', currency: 'JPY', initialBalance: -5 }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toHaveLength(3);
  });

  it('renvoie 404 pour un compte inconnu', async () => {
    const res = await request(app).get('/api/accounts/ACC-9999').expect(404);
    expect(res.body.error.code).toBe('ACCOUNT_NOT_FOUND');
    await request(app).get('/api/accounts/ACC-9999/transactions').expect(404);
  });

  it('cree les comptes de demonstration', () => {
    expect(seedDemoData()).toEqual(['ACC-1001', 'ACC-1002']);
  });
});

describe('Paiements', () => {
  let alice;
  let bob;

  beforeEach(async () => {
    alice = await createAccount({ owner: 'Alice', currency: 'EUR', initialBalance: 1000 });
    bob = await createAccount({ owner: 'Bob', currency: 'EUR', initialBalance: 0 });
  });

  it('execute un paiement par carte et masque le PAN', async () => {
    const res = await request(app)
      .post('/api/payments')
      .send({ fromAccountId: alice.id, toAccountId: bob.id, amount: 150, currency: 'EUR', card: VISA_TEST })
      .expect(201);

    expect(res.body).toMatchObject({ status: 'COMPLETED', amount: 150, fee: 2.1, creditedAmount: 150 });
    expect(res.body.card).toEqual({ brand: 'VISA', last4: '1111', masked: '**** **** **** 1111' });
    expect(JSON.stringify(res.body)).not.toContain(VISA_TEST.number);

    const a = await request(app).get(`/api/accounts/${alice.id}`);
    const b = await request(app).get(`/api/accounts/${bob.id}`);
    expect(a.body.balance).toBe(847.9);
    expect(b.body.balance).toBe(150);

    const pay = await request(app).get(`/api/payments/${res.body.id}`).expect(200);
    expect(pay.body.id).toBe(res.body.id);

    const tx = await request(app).get(`/api/accounts/${alice.id}/transactions`).expect(200);
    expect(tx.body).toMatchObject({ count: 1, items: [{ type: 'DEBIT', amount: -152.1 }] });
  });

  it('convertit vers un compte dans une autre devise', async () => {
    const usd = await createAccount({ owner: 'Carol', currency: 'USD' });
    const res = await request(app)
      .post('/api/payments')
      .send({ fromAccountId: alice.id, toAccountId: usd.id, amount: 92, currency: 'EUR' })
      .expect(201);
    expect(res.body).toMatchObject({ creditedAmount: 100, creditedCurrency: 'USD', card: null });
    expect(res.body.risk.reasons).toEqual(['CROSS_CURRENCY']);
  });

  it('refuse un solde insuffisant (422)', async () => {
    const res = await request(app)
      .post('/api/payments')
      .send({ fromAccountId: alice.id, toAccountId: bob.id, amount: 999, currency: 'EUR' })
      .expect(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');
  });

  it('rejette un paiement juge frauduleux (403)', async () => {
    const rich = await createAccount({ owner: 'Dan', currency: 'EUR', initialBalance: 50000 });
    const res = await request(app)
      .post('/api/payments')
      .send({ fromAccountId: rich.id, toAccountId: bob.id, amount: 9500, currency: 'EUR' })
      .expect(403);
    expect(res.body.error.code).toBe('PAYMENT_REJECTED');
    expect(res.body.error.details.status).toBe('REJECTED');
  });

  it('refuse une devise differente de celle du compte source', async () => {
    const res = await request(app)
      .post('/api/payments')
      .send({ fromAccountId: alice.id, toAccountId: bob.id, amount: 10, currency: 'USD' })
      .expect(400);
    expect(res.body.error.code).toBe('CURRENCY_MISMATCH');
  });

  it.each([
    [{ amount: -10 }, 'amount must be a positive number'],
    [{ amount: 10.123 }, 'amount must have at most 2 decimals'],
    [{ amount: 2000000 }, 'amount exceeds the maximum allowed (1000000)'],
    [{ toAccountId: 'ACC-1001' }, 'fromAccountId and toAccountId must differ'],
    [{ currency: undefined }, 'currency is required'],
    [{ card: { number: '4111111111111112', expiry: '12/30', cvv: '123' } }, 'card number is invalid'],
  ])('valide le payload %j', async (override, message) => {
    const body = { fromAccountId: 'ACC-1001', toAccountId: 'ACC-1002', amount: 10, currency: 'EUR', ...override };
    const res = await request(app).post('/api/payments').send(body).expect(400);
    expect(res.body.error.details).toContain(message);
  });

  it('exige les identifiants de compte', async () => {
    const res = await request(app).post('/api/payments').send({}).expect(400);
    expect(res.body.error.details).toEqual(expect.arrayContaining(['fromAccountId is required', 'toAccountId is required']));
  });

  it('renvoie 404 pour un paiement inconnu', async () => {
    await request(app).get('/api/payments/PAY-999999').expect(404);
  });
});

describe('Gestion des erreurs', () => {
  it('renvoie 400 pour un JSON invalide', async () => {
    const res = await request(app).post('/api/accounts').set('Content-Type', 'application/json').send('{bad').expect(400);
    expect(res.body.error.code).toBe('MALFORMED_JSON');
  });

  it('renvoie 404 pour une route inconnue', async () => {
    await request(app).get('/api/unknown').expect(404);
  });

  it('renvoie 500 sans exposer le detail interne', async () => {
    const spy = jest.spyOn(store, 'nextAccountId').mockImplementation(() => {
      throw new Error('db down');
    });
    const res = await request(app).post('/api/accounts').send({ owner: 'Eve', currency: 'EUR' }).expect(500);
    expect(res.body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'Unexpected error' });
    spy.mockRestore();
  });
});
