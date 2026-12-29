# pzz-link — viewer Workers, images R2, cache et SSRF

**État au 2026-12-29 : production déployée sur `https://pzz-link.bc1pzzfnxl.com` (Worker unique `pzz-link`, D1/R2 production). Le code Workers est désormais versionné dans `cloudflare/`. Cette mise à jour ajoute la recherche live serveur (`/search?q=…&partial=1`, debounce côté `public/app.js`, restauration de la vue d'origine quand le champ est vidé) quand `INSTANT_UI=off`, ainsi que le bouton `Add MCP` dans la barre supérieure à côté de `Theme` (dialogue MCP public `/mcp` ouvert sur l'onglet `Setup to agent` avec prompt copiable, plus un onglet `Config` pour le JSON client, jamais le jeton privé). Les sections historiques ci-dessous décrivent l'audit staging initial ; les affirmations « staging uniquement / aucun déploiement prod » ne sont plus l'état courant.**

**SEO/discovery (2026-12-29) : métadonnées canonical/Open Graph/Twitter sur les deux viewers, image `public/og-default.png`, routes `/robots.txt`, `/sitemap.xml` et `/llms.txt` (pas de RSS, MCP public comme flux agents), CSP stricte inchangée ; `VERSION=1.4.2` pour invalider les caches.**

**Décisions rappelées :** Workers + D1/R2, plan **Free uniquement**, dépôt existant, code sous `cloudflare/`, R2 privé pour les images, migrations séparées, aucun secret dans le chat ou le dépôt, `cf 1.4.0` en lecture seule.

---

## 0. Résumé exécutif

- Le viewer Bun charge **toute la collection** (`loadCollection`) à chaque page, y compris `/img/:id` et `/tags.css`, puis embarque un snapshot JSON complet dans chaque HTML. Sur le fixture de 2 000 bookmarks : **568,7 Ko bruts / 44,4 Ko gzip** par page, ~52 ms de rendu médian sur le Pi. C'est incompatible avec **10 ms CPU** et **5 M lignes lues/jour** (D1 Free) sans refonte du chargement.
- Le squelette Workers remplace ce chargement par des **requêtes D1 ciblées** (pagination SQL `LIMIT/OFFSET` + `COUNT(*) OVER()`, recherche SQL, sidebar en un `batch`), **sans snapshot client par défaut** (`INSTANT_UI=off`), avec **cache edge** (pages, sidebar, `tags.css`, images) et **R2 privé** pour `/img/:id`.
- Résultat mesuré sous Bun (SQLite en mémoire, cache désactivé) sur le même fixture : `/` **47,3 Ko bruts / 4,1 Ko gzip**, 5 appels D1, 1 batch, ~4 239 lignes retournées ; cache chaud **0,3–0,6 ms**. Le snapshot inline reste disponible (`INSTANT_UI=inline`) mais coûte **111 ms / 568,7 Ko** sur 2 000 items : il est plafonné à 300 items et désactivé par défaut.
- `/img/:id` ne fait plus qu'**une requête D1 ciblée + une lecture R2** (1,0 ms mesuré, 1 appel D1, 1 `get` R2). Le fetch sortant est **désactivé par défaut** (`IMAGE_FETCH=off`) ; l'import R2 se fait hors ligne via `scripts/plan-r2-import.ts`.
- **Risque principal restant :** un *cold miss* de page (cache page + cache sidebar vides) peut dépasser 10 ms CPU sur Free. Les hits de cache sont sûrs ; il faut préchauffer la sidebar (cron ou cache de zone) et surveiller les erreurs 1102. Détail et optimisations au §3.
- **43 tests** passent (`bun test`), `tsc --noEmit` passe, `biome check` est propre, et le dry-run Wrangler historique (config archivée `cloudflare/legacy/web.wrangler.toml`) bundle le Worker (**149,99 KiB / 37,47 KiB gzip**) avec les assets de `public/`. Le Worker actif est le Worker unique `pzz-link` (`cloudflare.config.ts`).

---

## 1. Audit de l'existant (application Bun)

### 1.1 Rendu et routes

