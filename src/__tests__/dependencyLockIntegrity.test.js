import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const rootLock = lock.packages?.[''] || {};

function numericVersion(version) {
  return String(version || '')
    .replace(/^[^\d]*/, '')
    .split('-')[0]
    .split('.')
    .slice(0, 3)
    .map((part) => Number(part) || 0);
}

function atLeast(actual, minimum) {
  const a = numericVersion(actual);
  const b = numericVersion(minimum);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return true;
}

describe('dependency lock integrity', () => {
  test('the lockfile root declares the same direct dependencies as package.json', () => {
    for (const field of ['dependencies', 'devDependencies']) {
      expect(rootLock[field] || {}).toEqual(pkg[field] || {});
    }
  });

  test('every package.json override is applied to the installed lockfile tree', () => {
    const overrides = pkg.overrides || {};
    expect(overrides['cross-spawn']).toBeTruthy();
    expect(overrides['websocket-driver']).toBeTruthy();
    expect(overrides['@grpc/grpc-js']).toBeTruthy();

    expect(lock.packages['node_modules/cross-spawn']?.version).toBe('7.1.2');
    expect(atLeast(lock.packages['node_modules/websocket-driver']?.version, '0.8.3')).toBe(true);
    expect(atLeast(lock.packages['node_modules/@grpc/grpc-js']?.version, '1.14.7')).toBe(true);

    const nestedGrpc = lock.packages['node_modules/@firebase/firestore/node_modules/@grpc/grpc-js'];
    if (nestedGrpc) {
      expect(atLeast(nestedGrpc.version, '1.14.7')).toBe(true);
    }
  });

  test('security-sensitive direct dependencies stay on their patched lines', () => {
    expect(atLeast(lock.packages['node_modules/dompurify']?.version, '3.5.1')).toBe(true);
    expect(atLeast(lock.packages['node_modules/react-router-dom']?.version, '7.18.7')).toBe(true);
    expect(atLeast(lock.packages['node_modules/react-router']?.version, '7.18.7')).toBe(true);
    expect(atLeast(lock.packages['node_modules/firebase']?.version, '12.19.0')).toBe(true);
  });
});
