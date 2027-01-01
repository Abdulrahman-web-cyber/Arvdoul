import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const readSource = (relPath) => fs.readFileSync(path.join(root, relPath), 'utf8');

export const expectSourceContains = (relPath, needles) => {
  const source = readSource(relPath);
  for (const needle of needles) expect(source).toContain(needle);
};
