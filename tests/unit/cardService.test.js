'use strict';

const card = require('../../src/services/cardService');

// Numeros de test publics des reseaux (autorises dans .gitleaks.toml)
const VISA_TEST = '4111111111111111';
const MC_TEST = '5555555555554444';
const AMEX_TEST = '378282246310005';
const DISCOVER_TEST = '6011111111111117';

describe('cardService', () => {
  describe('isLuhnValid', () => {
    it.each([VISA_TEST, MC_TEST, AMEX_TEST, '4111 1111 1111 1111', '4111-1111-1111-1111'])('accepte %s', (n) => {
      expect(card.isLuhnValid(n)).toBe(true);
    });

    it.each(['4111111111111112', '1234', 'abcd efgh ijkl mnop', '', null, undefined])('rejette %s', (n) => {
      expect(card.isLuhnValid(n)).toBe(false);
    });
  });

  describe('detectBrand', () => {
    it('reconnait les reseaux', () => {
      expect(card.detectBrand(VISA_TEST)).toBe('VISA');
      expect(card.detectBrand(MC_TEST)).toBe('MASTERCARD');
      expect(card.detectBrand('2223003122003222')).toBe('MASTERCARD');
      expect(card.detectBrand(AMEX_TEST)).toBe('AMEX');
      expect(card.detectBrand(DISCOVER_TEST)).toBe('UNKNOWN');
    });
  });

  describe('maskPan', () => {
    it('ne conserve que les 4 derniers chiffres', () => {
      expect(card.maskPan(VISA_TEST)).toBe('**** **** **** 1111');
      expect(card.maskPan('5555 5555 5555 4444')).toBe('**** **** **** 4444');
    });

    it('masque totalement une valeur trop courte', () => {
      expect(card.maskPan('12')).toBe('****');
    });
  });

  describe('isExpired', () => {
    const now = new Date(Date.UTC(2026, 11, 5)); // 5 decembre 2026

    it('considere une carte valide jusqu\'a la fin du mois d\'expiration', () => {
      expect(card.isExpired('12/26', now)).toBe(false);
      expect(card.isExpired('01/27', now)).toBe(false);
    });

    it('detecte une carte expiree', () => {
      expect(card.isExpired('11/26', now)).toBe(true);
    });

    it.each(['13/26', '1/26', '2026-12', null])('rejette le format %s', (v) => {
      expect(card.isExpired(v, now)).toBe(true);
    });
  });

  describe('validateCard', () => {
    const now = new Date(Date.UTC(2026, 11, 5));

    it('valide une carte correcte', () => {
      expect(card.validateCard({ number: VISA_TEST, expiry: '12/30', cvv: '123' }, now)).toEqual({ valid: true, errors: [] });
    });

    it('liste toutes les erreurs', () => {
      const res = card.validateCard({ number: '4111111111111112', expiry: '01/20', cvv: '12' }, now);
      expect(res.valid).toBe(false);
      expect(res.errors).toHaveLength(3);
    });

    it('rejette une carte absente', () => {
      expect(card.validateCard(null).valid).toBe(false);
    });
  });
});
