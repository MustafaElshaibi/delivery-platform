import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useT } from '../i18n/i18n';
import { hasPermission } from '../lib/permissions';
import { outgoingState } from '../server/outgoing-money.functions';
import { FIN } from './finance';
import { Alert } from './ui';

/** Shown on the finance overview while outgoing money is held, to whoever may see why. */
export function OutgoingMoneyBanner({ profile }: { profile: { permissions: string[] } }) {
  const t = useT();
  const fetchFn = useServerFn(outgoingState);
  const state = useQuery({
    queryKey: [FIN, 'outgoing-money'],
    enabled: hasPermission(profile, 'payments.outgoing.hold'),
    queryFn: () => fetchFn(),
  });
  if (!state.data?.ok || !state.data.value.held) return null;
  return (
    <div data-testid="outgoing-banner">
      <Alert>
        {t.outgoing.banner}{' '}
        <Link to="/finance/outgoing-money" className="underline">
          {t.outgoing.bannerLink}
        </Link>
      </Alert>
    </div>
  );
}
