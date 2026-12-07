import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { captureError, type ErrorReport, setErrorReporter } from './error-reporting.js';
import { parseOtlpHeaders } from './otlp-headers.js';
import { CENSOR, scrubAttributes, scrubContext, scrubText } from './redaction.js';
import { SanitizingSpanExporter } from './sanitizing-exporter.js';
import { traceCarrier, traceLogFields } from './tracing.js';

describe('telemetry redaction', () => {
  it('censors sensitive keys, including every leaf of the log redaction list', () => {
    const clean = scrubAttributes({
      'http.request.header.authorization': 'Bearer abc',
      'app.otp': '123456',
      'app.pin': 4821,
      'app.street': 'Hadda street',
      'app.contactPhone': '771234567',
      'client.address': '203.0.113.7',
      'url.query': 'ticket=abc',
      'server.address': 'api.internal',
      'http.response.status_code': 200,
    });
    expect(clean).toEqual({
      'http.request.header.authorization': CENSOR,
      'app.otp': CENSOR,
      'app.pin': CENSOR,
      'app.street': CENSOR,
      'app.contactPhone': CENSOR,
      'client.address': CENSOR,
      'server.address': 'api.internal',
      'http.response.status_code': 200,
    });
  });

  it('strips query strings, link tokens and SQL literals', () => {
    const id = '0198f1c2-0000-7000-8000-000000000001';
    const clean = scrubAttributes({
      'url.full': `https://user:pw@sms.example/send/${'a'.repeat(43)}?api_secret=s3cret`,
      'url.path': `/api/v1/orders/${id}`,
      'db.query.text': "SELECT * FROM t WHERE name = 'O''Brien' AND id = $1",
    });
    expect(clean['url.full']).toBe(`https://${CENSOR}@sms.example/send/${CENSOR}`);
    expect(clean['url.path']).toBe(`/api/v1/orders/${id}`);
    expect(clean['db.query.text']).toBe("SELECT * FROM t WHERE name = '?' AND id = $1");
  });

  it('removes phones, emails, tokens and database row values from free text', () => {
    const text = scrubText(
      'SMS to +967 771 234 567 / 771234567 / a.b@example.com with eyJhbGci.eyJzdWIi.sig, ' +
        'Key (phone_e164)=(+967771234567) exists, redis://:hunter2@host:6379',
    );
    for (const secret of ['771', 'example.com', 'eyJ', 'hunter2']) {
      expect(text).not.toContain(secret);
    }
    expect(scrubContext({ order: { token: 't', note: 'call 771234567', n: 2 } })).toEqual({
      order: { token: CENSOR, note: `call ${CENSOR}`, n: 2 },
    });
  });

  it('scrubs span names, attributes, exceptions and status before export', async () => {
    const memory = new InMemorySpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: new SanitizingSpanExporter(memory) })],
    });
    const span = provider.getTracer('t').startSpan('send +967771234567');
    span.setAttribute('app.phone', '+967771234567');
    span.recordException(new Error('failed for +967771234567'));
    span.setStatus({ code: 2, message: 'no route to +967771234567' });
    span.end();

    const [exported] = memory.getFinishedSpans();
    expect(exported?.name).toBe(`send ${CENSOR}`);
    expect(
      JSON.stringify([exported?.attributes, exported?.events, exported?.status]),
    ).not.toContain('771234567');
  });

  it('parses OTLP headers', () => {
    expect(parseOtlpHeaders('')).toEqual({});
    expect(parseOtlpHeaders('x-key=a%20b=c, y = 2,broken')).toEqual({ 'x-key': 'a b=c', y: '2' });
  });
});

describe('error reporting', () => {
  afterEach(() => setErrorReporter(undefined));

  it('hands the registered reporter a redacted report and never throws', () => {
    const reports: ErrorReport[] = [];
    setErrorReporter({ report: (report) => reports.push(report) });
    captureError(new Error('code sent to +967771234567'), 'job', {
      queue: 'q',
      accessToken: 'abc',
    });
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      source: 'job',
      message: `code sent to ${CENSOR}`,
      context: { queue: 'q', accessToken: CENSOR },
    });
    expect(reports[0]?.stack).not.toContain('771234567');

    setErrorReporter({
      report: () => {
        throw new Error('tracker down');
      },
    });
    expect(() => captureError('boom', 'process')).not.toThrow();
  });

  it('adds no trace data when telemetry is not started', () => {
    expect(traceCarrier()).toEqual({});
    expect(traceLogFields()).toEqual({});
  });
});
