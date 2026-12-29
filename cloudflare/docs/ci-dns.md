# CI/CD, DNS et transition — pzz-link vers Cloudflare Workers

- Date de l'audit : 2026-12-26 (CET)
- Périmètre : CI/CD, DNS, Custom Domains, transition DuckDNS/NPM, rollback.
- **Staging uniquement : preview `staging` déployée sur `workers.dev` (D1
  `pzz-link-preview`, R2 `pzz-link-images-preview`, seed synthétique, secret
  hors dépôt) ; aucun déploiement prod, aucune modification DNS/Pi, aucun push,
  aucun secret écrit dans le dépôt ou le chat.** Les commandes de production de
  ce document restent des procédures à exécuter après validation.
- Décisions de référence : Workers + D1/R2 ; `cf` 1.4.0 ; Workers Builds ;
  migrations D1 séparées ; plan Free uniquement (pas de Paid/pay-as-you-go/
  debit) ; dépôt existant, code sous `cloudflare/` ; public `/mcp`, privé
  `/mcp-private` ; redirect DuckDNS temporaire via NPM pour le viewer ; MCP
  privé = clients mis à jour (pas de 301).

## 1. Audit de l'existant

### Dépôt et outillage

- Dépôt public `bc1pzzfnxl/pzz-link`, branche `main`, code Bun/Hono existant
  (`src/`, `tests/`, `public/`), workflows existants `.github/workflows/ci.yml`
  (typecheck, lint, tests, `lat:check`) et `wish-lock.yml` — conservés tels
  quels.
- `package.json` racine : `packageManager: bun@1.5.0`, `"type": "module"`,
  scripts `check`, `test`, etc. Les workflows existants utilisent Bun 1.5.0.
- `cf` 1.4.0 installé (`~/.local/bin/cf`), Node local 22.23.2. `cf` exige
  Node >= 22.19 et **refuse Bun** pour charger `cloudflare.config.ts`
  (`cloudflare.config.ts loading is not supported on Bun`). Les commandes CI
  doivent donc être `npx cf` / `./node_modules/.bin/cf`, jamais `bunx cf`.
- `cf` 1.4.0 fournit `cf build`, `cf deploy`, `cf previews deploy|delete`,
  `cf workers types`, `cf workers deployments`, `cf workers versions`,
  `cf d1 migrations list|apply|create`, `cf d1 time-travel`, `cf builds ...`,
  `cf dns records ...`, `cf accounts subscriptions get`, `cf builds limits get`.
- Workers Builds Free : 3 000 minutes/mois, **1 build concurrent**, timeout
  20 min, 2 vCPU / 8 Go, 64 variables, logs 90 jours. `cf builds limits get`
  répond `has_reached_build_minutes_limit=false` (rafraîchissement
  2026-12-31T23:59:59.999Z) ; le nombre de minutes restantes n'est pas exposé
  par cette commande (dashboard).

### Compte Cloudflare, zone et DNS (lecture seule)

- Zone `bc1pzzfnxl.com` : `status=active`, plan **Free Website**.
- Enregistrements existants (5) :
  - `TXT bc1pzzfnxl.com` (vérification Google) ;
  - `AAAA bc1pzzfnxl.com`, `AAAA eurometrics.bc1pzzfnxl.com`,
    `AAAA gule.bc1pzzfnxl.com`, `AAAA pzz-tracker.bc1pzzfnxl.com` : tous
    `proxied=true`, `content=100::`, avec `meta.origin_worker_id` → ce sont des
    **Workers existants**, pas des origines Pi. **Ne pas les modifier.**
- `pzz-link.bc1pzzfnxl.com` : aucun enregistrement existant → disponible pour un
  Custom Domain (Cloudflare créera le DNS et le certificat).
- Worker `pzz-link` : présent en **preview uniquement** (`deployed_on=null`,
  aucun domaine, aucune deployment prod) ; preview `staging` sur
  `https://staging-pzz-link.bc1pzzfnxl.workers.dev`.
- D1 existant : `pzz-cms` (hors périmètre) et `pzz-link-preview` (staging,
  migrations + seed synthétique 5/10/7). La base prod `pzz-link` reste à créer.
  R2 existant : `pzz-cms-media` (hors périmètre) et
  `pzz-link-images-preview` (staging, vide). Le bucket prod `pzz-link-images`
  reste à créer.
- Abonnements visibles via `cf accounts subscriptions get` : `r2_paid`
  (R2 Paid) et `teams_free` (Teams Free Base). **Aucun abonnement Workers Paid
  visible.** Le plan Workers Free lui-même n'apparaît pas dans les
  subscriptions : il faut le confirmer dans le dashboard (Workers & Pages >
  Plans). Contrairement à l'hypothèse « abonnements non lisibles par cf », cf
  les liste ; c'est le plan Free qui n'y figure pas.
- `r2_paid` signifie que R2 est activé avec le free tier inclus (10 Go-mois,
  1 M Class A, 10 M Class B), mais tout dépassement est facturable. Décision
  staging : le bucket `pzz-link-images-preview` a été créé et reste vide
  (0 objet) ; l'usage R2 du compte est de 40 objets / ~2,85 Mo (bucket existant
  `pzz-cms-media`), très en dessous du free tier. Aucun dépassement ni option
  payante activée ; le point reste à surveiller avant la prod.

### État actuel DuckDNS / NPM / Pi

