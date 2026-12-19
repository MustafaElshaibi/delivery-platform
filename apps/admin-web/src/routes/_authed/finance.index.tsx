import { createFileRoute, redirect } from '@tanstack/react-router';
import { hasPermission } from '../../lib/permissions';

export const Route = createFileRoute('/_authed/finance/')({
  beforeLoad: ({ context }) => {
    throw redirect({
      to: hasPermission(context.profile, 'settlements.read')
        ? '/finance/statements'
        : '/finance/adjustments',
    });
  },
});
