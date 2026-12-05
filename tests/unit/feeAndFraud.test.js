'use strict';

const fee = require('../../src/services/feeService');
const { assessRisk } = require('../../src/services/fraudService');

describe('feeService', () => {
  it('convertit en centimes sans erreur d\'arrondi', () => {
    expect(fee.toCents(0.1 + 0.2)).toBe(30);
    expect(fee.fromCents(1999)).toBe(19.99);
  });

  it('applique 1,4 % de commission avec un minimum de 0,30', () => {
    expect(fee.computeFee(10000)).toBe(140); // 100,00 -> 1,40
    expect(fee.computeFee(1000)).toBe(30); // 10,00 -> minimum 0,30
  });

  it('ajoute 1 % de frais de change entre devises', () => {
    expect(fee.computeFee(10000, { crossCurrency: true })).toBe(240);
  });

  it('convertit les montants entre devises', () => {
    expect(fee.convert(10000, 'EUR', 'EUR')).toBe(10000);
    expect(fee.convert(10000, 'USD', 'EUR')).toBe(9200);
    expect(fee.convert(3000, 'TND', 'EUR')).toBe(900);
  });

  it('refuse une devise non supportee', () => {
    expect(() => fee.convert(100, 'EUR', 'JPY')).toThrow('Unsupported currency pair EUR/JPY');
    expect(fee.isSupportedCurrency('GBP')).toBe(true);
    expect(fee.isSupportedCurrency('XXX')).toBe(false);
  });
});

describe('fraudService', () => {
  it('approuve un paiement standard', async () => {
    await expect(assessRisk({ amountCents: 5000 })).resolves.toEqual({ score: 0, reasons: [], decision: 'APPROVE' });
  });

  it('augmente le score pour un montant eleve sans rejeter', async () => {
    const r = await assessRisk({ amountCents: 600000, cardBrand: 'VISA' });
    expect(r).toMatchObject({ score: 40, decision: 'APPROVE', reasons: ['HIGH_AMOUNT'] });
  });

  it('rejette un montant tres eleve', async () => {
    const r = await assessRisk({ amountCents: 950000 });
    expect(r.decision).toBe('REJECT');
    expect(r.reasons).toEqual(['HIGH_AMOUNT', 'VERY_HIGH_AMOUNT']);
  });

  it('cumule devise etrangere et carte inconnue, plafonne a 100', async () => {
    const r = await assessRisk({ amountCents: 950000, crossCurrency: true, cardBrand: 'UNKNOWN' });
    expect(r.score).toBe(100);
    expect(r.reasons).toContain('UNKNOWN_CARD_BRAND');
  });
});
