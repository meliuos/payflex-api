#!/usr/bin/env node
'use strict';

/**
 * PayFlex - Quality Gate et classification automatique des erreurs.
 *
 * Usage :
 *   node scripts/quality-gate.js <stage> [--report <fichier>]
 *
 * Stages : confidentiality-source | confidentiality-artifact | confidentiality-logs
 *          unit-tests | coverage | sonar | integration | performance | report
 *
 * Chaque stage lit le rapport brut de l'outil (Gitleaks, Jest, SonarQube, Newman, k6),
 * le compare aux seuils de quality-gate.config.json et produit :
 *   - reports/gate/<stage>.json (resultat structure, agrege par le stage "report")
 *   - une annotation GitHub (::notice / ::warning / ::error) et un resume Markdown du job
 * Code de sortie : 0 = PASS ou WARNING (le pipeline continue)
 *                  1 = CRITICAL (fail fast : les jobs suivants sont annules, pas de deploiement)
 */

const fs = require('fs');
const path = require('path');
const config = require('../quality-gate.config.json');

const REPORTS = process.env.REPORTS_DIR || 'reports';
const GATE_DIR = path.join(REPORTS, 'gate');
const PASS = 'PASS';
const WARNING = 'WARNING';
const CRITICAL = 'CRITICAL';
const ICON = { PASS: '✅', WARNING: '⚠️', CRITICAL: '❌', SKIPPED: '⏭️', CANCELLED: '⏹️' };
const LABEL = { PASS: 'OK', WARNING: 'Non critique (avertissement)', CRITICAL: 'CRITIQUE (bloquant)' };

/** Ordre du pipeline : sert a identifier la premiere cause de blocage. */
const STAGES = [
  { key: 'confidentiality-source', job: 'secret-scan', label: 'Confidentialité · code source & configuration' },
  { key: 'unit-tests', job: 'unit-tests', label: 'Tests unitaires (Jest)' },
  { key: 'coverage', job: 'unit-tests', label: 'Couverture de code' },
  { key: 'sonar', job: 'sonarqube', label: 'Qualité du code (SonarQube)' },
  { key: 'confidentiality-artifact', job: 'build', label: 'Confidentialité · artefact (image Docker)' },
  { key: 'integration', job: 'integration-tests', label: "Tests d'intégration (Newman)" },
  { key: 'confidentiality-logs', job: 'integration-tests', label: "Confidentialité · logs d'exécution" },
  { key: 'performance', job: 'performance-tests', label: 'Performance (k6)' },
];
const JOBS = [
  { id: 'secret-scan', label: '1. Confidentialité (Gitleaks)' },
  { id: 'unit-tests', label: '2. Tests unitaires + couverture' },
  { id: 'sonarqube', label: '3. SonarQube' },
  { id: 'build', label: '4. Build + scan artefact' },
  { id: 'integration-tests', label: "5. Tests d'intégration" },
  { id: 'performance-tests', label: '6. Tests de performance' },
  { id: 'deploy', label: '7. Déploiement staging' },
];
const REMEDIATION = {
  confidentiality: "Révoquer et régénérer immédiatement les secrets exposés, purger l'historique Git (git filter-repo), déplacer les valeurs dans un coffre (GitHub Secrets / Vault) puis relancer le pipeline.",
  'unit-tests': 'Corriger la régression signalée par les tests unitaires en échec avant toute nouvelle livraison.',
  coverage: 'Ajouter des tests unitaires sur le code non couvert pour repasser au-dessus du seuil.',
  sonar: 'Corriger les bugs bloquants / vulnérabilités listés par SonarQube (voir le tableau de bord du projet).',
  integration: "Vérifier le contrat d'API : une requête du scénario Newman ne renvoie plus la réponse attendue.",
  performance: "Profiler l'endpoint le plus lent (POST /api/payments), supprimer l'appel bloquant ou ajouter cache / timeout, puis relancer le tir k6.",
};

// ---------------------------------------------------------------- utilitaires
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const fmtPct = (n) => `${round(n)} %`;
const escapeCmd = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

function readJson(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
}

function stageMeta(key) {
  return STAGES.find((s) => s.key === key) || { key, label: key };
}

