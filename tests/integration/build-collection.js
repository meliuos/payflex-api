'use strict';

/**
 * Genere la collection Postman (v2.1) du scenario d'integration PayFlex.
 * Usage : node tests/integration/build-collection.js
 * Le fichier JSON genere est versionne et execute par Newman dans le pipeline.
 */
const fs = require('fs');
const path = require('path');

const json = (body) => ({ mode: 'raw', raw: JSON.stringify(body, null, 2), options: { raw: { language: 'json' } } });

function req(name, method, urlPath, { body, tests }) {
  return {
    name,
    event: [{ listen: 'test', script: { type: 'text/javascript', exec: tests } }],
    request: {
      method,
      header: [{ key: 'Content-Type', value: 'application/json' }],
      url: { raw: `{{baseUrl}}${urlPath}`, host: ['{{baseUrl}}'], path: urlPath.split('/').filter(Boolean) },
      ...(body ? { body: json(body) } : {}),
    },
  };
}

const card = { number: '4111111111111111', expiry: '12/30', cvv: '123' };

const items = [
  req('01 - Health check', 'GET', '/health', {
    tests: [
      "pm.test('statut 200', () => pm.response.to.have.status(200));",
      "pm.test('service UP', () => pm.expect(pm.response.json().status).to.eql('UP'));",
      "pm.test('temps de reponse < 200 ms', () => pm.expect(pm.response.responseTime).to.be.below(200));",
    ],
  }),
  req('02 - Creer le compte emetteur', 'POST', '/api/accounts', {
    body: { owner: 'Alice Martin', currency: 'EUR', initialBalance: 1000 },
    tests: [
      "pm.test('statut 201', () => pm.response.to.have.status(201));",
      'const acc = pm.response.json();',
      "pm.test('contrat du compte', () => { pm.expect(acc).to.include.keys('id','owner','currency','balance','createdAt'); pm.expect(acc.balance).to.eql(1000); });",
      "pm.collectionVariables.set('fromAccountId', acc.id);",
    ],
  }),
  req('03 - Creer le compte beneficiaire', 'POST', '/api/accounts', {
    body: { owner: 'Bob Durand', currency: 'EUR', initialBalance: 0 },
    tests: [
      "pm.test('statut 201', () => pm.response.to.have.status(201));",
      "pm.collectionVariables.set('toAccountId', pm.response.json().id);",
    ],
  }),
  req('04 - Paiement par carte', 'POST', '/api/payments', {
    body: { fromAccountId: '{{fromAccountId}}', toAccountId: '{{toAccountId}}', amount: 150, currency: 'EUR', card },
    tests: [
      "pm.test('statut 201', () => pm.response.to.have.status(201));",
      'const p = pm.response.json();',
      "pm.test('paiement COMPLETED', () => pm.expect(p.status).to.eql('COMPLETED'));",
      "pm.test('commission 1,4 %', () => pm.expect(p.fee).to.eql(2.1));",
      "pm.test('PAN masque (PCI-DSS)', () => { pm.expect(p.card.masked).to.eql('**** **** **** 1111'); pm.expect(pm.response.text()).to.not.include('4111111111111111'); pm.expect(pm.response.text()).to.not.include('cvv'); });",
      "pm.collectionVariables.set('paymentId', p.id);",
    ],
  }),
  req('05 - Lire le paiement', 'GET', '/api/payments/{{paymentId}}', {
    tests: [
      "pm.test('statut 200', () => pm.response.to.have.status(200));",
      "pm.test('meme paiement', () => pm.expect(pm.response.json().id).to.eql(pm.collectionVariables.get('paymentId')));",
    ],
  }),
  req('06 - Solde emetteur debite', 'GET', '/api/accounts/{{fromAccountId}}', {
    tests: ["pm.test('solde = 1000 - 150 - 2,10', () => pm.expect(pm.response.json().balance).to.eql(847.9));"],
  }),
  req('07 - Solde beneficiaire credite', 'GET', '/api/accounts/{{toAccountId}}', {
    tests: ["pm.test('solde = 150', () => pm.expect(pm.response.json().balance).to.eql(150));"],
  }),
  req('08 - Historique des transactions', 'GET', '/api/accounts/{{fromAccountId}}/transactions', {
    tests: [
      "pm.test('statut 200', () => pm.response.to.have.status(200));",
      "pm.test('une transaction DEBIT', () => { const b = pm.response.json(); pm.expect(b.count).to.eql(1); pm.expect(b.items[0].type).to.eql('DEBIT'); });",
    ],
  }),
  req('09 - Fonds insuffisants', 'POST', '/api/payments', {
    body: { fromAccountId: '{{fromAccountId}}', toAccountId: '{{toAccountId}}', amount: 5000, currency: 'EUR' },
    tests: [
      "pm.test('statut 422', () => pm.response.to.have.status(422));",
      "pm.test('code INSUFFICIENT_FUNDS', () => pm.expect(pm.response.json().error.code).to.eql('INSUFFICIENT_FUNDS'));",
    ],
  }),
  req('10 - Carte invalide (Luhn)', 'POST', '/api/payments', {
    body: { fromAccountId: '{{fromAccountId}}', toAccountId: '{{toAccountId}}', amount: 10, currency: 'EUR', card: { ...card, number: '4111111111111112' } },
    tests: [
      "pm.test('statut 400', () => pm.response.to.have.status(400));",
      "pm.test('detail card number', () => pm.expect(pm.response.json().error.details).to.include('card number is invalid'));",
    ],
  }),
  req('11 - Montant negatif', 'POST', '/api/payments', {
    body: { fromAccountId: '{{fromAccountId}}', toAccountId: '{{toAccountId}}', amount: -20, currency: 'EUR' },
    tests: ["pm.test('statut 400', () => pm.response.to.have.status(400));"],
  }),
  req('12 - Compte inconnu', 'GET', '/api/accounts/ACC-0000', {
    tests: [
      "pm.test('statut 404', () => pm.response.to.have.status(404));",
      "pm.test('code ACCOUNT_NOT_FOUND', () => pm.expect(pm.response.json().error.code).to.eql('ACCOUNT_NOT_FOUND'));",
    ],
  }),
];

const collection = {
  info: {
    name: 'PayFlex API - Scenario d\'integration',
    description: 'Contrat d\'API et flux de donnees : comptes, paiement par carte, soldes, cas d\'erreur.',
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  item: items,
  variable: [
    { key: 'fromAccountId', value: '' },
    { key: 'toAccountId', value: '' },
    { key: 'paymentId', value: '' },
  ],
};

fs.writeFileSync(path.join(__dirname, 'payflex.postman_collection.json'), `${JSON.stringify(collection, null, 2)}\n`);
console.log(`Collection ecrite : ${items.length} requetes`);
