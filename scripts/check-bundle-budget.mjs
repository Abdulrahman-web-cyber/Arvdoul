#!/usr/bin/env node
/**
 * Fail a production build when a single JS chunk or the total JS payload grows
 * past the measured budget. This is a regression fence, not a claim that the
 * current editor chunk is small enough; lowering the budget requires splitting
 * the chunk, not raising the number.
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_CHUNK_BYTES = 750 * 1024;
const MAX_TOTAL_BYTES = 11 * 1024 * 1024;
const assetsDir = join(process.cwd(), 'dist', 'assets');

let entries;
try {
  entries = readdirSync(assetsDir, { withFileTypes: true });
} catch {
  console.error(`No production bundle at ${assetsDir}; run npm run build first.`);
  process.exit(1);
}

const chunks = entries
  .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
  .map((entry) => ({ name: entry.name, bytes: statSync(join(assetsDir, entry.name)).size }))
  .sort((a, b) => b.bytes - a.bytes);

if (chunks.length === 0) {
  console.error('The production bundle contains no JS chunks.');
  process.exit(1);
}

const total = chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
const format = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;
const oversized = chunks.filter((chunk) => chunk.bytes > MAX_CHUNK_BYTES);

for (const chunk of chunks.slice(0, 5)) {
  console.log(`${format(chunk.bytes).padStart(10)}  ${chunk.name}`);
}
console.log(`total JS: ${format(total)} across ${chunks.length} chunks`);

if (oversized.length > 0) {
  console.error(`Chunk budget exceeded (${format(MAX_CHUNK_BYTES)}): ${oversized.map((c) => c.name).join(', ')}`);
  process.exit(1);
}
if (total > MAX_TOTAL_BYTES) {
  console.error(`Total JS budget exceeded (${format(MAX_TOTAL_BYTES)}): ${format(total)}`);
  process.exit(1);
}
