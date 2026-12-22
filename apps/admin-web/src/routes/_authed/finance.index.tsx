import { createFileRoute, redirect } from '@tanstack/react-router';
import { hasPermission } from '../../lib/permissions';

/**
 * Finance opens on the overview, or on the refunds for staff who only follow payments. The layout
 * above checks the permission.
 */
export const Route = createFileRoute('/_authed/finance/')({
  beforeLoad: ({ context }) => {
    const books =
      hasPermission(context.profile, 'settlements.read') ||
      hasPermission(context.profile, 'accounting.read');
    throw redirect({ to: books ? '/finance/overview' : '/finance/refunds' });
  },
});
