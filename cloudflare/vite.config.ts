/**
 * Configuration Vite du Worker unique `pzz-link` (cf 1.4.0 + @cloudflare/vite-plugin).
 *
 * - `publicDir: "../public"` réutilise les assets statiques existants du dépôt
 *   (CSS, JS, fonts, favicon) sans les dupliquer sous cloudflare/.
 * - Le build écrit `.cloudflare/output/v1/` dans `cloudflare/` ; les assets
 *   sont servis à la racine du Worker (`/style.css`, `/app.js`, ...), sans
 *   préfixe `/cloudflare`.
 * - Ne pas ajouter de configuration Wrangler dans le même projet : cf et
 *   Workers Builds privilégient Wrangler dès qu'un fichier Wrangler existe.
 */
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: "../public",
  plugins: [cloudflare()],
});
