import {
  CHANNEL_LIMITS,
  LOCK_SCREEN_CHANNELS,
  type TemplateChannel,
  type TemplateKeyDef,
  type VariableDef,
} from './template-registry.js';

/**
 * Logic-less rendering (T-NOTIFY-002, ADR-0037). The only construct is `{{name}}`, where name is
 * a plain identifier. There are no expressions, helpers, sections, loops or partials: any other
 * `{{` or `}}` is a syntax error, so `{{#each x}}` or `{{constructor.name}}` can never run.
 * Values are looked up in a Map and substituted in one pass, so a value that itself contains
 * `{{…}}` is never expanded.
 */
const TOKEN = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

export interface TemplateIssue {
  field: 'title' | 'body';
  code:
    | 'SYNTAX'
    | 'UNKNOWN_VARIABLE'
    | 'SENSITIVE_ON_LOCK_SCREEN'
    | 'TOO_LONG'
    | 'TITLE_REQUIRED'
    | 'TITLE_NOT_ALLOWED'
    | 'TITLE_MULTILINE'
    | 'EMPTY'
    | 'MISSING_REQUIRED_VARIABLE';
  /** The variable or limit the issue is about. */
  detail?: string;
}

/** Names used by a source text, in order of first use; null when the syntax is not accepted. */
export function variablesOf(source: string): string[] | null {
  const names: string[] = [];
  const rest = source.replace(TOKEN, (_all, name: string) => {
    if (!names.includes(name)) names.push(name);
    return '';
  });
  return rest.includes('{{') || rest.includes('}}') ? null : names;
}

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0).toString()};`);

const byName = (def: TemplateKeyDef): Map<string, VariableDef> =>
  new Map(def.variables.map((x) => [x.name, x] as const));

/** Everything that refuses a draft. Empty means the text may be saved. */
export function validateText(
  def: TemplateKeyDef,
  channel: TemplateChannel,
  text: { title: string | null; body: string },
): TemplateIssue[] {
  const issues: TemplateIssue[] = [];
  const limits = CHANNEL_LIMITS[channel];
  const known = byName(def);
  const used = new Set<string>();

  const check = (field: 'title' | 'body', source: string) => {
    const names = variablesOf(source);
    if (!names) {
      issues.push({ field, code: 'SYNTAX' });
      return;
    }
    for (const name of names) {
      const variable = known.get(name);
      if (!variable) {
        issues.push({ field, code: 'UNKNOWN_VARIABLE', detail: name });
        continue;
      }
      used.add(name);
      if (variable.sensitive && LOCK_SCREEN_CHANNELS.includes(channel)) {
        issues.push({ field, code: 'SENSITIVE_ON_LOCK_SCREEN', detail: name });
      }
    }
  };

  if (text.body.trim().length === 0) issues.push({ field: 'body', code: 'EMPTY' });
  if (text.body.length > limits.body) {
    issues.push({ field: 'body', code: 'TOO_LONG', detail: String(limits.body) });
  }
  check('body', text.body);

  if (limits.title === null) {
    if (text.title !== null) issues.push({ field: 'title', code: 'TITLE_NOT_ALLOWED' });
  } else if (text.title === null || text.title.trim().length === 0) {
    if (limits.titleRequired) issues.push({ field: 'title', code: 'TITLE_REQUIRED' });
  } else {
    if (text.title.length > limits.title) {
      issues.push({ field: 'title', code: 'TOO_LONG', detail: String(limits.title) });
    }
    if (/[\r\n]/.test(text.title)) issues.push({ field: 'title', code: 'TITLE_MULTILINE' });
    check('title', text.title);
  }

  for (const variable of def.variables) {
    if (variable.mustUse && !used.has(variable.name)) {
      issues.push({ field: 'body', code: 'MISSING_REQUIRED_VARIABLE', detail: variable.name });
    }
  }
  return issues;
}

export type RenderResult =
  | { ok: true; text: string }
  | { ok: false; reason: 'SYNTAX' | 'MISSING_VALUE' | 'SENSITIVE' | 'TOO_LONG'; detail?: string };

/**
 * Substitutes the values. A variable outside the key's allowlist renders as nothing wrong:
 * the render fails instead, so the caller falls back to the built-in text. A sensitive variable
 * on a lock-screen channel fails here too, even if a row in the database somehow holds one.
 * `escape: 'html'` escapes the template's own text as well as the values.
 */
export function renderText(
  def: TemplateKeyDef,
  channel: TemplateChannel,
  field: 'title' | 'body',
  source: string,
  values: ReadonlyMap<string, string>,
  options: { escape?: 'html' | 'none' } = {},
): RenderResult {
  const names = variablesOf(source);
  if (!names) return { ok: false, reason: 'SYNTAX' };
  const known = byName(def);
  let failure: RenderResult | undefined;
  const escape = options.escape === 'html' ? escapeHtml : (s: string) => s;
  const apply = (piece: string) => escape(piece);

  // One pass over the source: literal pieces and tokens, never re-scanned.
  let out = '';
  let last = 0;
  for (const match of source.matchAll(TOKEN)) {
    out += apply(source.slice(last, match.index));
    last = match.index + match[0].length;
    const name = match[1] ?? '';
    const variable = known.get(name);
    if (!variable) return { ok: false, reason: 'MISSING_VALUE', detail: name };
    if (variable.sensitive && LOCK_SCREEN_CHANNELS.includes(channel)) {
      return { ok: false, reason: 'SENSITIVE', detail: name };
    }
    const value = values.get(name);
    if (value === undefined || value === '') {
      if (!variable.optional) failure ??= { ok: false, reason: 'MISSING_VALUE', detail: name };
      continue;
    }
    out += apply(value);
  }
  out += apply(source.slice(last));
  if (failure) return failure;
  const limit = CHANNEL_LIMITS[channel][field === 'title' ? 'title' : 'body'];
  // Rendered length is judged on the plain text, before any escaping.
  const plainLength = options.escape === 'html' ? undefined : out.length;
  if (limit !== null && plainLength !== undefined && plainLength > limit) {
    return { ok: false, reason: 'TOO_LONG', detail: String(limit) };
  }
  return { ok: true, text: field === 'title' ? out.replace(/[\r\n]+/g, ' ') : out };
}

/** The values a key's preview uses: always the registry's samples, never real data. */
export const sampleValues = (def: TemplateKeyDef): Map<string, string> =>
  new Map(def.variables.map((x) => [x.name, x.sample] as const));
