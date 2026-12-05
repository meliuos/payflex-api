/* global __ENV */
/**
 * Tir de charge k6 - PayFlex API
 * Objectifs (criteres stricts du TP) : p95 < 200 ms et taux d'erreur < 1 %.
 * La classification Warning / Critique est faite ensuite par scripts/quality-gate.js
 * a partir de reports/k6-summary.json.
 */
import http from 'k6/http';
import { check, group, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const HEADERS = { headers: { 'Content-Type': 'application/json' } };

export const options = {
  scenarios: {
    payflex_load: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '10s', target: 20 }, // montee en charge
        { duration: '30s', target: 20 }, // plateau
        { duration: '5s', target: 0 }, // descente
      ],
      gracefulRampDown: '5s',
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<200'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
  },
};

export default function () {
  group('consultation', () => {
    const health = http.get(`${BASE_URL}/health`, { tags: { name: 'GET /health' } });
    check(health, { 'health 200': (r) => r.status === 200 });

    const account = http.get(`${BASE_URL}/api/accounts/ACC-1001`, { tags: { name: 'GET /api/accounts/:id' } });
    check(account, { 'compte 200': (r) => r.status === 200 });
  });

  group('paiement', () => {
    const payload = JSON.stringify({ fromAccountId: 'ACC-1001', toAccountId: 'ACC-1002', amount: 12.5, currency: 'EUR' });
    const res = http.post(`${BASE_URL}/api/payments`, payload, { ...HEADERS, tags: { name: 'POST /api/payments' } });
    check(res, { 'paiement 201': (r) => r.status === 201 });
  });

  sleep(0.2);
}

export function handleSummary(data) {
  const m = data.metrics;
  const p95 = m.http_req_duration.values['p(95)'];
  const errorRate = m.http_req_failed.values.rate * 100;
  const text = [
    '',
    '================ PayFlex - resultat du tir k6 ================',
    `Requetes       : ${m.http_reqs.values.count} (${m.http_reqs.values.rate.toFixed(1)} req/s)`,
    `Latence p95    : ${p95.toFixed(2)} ms   (objectif < 200 ms)`,
    `Latence moy.   : ${m.http_req_duration.values.avg.toFixed(2)} ms`,
    `Latence max    : ${m.http_req_duration.values.max.toFixed(2)} ms`,
    `Taux d'erreur  : ${errorRate.toFixed(2)} %   (objectif < 1 %)`,
    `Checks reussis : ${(m.checks.values.rate * 100).toFixed(2)} %`,
    '==============================================================',
    '',
  ].join('\n');
  return {
    stdout: text,
    'reports/k6-summary.json': JSON.stringify(data, null, 2),
  };
}