- Service Pi : systemd user `pzz-link`, écoute sur l'IP tailnet
  `100.110.149.90` (viewer `:8080`, MCP privé `:8090`, MCP public désactivé).
- NPM (conteneur `nginx-proxy-manager`) termine TLS avec des certificats
  Let's Encrypt DNS-01 DuckDNS et proxifie :
  - `https://pzz-link.bc1pzzfnxl.duckdns.org` → `100.110.149.90:8080`
    (viewer) ;
  - `https://pzz-link-mcp.bc1pzzfnxl.duckdns.org/mcp` → `100.110.149.90:8090`
    (MCP privé).
- Les anciens vhosts `faved*` et leurs certificats ont été supprimés lors du
  cutover du 2026-12-24.
- Hermes pointe encore le MCP privé sur
  `https://pzz-link-mcp.bc1pzzfnxl.duckdns.org/mcp` (config
  `mcp_servers.pzz_link.url` + token dans `.env`). Un changement d'URL exige
  une mise à jour de la config et un redémarrage du gateway (hors périmètre de
  cette tâche).
- Le DuckDNS `pzz-link.bc1pzzfnxl.duckdns.org` pointe vers l'IP publique du Pi
  (mise à jour par `duckdns-update.sh`) ; NPM reçoit le trafic et renouvelle
  les certificats via DNS-01. **Un enregistrement DNS ne fait pas de redirect
  HTTP** : le 301 viewer doit être fait dans NPM.

### Architecture cible et écart avec les tracks

- Cible principale de ce dossier : **un Worker `pzz-link`** construit par `cf`
  1.4.0 (`cloudflare/cloudflare.config.ts`, root directory `/cloudflare`),
  servant `/`, `/mcp`, `/mcp-private`, avec Custom Domain
  `pzz-link.bc1pzzfnxl.com` et previews `workers.dev` isolées.
- Les tracks `cloudflare/web` et `cloudflare/mcp` avaient produit des scaffolds
  **Wrangler** séparés (`pzz-link-web`, `pzz-link-mcp`). Ces fichiers sont
  désormais archivés sous `cloudflare/legacy/web.wrangler.toml` et
  `cloudflare/legacy/mcp.wrangler.toml` (noms non actifs) ; aucun
  `wrangler.toml` actif ne subsiste dans `cloudflare/web` ou `cloudflare/mcp`.
- La cible retenue est **un seul Worker `pzz-link`** : `cloudflare/src/index.ts`
  importe `handleMcpRequest`/`mcpHealth` et `createWebApp`, et route `/healthz`,
  `/mcp`, `/mcp-private` puis le viewer. Aucun Workers Route n'est nécessaire.
- La variante 2 Workers est archivée en §7 ; elle n'est plus la cible.

## 2. Layout `cloudflare/` et configuration

```text
cloudflare/
  cloudflare.config.ts        # copie de ci/cloudflare.config.example.ts
  package.json                # copie de ci/package.example.json
  bun.lock                    # généré par bun install (Bun 1.5.0)
  vite.config.ts              # copie de ci/vite.config.example.ts
  src/index.ts                # entrée unique : /, /mcp, /mcp-private, /healthz
  tests/routing.test.ts       # tests du routage 1 Worker (viewer + MCP + write gate)
  d1/migrations/              # 0001_schema.sql, 0002_indexes.sql (track D1)
  web/                        # viewer + images (track web)
  mcp/                        # MCP public/privé (track mcp)
  legacy/                     # web.wrangler.toml + mcp.wrangler.toml archivés
  ci/                         # workflows, exemples, préflight
  docs/ci-dns.md              # ce document
```

Points de configuration validés localement avec cf 1.4.0 :

- `cloudflare.config.ts` (exemple `ci/cloudflare.config.example.ts`) :
  - `worker.name = "pzz-link"`, `entrypoint` unique, `compatibilityDate`
    alignée sur les tracks (`2026-12-01`) ;
  - `workersDev: false` + `previewUrls: true` : la production reste sur le
    Custom Domain, les Preview URLs utilisent `workers.dev` (pas de wildcard
    custom domain/ACM) ; passer `workersDev: true` temporairement pour un test
    production avant le Custom Domain ;
  - `domains: [{ hostname: "pzz-link.bc1pzzfnxl.com", production: true,
    previews: false }]` en production, `[]` en preview ;
  - `assets: { htmlHandling: "none", notFoundHandling: "none",
    runWorkerFirst: ["/mcp", "/mcp/*", "/mcp-private", "/mcp-private/*"] }` :
    les chemins MCP vont directement au Worker avant la couche Assets ;
  - `DB: bindings.d1({ id: isPreview ? PREVIEW_D1_ID : PROD_D1_ID })` ;
  - `IMAGES: bindings.r2({ name: isPreview ? PREVIEW_R2_BUCKET :
    PROD_R2_BUCKET })` ;
  - `ASSETS: bindings.assets()` ;
  - variables viewer + MCP alignées sur les configs archivées
    `cloudflare/legacy/web.wrangler.toml` et
    `cloudflare/legacy/mcp.wrangler.toml` ;
  - `MCP_PRIVATE_TOKEN: bindings.secret()` (valeur hors dépôt).
