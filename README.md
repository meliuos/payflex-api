# PayFlex API - Pipeline CI/CD intelligent

API REST de services financiers (Node.js / Express) servant de support au TP
**« Pipeline CI/CD intelligent & analyse de qualité / risque applicatif »**.

Le pipeline GitHub Actions ([.github/workflows/main.yml](.github/workflows/main.yml)) enchaîne :

| # | Job | Outil | Quality Gate |
| --- | --- | --- | --- |
| 1 | Confidentialité (code, config, historique Git) | Gitleaks | Taux de confidentialité = 100 % |
| 2 | Tests unitaires + couverture | Jest | 0 test en échec ; couverture ≥ 80 % (warning 70-80 %, critique < 70 %) |
| 3 | Analyse statique | SonarQube Community | 0 bug bloquant / vulnérabilité ; code smells = warning |
| 4 | Build image + scan de l'artefact | Docker + Gitleaks | Taux de confidentialité = 100 % |
| 5 | Tests d'intégration (conteneur éphémère) + scan des logs | Newman + Gitleaks | 0 assertion en échec ; 100 % |
| 6 | Tests de performance | k6 | p95 < 200 ms et erreurs < 1 % (warning jusqu'à 500 ms / 2 %, critique au-delà) |
| 7 | Déploiement staging | - | uniquement si aucun Quality Gate critique |
| 8 | Rapport d'analyse & incident | `scripts/quality-gate.js report` | toujours exécuté |

Une erreur **critique** fait échouer le job : grâce aux dépendances `needs`, tous les jobs
suivants sont annulés (fail fast) et le déploiement n'a pas lieu. Une erreur **non critique**
produit une annotation `warning` et le pipeline continue.

Seuils : [quality-gate.config.json](quality-gate.config.json) · règles de détection : [.gitleaks.toml](.gitleaks.toml)

## Endpoints

| Méthode | Route | Description |
| --- | --- | --- |
| GET | `/health` | état du service |
| POST | `/api/accounts` | créer un compte (`owner`, `currency`, `initialBalance`) |
| GET | `/api/accounts/:id` | lire un compte |
| GET | `/api/accounts/:id/transactions` | historique |
| POST | `/api/payments` | paiement (`fromAccountId`, `toAccountId`, `amount`, `currency`, `card?`) |
| GET | `/api/payments/:id` | lire un paiement |

Le numéro de carte n'est jamais stocké ni journalisé : seul `**** **** **** 1234` est conservé.

## Lancer en local

```bash
npm ci
npm start                       # API sur http://localhost:3000
npm run test:unit               # Jest + couverture
npm run test:integration        # Newman (API démarrée)
k6 run tests/performance/load-test.js
gitleaks git . --config .gitleaks.toml
```

## Branches de démonstration

| Branche | Scénario | Résultat attendu |
| --- | --- | --- |
| `main` | code nominal | ✅ pipeline vert, déploiement |
| `demo/coverage-warning` | module non testé (couverture ~75 %) | ⚠️ avertissement, déploiement quand même |
| `demo/perf-regression` | appel anti-fraude bloquant de 600 ms | ❌ arrêt au job k6 (p95 > 500 ms) |
| `demo/data-leak` | secrets + numéros de carte commités | ❌ arrêt au job Gitleaks (taux 0 %) |
