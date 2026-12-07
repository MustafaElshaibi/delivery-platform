import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HttpSmsAdapter } from './httpsms.adapter.js';
import { VonageAdapter } from './vonage.adapter.js';

/** Local stand-ins for Vonage and httpSMS: no test ever sends a real message (D-019). */
describe('Vonage and httpSMS adapters', () => {
  let server: Server;
  let url: string;
  let reply: { status: number; body: unknown };
  let seen: { path?: string; headers: IncomingHttpHeaders; body: string };

  beforeAll(async () => {
    server = createServer((req, res) => {
      let data = '';
      req.on('data', (chunk) => (data += chunk));
      req.on('end', () => {
        seen = { path: req.url, headers: req.headers, body: data };
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((r) => void server.close(() => r())));

  const message = {
    referenceId: 'ref-1',
    channel: 'SMS' as const,
    target: '+967771234567',
    purpose: 'VERIFY_PHONE',
    code: '123456',
  };

  describe('Vonage', () => {
    const credentials = { apiKey: 'key', apiSecret: 'stub-secret', from: 'Wassel' };
    const send = () => new VonageAdapter(url).send(message, credentials);
    const parts = (...statuses: string[]) => ({
      status: 200,
      body: { messages: statuses.map((status) => ({ status, 'error-text': 'code 123456' })) },
    });

    it('posts a Unicode form with basic authentication', async () => {
      reply = parts('0');
      await expect(send()).resolves.toEqual({ outcome: 'ACCEPTED' });
      expect(seen.path).toBe('/sms/json');
      expect(seen.headers.authorization).toBe(
        `Basic ${Buffer.from('key:stub-secret').toString('base64')}`,
      );
      const form = new URLSearchParams(seen.body);
      expect(form.get('to')).toBe('967771234567');
      expect(form.get('from')).toBe('Wassel');
      expect(form.get('type')).toBe('unicode');
      expect(form.get('text')).toContain('123456');
    });

    it.each([
      [['1'], 'RETRYABLE', 'VONAGE_1'],
      [['9'], 'RETRYABLE', 'VONAGE_9'],
      [['4'], 'REJECTED', 'VONAGE_4'],
      [['5'], 'UNKNOWN', 'VONAGE_5'],
      [['0', '6'], 'UNKNOWN', 'VONAGE_6'],
      [[], 'UNKNOWN', 'BAD_ANSWER'],
    ])('maps part statuses %j to %s', async (statuses, outcome, errorClass) => {
      reply = parts(...statuses);
      await expect(send()).resolves.toEqual({ outcome, errorClass });
    });

    it('treats a server error or a non-JSON answer as no verdict', async () => {
      reply = { status: 502, body: {} };
      await expect(send()).resolves.toEqual({ outcome: 'UNKNOWN', errorClass: 'HTTP_502' });
      reply = { status: 200, body: '<html>' };
      await expect(send()).resolves.toEqual({ outcome: 'UNKNOWN', errorClass: 'BAD_ANSWER' });
    });

    it('does not call out without credentials', async () => {
      await expect(new VonageAdapter(url).send(message, {})).resolves.toEqual({
        outcome: 'REJECTED',
        errorClass: 'NO_CREDENTIALS',
      });
    });
  });

  describe('httpSMS', () => {
    const credentials = { apiKey: 'stub-key', from: '+967700000000' };
    const send = () => new HttpSmsAdapter(url).send(message, credentials);

    it('posts JSON with the API key header', async () => {
      reply = { status: 200, body: { data: { content: 'Wassel code: 123456' } } };
      await expect(send()).resolves.toEqual({ outcome: 'ACCEPTED' });
      expect(seen.path).toBe('/v1/messages/send');
      expect(seen.headers['x-api-key']).toBe('stub-key');
      expect(JSON.parse(seen.body)).toMatchObject({
        from: credentials.from,
        to: message.target,
        request_id: 'ref-1',
        content: expect.stringContaining('123456') as string,
      });
    });

    it.each([
      [401, 'REJECTED'],
      [422, 'REJECTED'],
      [429, 'RETRYABLE'],
      [500, 'UNKNOWN'],
    ])('maps HTTP %i to %s without keeping the response text', async (status, outcome) => {
      reply = { status, body: { message: 'Wassel code: 123456' } };
      await expect(send()).resolves.toEqual({ outcome, errorClass: `HTTP_${status}` });
    });
  });
});
