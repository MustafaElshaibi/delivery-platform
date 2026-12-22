import { createFileRoute, redirect } from '@tanstack/react-router';

/** Finance opens on the overview; the layout above checks the permission. */
export const Route = createFileRoute('/_authed/finance/')({
  beforeLoad: () => {
    throw redirect({ to: '/finance/overview' });
  },
});