- `vite.config.ts` (exemple `ci/vite.config.example.ts`) :
  `publicDir: "../public"` + plugin `@cloudflare/vite-plugin`. Testé : le build
  copie `public/style.css` dans `.cloudflare/output/v1/workers/default/assets/`
  et le sert à `/style.css` (aucun préfixe `/cloudflare`).
- `package.json` (exemple `ci/package.example.json`) :
  `"type": "module"`, `"packageManager": "bun@1.5.0"` (identique à la racine),
  `cf` épinglé à `1.4.0`, `@cloudflare/vite-plugin`, `vite`, `typescript`,
  `bun-types`, dépendances `hono`, `@modelcontextprotocol/sdk`, `zod`,
  `fflate` ; scripts `test` (`bun test`) et `typecheck`
  (`tsc --noEmit -p tsconfig.json`).
- `.gitignore` à ajouter (racine ou `cloudflare/.gitignore`) :
  `.cloudflare/`, `.wrangler/`, `.dev.vars*`, `dist/`, `node_modules/`.
- IDs D1/R2 : `PREVIEW_D1_ID` est renseigné avec l'ID de `pzz-link-preview`
  (pas un secret) ; `PROD_D1_ID` reste le placeholder `REPLACE_WITH_PROD_D1_ID`
  tant que la prod n'est pas créée. Les buckets `pzz-link-images-preview`
  (staging) et `pzz-link-images` (prod, à créer) doivent exister avant le
  deploy correspondant.

### Vérification du base path monorepo (Workers Builds)

Test local cf 1.4.0 dans `monorepo/cloudflare/` (racine avec `package.json` Bun
+ sous-projet cloudflare avec son propre `package.json`/`node_modules`) :

- `cf build` depuis `cloudflare/` → `.cloudflare/output/v1/workers/default/`
  avec `bundle/index.js` et `assets/style.css` ;
- `cf deploy --prebuilt --dry-run` → lit les assets dans
  `.../cloudflare/.cloudflare/output/v1/workers/default/assets`, aucun préfixe
  `/cloudflare` ;
- `cf workers types` génère `.cloudflare/types/index.d.ts` sans credential.

Conclusion : **Workers Builds gère le monorepo via le root directory
`/cloudflare`** ; il n'y a pas de base path à supprimer et aucun fallback
GitHub Actions n'est requis pour ce motif. Contraintes associées :

- Workers Builds lit `packageManager` dans le `package.json` du root directory
  **et** dans celui de la racine du dépôt ; les deux doivent être identiques
  (`bun@1.5.0`).
- L'installation automatique des dépendances se fait dans le root directory :
  `cloudflare/package.json` + `cloudflare/bun.lock` sont nécessaires.
- Le root directory ne limite pas les fichiers déclencheurs : configurer les
  build watch paths (`cloudflare/*`, `public/*` ; exclure `cloudflare/docs/*`,
  `cloudflare/ci/*`).
