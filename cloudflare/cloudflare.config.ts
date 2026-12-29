/**
 * Configuration `cf` 1.4.0 du Worker unique `pzz-link`.
 *
 * Un seul Worker sert le viewer (`/`), le MCP public (`/mcp`, 9 outils lecture
 * seule) et le MCP privé (`/mcp-private`, 18 outils, bearer secret, write
 * gate). Les routes sont décidées dans `src/index.ts` : aucun Workers Route à
 * maintenir.
 *
 * À adapter avant le premier deploy :
 * - remplacer les IDs D1 (prod + preview) par les vrais IDs D1 (pas des secrets) ;
 * - confirmer `CUSTOM_DOMAIN` (zone bc1pzzfnxl.com, plan Free Website).
 *
 * Rappels :
 * - cf s'exécute avec Node.js (>= 22.19), jamais avec Bun : `npx cf ...` ou
 *   `./node_modules/.bin/cf ...`, pas `bunx cf`.
 * - `isPreview` est vrai pour `cf previews deploy` : les previews utilisent la
 *   base D1 et le bucket R2 de preview, jamais les ressources de production.
 * - Les valeurs secrètes ne sont jamais dans ce fichier : `bindings.secret()`
 *   déclare seulement le binding ; la valeur est posée dans le dashboard
 *   (Worker > Settings > Variables and Secrets, et Previews Base pour les
 *   previews) ou via `cf deploy --secrets-file` avec un fichier hors dépôt.
 */
import { bindings, defineConfig } from "cf/config";

// IDs D1 : jamais des secrets, mais à remplacer avant le premier deploy.
const PROD_D1_ID = "3695da4e-d76f-4f32-94d7-e361074468e9";
const PREVIEW_D1_ID = "5dafe935-a8b7-4dc9-86bd-e1f7bdb7831b";

// Buckets R2 : le bucket de preview est séparé pour ne jamais lire/écrire les
// images de production depuis une preview.
const PROD_R2_BUCKET = "pzz-link-images";
const PREVIEW_R2_BUCKET = "pzz-link-images-preview";

// Domaine cible : zone bc1pzzfnxl.com (Free Website), aucun enregistrement
// existant pour ce sous-domaine au moment de l'audit. Custom Domain = DNS +
// certificat gérés par Cloudflare ; les previews restent sur workers.dev.
const CUSTOM_DOMAIN = "pzz-link.bc1pzzfnxl.com";

// Point d'entrée unique qui route `/`, `/mcp` et `/mcp-private`.
const ENTRYPOINT = "./src/index.ts";

export default defineConfig(({ isPreview }) => ({
  worker: {
    name: "pzz-link",
    entrypoint: ENTRYPOINT,
    compatibilityDate: "2026-12-01",

    // Production uniquement sur le Custom Domain ; les Preview URLs restent
    // sur workers.dev (pas de wildcard custom domain, qui demanderait
    // ACM/Total TLS payant sur le plan Free). Pour un premier test avant que
    // le Custom Domain soit prêt, passer temporairement workersDev à true
    // (URL `pzz-link.<subdomain>.workers.dev`), puis revenir à false.
    workersDev: false,
    previewUrls: true,

    // Custom Domain uniquement en production ; les previews utilisent
    // `<preview>-pzz-link.<subdomain>.workers.dev`.
    domains: isPreview
      ? []
      : [{ hostname: CUSTOM_DOMAIN, production: true, previews: false }],

    // Comportement runtime des assets ; la source des assets est produite par
    // le build Vite (`publicDir: "../public"` dans vite.config.ts).
    // `runWorkerFirst` envoie les chemins MCP directement au Worker avant la
    // couche Assets (et avant le middleware Vite en `cf dev`, qui sinon sert
    // `/mcp` comme le module source `mcp/index.ts`). Aucun asset ne vit sous
    // ces chemins.
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/mcp", "/mcp/*", "/mcp-private", "/mcp-private/*"],
    },

    env: {
      // --- Bindings D1 / R2 / Assets -------------------------------------
      DB: bindings.d1({ id: isPreview ? PREVIEW_D1_ID : PROD_D1_ID }),
      IMAGES: bindings.r2({
        name: isPreview ? PREVIEW_R2_BUCKET : PROD_R2_BUCKET,
      }),
      ASSETS: bindings.assets(),

      // --- Variables viewer (alignées sur cloudflare/legacy/web.wrangler.toml) --
      SITE_NAME: bindings.text("pzz-link"),
      SITE_URL: isPreview ? false : bindings.text(`https://${CUSTOM_DOMAIN}`),
      VERSION: bindings.text("1.4.0"),
      INSTANT_UI: bindings.text("off"),
      INSTANT_UI_MAX_ITEMS: bindings.text("300"),
      IMAGE_FETCH: bindings.text("on"),
      IMAGE_MAX_BYTES: bindings.text("8388608"),
      IMAGE_TIMEOUT_MS: bindings.text("10000"),
      PAGE_CACHE_TTL: bindings.text("300"),
      SIDEBAR_CACHE_TTL: bindings.text("300"),
      IMAGE_CACHE_TTL: bindings.text("86400"),
      SEARCH_MAX_QUERY: bindings.text("100"),
      MAX_PAGE: bindings.text("2000"),

      // --- Variables MCP (alignées sur cloudflare/legacy/mcp.wrangler.toml) -----
      MCP_WRITE_ENABLED: bindings.text("true"),
      MCP_PUBLIC_ENABLED: bindings.text("true"),
      MCP_RESPONSE_MODE: bindings.text("json"),
      MCP_VERSION: bindings.text("1.4.0"),

      // --- Secret runtime (valeur hors dépôt) ----------------------------
      // Requis par /mcp-private ; sans valeur, l'endpoint privé répond 503
      // (fail-closed). Pour une rotation, ajouter temporairement
      // MCP_PRIVATE_TOKEN_PREVIOUS: bindings.secret() puis le retirer.
      MCP_PRIVATE_TOKEN: bindings.secret(),
    },
  },
}));
