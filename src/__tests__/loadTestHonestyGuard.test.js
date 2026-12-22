import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const loadDir = path.join(ROOT, 'tests/load');

describe('a load test must measure the platform', () => {
  const files = fs.readdirSync(loadDir).filter((name) => name.endsWith('.js'));

  test('there is at least one real load script', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  test('no load script fakes network I/O with a timer', () => {
    for (const file of files) {
      const source = fs.readFileSync(path.join(loadDir, file), 'utf8');
      expect(source).not.toMatch(/new Promise\([^)]*setTimeout/);
      expect(source).not.toMatch(/Math\.random\(\) \* 3/);
    }
  });

  test('every k6 script declares thresholds and makes a real HTTP call', () => {
    for (const file of files) {
      const source = fs.readFileSync(path.join(loadDir, file), 'utf8');
      expect(source).toMatch(/thresholds:/);
      expect(source).toMatch(/http\.(get|post|batch)\(/);
      expect(source).toMatch(/BASE_URL/);
    }
  });

  test('a manual workflow can run it', () => {
    const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/load-test.yml'), 'utf8');
    expect(workflow).toMatch(/workflow_dispatch:/);
    expect(workflow).toMatch(/k6 run tests\/load\/k6-health\.js/);
  });
});
