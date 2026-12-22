#!/usr/bin/env node
/**
 * Type-check every Supabase Edge entrypoint with Deno.
 *
 * `node --check` only parses TypeScript; it does not resolve imports or verify
 * the Supabase/Firebase helper types. A missing export or a `.catch()` on a
 * Postgrest builder passes syntax check and fails at runtime, so this is the
 * executable counterpart to `supabaseEdgeModuleGraph.test.js`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const functionsRoot = join(repoRoot, 'supabase', 'functions');
const entrypoints = readdirSync(functionsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => join(functionsRoot, entry.name, 'index.ts'))
  .filter((file) => existsSync(file))
  .sort();

if (entrypoints.length === 0) {
  console.error('No Supabase Edge entrypoints found.');
  process.exit(1);
}

let failed = 0;
console.log('deno lint supabase/functions');
try {
  execFileSync('npx', ['-y', 'deno', 'lint', '--config', 'supabase/functions/deno.json', 'supabase/functions'], {
    stdio: 'inherit',
    cwd: repoRoot,
  });
} catch {
  failed += 1;
}

console.log('deno test supabase/functions/_shared/edgePureLogic_test.ts');
try {
  execFileSync('npx', [
    '-y', 'deno', 'test', '--no-lock', '--allow-env',
    '--config', 'supabase/functions/deno.json',
    'supabase/functions/_shared/edgePureLogic_test.ts',
  ], { stdio: 'inherit', cwd: repoRoot });
} catch {
  failed += 1;
}

for (const file of entrypoints) {
  const relative = file.slice(repoRoot.length + 1);
  console.log(`deno check ${relative}`);
  try {
    execFileSync('npx', ['-y', 'deno', 'check', '--no-lock', '--config', 'supabase/functions/deno.json', file], { stdio: 'inherit', cwd: repoRoot });
  } catch {
    failed += 1;
  }
}

if (failed > 0) {
  console.error(`${failed}/${entrypoints.length} Edge entrypoints failed type checking.`);
  process.exit(1);
}
console.log(`${entrypoints.length}/${entrypoints.length} Edge entrypoints type-check cleanly.`);