| Élément | Constat |
|---|---|
| Fichiers viewer | `src/web/app.tsx` 420 l., `src/web/views.tsx` 599 l. (1 019 l. pour le viewer ; le contexte en annonce ~935), `src/web/tag-palette.ts` 187 l. |
| Rendu | Hono JSX SSR, aucun framework client, `public/app.js` 869 l. (28 Ko) pour thème/drawer/fallbacks/instant UI |
| Routes | `GET/HEAD /`, `/?untagged=1`, `/tag/<path>`, `/search?q=`, `/bookmark/<id>?from=`, `/img/<id>`, `/tags.css`, `/healthz` ; toute autre méthode → `405 Allow: GET, HEAD` ; `/mcp` non monté |
| Sécurité | CSP stricte (`script-src 'self'`, pas d'inline), scripts externes uniquement, `from` validé same-origin via `new URL(from, origin)` puis réduit à `pathname+search+hash` |
| Snapshot client | `clientBootstrap` embarque **tous** les items (id, titre, description, URL, commentaires, dates, flag image, tags) dans `<template id="pzz-data">` sur chaque page, y compris `/bookmark/:id` |
| `loadCollection` | 3 `SELECT` (tags, liens, items) dans une transaction ; appelé par **chaque** route, y compris `/img/:id` et `/tags.css` |
| `buildSidebarModel` | Compteurs distincts par sous-arbre ; pour chaque tag, parcourt tous les items (`O(tags × items)`) avec des `Set` |
| Tri | `created_desc` = **`id DESC`** (pas `created_at`) ; ordre des liens `item_id, tag_id` |
| Pagination | `PAGE_SIZE = 50` ; `pageSlice` borne à `totalPages` ; `?partial=1` renvoie `{html,next}` en JSON `no-store` ; `?page=N` reste le fallback no-JS |
| Recherche | En mémoire sur tout le snapshot : titre 3, description/commentaires 2, URL 1, égalité par `id DESC` |
| Gzip | Middleware manuel `Bun.gzipSync` sur `text/*` et `application/json` ≥ 1 Ko si `Accept-Encoding: gzip` |
| Statique | Allowlist `STATIC_ASSETS` + `Bun.file` (CSS, JS, favicon, 4 polices, licence) ; `Cache-Control` 300 s / 24 h / immutable pour les polices |

Mesures sur le fixture verrouillé `bench/instant-ui` (2 000 items, 48 tags, 4 039 liens), Bun 1.4.5 sur le Pi, SQLite local :

| Route | Médiane | Brut | Gzip | Remarque |
|---|---:|---:|---:|---|
| `/` | 51,9 ms | 568,7 Ko | 44,4 Ko | snapshot complet embarqué |
| `/?page=2` | 39,5 ms | 568,7 Ko | 44,3 Ko | snapshot identique |
| `/tag/Dev` | 40,1 ms | 571,3 Ko | 44,2 Ko | snapshot identique |
| `/search?q=sqlite` | 46,0 ms | 570,2 Ko | 43,8 Ko | snapshot identique |
| `/bookmark/1500` | 33,5 ms | 536,6 Ko | 42,4 Ko | snapshot identique |
| `/tags.css` | 9,5 ms | 6,2 Ko | 0,8 Ko | `loadCollection` complet pour ~48 tags |
| `/?partial=1` | 12,2 ms | 34,6 Ko | 2,2 Ko | pas de snapshot |

`loadCollection` seul mesure **45,9 ms** sur ce fixture (dont une grande part de latence SQLite locale) ; le snapshot JSON pèse ~569 Ko et le HTML complet ~569 Ko.

### 1.2 Images

- Cache Faved : `<imageDir>/<item_id>/<md5(image_url)>.<ext>` ; lecture par `readdirSync` + préfixe MD5 ; écriture via fichier temporaire UUID + `renameSync`.
- `/img/:id` : `loadCollection` complet → `findItemById` → `getOrFetchImage` → si absent, `fetchRemoteImage` (SSRF, timeout, 8 Mo max, détection par magic bytes PNG/JPEG/GIF/WebP/AVIF/BMP/TIFF, SVG refusé) → écriture cache → réponse `image/*`, `Cache-Control: public, max-age=86400`, `nosniff`, CSP `default-src 'none'; sandbox`.
- Échec de fetch/format → **404** (le placeholder est géré côté client par `app.js`).
- URL versionnée `/img/:id?v=<updated_at || created_at>` : un update MCP change `updated_at` et donc l'URL navigateur.
- Données de contexte : **393 fichiers / 93 Mo** (non présents dans le dépôt ; ~237 Ko/fichier en moyenne). Le cache Faved n'est pas dans le dépôt.
- Observation sur le seed D1 local utilisé pour le smoke test (412 items, 103 tags) : certaines URLs `image` pointent vers des **SVG** (ex. items 8 et 9). Le viewer les refuse (magic bytes SVG → 404 → placeholder), comme l'app Bun ; c'est volontaire (XSS stocké).
- Limites : le fetch à la demande est fait par le processus Bun (SSRF `node:dns`), pas par le Worker dans la cible.

### 1.3 SSRF (Bun)

- `src/domain/ssrf.ts` : `lookup(host, {all:true})` via `node:dns/promises`, classification IPv4/IPv6 (`isPublicIp`), refus des plages privées/loopback/link-local/CGNAT/benchmark/doc/multicast, IPv4-mapped, NAT64/Teredo/6to4/ULA/link-local IPv6.
- `fetchPublic` : `redirect: "manual"`, validation de chaque saut (max 5), timeout global `AbortSignal.timeout`.
- `readLimitedBytes` : vérifie `Content-Length`, puis lit **tout** `arrayBuffer()` et vérifie la taille après coup (pas de coupure de flux).
- Limite résiduelle documentée : rebinding DNS entre `lookup` et `fetch` (fenêtre étroite).
- Aucun paramètre d'URL arbitraire n'est exposé : `/img/:id` ne prend qu'un id, l'URL image vient de SQLite.

### 1.4 Gzip et statique

- `Bun.gzipSync` sur le chemin de requête (CPU), pas de `Vary` pour les réponses non compressées, pas de `ETag`.
- Assets servis par le Worker via `Bun.file` (donc CPU Worker + lecture disque) ; `Cache-Control` correct mais pas de compression automatique de la plateforme.
- `public/` : 9 fichiers, **304 Ko** au total, dont **244 Ko de polices** (4 woff2), `app.js` 28 Ko, `style.css` 20 Ko.

### 1.5 Pagination et recherche

- `pageSlice` : `totalPages = max(1, ceil(total/50))`, `page = min(requested, totalPages)`, `slice((page-1)*50, page*50)`.
- `?partial=1` : JSON `{html, next}` avec `Cache-Control: no-store` ; utilisé par `app.js` en secours de l'instant UI.
- Recherche : `searchResults` en mémoire, `toLocaleLowerCase()`, score 3/2/2/1, tri `score DESC, id DESC`.
- `app.js` lit `<template id="pzz-data">` ; **s'il est absent, `readBootstrap()` renvoie `null` et l'instant UI n'est pas activée** (thème, drawer, fallbacks d'image et scroll infini réseau restent fonctionnels). C'est ce qui permet `INSTANT_UI=off` sans toucher à `public/app.js`.

### 1.6 Contraintes Workers identifiées

| API Bun/Node | Utilisée par | Remplaçant Workers |
|---|---|---|
| `bun:sqlite` | `loadCollection`, `app.tsx` | binding D1 (`env.DB`), requêtes SQL ciblées |
| `node:fs`, `node:path` | `config.ts`, `images.ts`, `app.tsx` | R2 (`env.IMAGES`), pas de disque |
| `Bun.file`, `Bun.gzipSync` | `app.tsx` | Workers Assets + compression edge |
| `node:dns/promises`, `node:net` | `ssrf.ts` | DoH (`cloudflare-dns.com/dns-query`) + classification locale |
| `node:crypto` (MD5) | `images.ts` | WebCrypto SHA-256 pour la clé R2 |
| `loadCollection` par requête | toutes routes | pagination SQL + sidebar en cache |
| Snapshot complet | toutes pages | `INSTANT_UI=off` par défaut, `inline` plafonné |

---

## 2. Conception cible

### 2.1 Vue d'ensemble

```
Navigateur
   │
   ▼
Cloudflare edge
   ├─ Workers Assets (avant le Worker, sans CPU Worker)
   │    /style.css  /app.js  /theme.js  /favicon.svg  /fonts/*
   │
   └─ Worker pzz-link-web (GET/HEAD uniquement)
        ├─ Cache API (caches.default, zone custom domain)
        │    pages HTML · sidebar (JSON + HTML) · /tags.css · /img/:id
        ├─ D1 (binding DB) — requêtes ciblées, batch sidebar
        └─ R2 privé (binding IMAGES) — img/<item_id>/<sha256(url)>
```

