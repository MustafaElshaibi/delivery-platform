import { redactSearch } from './redact-search.js';

describe('redactSearch', () => {
  it('removes the search term from the URL and the parsed query', () => {
    expect(
      redactSearch({
        url: '/api/v1/admin/directory/customers?q=%2B967770000000&suspended=true',
        query: { q: '+967770000000', suspended: 'true' },
      }),
    ).toEqual({
      url: '/api/v1/admin/directory/customers?q=[REDACTED]&suspended=true',
      query: { q: '[REDACTED]', suspended: 'true' },
    });
  });

  it('leaves other requests alone', () => {
    expect(redactSearch({ url: '/a?faq=1', query: { faq: '1' } })).toEqual({
      url: '/a?faq=1',
      query: { faq: '1' },
    });
  });

  it('removes a webhook verify token (delivery receipts)', () => {
    expect(
      redactSearch({
        url: '/api/v1/communications/receipts/x?hub.mode=subscribe&hub.verify_token=secret',
        query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'secret' },
      }),
    ).toEqual({
      url: '/api/v1/communications/receipts/x?hub.mode=subscribe&hub.verify_token=[REDACTED]',
      query: { 'hub.mode': 'subscribe', 'hub.verify_token': '[REDACTED]' },
    });
  });
});
