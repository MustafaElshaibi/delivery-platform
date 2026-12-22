import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { TwilioAdapter } from './twilio.adapter.js';

/** A local stand-in for Twilio: no test ever sends a paid message (D-019). */
describe('TwilioAdapter', () => {
  let server: Server;
  let url: string;
  let reply: { status: number; body: unknown };
  let seen: { path?: string; auth?: string; body: URLSearchParams };

  beforeAll(async () => {
    server = createServer((req, res) => {
      let data = '';
      req.on('data', (chunk) => (data += chunk));
      req.on('end', () => {
        seen = {
          path: req.url,
          auth: req.headers.authorization,
          body: new URLSearchParams(data),
        };
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((r) => void server.close(() => r())));

  /** A port nothing listens on (fetch refuses to even try low ports such as 1). */
  async function closedPortUrl() {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((r) => void probe.close(() => r()));
    return `http://127.0.0.1:${port}`;
  }

  const message = {
    referenceId: 'r',
    channel: 'SMS' as const,
    target: '+967771234567',
    purpose: 'VERIFY_PHONE',
    code: '123456',
  };
  const credentials = { accountSid: 'ACtest', authToken: 'stub-token', from: '+15005550006' };
  const send = () => new TwilioAdapter(url).send(message, credentials);

  it('posts the code with basic authentication', async () => {
    reply = { status: 201, body: { sid: 'SM1' } };
    await expect(send()).resolves.toEqual({ outcome: 'ACCEPTED', providerMessageId: 'SM1' });
    expect(seen.path).toBe('/2010-04-01/Accounts/ACtest/Messages.json');
    expect(seen.auth).toBe(`Basic ${Buffer.from('ACtest:stub-token').toString('base64')}`);
    expect(seen.body.get('To')).toBe(message.target);
    expect(seen.body.get('From')).toBe(credentials.from);
    expect(seen.body.get('Body')).toContain('123456');
  });

  it('uses a Messaging Service when the sender is one', async () => {
    reply = { status: 201, body: {} };
    await new TwilioAdapter(url).send(message, { ...credentials, from: 'MG123' });
    expect(seen.body.get('MessagingServiceSid')).toBe('MG123');
    expect(seen.body.get('From')).toBeNull();
  });

  it.each([
    [400, 'REJECTED'],
    [401, 'REJECTED'],
    [429, 'RETRYABLE'],
    [503, 'UNKNOWN'],
  ])('maps HTTP %i to %s without keeping the response text', async (status, outcome) => {
    reply = { status, body: { code: 21211, message: 'Wassel code: 123456' } };
    const result = await send();
    expect(result).toEqual({ outcome, errorClass: `HTTP_${status}_21211` });
  });

  it('treats a refused connection as not sent', async () => {
    await expect(
      new TwilioAdapter(await closedPortUrl()).send(message, credentials),
    ).resolves.toMatchObject({ outcome: 'RETRYABLE' });
  });

  it('refuses to send without credentials', async () => {
    await expect(new TwilioAdapter(url).send(message)).resolves.toEqual({
      outcome: 'REJECTED',
      errorClass: 'NO_CREDENTIALS',
    });
  });
});
