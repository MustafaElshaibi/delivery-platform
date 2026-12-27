import { useMutation } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { type PlaceRename, renamePlace } from '../server/geo.functions';
import { Alert, Button, TextField } from './ui';

/**
 * Corrects the name of a place: both languages for a country, region or city, the one name of a
 * market or delivery area. Its code never changes, because addresses and reports refer to it.
 */
export function RenameForm({
  kind,
  id,
  code,
  names,
  onDone,
  onSaved,
}: {
  kind: PlaceRename['kind'];
  /** The country's code, or the ID of anything else. */
  id: string;
  /** What the place is called in the heading. */
  code: string;
  names: { name: string } | { nameEn: string; nameAr: string };
  onDone: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const t = useT();
  const describe = useDescribeError();
  const renameFn = useServerFn(renamePlace);
  const [values, setValues] = useState<Record<string, string>>(names);
  const save = useMutation({
    // The server function checks that the names fit the kind.
    mutationFn: () => renameFn({ data: { kind, id, names: values } as unknown as PlaceRename }),
    onSuccess: async (result) => {
      if (!result.ok) return;
      await onSaved();
      onDone();
    },
  });
  const labels: Record<string, string> = {
    name: t.common.name,
    nameEn: t.geo.englishName,
    nameAr: t.geo.arabicName,
  };
  const before = names as Record<string, string>;
  const fields = Object.keys(names);
  const empty = fields.some((f) => !values[f]!.trim());
  const same = fields.every((f) => values[f]!.trim() === before[f]);
  return (
    <form
      className="space-y-3 rounded-control bg-surface-sunken p-4 text-start"
      noValidate
      method="post"
      data-testid="rename-form"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <h4 className="font-semibold">{t.geo.renameTitle(code)}</h4>
      {save.data && !save.data.ok && <Alert>{describe(save.data.error)}</Alert>}
      {save.isError && <Alert>{t.geo.renameFailed}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((field, index) => (
          <TextField
            key={field}
            label={labels[field]!}
            dir={field === 'nameAr' ? 'rtl' : field === 'nameEn' ? 'ltr' : 'auto'}
            autoFocus={index === 0}
            maxLength={100}
            value={values[field]}
            onChange={(e) => setValues({ ...values, [field]: e.target.value })}
          />
        ))}
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending || empty || same}>
          {t.common.save}
        </Button>
        <Button size="sm" type="button" variant="ghost" onClick={onDone}>
          {t.common.cancel}
        </Button>
      </div>
    </form>
  );
}
