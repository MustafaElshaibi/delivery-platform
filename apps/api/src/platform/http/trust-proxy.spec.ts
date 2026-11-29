import { ExpressAdapter } from '@nestjs/platform-express';
import type { Express, Request, Response } from 'express';
import request from 'supertest';
import { trustProxySetting } from './configure-app.js';

/**
 * T-OPS-010: the API must see the real client behind the reverse proxy, whether a request comes
 * straight from it (mobile apps) or through a console BFF as well (web). The address is the
 * client's only when every proxy in between is trusted.
 */
describe('client address behind proxies', () => {
  function appWith(setting: number | string[]) {
    // The Express instance NestJS runs in production (no separate express dependency).
    const app = new ExpressAdapter().getInstance<Express>();
    app.set('trust proxy', setting);
    app.get('/ip', (req: Request, res: Response) => {
      res.send(req.ip);
    });
    return app;
  }

  it('trusted ranges replace the hop count when configured', () => {
    expect(trustProxySetting({ TRUST_PROXY_HOPS: 1, TRUST_PROXY_SUBNETS: [] })).toBe(1);
    expect(
      trustProxySetting({ TRUST_PROXY_HOPS: 1, TRUST_PROXY_SUBNETS: ['172.31.240.0/24'] }),
    ).toEqual(['172.31.240.0/24']);
  });

  it('one trusted hop (reverse proxy) and two (proxy + BFF) both give the client', async () => {
    // The test client connects from loopback: it plays the last proxy.
    const app = appWith(
      trustProxySetting({ TRUST_PROXY_HOPS: 0, TRUST_PROXY_SUBNETS: ['loopback', '10.0.0.0/8'] }),
    );
    const direct = await request(app).get('/ip').set('X-Forwarded-For', '203.0.113.7');
    expect(direct.text).toBe('203.0.113.7');
    const viaBff = await request(app).get('/ip').set('X-Forwarded-For', '198.51.100.9, 10.0.0.5');
    expect(viaBff.text).toBe('198.51.100.9');
  });

  it('a forged address before an untrusted hop is not believed', async () => {
    const app = appWith(['loopback']);
    // 192.0.2.50 is not a trusted proxy, so whatever it claims about its own client is ignored.
    const res = await request(app).get('/ip').set('X-Forwarded-For', '1.2.3.4, 192.0.2.50');
    expect(res.text).toBe('192.0.2.50');
  });

  it('without trusted proxies the header is ignored (local development)', async () => {
    const app = appWith(trustProxySetting({ TRUST_PROXY_HOPS: 0, TRUST_PROXY_SUBNETS: [] }));
    const res = await request(app).get('/ip').set('X-Forwarded-For', '203.0.113.7');
    expect(res.text).not.toBe('203.0.113.7');
  });
});
