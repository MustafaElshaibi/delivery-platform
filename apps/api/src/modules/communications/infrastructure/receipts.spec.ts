import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ReceiptRequest } from '../domain/delivery.js';
import { readPrice, sumPrices } from '../domain/price.js';
import { HttpSmsAdapter } from './httpsms.adapter.js';
import { hmac } from './signatures.js';
import { TwilioAdapter } from './twilio.adapter.js';
import { VonageAdapter, vonageSignature } from './vonage.adapter.js';
import { WhatsAppAdapter } from './whatsapp.adapter.js';

const URL_ = 'https://api.example.test/api/v1/communications/receipts/account-1';
const NOW = new Date('2026-12-22T10:00:00Z');
const seconds = NOW.getTime() / 1000;

function request(
  body: string,
  headers: Record<string, string> = {},
  extra: Partial<ReceiptRequest> = {},
): ReceiptRequest {
  return {
    url: URL_,
    header: (name) => headers[name],
    rawBody: Buffer.from(body),
    now: NOW,
    ...extra,
  };
}

describe('price', () => {
  it('keeps the exact text and never invents one', () => {
    expect(readPrice('-0.00750', 'usd')).toEqual({ amount: '-0.00750', currency: 'USD' });
    expect(readPrice('0.0333', undefined)).toEqual({ amount: '0.0333', currency: null });
    for (const bad of [null, undefined, '', 'free', 0.5, '1e3', '1,5']) {
      expect(readPrice(bad, 'USD')).toBeUndefined();
    }
  });

  it('adds the parts of a message exactly, or not at all', () => {
    expect(sumPrices(['0.1', '0.2'])?.amount).toBe('0.3');
    expect(sumPrices(['0.03330000', '0.0001'])?.amount).toBe('0.03340000');
    expect(sumPrices(['-0.5', '-0.05'])?.amount).toBe('-0.55');
    expect(sumPrices(['0.1', undefined])).toBeUndefined();
    expect(sumPrices([])).toBeUndefined();
  });
});

describe('Twilio receipts', () => {
  const read = (r: ReceiptRequest, authToken = '12345') =>
    new TwilioAdapter().receipts.read(r, { authToken });
  const form = (values: Record<string, string>) => new URLSearchParams(values).toString();
  const sign = (url: string, values: Record<string, string>, token = '12345', alg = 'sha1') =>
    hmac(
      alg,
      token,
      url +
        Object.keys(values)
          .sort()
          .map((k) => k + values[k])
          .join(''),
      'base64',
    );
  const params = { MessageSid: 'SM1', MessageStatus: 'delivered', To: '+967771234567' };
  const signed = () => ({ 'x-twilio-signature': sign(URL_, params) });

  it('accepts the signature of Twilio’s own SDK test (twilio-node validation.spec.js)', () => {
    const vector = {
      CallSid: 'CA1234567890ABCDE',
      Caller: '+14158675309',
      Digits: '1234',
      From: '+14158675309',
      To: '+18005551212',
    };
    const result = read(
      request(
        form(vector),
        { 'x-twilio-signature': 'RSOYDt4T1cUTdK1PDd93/VVr8B8=' },
        { url: 'https://mycompany.com/myapp.php?foo=1&bar=2' },
      ),
    );
    expect(result).toEqual([]);
  });

  it('reads a signed status, also when Twilio signed the default port or used SHA-256', () => {
    const delivered = [{ providerMessageId: 'SM1', state: 'DELIVERED' }];
    expect(read(request(form(params), signed()))).toEqual(delivered);
    const withPort = URL_.replace('.test/', '.test:443/');
    expect(read(request(form(params), { 'x-twilio-signature': sign(withPort, params) }))).toEqual(
      delivered,
    );
    expect(
      read(
        request(form(params), {
          'x-twilio-signature': sign(URL_, params, '12345', 'sha256'),
          'x-twilio-webhooks-signature-settings': 'key=k,algorithm=HMAC_SHA256',
        }),
      ),
    ).toEqual(delivered);
  });

  it.each([
    ['missing', request(form(params))],
    ['wrong', request(form(params), { 'x-twilio-signature': 'AAAA' })],
    ['altered body', request(form({ ...params, MessageStatus: 'failed' }), signed())],
    ['another URL', request(form(params), signed(), { url: `${URL_}2` })],
    [
      'another account’s token',
      request(form(params), { 'x-twilio-signature': sign(URL_, params, 'other') }),
    ],
  ])('refuses a %s signature', (_, refused) => {
    expect(read(refused)).toBeNull();
  });
});

