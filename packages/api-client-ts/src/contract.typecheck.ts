// Compile-time contract check (not shipped logic): if the API contract changes incompatibly,
// `pnpm typecheck` fails here and in every consuming app.
import { createApiClient } from './index.js';

export async function contractSmokeCheck(): Promise<string | undefined> {
  const api = createApiClient({ baseUrl: 'http://localhost:3000' });
  const { data } = await api.POST('/api/v1/auth/login', {
    body: { identifier: '+967771234567', password: 'x', clientType: 'CUSTOMER_APP' },
  });
  const health = await api.GET('/api/v1/health/live');
  void health.data?.data.status;
  return data?.data.accessToken;
}