- `worker.assets.basePath` (préfixe d'URL optionnel) n'est pas utilisé ; si un
  jour un préfixe est voulu, il faudra aussi `base` côté Vite.

## 3. Workers Builds — réglages et commandes

Dashboard > Workers & Pages > `pzz-link` > Settings > Build :

| Réglage | Valeur |
| --- | --- |
| Git repository | `bc1pzzfnxl/pzz-link` |
| Production branch | `main` |
| Root directory | `/cloudflare` |
| Build command | vide (le deploy/preview construit une seule fois) |
| Deploy command | `./node_modules/.bin/cf deploy --no-provision` |
| Preview command | `./node_modules/.bin/cf previews deploy` |
| Preview builds | activé |
| Watch paths include | `cloudflare/*`, `public/*` |
| Watch paths exclude | `cloudflare/docs/*`, `cloudflare/ci/*` |
| Build variables/secrets | aucun requis |

Commandes de contrôle/mise à jour (à exécuter après création du Worker) :

```sh
worker_tag=$(cf workers get pzz-link | jq -er '.id')
cf builds workers get "$worker_tag"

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

Remarques :

- `cf builds workers get` affiche les variables de build en clair mais **omet
  les valeurs secrètes** : ce n'est pas un backup complet.
- Le token de build Workers Builds est un token utilisateur (pas
  account-owned) ; permissions par défaut : Account Settings read, Workers
  Scripts edit, KV edit, R2 edit, Zone Workers Routes edit, User Details read,
  Memberships read. Le régénérer s'il est « stale ».
- `cf builds workers edit --dry-run` permet de valider les arguments sans
  exécuter.
- Les builds/logs sont conservés 90 jours ; les versions/déploiements ne sont
  pas supprimés avec les logs.

## 4. GitHub Actions (validation + fallback)

Les workflows sont dans `cloudflare/ci/workflows/` et **ne sont pas actifs**
tant qu'ils ne sont pas copiés dans `.github/workflows/` :

```sh
cp cloudflare/ci/workflows/cloudflare-*.yml .github/workflows/
```

| Workflow | Déclencheur | Rôle |
| --- | --- | --- |
| `cloudflare-pr.yml` | `pull_request` (paths `cloudflare/**`, `public/**`) | `bun install --frozen-lockfile`, `bun run typecheck`, `bun run test`, `cf workers types`, `cf build`, `cf deploy --prebuilt --dry-run`. Aucun secret → compatible forks. |
| `cloudflare-main.yml` | `push main` + `workflow_dispatch` | Même validation ; déploiement seulement si `CF_DEPLOY_VIA_ACTIONS=true` (fallback). |
| `cloudflare-preview.yml` | `pull_request` opened/synchronize/reopened/closed | Fallback previews/cleanup seulement si `CF_PREVIEWS_VIA_ACTIONS=true` et PR same-repo. |
| `cloudflare-d1-migrate.yml` | `workflow_dispatch` | Migrations D1 preview/production séparées. |

- **Pas de double déploiement** : par défaut `CF_DEPLOY_VIA_ACTIONS=false` et
  `CF_PREVIEWS_VIA_ACTIONS=false` ; Workers Builds est le déployeur principal.
  Pour basculer sur GitHub Actions, activer la variable **et** déconnecter
  Workers Builds.
- Le dépôt est public : les minutes GitHub Actions standard sont gratuites.
- Les workflows existants `ci.yml` et `wish-lock.yml` restent inchangés.
- Les previews Workers Builds commentent l'URL sur la PR ; le fallback Actions
  ne poste pas de commentaire (URL dans les logs/dashboard).

## 5. Secrets, variables et tokens

### GitHub

Secrets : `CLOUDFLARE_API_TOKEN` (deploy/preview), `CLOUDFLARE_D1_API_TOKEN`
(migrations), `CLOUDFLARE_ACCOUNT_ID`.
Variables : `PZZ_LINK_D1_PROD_ID`, `PZZ_LINK_D1_PREVIEW_ID`,
`CF_DEPLOY_VIA_ACTIONS=false`, `CF_PREVIEWS_VIA_ACTIONS=false`.
Environnements : `preview` (optionnel), `production` (required reviewers pour
la migration D1 de prod).

Permissions minimales des tokens (dashboard > My Profile > API Tokens, tokens
utilisateur) :

| Token | Permissions |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` (deploy/preview) | Account : Workers Scripts Edit (ou rôle Workers Editor), Workers R2 Storage Edit, Account Settings Read ; Zone `bc1pzzfnxl.com` : Workers Routes Edit ; User : User Details Read, Memberships Read. |
| `CLOUDFLARE_D1_API_TOKEN` (migrations) | Account : D1 Edit, Account Settings Read. |
| Token Workers Builds | Généré par Cloudflare (ou token dédié avec Workers Builds Configuration Edit + Workers Scripts Read pour l'API Builds). |

Création sans écrire les valeurs dans le chat :

```sh
gh secret set CLOUDFLARE_API_TOKEN
gh secret set CLOUDFLARE_D1_API_TOKEN
gh secret set CLOUDFLARE_ACCOUNT_ID
gh variable set PZZ_LINK_D1_PROD_ID --body '<ID>'
gh variable set PZZ_LINK_D1_PREVIEW_ID --body '<ID>'
gh variable set CF_DEPLOY_VIA_ACTIONS --body 'false'
gh variable set CF_PREVIEWS_VIA_ACTIONS --body 'false'
```

### Cloudflare runtime

- `MCP_PRIVATE_TOKEN` : secret Worker obligatoire pour `/mcp-private` ; sans
  valeur, l'endpoint répond 503 (fail-closed). À poser dans Worker > Settings >
  Variables and Secrets (prod) et dans **Previews Base** (previews, valeur
  distincte).
- `MCP_PRIVATE_TOKEN_PREVIOUS` : optionnel, uniquement pendant une rotation
  (poser l'ancien token, mettre à jour les clients, puis supprimer).
- Ne jamais mettre de secret dans `cloudflare.config.ts`, les configs
  archivées `cloudflare/legacy/*.wrangler.toml`, les workflows, les logs ou le
  chat. Pour un déploiement scripté, utiliser `cf deploy --secrets-file
  <fichier>` ou `cf previews deploy --secrets-file <fichier>` avec un fichier
  hors dépôt en mode 600 et suppression immédiate (`trap`), ou le dashboard.
- Rotation : déclarer temporairement `MCP_PRIVATE_TOKEN_PREVIOUS:
  bindings.secret()` dans `cloudflare.config.ts`, poser
  `MCP_PRIVATE_TOKEN_PREVIOUS` = ancien token et le nouveau
  `MCP_PRIVATE_TOKEN`, mettre à jour les clients, tester, puis retirer le
  binding et le secret.

## 6. Previews isolées

- `isPreview` (évalué par `cf previews deploy`) sélectionne
  `pzz-link-preview` (D1) et `pzz-link-images-preview` (R2) : aucune preview
  n'accède aux données de production.
- Toutes les previews partagent ces ressources de preview (plan Free : 10 bases
  D1 max). Une base par PR est possible mais demande création + suppression +
  migrations ; non retenue par défaut. Les données de preview sont synthétiques.
- Secrets de preview : `MCP_PRIVATE_TOKEN` distinct dans Previews Base ou via
  `cf previews deploy --secrets-file <fichier>` (fichier hors dépôt, mode 600) ;
  `MCP_WRITE_ENABLED=false` par défaut. Sans secret de preview, `/mcp-private`
  répond 503 mais le viewer et `/mcp` fonctionnent.
- URLs : `workers.dev` (`<preview>-pzz-link.<subdomain>.workers.dev`) via
  `previewUrls: true` (la production reste sur le Custom Domain avec
  `workersDev: false`). `previews: false` sur le Custom
  Domain pour éviter un certificat wildcard/ACM payant. Les URLs de preview sont
  publiques par défaut : pas de données de prod, Cloudflare Access optionnel,
  `X-Robots-Tag: noindex` automatique sur workers.dev.
- Migrations : appliquer les migrations à `pzz-link-preview` avant de déployer
  la preview (`cf previews deploy` ne migre pas).
- Nettoyage : activer l'auto-suppression des previews Workers Builds à la
  suppression de branche (`cf builds previews list --worker "$worker_tag"` puis
  `cf builds previews edit <PREVIEW_ID> --worker "$worker_tag" --auto-delete
  true`, ou dashboard) ; le workflow fallback supprime `pr-<num>` à la
  fermeture. La base D1 de preview persiste.

## 7. Variante 2 Workers (archivée, non retenue)

La cible active est **un seul Worker `pzz-link`**. La variante ci-dessous est
conservée pour mémoire ; les configs Wrangler correspondantes sont archivées
sous `cloudflare/legacy/web.wrangler.toml` et
`cloudflare/legacy/mcp.wrangler.toml` et ne sont pas utilisées par cf.

Si `pzz-link-web` et `pzz-link-mcp` restent deux Workers :

- Remplacer chaque config Wrangler archivée par un projet cf :
  `cloudflare/web/cloudflare.config.ts` (`name: "pzz-link-web"`,
  `domains: [{ hostname: "pzz-link.bc1pzzfnxl.com", production: true,
  previews: false }]`, bindings `DB`, `IMAGES`, `ASSETS`) et
  `cloudflare/mcp/cloudflare.config.ts` (`name: "pzz-link-mcp"`, binding `DB`,
  secret `MCP_PRIVATE_TOKEN`, vars MCP, `triggers.fetch({ pattern:
  "pzz-link.bc1pzzfnxl.com/mcp*", zone: "bc1pzzfnxl.com" })`).
- Deux connexions Workers Builds dans le même dépôt : root directories
  `/cloudflare/web` et `/cloudflare/mcp` ; chacune avec son `package.json`,
  `bun.lock`, `vite.config.ts` et ses watch paths. Deux jeux de previews et de
  secrets ; build minutes doublées (1 build concurrent sur Free).
- Les routes `/mcp*` (couvre `/mcp`, `/mcp/`, `/mcp-private`) doivent prendre
  le pas sur le Custom Domain du viewer pour ces chemins. **À vérifier au
  premier déploiement** : si les routes ne priment pas, utiliser un Custom
  Domain séparé `mcp.bc1pzzfnxl.com` pour `pzz-link-mcp` et mettre à jour les
  URLs clients (`https://mcp.bc1pzzfnxl.com/mcp` et `/mcp-private`).
- Migrations D1 : toujours séparées, même workflow avec `--dir d1/migrations`.
- Cette variante s'écarte de la cible « un seul `cloudflare.config.ts` » et
  double la complexité CI/DNS ; la cible à un Worker est recommandée.

## 8. Custom Domains et DNS

- **Viewer + MCP (cible 1 Worker)** : Custom Domain
  `pzz-link.bc1pzzfnxl.com` sur `pzz-link`. Cloudflare crée automatiquement
  l'enregistrement DNS proxied et le certificat ; aucun enregistrement manuel
  n'est nécessaire. Custom Domains = correspondance exacte du hostname, pas de
  wildcard ; ne pas toucher aux 4 Workers existants (apex, `eurometrics`,
  `gule`, `pzz-tracker`).
- Préflight DNS :

```sh
cf dns records list --zone bc1pzzfnxl.com --name pzz-link.bc1pzzfnxl.com
```

  Attendu avant deploy : aucun enregistrement. Après deploy : un enregistrement
  créé par Cloudflare (proxied, lié au Worker) ; vérifier le certificat avec
  `curl -sSI https://pzz-link.bc1pzzfnxl.com/healthz`.
- `cf deploy` applique `worker.domains` ; `cf previews deploy` réutilise les
  domaines existants sans les appliquer. Retirer un domaine de la config puis
  redéployer peut le détacher : vérifier dans dashboard > Worker > Settings >
  Domains & Routes ; rollback via dashboard si besoin.
- Fallback si le Custom Domain/certificat pose problème : activer
  temporairement `workersDev: true` pour obtenir
  `pzz-link.<subdomain>.workers.dev`, le temps de corriger ; ne pas basculer
  les clients dessus durablement.
- Preview URLs : `workers.dev` uniquement (`previews: false` sur le Custom
  Domain) pour rester sur le plan Free sans ACM/Total TLS.

## 9. Transition DuckDNS via NPM

### Cibles

| Usage | Ancienne URL | Nouvelle URL |
| --- | --- | --- |
| Viewer | `https://pzz-link.bc1pzzfnxl.duckdns.org/` | `https://pzz-link.bc1pzzfnxl.com/` |
| MCP public | (désactivé) | `https://pzz-link.bc1pzzfnxl.com/mcp` |
| MCP privé | `https://pzz-link-mcp.bc1pzzfnxl.duckdns.org/mcp` | `https://pzz-link.bc1pzzfnxl.com/mcp-private` |

### Redirect viewer (301 temporaire via NPM)

Le DuckDNS continue de pointer vers le Pi ; NPM reçoit le TLS et répond un 301
vers le nouveau domaine. Deux méthodes :

1. **Redirection Host NPM (recommandé)** : NPM > Hosts > Redirection Hosts >
   Add : domain `pzz-link.bc1pzzfnxl.duckdns.org`, scheme `https`, forward
   domain `pzz-link.bc1pzzfnxl.com`, HTTP code `301`, **Preserve Path** activé,
   certificat SSL existant (Let's Encrypt DNS-01 DuckDNS). Désactiver (ne pas
   supprimer) l'ancien Proxy Host viewer pour garder le rollback.
2. **Custom Nginx Configuration** (si la version NPM ne préserve pas le chemin) :
   dans le Proxy Host viewer, Advanced > Custom Nginx Configuration, ajouter au
   niveau serveur :
   ```nginx
   return 301 https://pzz-link.bc1pzzfnxl.com$request_uri;
   ```
   Vérifier la syntaxe Nginx et le comportement avant de sauvegarder ; garder
   une copie de la config du Proxy Host.

Tests :

```sh
curl -sSI https://pzz-link.bc1pzzfnxl.duckdns.org/ | grep -iE '^HTTP/|^location:'
# attendu: 301 + location: https://pzz-link.bc1pzzfnxl.com/
curl -sSI 'https://pzz-link.bc1pzzfnxl.duckdns.org/tag/foo?x=1' | grep -iE '^HTTP/|^location:'
# attendu: 301 + location: https://pzz-link.bc1pzzfnxl.com/tag/foo?x=1
curl -sSI https://pzz-link.bc1pzzfnxl.com/healthz
```

Le redirect ne doit couvrir **ni `/mcp` ni `/mcp-private`** sur le nouveau
domaine (aucune règle de redirection edge ne doit s'appliquer à ces chemins).

### MCP privé : pas de 301

Les clients MCP (Hermes, SDK TS) ne suivent pas de façon fiable un 301 sur un
POST et peuvent perdre le header `Authorization` sur un redirect cross-origin.
Le MCP privé doit donc être **mis à jour côté clients** :

- `~/.hermes/config.yaml` (et profil `favedbot` le cas échéant) :
  `mcp_servers.pzz_link.url: https://pzz-link.bc1pzzfnxl.com/mcp-private` ;
- token inchangé ou nouveau `MCP_PRIVATE_TOKEN` selon rotation ;
- redémarrer le gateway Hermes pour relancer la découverte des outils ;
- tester avec un vrai client : `initialize`, `tools/list`, `pzz_link_status`,
  et vérifier 401 sans token / 200 avec token ; `/mcp-private/` doit répondre
  404 JSON (pas de redirect).
- Garder l'ancien Proxy Host NPM `pzz-link-mcp.bc1pzzfnxl.duckdns.org` actif
  (proxy vers `100.110.149.90:8090`) jusqu'à ce que tous les clients soient
  migrés ; ensuite le désactiver (garder la config pour rollback), ne pas le
  supprimer immédiatement.
- Le MCP public est nouveau : `https://pzz-link.bc1pzzfnxl.com/mcp` (aucun ancien
  client public à migrer, l'ancien public était désactivé).

### Séquence de bascule

1. Préflight read-only : `./cloudflare/ci/preflight.sh` ; confirmer plan
   Workers Free, abonnement R2, zone, absence d'enregistrement `pzz`.
2. Déployer le Worker (Workers Builds main ou fallback Actions) ; pour le
   premier test avant le Custom Domain, activer temporairement
   `workersDev: true` ou utiliser une preview ; tester `/healthz`, `/`, `/mcp`,
   `/mcp-private` (401/200) avec les données de prod ou une copie ; vérifier
   D1/R2.
3. Attacher le Custom Domain `pzz-link.bc1pzzfnxl.com` (déploiement avec
   `worker.domains`) ; vérifier DNS auto-créé + certificat + HTTPS ; tester les
   mêmes routes sur le nouveau domaine.
4. Basculer le viewer DuckDNS en 301 via NPM ; tester chemin/query ; vérifier
   que le viewer Pi reste joignable pour rollback.
5. Mettre à jour les clients MCP privés vers `/mcp-private` ; redémarrer
   Hermes ; tester avec un vrai client ; garder l'ancien host MCP actif.
6. Surveiller logs/erreurs/quotas (Workers, D1, R2, Builds) quelques jours ;
   puis désactiver l'ancien Proxy Host MCP. Garder le redirect DuckDNS viewer
   temporairement ; ne supprimer DuckDNS/NPM qu'après stabilité et absence de
   clients legacy.

## 10. Rollback

### Worker

- Dashboard > Worker `pzz-link` > Deployments > version précédente >
  **Rollback** ; ou :
  ```sh
  cf workers deployments list --worker pzz-link
  cf workers deployments create --worker pzz-link --strategy percentage \
    --versions '[{"version_id":"<VERSION_ID>","percentage":100}]'
  ```
- Un rollback crée un nouveau déploiement à 100 % sur la version choisie ;
  limites : 100 versions récentes, rétention 30 jours, bindings D1/R2 toujours
  existants, pas de changement de cycle de vie Durable Object, schéma D1
  compatible. Les assets en cache peuvent provenir de la version précédente
  (version skew) : vérifier les pages après rollback.
- Workers Builds : Retry build possible ; les builds/logs sont conservés 90
  jours ; le dernier build réussi ne correspond pas toujours à la version live
  après rollback (lire `cf workers deployments list`).

### D1

- Avant migration prod : `cf d1 time-travel get-bookmark <PROD_DB_ID>` (le
  workflow le fait et archive le bookmark 30 jours).
- Restauration : `cf d1 time-travel restore <PROD_DB_ID> --bookmark <BOOKMARK>`
  (7 jours sur Free ; 10 restaurations/10 min/base). C'est une opération en
  place : tester d'abord sur `pzz-link-preview`, puis restaurer la prod.
- Les migrations ne sont pas annulées automatiquement : préférer une migration
  corrective forward, ou restaurer le bookmark si la perte de données récente
  est acceptable.
- Ordre : migration additive compatible → deploy Worker ; migration destructive
  → après que le Worker ne lit plus la colonne. Un rollback Worker doit rester
  compatible avec le schéma en place.

### DNS / NPM / clients

- Viewer : réactiver l'ancien Proxy Host NPM
  `pzz-link.bc1pzzfnxl.duckdns.org` → `100.110.149.90:8080` (désactiver la
  Redirection Host) ; le DuckDNS et le service Pi n'ont pas été modifiés.
- MCP privé : remettre les clients sur
  `https://pzz-link-mcp.bc1pzzfnxl.duckdns.org/mcp` (ancien Proxy Host toujours
  présent) et redémarrer Hermes.
- Custom Domain : si `pzz-link.bc1pzzfnxl.com` doit être retiré, détacher le domaine
  dans dashboard > Worker > Settings > Domains & Routes (ou retirer de
  `worker.domains` et redéployer) ; ne pas supprimer les enregistrements des
  autres Workers. Il n'y a pas de bascule DNS automatique vers le Pi : le
  fallback est DuckDNS/NPM.
- Ne supprimer ni DuckDNS, ni les certificats, ni le service Pi avant la fin de
  la période de stabilité.

## 11. Checklist dashboard (à vérifier avant/après deploy)

1. **Plan Workers = Free** : dashboard > Workers & Pages > Plans ; aucun
   abonnement Workers Paid. `cf accounts subscriptions get` ne montre que
   `r2_paid` et `teams_free` ; le plan Free n'y figure pas.
2. **Abonnement R2 `r2_paid`** : confirmer le moyen de paiement et l'usage
   dans le free tier (10 Go-mois, 1 M Class A, 10 M Class B) ; trancher la
   décision « pas de Paid/pay-as-you-go/debit » si elle est stricte.
3. **Zone `bc1pzzfnxl.com`** : active, Free Website ; 4 Workers existants
   préservés ; aucun enregistrement `pzz`.
4. **Workers Builds** : dépôt connecté, branche `main`, root directory
   `/cloudflare`, build command vide, deploy/preview commands cf, previews
   activées, watch paths, token de build valide, minutes restantes (dashboard).
5. **D1** : base `pzz-link-preview` créée, migrations + seed synthétique
   appliqués (fait) ; base `pzz-link` prod à créer ; IDs dans
   `cloudflare.config.ts` et variables GitHub ; bookmark Time Travel avant
   migration prod.
6. **R2** : bucket `pzz-link-images-preview` créé (fait, vide) ; bucket
   `pzz-link-images` prod à créer ; aucun accès public `r2.dev`, aucun Custom
   Domain public sur le bucket.
7. **Secrets runtime** : `MCP_PRIVATE_TOKEN` de preview posé via
   `cf previews deploy --secrets-file` (fait, fichier hors dépôt 600) ; secret
   prod à poser ; `MCP_PRIVATE_TOKEN_PREVIOUS` absent hors rotation ; aucun
   secret dans le dépôt.
8. **Custom Domain** : `pzz-link.bc1pzzfnxl.com` **non attaché** (staging
   uniquement) ; à attacher en prod, DNS proxied créé, certificat actif, HTTPS
   valide ; `previews: false` sur le domaine.
9. **GitHub** : secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_D1_API_TOKEN`,
   `CLOUDFLARE_ACCOUNT_ID` ; variables D1 IDs et flags à `false` ; environnement
   `production` avec required reviewers ; workflows copiés dans
   `.github/workflows/`.
10. **NPM** : Redirection Host viewer 301 + Preserve Path + certificat ;
    anciens Proxy Hosts viewer/MCP conservés (désactivés, pas supprimés) ;
    certificats DNS-01 DuckDNS toujours renouvelés.
11. **Clients MCP** : Hermes pointe `/mcp-private` sur le nouveau domaine ;
    gateway redémarré ; test réel OK ; ancien host MCP désactivé seulement après
    migration de tous les clients.
12. **Observabilité/quotas** : logs optionnels (0,5 Go/jour Free, 7 jours) ;
    surveiller requêtes/jour (100 k), CPU 10 ms, lignes D1 lues/écrites
    (5 M/100 k par jour), stockage D1 (500 Mo/base, 5 Go), minutes Builds
    (3 000/mois, 1 concurrent).

## 12. Risques

- **Conflit Wrangler vs cf (résolu)** : les anciens `wrangler.toml` sont
  archivés sous `cloudflare/legacy/web.wrangler.toml` et
  `cloudflare/legacy/mcp.wrangler.toml` ; aucun `wrangler.toml` actif n'est
  présent dans `cloudflare/web` ou `cloudflare/mcp`. La cible 1 Worker
  `cloudflare.config.ts` est donc bien détectée par cf/Workers Builds.
- **Entrée unique (résolue)** : `cloudflare/src/index.ts` route `/healthz`,
  `/mcp`, `/mcp-private` puis le viewer ; `runWorkerFirst` protège les chemins
  MCP de la couche Assets. Les tests `cloudflare/tests/routing.test.ts`
  couvrent le routage, l'auth, le write gate et l'absence de redirect.
- **cf + Bun** : `cf` ne charge pas `cloudflare.config.ts` sous Bun ; utiliser
  Node 24 en CI et `npx cf`/`./node_modules/.bin/cf`. Un `bunx cf` ou un script
  `bun run` qui exécute `cf` via Bun échoue.
- **packageManager** : le root directory `/cloudflare` exige un
  `cloudflare/package.json` + `bun.lock` et un `packageManager` identique à la
  racine (`bun@1.5.0`) ; sinon l'installation Workers Builds peut échouer ou
  utiliser un autre gestionnaire.
- **Plan Free** : 10 ms CPU/requête et 100 k requêtes/jour peuvent être serrés
  pour du SSR ; l'UI instantanée est désactivée (`INSTANT_UI=off`) par la track
  web. D1 Free : 500 Mo/base, 5 Go au total, 5 M lignes lues/jour, 100 k lignes
  écrites/jour, 10 bases. R2 `r2_paid` : dépassement facturable. Aucun fallback
  Paid n'est prévu par décision.
- **Workers Builds Free** : 1 build concurrent ; les previews et `main`
  peuvent se mettre en file ; 3 000 minutes/mois ; watch paths à garder étroits.
- **Previews** : URLs `workers.dev` publiques par défaut ; ne jamais y mettre de
  données de prod ; token de preview distinct ; base/bucket de preview partagés
  (pas d'isolation par PR par défaut) ; migrations preview à appliquer avant.
- **D1** : migrations manuelles = risque d'oubli avant deploy ; rollback
  Time Travel limité à 7 jours sur Free et destructif ; un rollback Worker avec
  un schéma plus récent peut casser.
- **DNS/Custom Domain** : ne pas toucher aux 4 Workers existants ; Custom
  Domain = hostname exact, pas de wildcard ; le retrait du domaine de la config
  peut le détacher ; les previews sur Custom Domain sont désactivées (ACM payant
  sinon).
- **DuckDNS/MCP** : le 301 viewer ne doit pas couvrir `/mcp` ou `/mcp-private` ;
  les clients MCP ne suivent pas les 301 ; l'ancien host MCP doit rester actif
  jusqu'à migration complète ; Hermes exige un redémarrage du gateway.
- **Secrets** : `MCP_PRIVATE_TOKEN` absent → 503 fail-closed ; rotation via
  `MCP_PRIVATE_TOKEN_PREVIOUS` ; ne jamais réutiliser le token prod en preview ;
  ne jamais écrire de secret dans le dépôt/chat.
- **Workflows** : les workflows préparés ne sont pas actifs tant qu'ils ne sont
  pas copiés dans `.github/workflows/` ; ils incluent désormais `bun run
  typecheck` et `bun run test` (avec `bun-types` dans les devDependencies).
  Les flags `CF_*_VIA_ACTIONS` évitent un double déploiement.

## 13. Prochaines étapes

1. **Fait** : architecture 1 Worker, entrée unique `cloudflare/src/index.ts`,
   `cloudflare/package.json`, `bun.lock`, `vite.config.ts`,
   `cloudflare.config.ts` ; `wrangler.toml` archivés dans `cloudflare/legacy/` ;
   `.cloudflare/` ignoré.
2. **Staging (fait)** : D1 `pzz-link-preview` et R2
   `pzz-link-images-preview` créés ; `0001_schema.sql` et `0002_indexes.sql`
   appliquées ; seed synthétique 5 items / 10 tags / 7 liens importé ; preview
   `staging` déployée sur `workers.dev` avec secret de preview hors dépôt.
   **Reste prod** : D1 `pzz-link`, R2 `pzz-link-images`, seed réel, Custom
   Domain `pzz-link.bc1pzzfnxl.com` — hors périmètre tant que le staging n'est
   pas validé.
3. **Secret preview fait** (`cf previews deploy --secrets-file`, fichier hors
   dépôt 600) ; **reste** : secret prod, tokens API GitHub et
   secrets/variables, environnement `production` avec required reviewers.
4. Copier les workflows dans `.github/workflows/` ; ouvrir une PR de test ;
   vérifier `cf workers types`, `cf build`, `cf deploy --prebuilt --dry-run`.
5. Connecter Workers Builds (root directory `/cloudflare`, commandes cf,
   previews, watch paths) ; vérifier une preview sur PR et le déploiement main.
6. Déployer (éventuellement avec `workersDev: true` temporaire), tester viewer
   + `/mcp` + `/mcp-private` avec de vrais clients ; puis attacher
   `pzz-link.bc1pzzfnxl.com`, vérifier DNS/cert, et remettre `workersDev: false`.
7. Basculer le redirect NPM viewer ; mettre à jour Hermes/clients MCP privés ;
   redémarrer le gateway ; tester ; surveiller ; désactiver l'ancien host MCP.
8. Confirmer dans le dashboard le plan Workers Free et l'abonnement R2 ; garder
   DuckDNS/NPM/Pi en rollback jusqu'à stabilité complète.