- **Aucun accès public R2** : pas de `r2.dev`, pas de domaine custom sur le bucket, pas de clé S3 dans le Worker. Seul le binding `IMAGES` lit les objets.
- **Aucun secret** dans le Worker : D1/R2 via bindings, pas de token (le viewer est public et en lecture seule ; `/mcp` n'est pas monté).
- **Aucune écriture** : le Worker ne fait que `SELECT` sur D1 et `get`/`put` (uniquement si `IMAGE_FETCH=on`) sur R2. Les writes MCP restent dans la piste MCP.

### 2.2 Workers Assets

Config Wrangler archivée `cloudflare/legacy/web.wrangler.toml` (l'équivalent actif est le bloc `assets` de `cloudflare/cloudflare.config.ts`, avec `runWorkerFirst` pour `/mcp*` et `/mcp-private*`) :

```toml
[assets]
directory = "../../public"
binding = "ASSETS"
not_found_handling = "none"
html_handling = "none"
```

- `public/` est servi **avant** le Worker : `/style.css`, `/app.js`, `/theme.js`, `/favicon.svg`, `/fonts/*` ne consomment ni CPU Worker ni quota de requêtes Worker. La plateforme gère **gzip/brotli, ETag, cache** et les types MIME.
- Pas de `index.html` dans `public/` : `/` et toutes les routes dynamiques atteignent le Worker. `not_found_handling = "none"` évite le fallback SPA.
- `public/` n'est pas modifié ; aucun `_headers` n'est ajouté (cela aurait demandé de toucher `public/`). Les assets sont same-origin et ne portent pas de HTML ; les en-têtes de sécurité sont posés par le Worker sur les réponses dynamiques.
- Le Worker ne référence pas `ASSETS` dans son code ; le binding est déclaré pour la plateforme.

### 2.3 SSR et routes

`cloudflare/web/src/views.tsx` est une copie adaptée de `src/web/views.tsx` (mêmes classes, mêmes libellés anglais, même CSP, mêmes attributs ARIA). Le test de parité compare le HTML de `/` à celui de l'app Bun, snapshot retiré : **identique octet pour octet** sur le fixture.

| Route | Comportement Workers |
|---|---|
| `/` | liste paginée 50, `?untagged=1`, `?page=N`, `?partial=1` |
| `/tag/<path>` | résolution insensible à la casse sur les chemins complets, sous-arbre via CTE récursive, 404 sinon |
| `/search?q=` | recherche SQL, score 3/2/2/1, `q` tronqué à `SEARCH_MAX_QUERY` (100) |
| `/bookmark/<id>` | 2 requêtes D1 (item + tags), `from` same-origin, 404 sinon |
| `/img/<id>` | D1 ciblé + R2, voir §2.6 |
| `/tags.css` | palette OKLCH générée, ETag, 304 |
| `/healthz` | `{ok:true, service:"pzz-link"}`, `no-store` |
| autre GET/HEAD | page 404 (même `NotFoundView`), `no-store` |
| autre méthode | `405`, `Allow: GET, HEAD` |
| `/mcp` | GET → 404, POST → 405 ; jamais monté |

- `HEAD` : le handler rend la réponse complète (pour alimenter le cache sur GET), puis le middleware retire le corps. Les en-têtes `Content-Type`, `Content-Length`, `ETag` restent.
- **Routage MCP** : le Worker MCP (`cloudflare/mcp/`, hors périmètre) est destiné à recevoir des Workers Routes `/mcp` et `/mcp-private` sur le même hostname ; ces routes, plus spécifiques, ne passent pas par ce Worker. Si elles ne sont pas attachées, le viewer répond 404 (GET) / 405 (POST) et ne monte jamais MCP. `mcpHealth` n'est pas intégré ici.
- `from` : même validation que Bun (`new URL(from, origin)`, origine identique, émission `pathname+search+hash`).
- CSP et en-têtes : identiques à `SECURITY_HEADERS` de Bun.
- **Instant UI** : `INSTANT_UI=off` par défaut. `INSTANT_UI=inline` n'embarque le snapshot que si `totalItems <= INSTANT_UI_MAX_ITEMS` (300) ; au-delà, le template est omis et `app.js` retombe sur la navigation SSR. Le snapshot inline coûte 2 requêtes D1 supplémentaires (tous les items + tous les liens) et ~569 Ko sur 2 000 items : à réserver aux petites collections.

### 2.4 D1 : requêtes et index

Requêtes du Worker (`cloudflare/web/src/db.ts`) :

| Usage | Requête | Lignes lues (fixture 2 000 / 4 039) |
|---|---|---:|
| Sidebar (1 `batch`) | `SELECT ... FROM tags ORDER BY id` ; `SELECT item_id, tag_id FROM items_tags ORDER BY item_id, tag_id` ; `SELECT COUNT(*) FROM items` | 48 + 4 039 + 1 = **4 088** |
| Page liste | `SELECT ... COUNT(*) OVER() ... FROM items i [WHERE ...] ORDER BY i.id DESC LIMIT 50 OFFSET ?` | 50 (+ filtre) |
| Tags de la page | `SELECT item_id, tag_id FROM items_tags WHERE item_id IN (?,…,?)` (≤ 50 params) | ~100 |
| Page tag | CTE récursive `subtree(id)` (`UNION` anti-cycle) + `EXISTS` sur `items_tags` | 50 + sous-arbre |
| Page untagged | `WHERE NOT EXISTS (SELECT 1 FROM items_tags it WHERE it.item_id = i.id)` | 50 + anti-join |
| Recherche | `instr(lower(col), ?)` sur titre/description/commentaires/URL, `COUNT(*) OVER()` | scan `items` (~2 000) + 50 |
| Détail | `SELECT ... FROM items WHERE id = ?` + tags | 1 + ~3 |
| Image | `SELECT image, updated_at, created_at FROM items WHERE id = ?` | 1 |

- **Ordre** : `ORDER BY i.id DESC` (parité avec `created_desc` Bun).
- **Pagination** : `LIMIT 50 OFFSET (page-1)*50` ; `page` borné par `MAX_PAGE` (2 000) ; si la page demandée est vide et > 1, un `COUNT(*)` puis la dernière page sont exécutés (comme `pageSlice`).
- **Recherche** : `q` en minuscules, `instr(lower(...))` (pas de jokers `LIKE` à échapper) ; `lower()` SQLite est **ASCII seulement** — divergence possible avec `toLocaleLowerCase()` Bun sur les accents. À documenter/aligner si la collection contient des majuscules non-ASCII (FTS5 ou colonne normalisée côté socle D1).
- **Limite D1** : 100 paramètres liés par requête ; `attachTags` découpe en blocs de 100 (50 pour une page).
- **Index** : la piste D1 les a déjà ajoutés dans `cloudflare/d1/migrations/0002_indexes.sql` (vérifié) :
  ```sql
  CREATE INDEX idx_items_tags_tag_item ON items_tags(tag_id, item_id);
  CREATE INDEX idx_tags_parent ON tags(parent);
  ```
  La PK `items_tags(item_id, tag_id)` couvre déjà `item_id IN (...)` et le `NOT EXISTS` ; l'index `(tag_id, item_id)` couvre le sous-arbre et la recherche par tag. `items(id)` est la PK. Aucun index sur `created_at` n'est requis puisque le tri est `id DESC`.
- **Dépendance socle** : le Worker suppose le schéma Faved (`items`, `tags`, `items_tags`) dans D1, avec `pinned` entier, `image` texte (URL brute), `updated_at` mis à jour par le MCP. `users` n'est pas lu (la piste D1 ne crée volontairement pas cette table).

### 2.5 Cache

| Route | Clé canonique | TTL / en-têtes | Notes |
|---|---|---|---|
| `/` | `/?page=N` (N>1), `/?untagged=1&page=N` | `s-maxage=300`, `stale-while-revalidate=600`, `max-age=0` | params inconnus ignorés ; N ≤ 100 seulement |
| `/tag/<path>` | chemin demandé + `page` | idem | chemin ≤ 160 car. ; 404 non caché |
| `/search?q=` | `/search?q=<q>&page=N` | idem | cache seulement si `q` ≤ 64 car. ; `q` tronqué à 100 pour le rendu |
| `/bookmark/<id>` | `/bookmark/<id>` | idem | **seulement si `from` est absent ou `/`** ; sinon `no-store` |
| `?partial=1` | — | `no-store` | jamais mis en cache |
| sidebar (interne) | `/_pzz/cache/sidebar?v=1` | `max-age=300`, `s-maxage=300` | JSON ~7,7 Ko (48 tags) / ~22 Ko (103 tags, seed réel) ; partagé par toutes les pages |
| sidebar HTML (interne) | `/_pzz/cache/sidebar-html?v=1&site=<siteName>` | `max-age=300`, `s-maxage=300` | fragment pré-rendu de la sidebar par défaut (aucun tag actif) ; utilisé par `/` et `/search` ; ~28 Ko (103 tags sur le seed réel) |
| `/tags.css` | `/tags.css` | `max-age=60`, `s-maxage=300`, `stale-while-revalidate=600`, `ETag` | 304 si `If-None-Match` |
| `/img/<id>?v=` | `/img/<id>?v=<v>` (v ≤ 64 car.) | `max-age=86400`, `s-maxage=86400`, `ETag` R2 | 304 ; 404 négatif `max-age=60` |
| `/healthz` | — | `no-store` | — |

- Cache API (`caches.default`) : `match` avant tout D1 ; `put` via `ctx.waitUntil` ; les erreurs de cache sont avalées (dégradation en miss).
- **Limite importante** : la Cache API n'est disponible que sur une **zone Cloudflare avec domaine custom** ; sur `*.workers.dev` elle ne stocke rien. Le code retombe alors sur un miss systématique (donc D1 + CPU à chaque requête). Le déploiement final devra utiliser un domaine custom (hors périmètre DNS).
- **Invalidation** : pas de purge sur write MCP. Les pages et la sidebar peuvent être en retard de ≤ 5 min ; les images sont versionnées par `?v=<updated_at>` (nouvelle URL → nouveau cache) et le TTL R2 est 24 h. Si le MCP modifie `image` sans changer `updated_at`, l'URL ne change pas : le MCP doit bumper `updated_at` (contrat existant).
- **Cardinalité bornée** : pages ≤ 100, `q` ≤ 64, chemin ≤ 160, `v` ≤ 64 ; les valeurs hors limites ne sont pas mises en cache (mais restent rendues).
- Recommandation zone (hors périmètre, à faire par le parent) : une **Cache Rule** sur `/img/*` et éventuellement `/tag/*` pour servir les hits avant le Worker et économiser les invocations ; le Worker pose déjà les `Cache-Control` publics.

### 2.6 R2 privé et `/img/:id`

- Bucket : `pzz-link-images`, **privé** (pas de `r2.dev`, pas de domaine public, pas de clé S3). Binding `IMAGES`.
- Clé : `img/<item_id>/<sha256(image_url)>` (hex 64), calculée par WebCrypto. Pas d'extension, pas de texte utilisateur, pas de MD5 JS. L'`item_id` est un entier validé.
- Métadonnées : `httpMetadata.contentType` uniquement parmi `image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/avif`, `image/bmp`, `image/tiff` (les alias `image/jpg`, `image/x-ms-bmp` sont normalisés). Type absent/invalide → 404. Taille > `IMAGE_MAX_BYTES` (8 Mo) → 404.
- Flux `/img/:id` :
  1. id entier > 0, sinon 404 ;
  2. cache (`/img/<id>?v=`) → hit ;
  3. D1 `SELECT image, updated_at, created_at FROM items WHERE id = ?` ; item absent ou `image` vide → 404 négatif (60 s) ;
  4. clé SHA-256 → `IMAGES.get(key)` ;
  5. si trouvé : 200 avec `Content-Type`, `Content-Length`, `ETag` R2, `Cache-Control: public, max-age=86400, s-maxage=86400`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` ; `If-None-Match` → 304 ; `HEAD` sans corps ;
  6. si absent et `IMAGE_FETCH=off` (défaut) → 404 négatif ;
  7. si absent et `IMAGE_FETCH=on` → fetch SSRF (§2.7), contrôle magic bytes/taille, `put` R2, réponse.
- **Import hors ligne** : `scripts/plan-r2-import.ts` lit `faved.db` (lecture seule) + le cache images, calcule les clés SHA-256, détecte le type par magic bytes et écrit un manifeste JSONL `{key,file,contentType,size}` ; il signale `missing`, `unsupported`, `oversized`. L'upload se fait par l'opérateur avec `cf r2 objects put pzz-link-images/<key> --file <file> --content-type <type>` (voir §6). Aucun fetch réseau n'est nécessaire pour les 393 images existantes.
- **Limites R2 Free** : 10 Go-mois, 1 M opérations classe A/mois, 10 M classe B/mois, sortie gratuite. 93 Mo = <1 % du stockage ; 393 `put` = <0,1 % des classe A ; les `get` sont couverts par le cache (10 M/mois ≈ 50 images × 200 000 pages sans cache). Le Worker n'utilise **jamais** `list` (classe A).
- **Pas de `Range`** : les requêtes `Range` sont ignorées (réponse 200 complète) ; le viewer n'en a pas besoin.

### 2.7 SSRF côté Workers

`cloudflare/web/src/ssrf.ts` reprend la classification d'IP de Bun, sans `node:dns` :

- schéma `http`/`https` uniquement, **pas d'identifiants** dans l'URL, ports **80/443** uniquement (Bun autorisait tous les ports) ;
- IP littérales classées directement (IPv4, IPv6, IPv4-mapped, NAT64, Teredo, 6to4, ULA, link-local, multicast, plages doc/benchmark) ;
- noms bloqués : `localhost`, `*.localhost`, `*.local`, `*.internal`, `*.home.arpa`, `*.lan`, `*.home`, `*.corp`, `*.intranet`, `*.private`, `*.test`, `*.invalid`, noms mono-label, `metadata.google.internal`, `instance-data` ;
- résolution **DNS-over-HTTPS** (`cloudflare-dns.com/dns-query`, A + AAAA, timeout 3 s) puis vérification de **toutes** les adresses ; échec DNS → refus ;
- redirections `redirect: "manual"`, max 3 sauts, chaque `Location` revalidée (URL relative résolue) ;
- lecture du corps en flux avec **coupure immédiate** au-delà de `IMAGE_MAX_BYTES` (contrairement à Bun qui lit tout puis vérifie) ;
- types acceptés par magic bytes uniquement (SVG/HTML/JS refusés), jamais par en-tête ;
- limite résiduelle : rebinding DNS entre la résolution DoH et la connexion `fetch` (pas de pin d'IP possible dans Workers). C'est pourquoi **`IMAGE_FETCH=off` est le défaut** : le Worker ne fait aucun fetch sortant en fonctionnement normal ; l'import R2 est hors ligne.
- `/img/:id` n'accepte **aucune URL** en paramètre : impossible d'en faire un proxy ouvert.

### 2.8 Gzip et statique

- **Suppression de la compression manuelle** : pas de `Bun.gzipSync`, pas de `Content-Encoding` posé par le Worker. Cloudflare compresse automatiquement les réponses `text/html`, `text/css`, `text/javascript`, `application/json`, `image/svg+xml` selon `Accept-Encoding` ; les assets sont compressés par la plateforme. Les images R2 (déjà compressées) ne sont pas recompressées.
- `Vary: Accept-Encoding` est géré par l'edge ; le Worker ne fixe pas `Content-Length` pour les réponses HTML (il est recalculé après compression).
- `ETag` : `/tags.css` (FNV-1a du CSS) et `/img/:id` (ETag R2) ; 304 sans corps. Les pages HTML n'ont pas d'ETag applicatif (le cache edge et `Cache-Control` suffisent).
- Les assets ne passent pas par le Worker : aucun en-tête de sécurité Worker n'est appliqué aux CSS/JS/polices (ils ne contiennent pas de HTML et sont same-origin).

### 2.9 Pagination et recherche

- 50 lignes par page, `COUNT(*) OVER()` pour le total en une requête ; `page` borné à `MAX_PAGE` ; page hors limite → dernière page (comportement Bun).
- `?partial=1` : JSON `{html,next}` `no-store`, identique au contrat Bun ; utilisé par `app.js` en fallback de l'instant UI.
- Recherche SQL : `instr(lower(titre), q)` → 3, `description` → 2, `commentaires` → 2, `url` → 1, tri `score DESC, id DESC`. `q` vide → page « No search yet. » sans requête de page.
- Divergence connue : `lower()` SQLite ASCII vs `toLocaleLowerCase()` Bun (accents). Les tests de parité couvrent l'ASCII.

---

## 3. CPU Free 10 ms et risque de quota

### 3.1 Mesures

**Bun, fixture 2 000 items / 48 tags / 4 039 liens, SQLite en mémoire, cache désactivé** (les temps incluent la latence SQLite locale, pas le réseau D1) :

| Route | Médiane | Brut / gzip | Appels D1 | Batch | Lignes retournées | R2 |
|---|---:|---:|---:|---:|---:|---:|
| `/` | 40,4 ms | 47,3 / 4,1 Ko | 5 | 1 | 4 239 | 0 |
| `/search?q=sqlite` | 29,4 ms | 48,8 / 3,3 Ko | 5 | 1 | 4 245 | 0 |
| `/tag/Dev` | 50,3 ms | 50,0 / 3,7 Ko | 5 | 1 | 4 257 | 0 |
| `/bookmark/1500` | 17,3 ms | 15,9 / 2,4 Ko | 5 | 1 | 4 091 | 0 |
| `/tags.css` | 26,8 ms | 6,2 / 0,8 Ko | 3 | 1 | 4 088 | 0 |
| `/img/1500` | 1,0 ms | — | 1 | 0 | 0 | 1 `get` |
| cache chaud (toutes) | 0,3–0,6 ms | — | 0 | 0 | 0 | 0 |

Décomposition (Bun, même fixture) : `loadSidebarSnapshot` 10,9 ms ; `buildSidebarSnapshot` (compteurs) 3,2 ms ; `buildSidebarModel` 0,3 ms ; `loadPage` 13,4 ms ; `renderTagPaletteCss` 3,3 ms ; rendu `Layout` + 50 lignes 9,2 ms (dont lignes seules 6,9 ms) ; snapshot JSON sidebar 7,7 Ko (parse 0,05 ms). `INSTANT_UI=inline` sur 2 000 items : **111 ms, 568,7 Ko / 44,3 Ko gzip**.

Sur le seed D1 local (412 items, 103 tags, 420 liens), la sidebar ne lit que **524 lignes** (103 + 420 + 1) mais le HTML fait **100,7 Ko** (sidebar à 103 tags) : le coût de rendu JSX devient dominant devant les lignes D1. Le fixture 2 000/48/4 039 reste le pire cas « liens » ; les deux dimensions (nombre de tags et nombre de liens) doivent être surveillées.

> Ces chiffres sont mesurés sous **Bun/JSC sur le Pi**, pas sous `workerd`. Les attentes réseau D1/R2 ne comptent pas dans le CPU Workers ; le CPU restant est le mapping JS, l'agrégation des compteurs, le rendu JSX et la palette. Les mesures réelles devront être confirmées via `wrangler dev` (config archivée) ou l'observabilité Cloudflare (non fait ici, aucun déploiement).

### 3.2 Budget CPU estimé par requête (Free = 10 ms)

| Cas | CPU estimé | Risque |
|---|---:|---|
| Hit cache page / `tags.css` / image | ~0,3–1 ms | sûr |
| Miss page avec **sidebar en cache** (HTML pré-rendu pour `/` et `/search`) | ~4–8 ms ; ~5–9 ms pour `/tag/*` et détail | limite ; dépend du rendu JSX V8 |
| Miss page avec **sidebar froide** | ~10–15 ms | **risque 1102** (dépassement 10 ms) |
| Miss `/tags.css` avec sidebar chaude | ~2–4 ms | OK |
| Miss `/img/:id` (R2) | ~1–2 ms | sûr |
| `/healthz` | <0,5 ms | sûr |
| `INSTANT_UI=inline` (2 000 items) | >50 ms | **incompatible Free** ; plafonné à 300 items |

Le chemin chaud est sûr ; le danger est le **cold miss** (première requête après expiration ou purge, ou cache indisponible sur `workers.dev`). Une erreur 1102 empêche de remplir le cache : c'est un cercle vicieux si le trafic est faible et espacé.

### 3.3 Risques de quota

| Ressource | Limite Free | Consommation du Worker | Risque / mitigation |
|---|---|---|---|
| Workers requêtes | 100 000/j | 1 par requête dynamique ; assets non comptés ; hits Cache API **comptés** (le Worker s'exécute) | bots/scanners ; Cache Rules de zone pour servir avant le Worker ; WAF (hors périmètre) |
| Workers CPU | 10 ms/invocation | hits ~0,5 ms ; miss page 5–15 ms | cold miss 1102 ; préchauffage sidebar, TTL plus long, cache de zone |
| Sous-requêtes | 50/invocation | 1 batch D1 + 1–2 requêtes + 1 R2 | très loin de la limite |
| D1 lignes lues | 5 M/j | sidebar 4 088 ; page ~51–101 ; recherche ~2 000+ | **principal risque** : ~1 200 sidebar misses/j ou ~2 500 recherches/j ; avec cache 5 min : 288 sidebar misses/j ≈ 1,18 M lignes/j ; pages ≈ 51 lignes/miss → ~75 k misses/j si sidebar chaude ; recherche à cache 64 car. à surveiller |
| D1 lignes écrites | 100 000/j | 0 (viewer) | writes MCP hors périmètre |
| D1 stockage | 5 Go | collection ~quelques Mo | OK |
| R2 stockage | 10 Go-mois | 93 Mo | OK (<1 %) |
| R2 classe A | 1 M/mois | import 393 `put` ; aucun `list` | OK |
| R2 classe B | 10 M/mois | 1 `get` par miss image ; cache 24 h | 50 images/page × 200 k pages sans cache = 10 M ; avec cache, OK ; surveiller |
| Cache CDN | 512 Mo (Free) | pages ~47–100 Ko, sidebar 8–22 Ko, images 93 Mo | cardinalité bornée ; éviction LRU |

**Scénario noir :** cache indisponible (`workers.dev`) → chaque page coûte 4 088 lignes D1 + ~10 ms CPU → 5 M / 4 088 ≈ **1 223 pages/jour** avant épuisement D1, et 1102 probable dès les premières. **Le domaine custom + Cache API est une condition de fonctionnement**, pas une optimisation.

### 3.4 Optimisations retenues (déjà dans le squelette, sans Paid)

1. `INSTANT_UI=off` par défaut (supprime 569 Ko et ~70 ms de rendu) ; `inline` plafonné à 300 items.
2. Pagination SQL ciblée + `COUNT(*) OVER()` ; plus de `loadCollection` par page.
3. Sidebar en un `batch` + snapshot JSON cacheable 300 s (7,7–22 Ko) ; plus de recalcul des compteurs à chaque page chaude.
4. Cache page canonique 300 s + `stale-while-revalidate` ; clés bornées (100 pages, `q` 64, chemin 160).
5. `/img/:id` : 1 requête D1 + 1 `get` R2, cache 24 h, ETag/304, 404 négatif 60 s.
6. `/tags.css` : cache + ETag/304.
7. Assets servis avant le Worker (0 CPU Worker, gzip/ETag plateforme).
8. Pas de gzip manuel ; pas de `loadCollection` pour `/img` ou `/tags.css`.
9. `IMAGE_FETCH=off` : pas de fetch sortant, pas de CPU SSRF, pas de risque de rebinding.
10. `waitUntil` pour les écritures cache ; erreurs de cache avalées.
11. **Fragment HTML de la sidebar par défaut mis en cache** (`/_pzz/cache/sidebar-html`, ~28 Ko pour 103 tags) : `/` et `/search` réutilisent le HTML pré-rendu (injecté via `dangerouslySetInnerHTML`), ce qui évite de re-rendre 100+ lignes de tags à chaque miss de page ; les pages `/tag/*` et `/bookmark/*` avec tag actif rendent la sidebar normalement. Testé : le HTML est identique au rendu direct.

### 3.5 Optimisations proposées (à faire si la mesure les rend nécessaires)

- **Préchauffer la sidebar** : Cron Trigger Free (10 ms CPU) qui recharge `loadSidebarSnapshot` et écrit le snapshot en cache (et éventuellement `/tags.css`), pour que les misses de page aient toujours la sidebar chaude. À implémenter dans un handler `scheduled` (non inclus dans le squelette) ; vérifier que `caches.default` est accessible depuis un cron sur le domaine custom.
- **Précalculer les compteurs de tags dans D1** (table `tag_counts` ou vue matérialisée mise à jour par le MCP) : supprime les 4 039 lignes lues et l'agrégation JS à chaque miss sidebar. Dépend de la piste D1/MCP (migration séparée).
- **Étendre le fragment HTML de sidebar aux tags actifs** : aujourd'hui `/tag/*` et `/bookmark/*` avec tag actif re-rendent la sidebar ; un cache par tag actif (ou un post-traitement `is-active`/`open`) réduirait encore le CPU des pages de tag.
- **FTS5** pour `/search` (table virtuelle D1 + triggers ou maintenance MCP) : réduit les 2 000 lignes scannées par recherche ; dépend du socle D1.
- **Cache Rules de zone** sur `/img/*`, `/tags.css`, `/tag/*` : les hits sont servis avant le Worker (pas d'invocation, pas de CPU). Respecter les `Cache-Control` déjà posés.
- **`INSTANT_UI=endpoint`** : snapshot JSON servi par `/api/snapshot` (cache 300 s) et chargé par un `app.workers.js` dérivé ; permettrait la recherche instantanée sans embarquer 569 Ko par page. Non implémenté (nécessite une copie de `app.js`).
- **Réduire `PAGE_SIZE`** (ex. 30) : moins de HTML/CPU par miss, mais change la pagination et la parité avec le verrou `bench/instant-ui` ; à ne faire qu'avec un accord explicite.
- **`Cache-Control: immutable`** sur `/img/:id?v=` : sûr si `v` vient toujours de `updated_at` ; gain marginal, à décider.
- **Surveillance** : dashboard D1 `rows_read`, Workers `cpuTime`, erreurs 1102/1027, R2 class B ; seuils d'alerte à 60 % des quotas.

---

## 4. Squelette et tests

### 4.1 Arborescence

```
cloudflare/web/
  package.json            scripts test/typecheck/dev/deploy:dry-run (Hono ^5.0.5)
  tsconfig.json           strict, JSX hono/jsx, types bun-types
  ../legacy/web.wrangler.toml  config Wrangler archivée (non active ; cf utilise cloudflare.config.ts)
  .gitignore              node_modules, dist, .wrangler, .dev.vars
  README.md               raccourci vers ce document
  src/
    index.ts              entrée Worker (fetch)
    app.tsx               routes GET/HEAD, cache, 405, /img, /tags.css, /healthz
    views.tsx             SSR Hono JSX (parité Bun, snapshot optionnel)
    db.ts                 requêtes D1 ciblées, batch sidebar, pagination, recherche
    sidebar.ts            arbre de tags, compteurs distincts, snapshot cacheable
    tag-palette.ts        palette OKLCH (copie parité)
    images.ts             clé R2 SHA-256, lecture R2, fetch+put optionnel, réponses/ETag
    ssrf.ts               classification IP, hostnames, DoH, fetch borné, magic bytes
    cache.ts              CacheLike, MemoryCache/NoopCache, helpers Cache API
    security.ts           CSP/en-têtes, réponses HTML/JSON/texte
    config.ts             vars + bornes
    env.ts, types.ts      bindings et types structurels D1/R2/Cache
    url.ts                displayHost (copie)
  scripts/
    plan-r2-import.ts     manifeste JSONL cache Faved → clés R2 (hors ligne)
  test/
    helpers.ts            FakeD1 (SQLite réel en mémoire), FakeR2, MemoryCache, fixture
    app.test.ts           pages, pagination, recherche, tags, détail, 405, cache, inline, config
    images.test.ts        R2, /img, ETag/304, HEAD, fetch SSRF, limites
    ssrf.test.ts          IP, hostnames, URL, redirections, DoH, magic bytes
    parity.test.ts        sidebar, palette, HTML, ordre de recherche vs Bun
    import-plan.test.ts   manifeste R2
```

### 4.2 Commandes et résultats

```sh
cd cloudflare/web
bun run test                                     # 43 pass, 0 fail, 517 expect(), 5 fichiers
bun run typecheck                                # tsc --noEmit -p tsconfig.json, exit 0
# Dry-run historique avec la config Wrangler archivée :
bunx wrangler@4 deploy --dry-run --outdir /tmp/pzz-wrangler-out --config ../legacy/web.wrangler.toml
#   Read 10 files from the assets directory .../public   (9 fichiers dans public/)
#   Total Upload: 149.99 KiB / gzip: 37.47 KiB
#   bindings: DB (D1), IMAGES (R2), ASSETS, vars
```

- `bun-types` est déclaré dans `cloudflare/package.json` (et `cloudflare/web/tsconfig.json` l'utilise) ; `bun run typecheck` à la racine de `cloudflare/` couvre `src`, `tests`, `mcp`, `web/src`, `d1/src`.

- `biome check` avec la config racine **ignore** `cloudflare/` (le `biome.json` racine n'inclut que `src`, `tests`, `scripts`). Un check avec une config dédiée passe (0 erreur, 0 avertissement) ; la CI devra ajouter un job `cloudflare/web` (hors périmètre CI).
- `bun test` racine découvre aussi `cloudflare/web/test/*.test.ts` (ils passent) ; `bun run typecheck` racine n'inclut pas `cloudflare/` (tsconfig racine `include` limité). Aucun fichier racine n'a été modifié.

### 4.3 Smoke test workerd local (non déployé)

En complément des tests Bun, le Worker a été exécuté localement avec `wrangler dev --local` (config archivée) sur une base D1 locale (migrations `0001`/`0002` + seed 412 items / 103 tags / 420 liens) et un bucket R2 local :

- `/healthz` → 200 JSON ; `/` → 200 HTML **100 700 octets** (sans snapshot), `X-Pzz-Cache: MISS` puis **HIT** au second appel (Cache API locale fonctionnelle) ; `/tag/Dev` → 200 (98 432 octets) ; `/search?q=sqlite` → 200 (48 394 octets) ; `/tags.css` → 200 (13 621 octets, ETag) ; `?partial=1` → JSON `no-store` ; `POST /` → 405 `Allow: GET, HEAD` ; `GET /mcp` → 404, `POST /mcp` → 405.
- `/img/10` avec un objet R2 local `img/10/<sha256>` (PNG 16 octets, `content-type: image/png`) → 200, `Content-Type: image/png`, `Cache-Control: public, max-age=86400, s-maxage=86400`, `ETag`, `nosniff`, CSP sandbox ; second appel → `X-Pzz-Cache: HIT` ; `If-None-Match` → **304**. `/img/1` sans objet → 404 négatif.
- Temps muraux locaux (indicatifs, pas du CPU) : ~30 ms sur les hits, ~106 ms sur un cold `/tag/Design`. Le dev local ajoute sa propre latence ; ces chiffres ne remplacent pas une mesure `cpuTime` en observabilité.

### 4.4 Couverture des tests

- Rendu : titres, sidebar, compteurs, `details open`, vignettes versionnées, fallback, scripts externes, CSP, pas de template par défaut.
- Pagination : 50 max, `Load more`, `?page=2`, `?page=999` → dernière page, `?page=abc` → page 1, `?partial=1` JSON `no-store`.
- Tag : sous-arbre, chemins encodés, casse, 404, tag racine homonyme.
- Recherche : score, casse, vide, aucun résultat, échappement XSS, ordre identique à Bun.
- Détail : métadonnées, image versionnée, `from` same-origin, backslash/`//`/schémas externes refusés, 404.
- Lecture seule : 405 + `Allow` sur toutes les routes, `/mcp` non monté.
- Cache : hit sans D1, clé canonique (params inconnus), sidebar séparée, partial non caché, 304 `tags.css`.
- Images : clé SHA-256, types autorisés, taille, 404 négatif, cache edge, ETag/304, HEAD, fetch public, refus loopback/DNS privé/redirection privée/type invalide/taille/redirections infinies, `IMAGE_FETCH=off` sans appel réseau.
- SSRF : plages IPv4/IPv6, hostnames, ports/credentials, DoH, coupure de flux.
- Parité : compteurs/chemins/enfants, palette CSS identique, HTML `/` identique hors snapshot, ordre de recherche.
- Import R2 : clé, type, taille, manquants, non supportés.

---

## 5. Dépendances du socle D1/MCP

| Dépendance | Attendu | Impact si absent |
|---|---|---|
| Base D1 + binding `DB` | `database_id` fourni par la piste D1 ; renseigner `PREVIEW_D1_ID`/`PROD_D1_ID` dans `cloudflare.config.ts` (les configs Wrangler sont archivées) | le Worker ne démarre pas / erreurs D1 |
| Schéma | `items`, `tags`, `items_tags` (schéma Faved), `pinned` entier, `image` texte, `updated_at` nullable | requêtes en échec |
| Index | déjà fournis par `cloudflare/d1/migrations/0002_indexes.sql` : `idx_items_tags_tag_item(tag_id, item_id)`, `idx_tags_parent(parent)` | sous-arbre/recherche par tag plus coûteux en lignes lues |
| `updated_at` | bumpé par le MCP à chaque update (image incluse) | cache image 24 h obsolète malgré `?v=` |
| R2 | bucket privé `pzz-link-images` + binding `IMAGES` ; objets `img/<id>/<sha256(url)>` avec `contentType` | `/img/:id` → 404 (placeholder) |
| Import images | exécuter `plan-r2-import.ts` + upload opérateur, ou écriture R2 par la piste MCP lors des writes | images existantes non servies |
| MCP | `/mcp` public et `/mcp-private` privé portés par le **même Worker unique** `pzz-link` (`cloudflare/src/index.ts` importe `cloudflare/mcp/handler.ts`) ; `runWorkerFirst` dans `cloudflare.config.ts` empêche la couche Assets de servir ces chemins | si `runWorkerFirst` manque, `/mcp` peut être servi par les assets/le middleware Vite |
| Invalidation | pas de purge cache sur write MCP ; TTL 300 s + version `?v=` | pages/sidebar en retard ≤ 5 min |
| Recherche Unicode | `lower()` SQLite ASCII ; FTS5/colonne normalisée si besoin | divergence accents avec Bun |
| Compteurs précalculés | optionnel (table D1) pour supprimer 4 088 lignes/miss sidebar | coût D1/CPU sur cold miss |
| Domaine custom + Cache API | requis pour que le cache fonctionne (workers.dev ne cache pas) | quota D1/CPU explose |
| Cache Rules / WAF | optionnel, config de zone (parent) | hits comptés comme invocations Worker |

**Contrat à aligner avec la piste MCP (état constaté) :** le squelette MCP actuel ne fait **ni `put` ni `delete` R2** (`cloudflare/mcp/write.ts` le note explicitement ; `cloudflare/docs/mcp.md` §11.4 liste le hook de cleanup comme « other owner »). Conséquences :

- une image ajoutée ou modifiée par le MCP n'existe pas dans R2 tant qu'un import hors ligne n'a pas tourné (ou que `IMAGE_FETCH=on` ne l'a pas récupérée au premier affichage) → `/img/:id` renvoie 404 et le viewer affiche le placeholder ;
- une image supprimée par le MCP laisse un objet orphelin dans R2 (coût stockage négligeable à cette échelle, mais à nettoyer) ;
- le helper `deleteImageObject(bucket, itemId, imageUrl)` est fourni dans `cloudflare/web/src/images.ts` (même dérivation de clé SHA-256) ; la piste MCP peut l'importer ou dupliquer la formule, mais son Worker n'a pas encore de binding `IMAGES` ;
- le MCP doit continuer à bumper `updated_at` à chaque update (image incluse) pour que `?v=` change.

À trancher par le parent : (a) import R2 périodique/post-write hors ligne, (b) ajout d'un binding `IMAGES` + `put`/`delete` dans le Worker MCP, ou (c) `IMAGE_FETCH=on` pour les nouvelles images (avec le risque SSRF/CPU documenté). Le Worker viewer ne fetch pas les images par défaut.

---

## 6. Checklist de déploiement ultérieur (staging fait ; prod à faire)

Le staging a été déployé avec le Worker unique `pzz-link` (preview `staging`, D1/R2 preview, seed synthétique). Les étapes ci-dessous restent la checklist de production.

1. Récupérer le `database_id` D1 de la piste D1 et renseigner `PREVIEW_D1_ID`/`PROD_D1_ID` dans `cloudflare.config.ts` (les configs `cloudflare/legacy/*.wrangler.toml` sont archivées et ne sont pas utilisées par cf).
2. Appliquer les index ci-dessus via la migration D1 (piste D1), pas depuis ce dossier.
3. Créer le bucket R2 `pzz-link-images` **privé** (aucun accès public, aucun domaine custom, pas de `r2.dev`) ; le bucket de preview est `pzz-link-images-preview`.
4. Générer le manifeste : `bun cloudflare/web/scripts/plan-r2-import.ts --db <faved.db> --image-dir <img> --out r2-import.jsonl` ; vérifier `missing/unsupported/oversized`.
5. Uploader les objets avec `cf r2 objects put pzz-link-images/<key> --file <file> --content-type <type>` (boucle sur le JSONL) ; vérifier quelques clés avec `cf r2 objects get`.
6. Déployer le Worker unique avec `cf deploy` sur un **domaine custom** (zone Cloudflare) pour activer la Cache API ; vérifier que `workersDev` est désactivé ou non utilisé pour le trafic réel.
7. Configurer éventuellement une Cache Rule `/img/*` (et `/tags.css`) pour servir les hits avant le Worker.
8. Vérifier les en-têtes (`curl -I`) : CSP, `Cache-Control`, `ETag`, `X-Pzz-Cache`, 304, 405, `/mcp` 404/405.
9. Surveiller : erreurs 1102 (CPU), 1027 (quota Workers), `rows_read` D1, classe B R2, taux de hit cache. Si 1102 sur cold miss : activer le préchauffage sidebar / précalcul des compteurs (§3.5).
10. Ne jamais mettre de token, clé S3 ou `database_id` sensible dans le dépôt ; aucun secret n'est requis pour le viewer (le secret MCP est porté par le même Worker).

---

## 7. Risques et points ouverts

| Risque | Gravité | Mitigation |
|---|---|---|
| Cold miss > 10 ms CPU (1102) | haute | cache-first, sidebar cache, préchauffage cron, précalcul compteurs, cache de zone |
| Cache API indisponible sur `workers.dev` | haute | domaine custom obligatoire ; sinon quota D1 ~1 223 pages/j |
| D1 5 M lignes/j (sidebar 4 088/miss, recherche 2 000/miss) | haute | cache sidebar 300 s, cache pages, FTS5/précalcul, borne cardinalité |
| Workers 100 k req/j | moyenne | Cache Rules, WAF, assets hors Worker |
| R2 classe B 10 M/mois | moyenne | cache image 24 h + ETag, 404 négatif |
| Images non importées → placeholders | moyenne | script d'import + contrat MCP |
| Cleanup R2 non branché côté MCP (images supprimées orphelines) | faible | helper `deleteImageObject` fourni ; hook à ajouter côté MCP (binding `IMAGES`) |
| `updated_at` non bumpé → image obsolète | moyenne | contrat MCP ; sinon purge/version explicite |
| Recherche accents (SQLite `lower`) | faible | FTS5/colonne normalisée (socle) |
| Rebinding DNS si `IMAGE_FETCH=on` | faible (off par défaut) | garder off ; import hors ligne |
| Snapshot inline sur grosse collection | haute si activé | plafond 300 items, off par défaut |
| Dérive de parité avec l'app Bun | moyenne | tests de parité ; copie `views.tsx`/palette à resynchroniser si Bun change |

**Points à trancher par le parent :** `database_id`/bucket (infra), domaine custom + Cache Rules (DNS/zone), qui importe les images (script web ou MCP), hook R2 `put`/`delete` côté MCP, activation éventuelle de `IMAGE_FETCH`, seuil `INSTANT_UI_MAX_ITEMS`, ajout d'un cron de préchauffage, job CI dédié `cloudflare/web`. Le routage `/mcp` + `/mcp-private` est résolu par le Worker unique (`runWorkerFirst` + `cloudflare/src/index.ts`).

---

## 8. Fichiers livrés

- `cloudflare/web/package.json`, `tsconfig.json`, `.gitignore`, `README.md` ; config Wrangler archivée `cloudflare/legacy/web.wrangler.toml`
- `cloudflare/web/src/` : `index.ts`, `app.tsx`, `views.tsx`, `db.ts`, `sidebar.ts`, `tag-palette.ts`, `images.ts`, `ssrf.ts`, `cache.ts`, `security.ts`, `config.ts`, `env.ts`, `types.ts`, `url.ts`
- `cloudflare/web/scripts/plan-r2-import.ts`
- `cloudflare/web/test/` : `helpers.ts`, `app.test.ts`, `images.test.ts`, `ssrf.test.ts`, `parity.test.ts`, `import-plan.test.ts`
- `cloudflare/docs/web-r2.md` (ce document)

Aucun fichier de `src/`, `public/`, `tests/`, `docs/` (hors `cloudflare/docs/`), `cloudflare/d1/`, `cloudflare/mcp/` ou CI n'a été modifié. Aucun déploiement, push, changement DNS ou Pi.
