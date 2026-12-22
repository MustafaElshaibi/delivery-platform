import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { SecretBoxError } from '../../common/security/secret-box.js';
import { reportUnreadableSecret } from './secret-metrics.js';

describe('reportUnreadableSecret', () => {
  it('counts by purpose and code, and repeats nothing from the value or the error', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const provider = new MeterProvider({
      readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3_600_000 })],
    });
    metrics.setGlobalMeterProvider(provider);
    const logged: unknown[] = [];
    const logger = { warn: (...args: unknown[]) => void logged.push(args) };

    let parseError: unknown;
    try {
      JSON.parse('TOPSECRET-decrypted-text');
    } catch (error) {
      parseError = error;
    }
    const where = { provider: 'twilio-main' };
    const purpose = 'communication-credentials' as const;
    reportUnreadableSecret(logger, purpose, where, new SecretBoxError('SECRET_KEY_UNKNOWN'));
    reportUnreadableSecret(logger, purpose, where, parseError);
    reportUnreadableSecret(logger, purpose, where);
    await provider.forceFlush();

    const [metric] = exporter.getMetrics()[0]!.scopeMetrics[0]!.metrics;
    expect(metric!.descriptor.name).toBe('security.secret_unreadable');
    expect(metric!.dataPoints.map((p) => [p.attributes, p.value])).toEqual(
      ['SECRET_KEY_UNKNOWN', 'SECRET_CONTENT_INVALID', 'SECRET_KEY_MISSING'].map((code) => [
        { purpose, code },
        1,
      ]),
    );
    expect(logged).toHaveLength(3);
    expect(logged[1]).toEqual([
      { purpose, code: 'SECRET_CONTENT_INVALID', provider: 'twilio-main' },
      'A stored secret could not be read',
    ]);
    expect(JSON.stringify([logged, metric!.dataPoints])).not.toContain('TOPSECRET');
    await provider.shutdown();
    metrics.disable();
  });
});
