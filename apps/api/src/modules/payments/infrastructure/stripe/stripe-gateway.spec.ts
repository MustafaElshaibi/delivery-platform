import { createStripeGateway, isDefinitiveRefusal, StripeGatewayError } from './stripe-gateway.js';

type Call = { path: string; method: string; headers: Record<string, string>; body: string };

/** Stub of the SDK's HTTP layer: records requests and answers with canned JSON. */
function fakeHttp(respond: (call: Call) => { status: number; json: unknown } | Error) {
  const calls: Call[] = [];
  const client = {
    getClientName: () => 'fake',
    makeRequest: async (
      _host: string,
      _port: string,
      path: string,
      method: string,
      headers: Record<string, string>,
      body: string,
    ) => {
      const call = { path, method, headers, body };
      calls.push(call);
      const r = respond(call);
      if (r instanceof Error) throw r;
      return {
        getStatusCode: () => r.status,
        getHeaders: () => ({ 'request-id': 'req_1' }),
        getRawResponse: () => ({}),
        toStream: () => null,
        toJSON: async () => r.json,
      };
    },
  };
  return { calls, client: client as never };
}

const session = {
  id: 'cs_test_1',
  object: 'checkout.session',
  url: 'https://checkout.stripe.com/c/pay/cs_test_1',
  status: 'open',
  payment_status: 'unpaid',
  expires_at: 1_800_000_000,
  livemode: false,
  amount_total: 2500,
  currency: 'usd',
  payment_intent: null,
  metadata: { attempt_id: 'att-1' },
};

describe('createStripeGateway (SDK wrapper, stubbed HTTP)', () => {
  it('sends a card-only hosted session with metadata on session and PaymentIntent', async () => {
    const { calls, client } = fakeHttp(() => ({ status: 200, json: session }));
    const gw = createStripeGateway('sk_test_wrapper_key_value', { httpClient: client });
    const view = await gw.createCheckoutSession({
      idempotencyKey: 'payment-attempt:att-1',
      amount: 2500,
      currency: 'usd',
      clientReferenceId: 'att-1',
      successUrl: 'https://app.test/ok',
      cancelUrl: 'https://app.test/no',
      expiresAt: 1_800_000_000,
      metadata: { attempt_id: 'att-1', payment_id: 'p', order_id: 'o', market_id: 'm' },
    });
    expect(view).toMatchObject({ id: 'cs_test_1', status: 'open', paymentIntentId: null });
    const call = calls[0]!;
    expect(call.path).toBe('/v1/checkout/sessions');
    expect(call.method).toBe('POST');
    expect(call.headers['Idempotency-Key']).toBe('payment-attempt:att-1');
    const body = new URLSearchParams(call.body);
    expect(body.get('mode')).toBe('payment');
    expect(body.get('ui_mode')).toBe('hosted_page');
    expect(body.get('allowed_payment_method_types[0]')).toBe('card');
    // Stripe turns local-currency conversion on by default; the order's currency is charged.
    expect(body.get('adaptive_pricing[enabled]')).toBe('false');
    expect(body.get('expires_at')).toBe('1800000000');
    expect(body.get('metadata[attempt_id]')).toBe('att-1');
    expect(body.get('payment_intent_data[metadata][attempt_id]')).toBe('att-1');
    expect(body.get('payment_intent_data[metadata][order_id]')).toBe('o');
    expect(body.get('line_items[0][price_data][unit_amount]')).toBe('2500');
    expect(body.get('line_items[0][price_data][currency]')).toBe('usd');
    expect(body.get('client_reference_id')).toBe('att-1');
  });

  it.each([
    [409, 'idempotency_key_in_use', 'server'],
    [400, 'idempotency_key_in_use', 'server'],
    [400, 'lock_timeout', 'server'],
    [429, 'lock_timeout', 'rate_limit'],
    [429, undefined, 'rate_limit'],
  ])(
    'never reads HTTP %i (code %s) as a refusal, though it says invalid_request',
    async (status, code, kind) => {
      const { client } = fakeHttp(() => ({
        status,
        json: { error: { type: 'invalid_request_error', code, message: 'busy' } },
      }));
      const gw = createStripeGateway('sk_test_wrapper_key_value', { httpClient: client });
      const error = await gw.expireCheckoutSession('cs_test_1', 'expire:att-1').catch((e) => e);
      expect(error).toMatchObject({ kind, statusCode: status });
      expect(isDefinitiveRefusal(error)).toBe(false);
    },
  );

  it('takes only a 4xx invalid request with a status as a definitive refusal', () => {
    const refusal = (status: number | null) =>
      isDefinitiveRefusal(new StripeGatewayError('invalid_request', null, status));
    expect([400, 404].map(refusal)).toEqual([true, true]);
    expect([null, 409, 429, 500].map(refusal)).toEqual([false, false, false, false]);
  });

  it('reads the balance with the key and keeps only the mode', async () => {
    const { calls, client } = fakeHttp(() => ({
      status: 200,
      json: { object: 'balance', livemode: false, available: [{ amount: 5, currency: 'usd' }] },
    }));
    const gw = createStripeGateway('sk_test_wrapper_key_value', { httpClient: client });
    expect(await gw.retrieveBalance()).toEqual({ livemode: false });
    expect(calls.map((c) => [c.method, c.path])).toEqual([['GET', '/v1/balance']]);
    expect(calls[0]!.headers['Authorization']).toBe('Bearer sk_test_wrapper_key_value');
  });

  it('normalises errors without leaking the SDK message or key', async () => {
    const { client } = fakeHttp(() => ({
      status: 400,
      json: {
        error: { type: 'invalid_request_error', message: 'Invalid key sk_test_wrapper_key_value' },
      },
    }));
    const gw = createStripeGateway('sk_test_wrapper_key_value', { httpClient: client });
    const error = await gw.expireCheckoutSession('cs_test_1', 'expire:att-1').catch((e) => e);
    expect(error).toBeInstanceOf(StripeGatewayError);
    expect(error.kind).toBe('invalid_request');
    expect(error.message).not.toContain('sk_test');
  });

  it('maps 5xx to an unknown-outcome error and a network failure to connection', async () => {
    const server = createStripeGateway('sk_test_wrapper_key_value', {
      httpClient: fakeHttp(() => ({ status: 500, json: { error: { type: 'api_error' } } })).client,
    });
    await expect(server.retrieveCheckoutSession('cs_test_1')).rejects.toMatchObject({
      kind: 'server',
    });
    const down = createStripeGateway('sk_test_wrapper_key_value', {
      httpClient: fakeHttp(() => new Error('socket hang up')).client,
    });
    await expect(down.retrieveCheckoutSession('cs_test_1')).rejects.toMatchObject({
      kind: 'connection',
    });
  });
});