function result(key, { indicator, value, threshold, status, message, details = [] }) {
  return {
    stage: key,
    label: stageMeta(key).label,
    indicator,
    value,
    threshold,
    status,
    message,
    details,
    commit: process.env.GITHUB_SHA || null,
    evaluatedAt: new Date().toISOString(),
  };
}

/**
 * Taux de confidentialite = (1 - fuites / seuil toléré) x 100.
 * Avec un seuil toléré de 0 la formule est une division par zéro : on retient
 * sa limite, soit 100 % sans aucune fuite et 0 % dès la première fuite.
 */
function confidentialityRate(leaks, tolerated = config.confidentiality.maxLeaksTolerated) {
  if (tolerated <= 0) return leaks === 0 ? 100 : 0;
  return Math.max(0, round((1 - leaks / tolerated) * 100));
}

// ---------------------------------------------------------------- évaluateurs
function evaluateConfidentiality(scope) {
  const key = `confidentiality-${scope}`;
  const file = argValue('--report') || path.join(REPORTS, `gitleaks-${scope}.json`);
  const findings = readJson(file);
  const required = config.confidentiality.requiredScorePct;
  if (!Array.isArray(findings)) {
    return result(key, {
      indicator: 'Taux de confidentialité',
      value: 'n/a',
      threshold: `= ${required} %`,
      status: CRITICAL,
      message: `Rapport Gitleaks introuvable (${file}) : impossible de prouver l'absence de fuite.`,
    });
  }
  const rate = confidentialityRate(findings.length);
  const details = findings.map((f) => ({
    rule: f.RuleID,
    description: f.Description,
    file: f.File,
    line: f.StartLine,
    commit: f.Commit ? f.Commit.slice(0, 7) : undefined,
  }));
  if (rate < required) {
    const rules = [...new Set(findings.map((f) => f.RuleID))].join(', ');
    return result(key, {
      indicator: 'Taux de confidentialité',
      value: fmtPct(rate),
      threshold: `= ${required} %`,
      status: CRITICAL,
      message: `Fuite de données détectée : ${findings.length} secret(s)/donnée(s) sensible(s) [${rules}] - Taux de confidentialité = ${fmtPct(rate)} (requis ${required} %)`,
      details,
    });
  }
  return result(key, {
    indicator: 'Taux de confidentialité',
    value: fmtPct(rate),
    threshold: `= ${required} %`,
    status: PASS,
    message: `Aucune fuite détectée (0 secret, 0 PII) - Taux de confidentialité = ${fmtPct(rate)}`,
  });
}

function evaluateUnitTests() {
  const r = readJson(path.join(REPORTS, 'jest-results.json'));
  if (!r) {
    return result('unit-tests', { indicator: 'Tests en échec', value: 'n/a', threshold: '0', status: CRITICAL, message: "Rapport Jest introuvable : les tests unitaires n'ont pas pu s'exécuter." });
  }
  const failedTests = r.testResults
    .flatMap((s) => s.assertionResults.filter((a) => a.status === 'failed').map((a) => ({ file: path.basename(s.name), test: a.fullName })));
  const failed = r.numFailedTests + r.numRuntimeErrorTestSuites;
  if (failed > 0 || !r.success) {
    return result('unit-tests', {
      indicator: 'Tests en échec',
      value: `${failed}/${r.numTotalTests}`,
      threshold: '0',
      status: CRITICAL,
      message: `Régression détectée : ${failed} test(s) unitaire(s) en échec sur ${r.numTotalTests}.`,
      details: failedTests,
    });
  }
  return result('unit-tests', {
    indicator: 'Tests réussis',
    value: `${r.numPassedTests}/${r.numTotalTests}`,
    threshold: '100 %',
    status: PASS,
    message: `${r.numPassedTests}/${r.numTotalTests} tests unitaires réussis.`,
  });
}

