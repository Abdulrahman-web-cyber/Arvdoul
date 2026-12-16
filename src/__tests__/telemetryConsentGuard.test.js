import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test, jest } from '@jest/globals';
import metricsService from '../services/metricsService.js';
import crashReportingService from '../services/crashReportingService.js';
import { DEFAULT_SETTINGS } from '../services/settingsService.js';

/**
 * Telemetry ran unconditionally: `metricsService` recorded every counter and
 * `crashReportingService` exported every crash to Sentry with no user control.
 * `privacy.shareUsageData` is the switch, and it is only a switch if both
 * services actually stop when it is off — a toggle that persists and changes
 * nothing is theatre.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(repoRoot, rel), 'utf8');

afterEach(() => {
  metricsService.setEnabled(true);
  crashReportingService.setEnabled(true);
  jest.restoreAllMocks();
});

describe('telemetry consent', () => {
  test('the setting exists and defaults to on', () => {
    expect(DEFAULT_SETTINGS.privacy.shareUsageData).toBe(true);
  });

  test('the setting is applied to both services for the session', () => {
    const hook = read('src/hooks/useUserSettings.js');
    expect(hook).toContain('privacy?.shareUsageData');
    expect(hook).toContain('metricsService.setEnabled');
    expect(hook).toContain('crashReportingService.setEnabled');
  });

  test('the settings screen exposes the switch', () => {
    const screen = read('src/screens/SettingsScreen.jsx');
    expect(screen).toContain("updateSetting('privacy.shareUsageData'");
  });

  test('metrics stop recording when consent is withdrawn', () => {
    metricsService.setEnabled(true);
    metricsService.incrementCounter('consent_probe_counter', 1);
    expect(metricsService.getPrometheusMetrics()).toContain('consent_probe_counter 1');

    metricsService.setEnabled(false);
    metricsService.incrementCounter('consent_probe_counter', 1);
    metricsService.recordHistogram('consent_probe_histogram', 10);
    metricsService.setGauge('consent_probe_gauge', 5);

    metricsService.setEnabled(true);
    const text = metricsService.getPrometheusMetrics();
    expect(text).toContain('consent_probe_counter 1');
    expect(text).not.toContain('consent_probe_histogram');
    expect(text).not.toContain('consent_probe_gauge');
  });

  test('crash export stops when consent is withdrawn', async () => {
    const dispatch = jest.spyOn(crashReportingService, '_dispatchToSentry').mockResolvedValue(undefined);

    crashReportingService.setEnabled(false);
    await crashReportingService.reportCrash(new Error('consent probe'));
    expect(dispatch).not.toHaveBeenCalled();

    crashReportingService.setEnabled(true);
    await crashReportingService.reportCrash(new Error('consent probe'));
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});
