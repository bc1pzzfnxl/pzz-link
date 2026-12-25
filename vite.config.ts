// pzz: vite-plus tooling config
import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    ignorePatterns: [
      "node_modules/**",
      "dist/**",
      "coverage/**",
      ".agents/**",
      ".deepsec/**",
      ".wish/**",
      ".lat-build/**",
      "lat.md/.cache/**",
      ".scratch/**",
      "scripts/wish-*",
      "AGENTS.md",
      ".wish.json",
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    ignorePatterns: [
      "node_modules/**",
      "dist/**",
      "coverage/**",
      ".agents/**",
      ".deepsec/**",
      ".wish/**",
      ".lat-build/**",
      "lat.md/.cache/**",
      ".scratch/**",
      "scripts/wish-*",
      "AGENTS.md",
      ".wish.json",
    ],
  },
});