function evaluateCoverage() {
  const { metric, targetPct, criticalBelowPct } = config.coverage;
  const summary = readJson(path.join('coverage', 'coverage-summary.json'));
  const threshold = `≥ ${targetPct} % (critique < ${criticalBelowPct} %)`;
  if (!summary) {
    return result('coverage', { indicator: 'Couverture (lignes)', value: 'n/a', threshold, status: CRITICAL, message: 'Rapport de couverture introuvable (coverage/coverage-summary.json).' });
  }
  const t = summary.total;
  const pct = t[metric].pct;
  const details = ['lines', 'statements', 'branches', 'functions'].map((m) => ({ metric: m, pct: t[m].pct, covered: t[m].covered, total: t[m].total }));
  let status = PASS;
  let message = `Couverture à ${fmtPct(pct)} (objectif ${targetPct} %).`;
  if (pct < criticalBelowPct) {
    status = CRITICAL;
    message = `Couverture à ${fmtPct(pct)} < ${criticalBelowPct} % : seuil critique franchi, déploiement bloqué.`;
  } else if (pct < targetPct) {
    status = WARNING;
    message = `Attention, couverture à ${fmtPct(pct)} (objectif ${targetPct} %). Le pipeline continue.`;
  }
  return result('coverage', { indicator: 'Couverture (lignes)', value: fmtPct(pct), threshold, status, message, details });
}

function evaluateSonar() {
  const s = readJson(path.join(REPORTS, 'sonar-metrics.json'));
  const q = config.codeQuality;
  const threshold = '0 bug bloquant / critique, 0 vulnérabilité';
  if (!s) {
    return result('sonar', { indicator: 'Bugs bloquants', value: 'n/a', threshold, status: CRITICAL, message: "Résultats SonarQube introuvables : l'analyse statique n'a pas abouti." });
  }
  const m = s.measures;
  const blocking = s.blockingIssues || [];
  const vulns = Number(m.vulnerabilities || 0);
  const smells = Number(m.code_smells || 0);
  const value = `${blocking.length} bloquant(s) · ${m.bugs ?? 0} bug(s) · ${vulns} vuln. · ${smells} smell(s)`;
  if (blocking.length > q.maxBlockerOrCriticalBugs || vulns > q.maxVulnerabilities) {
    return result('sonar', {
      indicator: 'Bugs bloquants / vulnérabilités',
      value,
      threshold,
      status: CRITICAL,
      message: `SonarQube : ${blocking.length} bug(s) bloquant(s)/critique(s) et ${vulns} vulnérabilité(s) - risque de crash en production.`,
      details: blocking,
    });
  }
  if (smells > q.codeSmellsWarningAbove) {
    return result('sonar', {
      indicator: 'Code smells (dette technique)',
      value,
      threshold,
      status: WARNING,
      message: `SonarQube : ${smells} code smell(s) mineur(s), dette technique ${m.sqale_index ?? 0} min. Le pipeline continue.`,
      details: s.smells || [],
    });
  }
  return result('sonar', {
    indicator: 'Bugs / smells',
    value,
    threshold,
    status: PASS,
    message: `SonarQube : 0 bug, 0 vulnérabilité, 0 code smell (Quality Gate SonarQube : ${s.qualityGate}).`,
  });
}

function evaluateIntegration() {
  const r = readJson(path.join(REPORTS, 'newman.json'));
  if (!r) {
    return result('integration', { indicator: 'Assertions en échec', value: 'n/a', threshold: '0', status: CRITICAL, message: "Rapport Newman introuvable : le scénario d'intégration n'a pas pu s'exécuter." });
  }
  const a = r.run.stats.assertions;
  const req = r.run.stats.requests;
  const failures = (r.run.failures || []).map((f) => ({ request: f.source && f.source.name, test: f.error && f.error.test, message: f.error && f.error.message }));
  if (a.failed > 0 || req.failed > 0) {
    return result('integration', {
      indicator: 'Assertions en échec',
      value: `${a.failed}/${a.total}`,
      threshold: '0',
      status: CRITICAL,
      message: `Contrat d'API rompu : ${a.failed} assertion(s) en échec sur ${a.total} (${req.failed} requête(s) en erreur).`,
      details: failures,
    });
  }
  return result('integration', {
    indicator: 'Assertions réussies',
    value: `${a.total}/${a.total}`,
    threshold: '100 %',
    status: PASS,
    message: `Scénario API validé : ${req.total} requêtes, ${a.total} assertions réussies.`,
  });
}

