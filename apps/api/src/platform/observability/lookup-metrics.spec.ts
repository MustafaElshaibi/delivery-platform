import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { countInconclusiveLookup } from './lookup-metrics.js';

describe('countInconclusiveLookup', () => {
  it('counts each inconclusive lookup by kind, without ids', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const provider = new MeterProvider({
      readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3_600_000 })],
    });
    metrics.setGlobalMeterProvider(provider);

    countInconclusiveLookup('refund');
    countInconclusiveLookup('refund');
    countInconclusiveLookup('payout');
    await provider.forceFlush();

    const [metric] = exporter.getMetrics()[0]!.scopeMetrics[0]!.metrics;
    expect(metric!.descriptor.name).toBe('payments.lookup.inconclusive');
    expect(metric!.dataPoints.map((p) => [p.attributes, p.value])).toEqual([
      [{ kind: 'refund' }, 2],
      [{ kind: 'payout' }, 1],
    ]);
    await provider.shutdown();
    metrics.disable();
  });
});
