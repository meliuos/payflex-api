'use strict';

const { ApiError } = require('../errors');
const { getAccountOrThrow, listTransactions } = require('./accountService');

const MONTH_NAMES = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];

function parsePeriod(period) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(period || ''));
  if (!m) throw new ApiError(400, 'INVALID_PERIOD', 'period must be YYYY-MM');
  const year = Number(m[1]);
  const month = Number(m[2]);
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 1));
  return { year, month, start, end, label: `${MONTH_NAMES[month - 1]} ${year}` };
}

function formatAmount(value, currency) {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value).toFixed(2);
  const [int, dec] = abs.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${sign}${grouped},${dec} ${currency}`;
}

function groupByDay(transactions) {
  const days = new Map();
  for (const tx of transactions) {
    const day = tx.at.slice(0, 10);
    if (!days.has(day)) days.set(day, { day, debits: 0, credits: 0, count: 0 });
    const entry = days.get(day);
    if (tx.amount < 0) entry.debits += tx.amount;
    else entry.credits += tx.amount;
    entry.count += 1;
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

function computeTotals(transactions) {
  let debits = 0;
  let credits = 0;
  let largestDebit = 0;
  let largestCredit = 0;
  for (const tx of transactions) {
    if (tx.amount < 0) {
      debits += tx.amount;
      largestDebit = Math.min(largestDebit, tx.amount);
    } else {
      credits += tx.amount;
      largestCredit = Math.max(largestCredit, tx.amount);
    }
  }
  return {
    debits: Math.round(debits * 100) / 100,
    credits: Math.round(credits * 100) / 100,
    net: Math.round((credits + debits) * 100) / 100,
    largestDebit,
    largestCredit,
  };
}

function buildStatement(accountId, period) {
  const account = getAccountOrThrow(accountId);
  const p = parsePeriod(period);
  const all = listTransactions(accountId);
  const inPeriod = all.filter((tx) => {
    const at = new Date(tx.at);
    return at >= p.start && at < p.end;
  });
  const after = all.filter((tx) => new Date(tx.at) >= p.end);
  const totals = computeTotals(inPeriod);
  const movedAfter = after.reduce((sum, tx) => sum + tx.amount, 0);
  const closingBalance = Math.round((account.balanceCents / 100 - movedAfter) * 100) / 100;
  const openingBalance = Math.round((closingBalance - totals.net) * 100) / 100;
  return {
    accountId,
    owner: account.owner,
    currency: account.currency,
    period: p.label,
    openingBalance,
    closingBalance,
    totals,
    days: groupByDay(inPeriod),
    transactions: inPeriod.length,
  };
}

function toCsv(statement) {
  const lines = ['day;count;debits;credits'];
  for (const d of statement.days) {
    lines.push([d.day, d.count, formatAmount(d.debits, statement.currency), formatAmount(d.credits, statement.currency)].join(';'));
  }
  lines.push(`total;${statement.transactions};${formatAmount(statement.totals.debits, statement.currency)};${formatAmount(statement.totals.credits, statement.currency)}`);
  return lines.join('\n');
}

/** Detection des paiements recurrents (meme montant, au moins 3 occurrences). */
function detectRecurring(transactions, minOccurrences = 3) {
  const byAmount = new Map();
  for (const tx of transactions) {
    if (tx.amount >= 0) continue;
    const key = tx.amount.toFixed(2);
    if (!byAmount.has(key)) byAmount.set(key, []);
    byAmount.get(key).push(tx);
  }
  const recurring = [];
  for (const [amount, items] of byAmount) {
    if (items.length < minOccurrences) continue;
    const dates = items.map((t) => new Date(t.at).getTime()).sort((a, b) => a - b);
    const gaps = dates.slice(1).map((d, i) => (d - dates[i]) / 86400000);
    const avgGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    let frequency = 'IRREGULAR';
    if (avgGap >= 6 && avgGap <= 8) frequency = 'WEEKLY';
    else if (avgGap >= 27 && avgGap <= 32) frequency = 'MONTHLY';
    recurring.push({ amount: Number(amount), occurrences: items.length, frequency, averageGapDays: Math.round(avgGap) });
  }
  return recurring.sort((a, b) => a.amount - b.amount);
}

function annualSummary(accountId, year) {
  const months = [];
  for (let m = 1; m <= 12; m += 1) {
    const period = `${year}-${String(m).padStart(2, '0')}`;
    const st = buildStatement(accountId, period);
    months.push({ period: st.period, net: st.totals.net, transactions: st.transactions });
  }
  const busiest = months.reduce((best, cur) => (cur.transactions > best.transactions ? cur : best), months[0]);
  const net = Math.round(months.reduce((sum, mth) => sum + mth.net, 0) * 100) / 100;
  return { accountId, year, net, busiestMonth: busiest.period, months };
}

module.exports = { parsePeriod, formatAmount, groupByDay, computeTotals, buildStatement, toCsv, detectRecurring, annualSummary };