function evaluatePerformance() {
  const p = config.performance;
  const threshold = `p95 < ${p.p95TargetMs} ms, erreurs < ${p.errorRateTargetPct} % (critique : p95 > ${p.p95CriticalMs} ms ou erreurs > ${p.errorRateCriticalPct} %)`;
  const data = readJson(path.join(REPORTS, 'k6-summary.json'));
  if (!data) {
    return result('performance', { indicator: 'Latence p95 / erreurs', value: 'n/a', threshold, status: CRITICAL, message: "Rapport k6 introuvable : le tir de charge n'a pas pu s'exécuter." });
  }
  const m = data.metrics;
  const p95 = round(m.http_req_duration.values['p(95)']);
  const errors = round(m.http_req_failed.values.rate * 100);
  const value = `p95 = ${p95} ms · erreurs = ${errors} %`;
  const details = [{
    requests: m.http_reqs.values.count,
    rps: round(m.http_reqs.values.rate, 1),
    avgMs: round(m.http_req_duration.values.avg),
    p90Ms: round(m.http_req_duration.values['p(90)']),
    p95Ms: p95,
    maxMs: round(m.http_req_duration.values.max),
    errorRatePct: errors,
  }];
  const critical = [];
  if (p95 > p.p95CriticalMs) critical.push(`latence p95 = ${p95} ms > ${p.p95CriticalMs} ms`);
  if (errors > p.errorRateCriticalPct) critical.push(`taux d'erreur = ${errors} % > ${p.errorRateCriticalPct} %`);
  if (critical.length) {
    return result('performance', { indicator: 'Latence p95 / erreurs', value, threshold, status: CRITICAL, message: `Chute de performance : ${critical.join(' et ')}.`, details });
  }
  const warnings = [];
  if (p95 >= p.p95TargetMs) warnings.push(`latence p95 = ${p95} ms (objectif < ${p.p95TargetMs} ms)`);
  if (errors >= p.errorRateTargetPct) warnings.push(`taux d'erreur = ${errors} % (objectif < ${p.errorRateTargetPct} %)`);
  if (warnings.length) {
    return result('performance', { indicator: 'Latence p95 / erreurs', value, threshold, status: WARNING, message: `Attention, ${warnings.join(' et ')}. Le pipeline continue.`, details });
  }
  return result('performance', { indicator: 'Latence p95 / erreurs', value, threshold, status: PASS, message: `Performance conforme : p95 = ${p95} ms, erreurs = ${errors} %.`, details });
}

// ---------------------------------------------------------------- sorties
function annotate(r) {
  const level = r.status === CRITICAL ? 'error' : r.status === WARNING ? 'warning' : 'notice';
  const title = `Quality Gate - ${r.label} : ${LABEL[r.status]}`;
  console.log(`::${level} title=${escapeCmd(title)}::${escapeCmd(r.message)}`);
}

