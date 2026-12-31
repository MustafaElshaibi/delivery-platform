import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';
import { createIsomorphicFn, getGlobalStartContext } from '@tanstack/react-start';
import { PageError } from './components/page-error';
import { OVERVIEW_KEY } from './lib/staff-work';
import { outcomeOf, tell } from './lib/outcome';
import { askStepUp } from './lib/step-up';
import { routeTree } from './routeTree.gen';

/** The CSP nonce of this request (start.ts). In the browser the router reads it from the page. */
const requestNonce = createIsomorphicFn()
  .server(() => getGlobalStartContext()?.nonce)
  .client(() => undefined);

export function getRouter() {
  const queryClient: QueryClient = new QueryClient({
    mutationCache: new MutationCache({
      onError: (error, _input, _context, mutation) => tell(outcomeOf({ error }, mutation)),
      onSuccess: (result, _input, _context, mutation) => {
        askStepUp(result);
        tell(outcomeOf({ result }, mutation));
        // Something may have been dealt with: the counts of waiting work follow at once.
        void queryClient.invalidateQueries({ queryKey: OVERVIEW_KEY });
      },
    }),
    defaultOptions: { queries: { staleTime: 30_000, retry: false } },
  });
  return createRouter({
    routeTree,
    context: { queryClient },
    ssr: { nonce: requestNonce() },
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultErrorComponent: PageError,
    Wrap: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
