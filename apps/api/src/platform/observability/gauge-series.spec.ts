import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { GaugeSeries } from './gauge-series.js';

describe('GaugeSeries', () => {
  it('reports 0 for a group that has emptied, so its alert clears', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const provider = new MeterProvider({
      readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3_600_000 })],
    });
    const meter = provider.getMeter('test');
    const gauge = meter.createObservableGauge('cases');
    const series = new GaugeSeries(gauge);
    let rows = [{ attributes: { kind: 'A' }, value: 2 }];
    meter.addBatchObservableCallback((result) => series.observe(result, rows), [gauge]);

    const latest = async () => {
      exporter.reset();
      await provider.forceFlush();
      const [metric] = exporter.getMetrics()[0]?.scopeMetrics[0]?.metrics ?? [];
      return metric?.dataPoints.map((p) => [p.attributes.kind, p.value]);
    };

    expect(await latest()).toEqual([['A', 2]]);
    rows = [{ attributes: { kind: 'B' }, value: 1 }];
    expect(await latest()).toEqual([
      ['A', 0],
      ['B', 1],
    ]);
    await provider.shutdown();
  });
});
