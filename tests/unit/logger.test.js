'use strict';

const { createLogger, redact } = require('../../src/logger');

describe('logger', () => {
  it('masque les numeros de carte dans les chaines', () => {
    expect(redact('carte 4111 1111 1111 1111 refusee')).toBe('carte **** **** **** 1111 refusee');
  });

  it('remplace les champs sensibles par [REDACTED]', () => {
    const out = redact({ user: 'alice', password: 'x', card: { number: '4111111111111111', cvv: '123' }, list: ['ok'] });
    expect(out).toEqual({ user: 'alice', password: '[REDACTED]', card: { number: '[REDACTED]', cvv: '[REDACTED]' }, list: ['ok'] });
  });

  it('laisse les autres types intacts et limite la profondeur', () => {
    expect(redact(42)).toBe(42);
    expect(redact(null)).toBeNull();
    let deep = { v: 1 };
    for (let i = 0; i < 10; i += 1) deep = { child: deep };
    expect(JSON.stringify(redact(deep))).toContain('[DEPTH_LIMIT]');
  });

  it('ecrit des lignes JSON filtrees par niveau', () => {
    const lines = [];
    const log = createLogger({ level: 'warn', write: (l) => lines.push(JSON.parse(l)) });
    log.info('ignored');
    log.warn('payment.rejected', { token: 'abc' });
    log.error('boom');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ level: 'warn', msg: 'payment.rejected', token: '[REDACTED]' });
  });

  it('utilise le niveau info par defaut', () => {
    const lines = [];
    const log = createLogger({ level: 'unknown', write: (l) => lines.push(l) });
    log.debug('hidden');
    log.info('shown');
    expect(lines).toHaveLength(1);
  });
});
