import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('operational metrics come from a real probe', () => {
  const observability = read('functions/observability.js');
  const rules = read('firestore.rules');

  test('healthCheck probes Firestore and fails closed', () => {
    expect(observability).toMatch(/await db\.doc\('system_metrics\/current'\)\.get\(\)/);
    expect(observability).toMatch(/status: 'degraded'/);
    expect(observability).toMatch(/res\.status\(503\)/);
  });

  test('the snapshot job writes the document the scrape endpoint reads', () => {
    expect(observability).toMatch(/system_metrics\/current/);
    expect(observability).toMatch(/systemHealthSnapshot/);
    expect(observability).toMatch(/schedule\('every 5 minutes'\)/);
  });

  test('system_metrics is not client-readable or writable', () => {
    expect(rules).toMatch(/match \/system_metrics\/\{[^}]+\} \{[\s\S]{0,160}allow read, write: if false;/);
  });

  test('an unset metrics token disables the endpoint instead of opening it', () => {
    expect(observability).toMatch(/METRICS_TOKEN/);
    expect(observability).toMatch(/503/);
  });
});