describe('Vonage receipts', () => {
  const credentials = { apiKey: 'key', signatureSecret: 's3cret', signatureMethod: 'sha256' };
  const read = (r: ReceiptRequest, c: Record<string, string> = credentials) =>
    new VonageAdapter().receipts.read(r, c);
  const receipt = {
    'api-key': 'key',
    messageId: '0A0000000123ABCD1',
    msisdn: '967771234567',
    status: 'delivered',
    price: '0.03330000',
    timestamp: String(seconds - 5),
    nonce: 'n-1',
  };
  const signed = (values: Record<string, string>, c = credentials) => ({
    ...values,
    sig: vonageSignature(
      new Map(Object.entries(values)),
      c.signatureSecret,
      c.signatureMethod,
    ) as string,
  });
  const json = (values: Record<string, string>) => request(JSON.stringify(values));
  const delivered = [
    {
      providerMessageId: '0A0000000123ABCD1',
      state: 'DELIVERED',
      price: { amount: '0.03330000', currency: null },
    },
  ];

  // vonage-php-sdk-core, test/Client/SignatureTest.php
  const vector = new Map([
    ['message-timestamp', '2013-11-21 15:27:30'],
    ['messageId', '020000001B0FE827'],
    ['msisdn', '14843472194'],
    ['text', 'Test again'],
    ['timestamp', '1385047698'],
    ['to', '13239877404'],
    ['type', 'text'],
  ]);
  it.each([
    ['md5hash', 'd2e7b1dc968737c5998ad624e02f90b7'],
    ['md5', 'DDEBD46008C2D4E93CCE578A332A52D5'],
    ['sha1', '27D0D05C2876C7CB1720DBCDBA4D492E1E55C09A'],
    ['sha256', 'DDB8397C2B90AAC7F3882D306475C9A5058C92322EEF43C92B298B6E0FC0D330'],
  ])('signs as Vonage’s SDK does with %s', (method, expected) => {
    expect(vonageSignature(vector, 'my_secret_key_for_testing', method)?.toUpperCase()).toContain(
      expected.toUpperCase(),
    );
  });

  it('reads a signed receipt as JSON or a form, in either hex case', () => {
    expect(read(json(signed(receipt)))).toEqual(delivered);
    expect(read(request(new URLSearchParams(signed(receipt)).toString()))).toEqual(delivered);
    const upper = signed(receipt);
    expect(read(json({ ...upper, sig: upper.sig.toUpperCase() }))).toEqual(delivered);
  });

  it.each([
    ['missing signature', json(receipt)],
    ['altered', json({ ...signed(receipt), status: 'failed' })],
    ['old', json(signed({ ...receipt, timestamp: String(seconds - 3600) }))],
    ['future', json(signed({ ...receipt, timestamp: String(seconds + 3600) }))],
    ['undated', json(signed({ ...receipt, timestamp: '' }))],
    ['another key’s', json(signed({ ...receipt, 'api-key': 'other' }))],
    [
      'another account’s secret',
      json(signed(receipt, { ...credentials, signatureSecret: 'other' })),
    ],
    ['nested', request(JSON.stringify({ ...signed(receipt), extra: { a: 1 } }))],
  ])('refuses a %s receipt', (_, refused) => {
    expect(read(refused)).toBeNull();
  });

  it('cannot be verified without the signature settings', () => {
    expect(read(json(signed(receipt)), { apiKey: 'key' })).toBeNull();
  });
});

describe('httpSMS receipts', () => {
  const key = 'signing-key';
  const read = (r: ReceiptRequest) =>
    new HttpSmsAdapter().receipts.read(r, { webhookSigningKey: key });
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = (claims: Record<string, unknown> = {}, secret = key, alg = 'HS256') => {
    const signed = `${part({ alg, typ: 'JWT' })}.${part({
      aud: [URL_],
      iss: 'api.httpsms.com',
      iat: seconds,
      nbf: seconds - 600,
      exp: seconds + 600,
      sub: 'user',
      ...claims,
    })}`;
    return { authorization: `Bearer ${signed}.${hmac('sha256', secret, signed, 'base64url')}` };
  };
  const event = (type: string, data: Record<string, unknown> = {}) =>
    JSON.stringify({
      specversion: '1.0',
      type,
      data: { id: 'm-1', contact: '+967771234567', content: 'Wassel code: 123456', ...data },
    });
  const delivered = event('message.phone.delivered');

  it.each([
    ['message.phone.sent', {}, 'ACCEPTED'],
    ['message.phone.delivered', {}, 'DELIVERED'],
    ['message.send.failed', {}, 'FAILED'],
    ['message.send.expired', { message_id: 'm-1', is_final: true }, 'FAILED'],
  ])('maps %s', (type, data, state) => {
    expect(read(request(event(type, data), token()))).toEqual([
      { providerMessageId: 'm-1', state },
    ]);
  });

  it('ignores events that decide nothing', () => {
    const expired = event('message.send.expired', { message_id: 'm-1', is_final: false });
    expect(read(request(expired, token()))).toEqual([]);
    expect(read(request(event('phone.heartbeat.offline'), token()))).toEqual([]);
  });

  it.each([
    ['missing', {}],
    ['wrong key', token({}, 'other')],
    ['expired', token({ exp: seconds - 120 })],
    ['not yet valid', token({ nbf: seconds + 120 })],
    ['another audience', token({ aud: [`${URL_}2`] })],
    ['another issuer', token({ iss: 'elsewhere' })],
    ['other algorithm', token({}, key, 'none')],
  ] as Array<[string, Record<string, string>]>)('refuses a %s token', (_, headers) => {
    expect(read(request(delivered, headers))).toBeNull();
  });
});

