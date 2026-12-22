import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('telemetry needs consent', () => {
  const hook = read('src/hooks/useUserSettings.js');
  const metrics = read('src/services/metricsService.js');
  const crashes = read('src/services/crashReportingService.js');

  test('the settings hook applies the switch to both sinks', () => {
    expect(hook).toMatch(/privacy\?\.shareUsageData !== false/);
    expect(hook).toMatch(/metricsService\.setEnabled\(shareUsageData\)/);
    expect(hook).toMatch(/crashReportingService\.setEnabled\(shareUsageData\)/);
  });

  test('metrics record nothing while disabled', () => {
    expect(metrics).toMatch(/incrementCounter\([^)]*\) \{\s*if \(!this\.enabled\) return;/);
    expect(metrics).toMatch(/setGauge\([^)]*\) \{\s*if \(!this\.enabled\) return;/);
    expect(metrics).toMatch(/recordHistogram\([^)]*\) \{\s*if \(!this\.enabled\) return;/);
  });

  test('crashes are logged locally but never exported while disabled', () => {
    expect(crashes).toMatch(/if \(!this\.enabled\) return crashReport;/);
  });
});
