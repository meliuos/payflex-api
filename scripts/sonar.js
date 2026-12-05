#!/usr/bin/env node
'use strict';

/**
 * Pilotage de SonarQube Community Edition (conteneur de service ephemere du job CI).
 *   node scripts/sonar.js setup    attend que SonarQube soit UP puis genere un token d'analyse
 *   node scripts/sonar.js collect  attend la fin du traitement et exporte reports/sonar-metrics.json
 */

const fs = require('fs');
const path = require('path');

const HOST = process.env.SONAR_HOST_URL || 'http://localhost:9000';
const PROJECT = process.env.SONAR_PROJECT_KEY || 'payflex-api';
// Compte par defaut d'une instance jetable, detruite a la fin du job : ce n'est pas un secret.
const ADMIN_AUTH = `Basic ${Buffer.from(`${process.env.SONAR_ADMIN_LOGIN || 'admin'}:${process.env.SONAR_ADMIN_PASS || 'admin'}`).toString('base64')}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(pathname, { method = 'GET', auth = `Bearer ${process.env.SONAR_TOKEN}`, body } = {}) {
  const res = await fetch(`${HOST}${pathname}`, {
    method,
    headers: { Authorization: auth, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    body,
  });
  if (!res.ok) throw new Error(`${method} ${pathname} -> HTTP ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

async function waitUntilUp(timeoutMs = 300000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const { status } = await api('/api/system/status', { auth: '' });
      process.stdout.write(`SonarQube status: ${status}\n`);
      if (status === 'UP') return;
    } catch {
      process.stdout.write('SonarQube pas encore joignable...\n');
    }
    await sleep(5000);
  }
  throw new Error('SonarQube ne demarre pas (timeout)');
}

async function setup() {
  await waitUntilUp();
  const { token } = await api('/api/user_tokens/generate', {
    method: 'POST',
    auth: ADMIN_AUTH,
    body: new URLSearchParams({ name: `ci-${Date.now()}` }).toString(),
  });
  if (process.env.GITHUB_ENV) {
    console.log(`::add-mask::${token}`);
    fs.appendFileSync(process.env.GITHUB_ENV, `SONAR_TOKEN=${token}\n`);
  } else {
    console.log(token);
  }
  console.log('Token d\'analyse SonarQube genere.');
}

const isBlocking = (i) =>
  (['BUG', 'VULNERABILITY'].includes(i.type) && ['BLOCKER', 'CRITICAL'].includes(i.severity)) ||
  (i.impacts || []).some((x) => ['RELIABILITY', 'SECURITY'].includes(x.softwareQuality) && ['BLOCKER', 'HIGH'].includes(x.severity));

const toRow = (i) => ({
  rule: i.rule,
  severity: i.severity,
  message: i.message,
  file: (i.component || '').split(':').pop(),
  line: i.line,
});

/** Attend que le Compute Engine ait fini de traiter la derniere analyse du projet. */
async function waitForAnalysis() {
  for (let i = 0; i < 100; i += 1) {
    const { queue, current } = await api(`/api/ce/component?component=${PROJECT}`);
    if (queue.length === 0 && current) {
      if (current.status !== 'SUCCESS') throw new Error(`Traitement SonarQube en echec : ${current.status}`);
      return;
    }
    await sleep(3000);
  }
  throw new Error('Traitement SonarQube trop long (timeout)');
}

async function collect() {
  await waitForAnalysis();

  const metricKeys = 'bugs,vulnerabilities,code_smells,coverage,duplicated_lines_density,ncloc,sqale_index,reliability_rating,security_rating,sqale_rating,security_hotspots';
  const [{ projectStatus }, { component }, { issues }] = await Promise.all([
    api(`/api/qualitygates/project_status?projectKey=${PROJECT}`),
    api(`/api/measures/component?component=${PROJECT}&metricKeys=${metricKeys}`),
    api(`/api/issues/search?componentKeys=${PROJECT}&resolved=false&ps=500`),
  ]);
  const measures = Object.fromEntries(component.measures.map((m) => [m.metric, m.value]));
  const out = {
    qualityGate: projectStatus.status,
    measures,
    blockingIssues: issues.filter(isBlocking).map(toRow),
    smells: issues.filter((i) => i.type === 'CODE_SMELL').slice(0, 15).map(toRow),
    dashboardUrl: `${HOST}/dashboard?id=${PROJECT}`,
  };
  fs.mkdirSync('reports', { recursive: true });
  fs.writeFileSync(path.join('reports', 'sonar-metrics.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

const cmd = process.argv[2];
const run = { setup, collect }[cmd];
if (!run) {
  console.error('Usage : node scripts/sonar.js <setup|collect>');
  process.exit(2);
}
run().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