describe('WhatsApp', () => {
  const credentials = {
    accessToken: 'stub-token',
    phoneNumberId: '1065',
    templateName: 'wassel_code',
    templateLanguage: 'ar',
    appSecret: 'app-secret',
    verifyToken: 'verify-me',
  };
  const adapter = new WhatsAppAdapter();
  const body = (phoneNumberId = '1065', status = 'read') =>
    JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: phoneNumberId },
                statuses: [{ id: 'wamid.X', status, recipient_id: '967771234567' }],
              },
            },
          ],
        },
      ],
    });
  const sign = (text: string, secret = 'app-secret') => ({
    'x-hub-signature-256': `sha256=${hmac('sha256', secret, text, 'hex')}`,
  });
  const read = (r: ReceiptRequest) => adapter.receipts.read(r, credentials);

  it('reads the statuses of its own number only', () => {
    expect(read(request(body(), sign(body())))).toEqual([
      { providerMessageId: 'wamid.X', state: 'DELIVERED' },
    ]);
    expect(read(request(body('2000'), sign(body('2000'))))).toEqual([]);
  });

  it.each([
    ['missing', request(body())],
    ['altered', request(body('1065', 'failed'), sign(body()))],
    ['another app’s', request(body(), sign(body(), 'other'))],
  ])('refuses a %s signature', (_, refused) => {
    expect(read(refused)).toBeNull();
  });

  it('answers Meta’s check only with the verify token', () => {
    const check = (query: Record<string, unknown>) =>
      adapter.receipts.handshake?.(query, credentials);
    const query = {
      'hub.mode': 'subscribe',
      'hub.verify_token': 'verify-me',
      'hub.challenge': '12345',
    };
    expect(check(query)).toBe('12345');
    expect(check({ ...query, 'hub.verify_token': 'wrong' })).toBeNull();
    expect(check({ ...query, 'hub.challenge': '<script>' })).toBeNull();
    expect(check({ ...query, 'hub.mode': 'other' })).toBeNull();
  });

  describe('sending', () => {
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
          res.end(JSON.stringify(reply.body));
        });
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(() => new Promise<void>((r) => void server.close(() => r())));

    const message = {
      referenceId: 'r',
      channel: 'SMS' as const,
      target: '+967771234567',
      purpose: 'VERIFY_PHONE',
      code: '123456',
    };
    const send = () => new WhatsAppAdapter(url).send(message, credentials);

    it('sends the configured authentication template with the one code', async () => {
      reply = { status: 200, body: { messages: [{ id: 'wamid.X' }] } };
      await expect(send()).resolves.toEqual({
        outcome: 'ACCEPTED',
        providerMessageId: 'wamid.X',
      });
      expect(seen.path).toBe('/v23.0/1065/messages');
      expect(seen.headers.authorization).toBe('Bearer stub-token');
      const code = [{ type: 'text', text: '123456' }];
      expect(JSON.parse(seen.body)).toEqual({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: message.target,
        type: 'template',
        template: {
          name: 'wassel_code',
          language: { policy: 'deterministic', code: 'ar' },
          components: [
            { type: 'body', parameters: code },
            { type: 'button', sub_type: 'url', index: '0', parameters: code },
          ],
        },
      });
    });

    it.each([
      [400, 'REJECTED'],
      [429, 'RETRYABLE'],
      [500, 'UNKNOWN'],
    ])('maps HTTP %i to %s, keeping only the error number', async (status, outcome) => {
      reply = { status, body: { error: { code: 131009, message: 'code 123456' } } };
      await expect(send()).resolves.toEqual({ outcome, errorClass: `HTTP_${status}_131009` });
    });

    it('does not call out without a template', async () => {
      await expect(
        new WhatsAppAdapter(url).send(message, { ...credentials, templateName: '' }),
      ).resolves.toEqual({ outcome: 'REJECTED', errorClass: 'NO_CREDENTIALS' });
    });
  });
});
