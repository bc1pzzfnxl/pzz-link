#!/usr/bin/env bun
/**
 * Copy the four Geist variable fonts (Sans, Mono, Serif, Pixel) and their OFL
 * licence from the pinned `geist` npm package into `public/fonts/`.
 *
 * Usage: bun run fonts:sync
 */
import { copyFileSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const packageRoot = join(root, "node_modules", "geist");
const target = join(root, "public", "fonts");

const FILES: { from: string; to: string }[] = [
  { from: "dist/fonts/geist-sans/Geist-Variable.woff2", to: "Geist-Variable.woff2" },
  { from: "dist/fonts/geist-mono/GeistMono-Variable.woff2", to: "GeistMono-Variable.woff2" },
  { from: "dist/fonts/geist-serif/GeistSerifVF.woff2", to: "GeistSerifVF.woff2" },
  { from: "dist/fonts/geist-pixel/GeistPixelVF.woff2", to: "GeistPixelVF.woff2" },
  { from: "LICENSE.txt", to: "Geist-LICENSE.txt" },
];

mkdirSync(target, { recursive: true });
for (const file of FILES) {
  const source = join(packageRoot, file.from);
  const destination = join(target, file.to);
  copyFileSync(source, destination);
  console.log(`${file.to}: ${statSync(destination).size} bytes`);
}
console.log("Geist fonts synced from node_modules/geist into public/fonts.");
