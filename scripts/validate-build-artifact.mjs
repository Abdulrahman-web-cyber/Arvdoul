#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

export function validateBuildArtifact(distDir = path.resolve('dist')) {
  const errors = [];
  const indexPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    errors.push(`missing ${indexPath}`);
    return errors;
  }
  const html = fs.readFileSync(indexPath, 'utf8');
  if (/\bVITE_[A-Z0-9_]+\b/.test(html)) {
    errors.push('index.html contains an unresolved VITE_* placeholder');
  }
  if (!/<script[^>]+src="\/assets\/[^"]+\.js"/.test(html)) {
    errors.push('index.html does not reference a hashed /assets/*.js bundle');
  }
  const assetsDir = path.join(distDir, 'assets');
  const jsAssets = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'))
    : [];
  if (jsAssets.length === 0) errors.push('no JavaScript bundles under dist/assets');
  if (!fs.existsSync(path.join(distDir, 'sw.js'))) errors.push('missing dist/sw.js');
  if (!fs.existsSync(path.join(distDir, 'manifest.json'))) errors.push('missing dist/manifest.json');
  return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const errors = validateBuildArtifact();
  if (errors.length) {
    console.error('[build-artifact] invalid production artifact:');
    for (const error of errors) console.error(` - ${error}`);
    process.exit(1);
  }
  console.log('[build-artifact] dist contains a hashed app bundle, service worker and manifest');
}
