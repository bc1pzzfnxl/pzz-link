# CI/CD Cloudflare — pzz-link (cf 1.4.0 + Workers Builds)


**État au 2026-12-29 : le Worker de production `pzz-link` est déployé sur `pzz-link.bc1pzzfnxl.com`. Workers Builds est connecté au dépôt GitHub (`main`, root `/cloudflare`, paths `cloudflare/**` et `public/**`) et déploie automatiquement à chaque push. Les workflows de ce dossier restent des modèles de secours/validation, non copiés dans `.github/workflows/` pour éviter un double déploiement.**
Périmètre de ce dossier : CI/CD, secrets, migrations D1 séparées, previews,
Custom Domains, transition DuckDNS et rollback. **Staging uniquement : la
preview `staging` est déployée sur `workers.dev` avec D1 `pzz-link-preview`,
R2 `pzz-link-images-preview`, un seed synthétique et un secret hors dépôt.
Aucun déploiement prod, aucune modification DNS/Pi, aucun push.** Les détails
DNS/transition et l'audit complet sont dans [`../docs/ci-dns.md`](../docs/ci-dns.md).

## 1. Décision et état vérifié

- **Cible principale : un Worker `pzz-link`** construit avec `cf` 1.4.0 +
  `@cloudflare/vite-plugin`, déployé par **Workers Builds** (root directory
  `/cloudflare`), exposé sur le Custom Domain `pzz-link.bc1pzzfnxl.com` :
  - `/` : viewer public read-only ;
  - `/mcp` : MCP public read-only (9 outils) ;
  - `/mcp-private` : MCP privé (18 outils, bearer token, write gate).
- **Pourquoi un seul Worker** : un seul `cloudflare.config.ts`, un seul build,
  un seul jeu de bindings/secrets, previews et rollback uniques ; `/mcp` et
  `/mcp-private` sont routés par le code, sans Workers Routes à maintenir.
- **Variante 2 Workers (archivée)** : les tracks `cloudflare/web` et
  `cloudflare/mcp` avaient leurs propres `wrangler.toml` (`pzz-link-web`,
  `pzz-link-mcp`). Ils sont désormais archivés sous
  `cloudflare/legacy/web.wrangler.toml` et
  `cloudflare/legacy/mcp.wrangler.toml` ; aucun `wrangler.toml` actif n'est
  présent dans `cloudflare/web` ou `cloudflare/mcp`. La variante 2 Workers
  reste décrite pour mémoire dans `../docs/ci-dns.md` §Variante 2 Workers.
- **Conflit Wrangler vs cf (résolu)** : les configs Wrangler archivées portent
  un nom non actif (`*.wrangler.toml`), donc cf et Workers Builds utilisent
  bien `cloudflare.config.ts`.
- **Audit** : dépôt public ; workflows existants `ci.yml` et `wish-lock.yml`
  conservés ; `cf` 1.4.0 installé ; `cf` exige Node >= 22.19 et **ne supporte
  pas Bun** pour charger `cloudflare.config.ts` ; zone `bc1pzzfnxl.com` active
  en plan Free Website ; 4 Workers existants (apex, `eurometrics`, `gule`,
  `pzz-tracker`) à préserver ; `pzz-link.bc1pzzfnxl.com` libre ; Worker
  `pzz-link` en **preview uniquement** (aucune deployment prod, aucun domaine) ;
  D1 `pzz-cms` et R2 `pzz-cms-media` hors périmètre ; D1 `pzz-link-preview` et
  R2 `pzz-link-images-preview` créés pour le staging ; abonnements visibles via
  cf : `r2_paid`, `teams_free` (pas de Workers Paid visible) ; minutes Workers
  Builds non épuisées.

## 2. Layout cible

