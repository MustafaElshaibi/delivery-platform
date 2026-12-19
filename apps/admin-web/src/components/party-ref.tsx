import { useState } from 'react';
import { useT } from '../i18n/i18n';
import { shortId } from '../lib/finance';

/** A record or party id, shortened, with a button that copies the whole id. */
export function IdRef({ id }: { id: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex items-center gap-1">
      <bdi dir="ltr" title={id} className="font-mono text-xs">
        {shortId(id)}
      </bdi>
      <button
        type="button"
        className="text-xs text-slate-500 underline"
        onClick={() => {
          void navigator.clipboard?.writeText(id);
          setCopied(true);
        }}
      >
        {copied ? t.finance.common.copied : t.finance.common.copy}
      </button>
    </span>
  );
}

/** A party: its name when the API knows it, always with the id and a copy button. */
export function PartyRef({ id, name }: { id: string; name?: string | null }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      {name && (
        <span className="font-medium" data-testid="party-name">
          {name}
        </span>
      )}
      <IdRef id={id} />
    </span>
  );
}
