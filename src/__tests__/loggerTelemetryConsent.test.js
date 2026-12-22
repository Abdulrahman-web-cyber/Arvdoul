/**
 * The remote Logger sink is telemetry too. `privacy.shareUsageData=false` must
 * stop the network export even though local console logging continues.
 */

import { jest } from '@jest/globals';
import { Logger, setLogSink, setTelemetryEnabled, flushLogSink } from '../utils/Logger.js';

describe('Logger telemetry consent', () => {
  afterEach(() => {
    setLogSink(null);
    setTelemetryEnabled(true);
  });

  test('does not call the remote sink when telemetry is disabled', () => {
    const sink = jest.fn();
    setLogSink(sink);
    setTelemetryEnabled(false);
    const log = new Logger({ name: 'test', level: 'warn' });
    log.warn('should stay local');
    flushLogSink();
    expect(sink).not.toHaveBeenCalled();
  });

  test('still calls the remote sink when telemetry is enabled', () => {
    const sink = jest.fn();
    setLogSink(sink);
    setTelemetryEnabled(true);
    const log = new Logger({ name: 'test', level: 'warn' });
    log.warn('should export');
    flushLogSink();
    expect(sink).toHaveBeenCalledTimes(1);
  });
});
