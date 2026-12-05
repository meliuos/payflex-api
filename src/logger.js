'use strict';

/**
 * Logger JSON structure avec masquage des donnees sensibles.
 * Les logs sont des artefacts scannes par Gitleaks dans le pipeline :
 * aucun PAN complet, CVV, mot de passe ou token ne doit y apparaitre.
 */

const SENSITIVE_KEYS = /^(password|passwd|cvv|cvc|pin|token|secret|authorization|apikey|api_key|number|cardnumber|pan)$/i;
// Suite de 13 a 19 chiffres, separes ou non par des espaces / tirets (format d'un PAN)
const PAN_LIKE = /\b(?:\d[ -]?){12,18}\d\b/g;

function maskDigits(match) {
  const digits = match.replace(/\D/g, '');
  return `**** **** **** ${digits.slice(-4)}`;
}

function redact(value, depth = 0) {
  if (depth > 6) return '[DEPTH_LIMIT]';
  if (typeof value === 'string') return value.replace(PAN_LIKE, maskDigits);
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = SENSITIVE_KEYS.test(key) ? '[REDACTED]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function createLogger({ level = process.env.LOG_LEVEL || 'info', write = (line) => process.stdout.write(`${line}\n`) } = {}) {
  const min = LEVELS[level] ?? LEVELS.info;
  const log = (lvl) => (msg, meta = {}) => {
    if (LEVELS[lvl] < min) return;
    write(JSON.stringify({ ts: new Date().toISOString(), level: lvl, msg: redact(msg), ...redact(meta) }));
  };
  return { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
}

module.exports = { createLogger, redact, logger: createLogger() };
