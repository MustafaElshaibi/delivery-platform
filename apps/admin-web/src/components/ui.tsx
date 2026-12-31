import { Link, type LinkProps } from '@tanstack/react-router';
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';
import { useId } from 'react';
import { type StatusTone, toneOf } from '../lib/status-tone';
import { Icon, type IconName } from './icon';

/** Shared pieces of the console, drawn with the design system (docs/design-system.md). */
export function Card({
  title,
  actions,
  className = '',
  children,
  ...rest
}: {
  title?: ReactNode;
  /** Shown at the end of the title's line. */
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
  id?: string;
  'data-testid'?: string;
}) {
  return (
    <section className={`ws-card sm:p-6 ${className}`} {...rest}>
      {title && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h2 className="ws-title">{title}</h2>
          {actions && <div className="ms-auto flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

type ButtonLook = {
  /** `ghost` is the ordinary button; one `primary` per view is enough. */
  variant?: 'primary' | 'soft' | 'ghost' | 'quiet' | 'danger';
  size?: 'md' | 'sm';
};

const BUTTON = {
  primary: '',
  soft: 'ws-btn--soft',
  ghost: 'ws-btn--outline',
  quiet: 'ws-btn--quiet',
  danger: 'ws-btn--danger',
};

/** The look of a button, for links that act like one. */
export const buttonClass = ({ variant = 'primary', size = 'md' }: ButtonLook = {}) =>
  `ws-btn ${BUTTON[variant]} ${size === 'sm' ? 'ws-btn--sm' : ''}`;

export function Button({
  variant,
  size,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & ButtonLook) {
  return <button {...props} className={`${buttonClass({ variant, size })} ${className}`} />;
}

function FieldNotes({
  hint,
  errors,
}: {
  hint?: string | undefined;
  errors?: string[] | undefined;
}) {
  return (
    <>
      {hint && <span className="ws-field__hint">{hint}</span>}
      {errors?.map((message) => (
        <span key={message} className="ws-field__error">
          {message}
        </span>
      ))}
    </>
  );
}

export function TextField({
  label,
  errors,
  hint,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; errors?: string[]; hint?: string }) {
  return (
    <label className="ws-field">
      <span className="ws-field__label">{label}</span>
      <input {...props} aria-invalid={Boolean(errors?.length)} className="ws-input" />
      <FieldNotes hint={hint} errors={errors} />
    </label>
  );
}

export function TextArea({
  label,
  errors,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; errors?: string[] }) {
  return (
    <label className="ws-field">
      <span className="ws-field__label">{label}</span>
      <textarea {...props} aria-invalid={Boolean(errors?.length)} className="ws-input" />
      <FieldNotes errors={errors} />
    </label>
  );
}

/** Label linked by id (a <select> nested in its <label> is not always resolved by tooling). */
export function SelectField({
  label,
  children,
  errors,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  children: ReactNode;
  errors?: string[];
}) {
  const id = useId();
  return (
    <div className="ws-field">
      <label htmlFor={id} className="ws-field__label">
        {label}
      </label>
      <select id={id} {...props} aria-invalid={Boolean(errors?.length)} className="ws-input">
        {children}
      </select>
      <FieldNotes errors={errors} />
    </div>
  );
}

/** A tick box, or a choice of several with `type="radio"`. */
export function CheckField({
  label,
  className = '',
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className={`ws-choice ${className}`}>
      <input type="checkbox" {...props} />
      {/* The style pushes a last child to the end of the line; this text stays by its box. */}
      <span style={{ marginInlineStart: 0 }}>{label}</span>
    </label>
  );
}

export function Alert({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="ws-banner ws-banner--danger">
      <Icon name="alert" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function Notice({
  children,
  className = '',
  ...rest
}: {
  children: ReactNode;
  className?: string;
  'data-testid'?: string;
}) {
  return (
    <div role="status" className={`ws-banner bg-success-soft ${className}`} {...rest}>
      <Icon name="check" className="text-success" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** TanStack Form + Standard Schema errors → plain strings. */
export function errorMessages(errors: readonly unknown[]): string[] {
  return errors
    .map((e) => (typeof e === 'string' ? e : (e as { message?: string } | null)?.message))
    .filter((m): m is string => Boolean(m));
}

const TONE: Record<StatusTone, string> = {
  good: 'ws-badge--success',
  warn: 'ws-badge--warning',
  bad: 'ws-badge--danger',
  info: 'ws-badge--info',
  plain: '',
};

/** Small state badge. */
export function Badge({ tone = 'plain', children }: { tone?: StatusTone; children: ReactNode }) {
  return <span className={`ws-badge ${TONE[tone]}`}>{children}</span>;
}

/** A record's status in words, coloured by what it asks of staff (lib/status-tone.ts). */
export function StatusTag({ status, children }: { status: string; children: ReactNode }) {
  return <Badge tone={toneOf(status)}>{children}</Badge>;
}

const SHAPES = {
  /** A page of boxes. */
  cards: (
    <>
      <div className="ws-skeleton h-8 w-1/3" />
      <div className="ws-skeleton h-24 rounded-card" />
      <div className="ws-skeleton h-24 rounded-card" />
    </>
  ),
  /** Lines of a list or a table. */
  table: [0, 1, 2, 3, 4].map((line) => (
    <div key={line} className="flex items-center gap-4 border-b border-border py-2">
      <div className="ws-skeleton h-4 flex-2" />
      <div className="ws-skeleton h-4 flex-1" />
      <div className="ws-skeleton hidden h-4 flex-1 sm:block" />
      <div className="ws-skeleton h-6 w-20 rounded-full" />
    </div>
  )),
  /** Big numbers with their names. */
  figures: (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {[0, 1, 2, 3].map((figure) => (
        <div key={figure} className="ws-skeleton h-24 rounded-card" />
      ))}
    </div>
  ),
};

/** While something loads: its text for everyone, and the shape of what is coming. */
export function Loading({
  children,
  shape = 'cards',
}: {
  children: ReactNode;
  shape?: keyof typeof SHAPES;
}) {
  return (
    <div className="space-y-4" data-testid="loading">
      <p className="ws-body-sm ws-muted">{children}</p>
      <div aria-hidden className="space-y-3">
        {SHAPES[shape]}
      </div>
    </div>
  );
}

/** Nothing here yet: a picture and what it means. */
export function Empty({
  icon,
  children,
  ...rest
}: {
  icon: IconName;
  children: ReactNode;
  'data-testid'?: string;
}) {
  return (
    <div className="ws-empty">
      <span aria-hidden className="ws-tile ws-tile--peach size-20! text-deep">
        <Icon name={icon} className="size-9" />
      </span>
      <p className="ws-muted" {...rest}>
        {children}
      </p>
    </div>
  );
}

/** Title of a page, with the way back above it and its main action beside it. */
export function PageHead({
  title,
  intro,
  back,
  actions,
}: {
  title: ReactNode;
  intro?: ReactNode;
  back?: LinkProps & { label: string };
  actions?: ReactNode;
}) {
  return (
    <header className="space-y-2">
      {back && <BackLink {...back} />}
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="ws-title-lg">{title}</h1>
        {actions && <div className="ms-auto">{actions}</div>}
      </div>
      {intro && <p className="ws-muted max-w-3xl">{intro}</p>}
    </header>
  );
}

export function BackLink({ label, ...link }: LinkProps & { label: string }) {
  return (
    <Link
      {...link}
      className="-ms-1 -mt-3 -mb-3 inline-flex min-h-11 items-center gap-1 font-medium text-primary hover:underline"
    >
      <Icon name="back" small />
      {label}
    </Link>
  );
}