```text
cloudflare/
  cloudflare.config.ts        # copie de ci/cloudflare.config.example.ts
  package.json                # copie de ci/package.example.json
  bun.lock                    # généré par bun install (Bun 1.5.0)
  vite.config.ts              # copie de ci/vite.config.example.ts
  src/index.ts                # entrée unique : /, /mcp, /mcp-private, /healthz
  tests/routing.test.ts       # tests routage 1 Worker + MCP + write gate
  d1/migrations/              # migrations D1 (track D1)
  web/                        # code viewer (track web)
  mcp/                        # code MCP (track mcp)
  legacy/                     # web.wrangler.toml + mcp.wrangler.toml archivés
  ci/                         # ce dossier (workflows, exemples, préflight)
  docs/ci-dns.md              # DNS, transition, rollback, audit
```

Le `packageManager` de `cloudflare/package.json` doit rester **identique** à
celui de la racine (`bun@1.5.0`) : Workers Builds lit les deux `package.json`
quand le root directory est un sous-dossier. L'installation automatique des
dépendances se fait dans le root directory (`/cloudflare`), d'où la présence
obligatoire de `cloudflare/package.json` + `cloudflare/bun.lock`.

## 3. Fichiers livrés

| Fichier | Rôle |
| --- | --- |
| `ci/cloudflare.config.example.ts` | Squelette `cloudflare.config.ts` (D1/R2/Assets, `runWorkerFirst` pour `/mcp*` et `/mcp-private*`, `isPreview`, Custom Domain, secret). Validé avec `cf workers types`, `cf build` et `cf deploy --prebuilt --dry-run` (cf 1.4.0). |
| `ci/vite.config.example.ts` | Squelette Vite + plugin Cloudflare, `publicDir: "../public"`. Testé : les assets sortent dans `assets/` et sont servis à `/`. |
| `ci/package.example.json` | Dépendances/scripts du projet `cloudflare/` (`cf` 1.4.0 épinglé, plugin Vite, Bun 1.5.0, `bun-types`, scripts `test`/`typecheck`). |
| `ci/workflows/cloudflare-pr.yml` | Validation PR sans secret (build + dry-run + tests), compatible forks. |
| `ci/workflows/cloudflare-main.yml` | Validation main ; déploiement Actions seulement si `CF_DEPLOY_VIA_ACTIONS=true`. |
| `ci/workflows/cloudflare-preview.yml` | Fallback previews/cleanup Actions, seulement si `CF_PREVIEWS_VIA_ACTIONS=true`. |
| `ci/workflows/cloudflare-d1-migrate.yml` | Migrations D1 manuelles séparées (preview/production, environnement protégé, bookmark Time Travel). |
| `ci/preflight.sh` | Contrôles **read-only** : outils, auth, minutes Builds, abonnements, zone, DNS, D1/R2/Worker, migrations. |
| `docs/ci-dns.md` | Audit, DNS/Custom Domains, redirect DuckDNS via NPM, rollback, quotas, checklist dashboard, risques. |

## 4. Commandes (depuis `cloudflare/`)

```sh
# Installation (Bun 1.5.0, lockfile séparé)
bun install --frozen-lockfile

# Typecheck et tests du Worker unique (bun-types en devDependency)
bun run typecheck
bun run test

# Validation de la config + types de bindings
./node_modules/.bin/cf workers types

# Build production (aucun credential)
./node_modules/.bin/cf build

# Validation de déploiement sans credential (PR/fork)
./node_modules/.bin/cf deploy --prebuilt --dry-run

# Déploiement production (Workers Builds ou fallback Actions)
./node_modules/.bin/cf deploy --prebuilt --no-provision

# Preview (nom = branche par défaut ; en CI, forcer pr-<num>)
./node_modules/.bin/cf previews deploy --preview-name pr-123
# Secret de preview (fichier hors dépôt, chmod 600) :
./node_modules/.bin/cf previews deploy --preview-name pr-123 --secrets-file /chemin/hors/repo/preview.env
./node_modules/.bin/cf previews delete pr-123 --worker pzz-link --force

# D1 (l'ID de base est obligatoire, jamais le nom/binding)
./node_modules/.bin/cf d1 migrations list  <DB_ID> --dir d1/migrations
./node_modules/.bin/cf d1 migrations apply <DB_ID> --dir d1/migrations
./node_modules/.bin/cf d1 migrations create "add column" --dir d1/migrations
./node_modules/.bin/cf d1 time-travel get-bookmark <DB_ID>
./node_modules/.bin/cf d1 time-travel restore <DB_ID> --bookmark <BOOKMARK>

# Rollback Worker
./node_modules/.bin/cf workers deployments list --worker pzz-link
./node_modules/.bin/cf workers deployments create --worker pzz-link \
  --strategy percentage --versions '[{"version_id":"<VERSION_ID>","percentage":100}]'

# Workers Builds / DNS (lecture)
./node_modules/.bin/cf builds limits get
./node_modules/.bin/cf builds workers get "$(./node_modules/.bin/cf workers get pzz-link | jq -er '.id')"
./node_modules/.bin/cf dns records list --zone bc1pzzfnxl.com --name pzz-link.bc1pzzfnxl.com

# Préflight read-only complet
./cloudflare/ci/preflight.sh
```

