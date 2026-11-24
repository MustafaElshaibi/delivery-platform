import { useForm } from '@tanstack/react-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from 'zod';
import {
  Alert,
  Button,
  Card,
  describeFailure,
  errorMessages,
  TextField,
} from '../../components/ui';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { createCity, listCities, setCityStatus } from '../../server/geo.functions';

export const Route = createFileRoute('/_authed/geo/')({
  // Navigation UX only: the API refuses every geo call without geo.manage.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'geo.manage')) throw redirect({ to: '/' });
  },
  component: GeographyPage,
});

const CITIES_KEY = ['admin-geo-cities'];

const citySchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9-]{1,49}$/, 'Lowercase letters, digits or dashes, e.g. sanaa'),
  nameAr: z.string().trim().min(1, 'Enter the Arabic name').max(100),
  nameEn: z.string().trim().min(1, 'Enter the English name').max(100),
  timezone: z.string().trim().min(1, 'Enter a time zone').max(64),
});

function GeographyPage() {
  const queryClient = useQueryClient();
  const listFn = useServerFn(listCities);
  const statusFn = useServerFn(setCityStatus);
  const cities = useQuery({ queryKey: CITIES_KEY, queryFn: () => listFn() });
  const toggle = useMutation({
    mutationFn: (input: { cityId: string; status: 'ACTIVE' | 'INACTIVE' }) =>
      statusFn({ data: input }),
    onSuccess: (result) => {
      if (result.ok) void queryClient.invalidateQueries({ queryKey: CITIES_KEY });
    },
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Geography</h1>
      <p className="text-sm text-slate-600">
        Cities and their service areas decide where customers can order. New cities and areas start{' '}
        <strong>inactive</strong>; activate them when they are ready.
      </p>
      <Card title="Cities">
        {cities.isPending && <p className="text-sm text-slate-500">Loading…</p>}
        {cities.isError && <Alert>Could not load cities. Try again.</Alert>}
        {cities.data && !cities.data.ok && <Alert>{describeFailure(cities.data.error)}</Alert>}
        {toggle.data && !toggle.data.ok && <Alert>{describeFailure(toggle.data.error)}</Alert>}
        {cities.data?.ok && cities.data.cities.length === 0 && (
          <p className="text-sm text-slate-500">No cities yet. Create the first one below.</p>
        )}
        {cities.data?.ok && cities.data.cities.length > 0 && (
          <table className="w-full text-left text-sm" data-testid="cities">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2">Code</th>
                <th>Name</th>
                <th>Time zone</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {cities.data.cities.map((city) => (
                <tr
                  key={city.id}
                  className="border-t border-slate-100"
                  data-testid={`city-${city.code}`}
                >
                  <td className="py-2 font-mono">
                    <Link
                      to="/geo/$cityId"
                      params={{ cityId: city.id }}
                      className="font-medium underline"
                    >
                      {city.code}
                    </Link>
                  </td>
                  <td>
                    {city.nameEn} · <span dir="rtl">{city.nameAr}</span>
                  </td>
                  <td>{city.timezone}</td>
                  <td data-testid="city-status">{city.status}</td>
                  <td className="text-right">
                    <Button
                      variant="ghost"
                      disabled={toggle.isPending}
                      onClick={() =>
                        toggle.mutate({
                          cityId: city.id,
                          status: city.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                        })
                      }
                    >
                      {city.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <CreateCityCard onCreated={() => queryClient.invalidateQueries({ queryKey: CITIES_KEY })} />
    </div>
  );
}

function CreateCityCard({ onCreated }: { onCreated: () => Promise<void> }) {
  const createFn = useServerFn(createCity);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { code: '', nameAr: '', nameEn: '', timezone: 'Asia/Aden' },
    validators: { onSubmit: citySchema },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      setCreated(null);
      const result = await createFn({ data: value });
      if (!result.ok) return setError(describeFailure(result.error));
      setCreated(value.code);
      formApi.reset();
      await onCreated();
    },
  });

  const field = (name: 'code' | 'nameAr' | 'nameEn' | 'timezone', label: string, dir?: 'rtl') => (
    <form.Field name={name}>
      {(f) => (
        <TextField
          label={label}
          name={f.name}
          dir={dir}
          value={f.state.value}
          onChange={(e) => f.handleChange(e.target.value)}
          errors={errorMessages(f.state.meta.errors)}
        />
      )}
    </form.Field>
  );

  return (
    <Card title="Add a city">
      <form
        className="grid grid-cols-2 gap-4"
        noValidate
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <div className="col-span-2 space-y-2">
          {error && <Alert>{error}</Alert>}
          {created && (
            <p role="status" className="text-sm text-green-700">
              City {created} created (inactive).
            </p>
          )}
        </div>
        {field('code', 'Code')}
        {field('timezone', 'Time zone')}
        {field('nameEn', 'English name')}
        {field('nameAr', 'Arabic name', 'rtl')}
        <form.Subscribe selector={(s) => s.isSubmitting}>
          {(submitting) => (
            <Button
              type="submit"
              disabled={!hydrated || submitting}
              className="col-span-2 justify-self-start"
            >
              Create city
            </Button>
          )}
        </form.Subscribe>
      </form>
    </Card>
  );
}
