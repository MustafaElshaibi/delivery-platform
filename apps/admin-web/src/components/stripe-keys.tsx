import { useState } from 'react';
import {
  STRIPE_EVENTS,
  stripeKeyProblem,
  type StripeKeyProblem,
  stripeWebhookPath,
} from '../lib/stripe-keys';
import { Button, TextField } from './ui';

/**
 * Stripe needs two values, always saved together: replacing credentials replaces all of them.
 * The address for its events is shown here because it holds the id of this provider.
 */
export function StripeKeys({
  configId,
  label,
  onSave,
}: {
  configId: string;
  label: (en: string, ar: string) => string;
  onSave: (credentials: { secretKey: string; webhookSigningSecret: string }) => void;
}) {
  const [secretKey, setSecretKey] = useState('');
  const [signing, setSigning] = useState('');
  const [problem, setProblem] = useState<StripeKeyProblem | null>(null);
  const keyError = {
    LIVE_KEY: label(
      'This is a live key. Only test keys (sk_test_) are accepted.',
      'هذا مفتاح حقيقي. تُقبل مفاتيح الاختبار فقط (sk_test_).',
    ),
    SECRET_KEY: label('A test key starts with sk_test_.', 'يبدأ مفتاح الاختبار بـ sk_test_.'),
  };
  return (
    <div className="space-y-3">
      <div className="ws-body-sm space-y-1">
        <p>
          {label(
            'In Stripe (test mode), add a webhook endpoint: the public address of the API, followed by',
            'في Stripe (وضع الاختبار) أضف نقطة استقبال: العنوان العام للـ API ثم',
          )}
        </p>
        <p>
          <bdi className="break-all" data-testid="stripe-webhook-path">
            {stripeWebhookPath(configId)}
          </bdi>
        </p>
        <p>
          {label('Events', 'الأحداث')}: <bdi className="break-all">{STRIPE_EVENTS.join(', ')}</bdi>
        </p>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const typed = { secretKey: secretKey.trim(), webhookSigningSecret: signing.trim() };
          const found = stripeKeyProblem(typed.secretKey, typed.webhookSigningSecret);
          setProblem(found);
          if (found) return;
          onSave(typed);
          setSecretKey('');
          setSigning('');
        }}
      >
        <TextField
          label={label('Secret key (sk_test_…)', 'المفتاح السري (sk_test_…)')}
          type="password"
          autoComplete="off"
          value={secretKey}
          errors={
            problem === 'LIVE_KEY' || problem === 'SECRET_KEY' ? [keyError[problem]] : undefined
          }
          onChange={(e) => setSecretKey(e.target.value)}
        />
        <TextField
          label={label('Webhook signing secret (whsec_…)', 'سر توقيع الإشعارات (whsec_…)')}
          type="password"
          autoComplete="off"
          value={signing}
          errors={
            problem === 'SIGNING_SECRET'
              ? [label('A signing secret starts with whsec_.', 'يبدأ سر التوقيع بـ whsec_.')]
              : undefined
          }
          onChange={(e) => setSigning(e.target.value)}
        />
        <Button type="submit" disabled={!secretKey || !signing}>
          {label('Save', 'حفظ')}
        </Button>
      </form>
    </div>
  );
}