`npx cf ...` est équivalent. **Ne jamais utiliser `bunx cf`** : `cf` exige Node
et échoue sur Bun (`cloudflare.config.ts loading is not supported on Bun`).
`--no-provision` évite qu'un binding sans ID fasse créer une ressource D1/R2 par
surprise.

## 5. Workers Builds (dashboard > Worker > Settings > Build)

| Réglage | Valeur |
| --- | --- |
| Git repository | `bc1pzzfnxl/pzz-link` |
| Production branch | `main` |
| Root directory | `/cloudflare` |
| Build command | **vide** (le deploy/preview construit une seule fois) |
| Deploy command | `./node_modules/.bin/cf deploy --no-provision` |
| Preview command | `./node_modules/.bin/cf previews deploy` |
| Preview builds | activé |
| Watch paths — include | `cloudflare/*`, `public/*` |
| Watch paths — exclude | `cloudflare/docs/*`, `cloudflare/ci/*` |
| Build variables/secrets | aucun requis (les secrets runtime sont séparés) |

`public/*` est inclus car le build Vite lit `../public` ; `cloudflare/docs/*` et
`cloudflare/ci/*` sont exclus pour économiser les minutes (3 000/mois, 1 build
concurrent sur le plan Free). Vérifier les réglages avec :

```sh
worker_tag=$(cf workers get pzz-link | jq -er '.id')
cf builds workers get "$worker_tag"
```

Mise à jour possible via `cf` (vérifier ensuite avec `get`) :

```sh
cf builds workers edit "$worker_tag" \
  --production-settings-root-directory /cloudflare \
  --production-settings-build-caching-enabled true \
  --production-settings-deploy-command './node_modules/.bin/cf deploy --no-provision' \
  --production-settings-path-includes 'cloudflare/*' \
  --production-settings-path-includes 'public/*' \
  --production-settings-path-excludes 'cloudflare/docs/*' \
  --production-settings-path-excludes 'cloudflare/ci/*' \
  --previews-enabled true \
  --previews-base-config-root-directory /cloudflare \
  --previews-base-config-build-caching-enabled true \
  --previews-base-config-deploy-command './node_modules/.bin/cf previews deploy' \
  --previews-base-config-path-includes 'cloudflare/*' \
  --previews-base-config-path-includes 'public/*' \
  --previews-base-config-path-excludes 'cloudflare/docs/*' \
  --previews-base-config-path-excludes 'cloudflare/ci/*'
```

Si un build command est déjà enregistré (ex. `npx wrangler deploy`), le vider
dans le dashboard puis vérifier avec `cf builds workers get`.

### Base path monorepo : vérifié

Test local avec cf 1.4.0 dans un projet imbriqué `monorepo/cloudflare/`
(`package.json` racine Bun + sous-projet cloudflare) :

- `cf build` lancé depuis `cloudflare/` écrit `.cloudflare/output/v1/` dans
  `cloudflare/`, avec `assets/style.css` et `bundle/index.js` ;
- `cf deploy --prebuilt --dry-run` lit les assets depuis
  `.../cloudflare/.cloudflare/output/v1/workers/default/assets` ;