function appendSummary(markdown) {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

function detailsTable(details) {
  if (!details || !details.length) return '';
  const cols = Object.keys(details[0]);
  const rows = details.slice(0, 15).map((d) => `| ${cols.map((c) => String(d[c] ?? '').replace(/\|/g, '\\|')).join(' | ')} |`);
  return [`| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`, ...rows].join('\n');
}

function stageSummary(r) {
  return [
    `### ${ICON[r.status]} ${r.label} - ${LABEL[r.status]}`,
    '',
    '| Indicateur | Valeur | Seuil | Classification |',
    '| --- | --- | --- | --- |',
    `| ${r.indicator} | **${r.value}** | ${r.threshold} | ${ICON[r.status]} ${LABEL[r.status]} |`,
    '',
    `> ${r.message}`,
    '',
    detailsTable(r.details),
    '',
  ].join('\n');
}

function runStage(key) {
  const evaluators = {
    'confidentiality-source': () => evaluateConfidentiality('source'),
    'confidentiality-artifact': () => evaluateConfidentiality('artifact'),
    'confidentiality-logs': () => evaluateConfidentiality('logs'),
    'unit-tests': evaluateUnitTests,
    coverage: evaluateCoverage,
    sonar: evaluateSonar,
    integration: evaluateIntegration,
    performance: evaluatePerformance,
  };
  if (!evaluators[key]) {
    console.error(`Stage inconnu : ${key}. Stages : ${Object.keys(evaluators).join(', ')}, report`);
    process.exit(2);
  }
  const r = evaluators[key]();
  fs.mkdirSync(GATE_DIR, { recursive: true });
  fs.writeFileSync(path.join(GATE_DIR, `${key}.json`), JSON.stringify(r, null, 2));
  console.log(`[quality-gate] ${ICON[r.status]} ${r.label} -> ${r.status} | ${r.indicator} = ${r.value} | ${r.message}`);
  annotate(r);
  appendSummary(stageSummary(r));
  if (r.status === CRITICAL) {
    console.log(`[quality-gate] ERREUR CRITIQUE : arrêt immédiat du pipeline (fail fast), les étapes suivantes et le déploiement sont annulés.`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------- rapport final
function buildReport() {
  const needs = JSON.parse(process.env.NEEDS_JSON || '{}');
  const results = STAGES.map((s) => readJson(path.join(GATE_DIR, `${s.key}.json`))).filter(Boolean);
  const byKey = Object.fromEntries(results.map((r) => [r.stage, r]));

  // Un job en échec sans résultat critique (crash d'outil, timeout...) est aussi une erreur critique
  for (const job of JOBS.filter((j) => j.id !== 'deploy')) {
    const jobResult = needs[job.id] && needs[job.id].result;
    const stagesOfJob = STAGES.filter((s) => s.job === job.id);
    const hasCritical = stagesOfJob.some((s) => byKey[s.key] && byKey[s.key].status === CRITICAL);
    if (jobResult === 'failure' && !hasCritical) {
      const missing = stagesOfJob.find((s) => !byKey[s.key]) || stagesOfJob[0];
      const r = result(missing.key, { indicator: 'Exécution du job', value: 'échec', threshold: 'succès', status: CRITICAL, message: `Le job "${job.label}" a échoué avant la fin de son évaluation (erreur d'exécution, voir les logs).` });
      byKey[missing.key] = r;
      results.push(r);
    }
  }

  const ordered = STAGES.map((s) => byKey[s.key]).filter(Boolean);
  const criticals = ordered.filter((r) => r.status === CRITICAL);
  const warnings = ordered.filter((r) => r.status === WARNING);
  const blocked = criticals.length > 0 || Object.values(needs).some((n) => n.result === 'failure');
  const deployResult = needs.deploy ? needs.deploy.result : 'skipped';
  const leakResults = ordered.filter((r) => r.stage.startsWith('confidentiality-'));
  const totalLeaks = leakResults.reduce((n, r) => n + (r.status === CRITICAL ? Math.max(1, r.details.length) : 0), 0);
  const rate = confidentialityRate(totalLeaks);

  const run = {
    repository: process.env.GITHUB_REPOSITORY,
    runId: process.env.GITHUB_RUN_ID,
    runNumber: process.env.GITHUB_RUN_NUMBER,
    branch: process.env.GITHUB_REF_NAME,
    commit: process.env.GITHUB_SHA,
    url: process.env.GITHUB_REPOSITORY ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null,
  };
  const verdict = blocked ? 'BLOQUÉ' : warnings.length ? 'VALIDÉ AVEC AVERTISSEMENTS' : 'VALIDÉ';
  const verdictIcon = blocked ? '❌' : warnings.length ? '⚠️' : '✅';
  const firstCause = criticals[0];

  const jobState = (id) => {
    const res = needs[id] ? needs[id].result : 'n/a';
    const icon = { success: '✅', failure: '❌', skipped: '⏭️', cancelled: '⏹️' }[res] || '•';
    const fr = { success: 'réussi', failure: 'échec', skipped: 'annulé (fail fast)', cancelled: 'annulé' }[res] || res;
    return `${icon} ${fr}`;
  };

  const md = [];
  md.push(`## 📋 Rapport d'analyse du pipeline - PayFlex API`);
  md.push('');
  md.push(`**Verdict : ${verdictIcon} ${verdict}** · Déploiement : **${deployResult === 'success' ? '✅ effectué (staging)' : '⛔ non effectué'}** · Taux de confidentialité global : **${fmtPct(rate)}**`);
  md.push('');
  md.push(`Branche \`${run.branch || 'local'}\` · commit \`${(run.commit || 'local').slice(0, 7)}\` · run #${run.runNumber || '-'}`);
  md.push('');
  md.push('### Étapes du pipeline');
  md.push('');
  md.push('| Job | Statut |');
  md.push('| --- | --- |');
  for (const job of JOBS) md.push(`| ${job.label} | ${jobState(job.id)} |`);
  md.push('');
  md.push('### Indicateurs et classification');
  md.push('');
  md.push('| Indicateur | Valeur mesurée | Seuil | Classification |');
  md.push('| --- | --- | --- | --- |');
  for (const s of STAGES) {
    const r = byKey[s.key];
    if (r) md.push(`| ${r.label} · ${r.indicator} | ${r.value} | ${r.threshold} | ${ICON[r.status]} ${LABEL[r.status]} |`);
    else md.push(`| ${s.label} | - | - | ⏭️ Non évalué (étape annulée) |`);
  }
  md.push('');
  md.push(`### ❌ Erreurs critiques (bloquantes) : ${criticals.length}`);
  md.push(criticals.length ? criticals.map((r) => `- **${r.label}** - ${r.message}`).join('\n') : '- Aucune');
  md.push('');
  md.push(`### ⚠️ Erreurs non critiques (avertissements) : ${warnings.length}`);
  md.push(warnings.length ? warnings.map((r) => `- **${r.label}** - ${r.message}`).join('\n') : '- Aucune');
  md.push('');

  let incident = null;
  if (blocked && firstCause) {
    const cancelled = JOBS.filter((j) => needs[j.id] && ['skipped', 'cancelled'].includes(needs[j.id].result)).map((j) => j.label);
    const family = firstCause.stage.startsWith('confidentiality') ? 'confidentiality' : firstCause.stage;
    incident = {
      id: `INC-${run.runId || Date.now()}`,
      date: new Date().toISOString(),
      ...run,
      blockingStage: firstCause.label,
      cause: firstCause.message,
      indicator: firstCause.indicator,
      measured: firstCause.value,
      threshold: firstCause.threshold,
      evidence: firstCause.details,
      cancelledSteps: cancelled,
      deployment: 'NON EFFECTUÉ',
      remediation: REMEDIATION[family],
    };
    md.push(`### 🚨 Rapport d'incident ${incident.id}`);
    md.push('');
    md.push('| Champ | Valeur |');
    md.push('| --- | --- |');
    md.push(`| Étape bloquante | **${incident.blockingStage}** |`);
    md.push(`| Cause exacte | ${incident.cause} |`);
    md.push(`| Mesure / seuil | ${incident.indicator} = **${incident.measured}** (seuil : ${incident.threshold}) |`);
    md.push(`| Étapes annulées | ${cancelled.length ? cancelled.join(', ') : '-'} |`);
    md.push(`| Déploiement | ⛔ ${incident.deployment} |`);
    md.push(`| Action corrective | ${incident.remediation} |`);
    md.push('');
    if (incident.evidence && incident.evidence.length) {
      md.push('**Éléments de preuve**');
      md.push('');
      md.push(detailsTable(incident.evidence));
      md.push('');
    }
  }

  const markdown = md.join('\n');
  fs.mkdirSync(REPORTS, { recursive: true });
  fs.writeFileSync(path.join(REPORTS, 'pipeline-report.md'), markdown);
  fs.writeFileSync(
    path.join(REPORTS, 'pipeline-report.json'),
    JSON.stringify({ run, verdict, deployment: deployResult, confidentialityRatePct: rate, criticals, warnings, results: ordered, incident }, null, 2),
  );
  if (incident) fs.writeFileSync(path.join(REPORTS, 'incident-report.json'), JSON.stringify(incident, null, 2));
  appendSummary(markdown);
  console.log(markdown);

  if (incident) {
    console.log(`::error title=${escapeCmd(`Pipeline bloqué - ${incident.blockingStage}`)}::${escapeCmd(`${incident.cause} | Déploiement non effectué.`)}`);
  } else if (warnings.length) {
    console.log(`::warning title=Pipeline validé avec avertissements::${escapeCmd(warnings.map((w) => w.message).join(' | '))}`);
  } else {
    console.log('::notice title=Pipeline validé::Tous les indicateurs sont au vert, déploiement autorisé.');
  }
}

// ---------------------------------------------------------------- main
const stage = process.argv[2];
if (require.main === module) {
  if (stage === 'report') buildReport();
  else runStage(stage);
}

module.exports = { confidentialityRate, evaluateCoverage, evaluatePerformance };