- aucun préfixe `/cloudflare` n'apparaît dans les assets ou les URLs ; le
  Worker est servi à la racine de son hostname.

Conclusion : **Workers Builds gère le base path monorepo via le root directory
`/cloudflare`** ; il n'y a rien à « supprimer » et aucun fallback GitHub Actions
n'est nécessaire pour ce motif. Le seul `basePath` existant est
`worker.assets.basePath` (préfixe d'URL optionnel), qu'on ne définit pas ici.
GitHub Actions reste en validation/fallback (ci-dessous).

## 6. GitHub Actions

Les workflows sont **préparés dans `cloudflare/ci/workflows/`** (pas encore dans
`.github/workflows/`). Les copier quand `cloudflare/package.json`,
`cloudflare/bun.lock`, `cloudflare/vite.config.ts` et
`cloudflare/cloudflare.config.ts` existent :

```sh
cp cloudflare/ci/workflows/cloudflare-*.yml .github/workflows/
```

- `cloudflare-pr.yml` : `pull_request` → `bun install --frozen-lockfile`,
  `bun run typecheck`, `bun run test`, `cf workers types`, `cf build`,
  `cf deploy --prebuilt --dry-run`. **Aucun secret** : fonctionne pour les
  forks.
- `cloudflare-main.yml` : `push main` → même validation ; le déploiement
  Actions n'a lieu que si la variable de dépôt `CF_DEPLOY_VIA_ACTIONS=true`
  (désactivée par défaut, car Workers Builds déploie `main`). Ne pas activer
  sans déconnecter Workers Builds, sinon double déploiement.
- `cloudflare-preview.yml` : fallback uniquement si
  `CF_PREVIEWS_VIA_ACTIONS=true` ; crée `pr-<num>` et le supprime à la fermeture
  de la PR. Les previews normales sont créées par Workers Builds, qui commente
  l'URL sur la PR.
- `cloudflare-d1-migrate.yml` : `workflow_dispatch` seulement (voir §9).

Les workflows existants `ci.yml` et `wish-lock.yml` ne sont pas modifiés. Le
dépôt étant public, les minutes GitHub Actions standard sont gratuites.

## 7. Secrets et variables

### GitHub (repository secrets / variables)

| Nom | Type | Usage |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | secret | Déploiement/preview Actions : Workers Scripts Edit (ou Workers Editor), Workers Routes Edit sur la zone `bc1pzzfnxl.com`, Workers R2 Storage Edit, Account Settings Read, User Details Read, Memberships Read. |
| `CLOUDFLARE_D1_API_TOKEN` | secret | Migrations D1 uniquement : D1 Edit, Account Settings Read. |
| `CLOUDFLARE_ACCOUNT_ID` | secret | Compte Cloudflare. |
| `PZZ_LINK_D1_PROD_ID` | variable | ID de la base D1 de production (pas un secret). |
| `PZZ_LINK_D1_PREVIEW_ID` | variable | ID de la base D1 de preview (pas un secret). |
| `CF_DEPLOY_VIA_ACTIONS` | variable | `false` par défaut ; `true` seulement pour le fallback déploiement. |
| `CF_PREVIEWS_VIA_ACTIONS` | variable | `false` par défaut ; `true` seulement pour le fallback previews. |

Environnements GitHub : `preview` (optionnel) et `production` avec **required
reviewers** pour la migration D1 de production.

Créer les secrets sans jamais les écrire dans le chat ou le dépôt :

```sh
gh secret set CLOUDFLARE_API_TOKEN
gh secret set CLOUDFLARE_D1_API_TOKEN
gh secret set CLOUDFLARE_ACCOUNT_ID
gh variable set PZZ_LINK_D1_PROD_ID --body '<ID>'
gh variable set PZZ_LINK_D1_PREVIEW_ID --body '<ID>'
gh variable set CF_DEPLOY_VIA_ACTIONS --body 'false'
gh variable set CF_PREVIEWS_VIA_ACTIONS --body 'false'
```

### Cloudflare (runtime, jamais dans le dépôt)

| Secret | Où | Remarque |
| --- | --- | --- |
| `MCP_PRIVATE_TOKEN` | Worker > Settings > Variables and Secrets ; Previews Base ou `cf previews deploy --secrets-file` pour les previews | Requis par `/mcp-private` ; sans valeur → 503 fail-closed. |
| `MCP_PRIVATE_TOKEN_PREVIOUS` | idem, temporaire | Fenêtre de rotation : déclarer aussi `MCP_PRIVATE_TOKEN_PREVIOUS: bindings.secret()` dans `cloudflare.config.ts`, poser l'ancien token, mettre à jour les clients, puis retirer le binding et le secret. |

Ne jamais réutiliser le token de production pour une preview. Le token de build
Workers Builds est généré par Cloudflare (ou un token utilisateur dédié) ; en
cas de token « stale », le régénérer dans Settings > Build. Les tokens OAuth
interactifs (`cf auth login`) restent locaux, jamais en CI.

## 8. Previews isolées

- `isPreview` dans `cloudflare.config.ts` sélectionne
  `pzz-link-preview` (D1) et `pzz-link-images-preview` (R2) : une preview ne
  touche jamais les données de production.
- Toutes les previews partagent la base/bucket de preview (plan Free : 10 bases
  D1 max). Une base par PR est possible mais coûteuse à nettoyer ; non retenue
  par défaut. Les données de preview doivent être synthétiques.
- Secrets de preview : définir un `MCP_PRIVATE_TOKEN` distinct dans **Previews
  Base** (dashboard) ou via `cf previews deploy --secrets-file` (fichier hors
  dépôt, chmod 600). `MCP_WRITE_ENABLED=false` par défaut.
- URLs : `workers.dev` (`<preview>-pzz-link.<subdomain>.workers.dev`) grâce à
  `previewUrls: true` (avec `workersDev: false`, la production reste sur le
  Custom Domain ; passer `workersDev: true` temporairement seulement pour un
  test production avant le Custom Domain). Les previews sur Custom Domain sont
  désactivées (`previews: false`) pour éviter un certificat wildcard/ACM payant.
  Les URLs de preview sont publiques par défaut : pas de données de prod,
  Cloudflare Access optionnel, `X-Robots-Tag: noindex` automatique sur
  workers.dev.
- Migrations : appliquer les migrations à la base de preview **avant** de
  déployer la preview (`cf previews deploy` ne migre pas).
- Nettoyage : activer l'auto-suppression des previews Workers Builds à la
  suppression de branche ; le workflow fallback supprime `pr-<num>` à la
  fermeture. La base D1 de preview persiste (à réinitialiser/reseeder si besoin).

## 9. Migrations D1 séparées

- Bases : `pzz-link` (prod) et `pzz-link-preview` (preview) ; migrations dans
  `cloudflare/d1/migrations/` (`0001_schema.sql`, `0002_indexes.sql`).
- `cf d1 migrations apply|list <DB_ID> --dir d1/migrations` exige l'**ID** de
  base (pas le nom ni le binding) ; `cf d1 migrations create "..." --dir
  d1/migrations` crée le fichier suivant.
- Workflow `cloudflare-d1-migrate.yml` : **manuel uniquement**, jamais sur
  merge. `target=preview` ou `production` ; la prod passe par l'environnement
  GitHub `production` (required reviewers) et sauvegarde un bookmark Time
  Travel avant application (artefact 30 jours).
- Ordre de déploiement : migration additive compatible → déploiement Worker ;
  suppression destructive → après que le Worker ne lit plus la colonne. Un
  rollback Worker doit rester compatible avec le schéma D1 en place.
- Rollback D1 : `cf d1 time-travel restore <DB_ID> --bookmark <BOOKMARK>` (7
  jours sur le plan Free), à tester d'abord sur preview ; sinon migration
  corrective forward. Les migrations D1 ne sont pas annulées automatiquement.

## 10. Quotas plan Free (à surveiller)

| Produit | Limites Free |
| --- | --- |
| Workers | 100 000 requêtes/jour, 10 ms CPU/requête, 128 Mo, 50 sous-requêtes, 100 Workers, 20 000 fichiers d'assets/version, 64 variables/Worker. |
| D1 | 10 bases/compte, 500 Mo/base, 5 Go au total, 5 M lignes lues/jour, 100 000 lignes écrites/jour, 1 000 requêtes/Worker invocation, Time Travel 7 jours. |
| R2 | 10 Go-mois, 1 M opérations Class A/mois, 10 M Class B/mois (egress gratuit). |
| Workers Builds | 3 000 minutes/mois, **1 build concurrent**, timeout 20 min, 2 vCPU/8 Go, 64 variables, logs 90 jours. |
| Workers Logs | 0,5 Go/jour d'ingestion, rétention 7 jours (optionnel ; non activé dans le squelette). |

Le compte a un abonnement `r2_paid` visible : R2 est activé avec le free tier
inclus, mais tout dépassement est facturable. Décision staging : le bucket
`pzz-link-images-preview` est créé et vide ; l'usage R2 du compte est de
40 objets / ~2,85 Mo (bucket existant `pzz-cms-media`), sous le free tier
(10 Go-mois). Aucun dépassement ni option payante activée ; à surveiller avant
la prod (voir `../docs/ci-dns.md` §Risques).

## 11. Rollback (résumé)

- **Worker** : dashboard > Deployments > Rollback, ou `cf workers deployments
  list` puis `cf workers deployments create` avec l'ancien `version_id` à 100 %.
  Limite : 100 versions récentes, rétention 30 jours, bindings D1/R2 toujours
  présents, schéma D1 compatible.
- **D1** : bookmark Time Travel avant migration ; restauration en place (7 jours
  Free) ; tester sur preview.
- **DNS/NPM** : remettre le proxy host NPM du viewer vers `100.110.149.90:8080`
  (le DuckDNS et le service Pi restent en place) ; pour un rollback complet,
  remettre les clients MCP sur l'ancienne URL DuckDNS. Détail et séquence dans
  `../docs/ci-dns.md`.

## 12. Checklist dashboard, risques et prochaines étapes

Voir `../docs/ci-dns.md` pour la checklist détaillée (plan Workers Free,
abonnement R2, zone/DNS, Workers Builds, D1/R2, secrets, Custom Domain, NPM,
environnements GitHub) et les risques. Prochaines étapes immédiates :

1. **Fait** : intégration dans une entrée unique + `cloudflare/package.json` +
   `vite.config.ts` + `cloudflare.config.ts` ; `wrangler.toml` archivés dans
   `cloudflare/legacy/` ; `.cloudflare/` ignoré ; `runWorkerFirst` configuré
   pour `/mcp*` et `/mcp-private*`.
2. **Staging (fait)** : D1 `pzz-link-preview` et R2
   `pzz-link-images-preview` créés ; migrations preview appliquées ; seed
   synthétique 5/10/7 importé ; preview `staging` déployée sur `workers.dev`
   avec secret de preview hors dépôt. La prod (`pzz-link`, `pzz-link-images`,
   Custom Domain) reste hors périmètre.
3. **Secret preview fait** (`cf previews deploy --secrets-file`, fichier hors
   dépôt 600) ; **reste** : secret prod, secrets/variables GitHub et
   environnements `preview`/`production`.
4. Copier les workflows dans `.github/workflows/` ; connecter Workers Builds
   (root directory `/cloudflare`) ; vérifier build + preview sur une PR.
5. Déployer (éventuellement avec `workersDev: true` temporaire, ou via une
   preview), tester viewer + `/mcp` + `/mcp-private` avec de vrais clients,
   puis attacher `pzz-link.bc1pzzfnxl.com` et remettre `workersDev: false`.
6. Basculer le redirect NPM du viewer, mettre à jour les clients MCP privés,
   surveiller, puis désactiver l'ancien proxy MCP. Garder le rollback prêt.