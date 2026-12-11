import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { MarketQueries } from '../../geo/geo.public.js';
import {
  CHANNEL_LIMITS,
  TEMPLATE_CHANNELS,
  TEMPLATE_KEYS,
  templateKey,
  type TemplateChannel,
  type TemplateKeyDef,
  type TemplateLocale,
  type TemplateScope,
} from '../domain/template-registry.js';
import {
  renderText,
  sampleValues,
  validateText,
  type TemplateIssue,
} from '../domain/template-renderer.js';

export interface Actor {
  userId: string;
  requestId?: string | null | undefined;
}

export interface DraftInput {
  key: string;
  channel: TemplateChannel;
  locale: TemplateLocale;
  scope: TemplateScope;
  country?: string | null | undefined;
  marketId?: string | null | undefined;
  title?: string | null | undefined;
  body: string;
}

export type WhatsappApproval = 'NOT_SUBMITTED' | 'PENDING' | 'APPROVED' | 'REJECTED';

interface VersionRow {
  id: string;
  version: number;
  status: string;
  title: string | null;
  body: string;
  sourceVersion: number | null;
  whatsappApproval: string;
  whatsappTemplateName: string | null;
  createdBy: string | null;
  createdAt: Date;
  publishedBy: string | null;
  publishedAt: Date | null;
  archivedAt: Date | null;
}

interface TemplateRow {
  id: string;
  key: string;
  channel: string;
  locale: string;
  scope: string;
  country: string | null;
  marketId: string | null;
  createdAt: Date;
  versions: VersionRow[];
}

const MAX_LISTED = 500;

const issueError = (issues: TemplateIssue[]) =>
  new DomainError(
    'INVALID_INPUT',
    'TEMPLATE_INVALID',
    'The text is not allowed for this template.',
    issues.map((i) => ({
      field: i.field,
      issue: i.detail ? `${i.code}:${i.detail}` : i.code,
    })),
  );
const notFound = () =>
  new DomainError('NOT_FOUND', 'TEMPLATE_NOT_FOUND', 'There is no such template or version.');
const conflict = (code: string, message: string) => new DomainError('CONFLICT', code, message);

const isUniqueViolation = (error: unknown) =>
  (error as { code?: string } | null)?.code === 'P2002' ||
  /unique/i.test((error as Error | null)?.message ?? '');

const versionView = (v: VersionRow) => ({
  id: v.id,
  version: v.version,
  status: v.status,
  title: v.title,
  body: v.body,
  sourceVersion: v.sourceVersion,
  whatsappApproval: v.whatsappApproval,
  whatsappTemplateName: v.whatsappTemplateName,
  createdBy: v.createdBy,
  createdAt: v.createdAt,
  publishedBy: v.publishedBy,
  publishedAt: v.publishedAt,
  archivedAt: v.archivedAt,
});

const templateView = (t: TemplateRow) => ({
  id: t.id,
  key: t.key,
  channel: t.channel,
  locale: t.locale,
  scope: t.scope,
  country: t.country,
  marketId: t.marketId,
  createdAt: t.createdAt,
  versions: [...t.versions].sort((a, b) => b.version - a.version).map(versionView),
});

/**
 * Administration of notification templates (T-NOTIFY-002, ADR-0037). The registry decides which
 * keys, channels and variables exist; an administrator only writes text. Every change is audited
 * (key, slot and version, never the text or any value). Publishing and archiving serialize on
 * the template row, so concurrent calls end with exactly one published version.
 */
@Injectable()
export class TemplateAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly markets: MarketQueries,
  ) {}

  /** The registry: keys, channels, variables (with the sensitive flag), limits and built-in text. */
  catalog() {
    return {
      keys: TEMPLATE_KEYS.map((k) => ({
        key: k.key,
        description: k.description,
        channels: [...k.channels],
        variables: k.variables.map((x) => ({
          name: x.name,
          sensitive: x.sensitive,
          optional: x.optional ?? false,
          required: x.mustUse ?? false,
          description: x.description,
          sample: x.sample,
        })),
        builtIn: Object.entries(k.builtIn ?? {}).flatMap(([channel, locales]) =>
          Object.entries(locales).map(([locale, text]) => ({
            channel,
            locale,
            title: text.title ?? null,
            body: text.body,
          })),
        ),
      })),
      limits: TEMPLATE_CHANNELS.map((channel) => ({
        channel,
        titleMax: CHANNEL_LIMITS[channel].title,
        bodyMax: CHANNEL_LIMITS[channel].body,
        titleRequired: CHANNEL_LIMITS[channel].titleRequired,
      })),
    };
  }

  async list(filter: { key?: string; channel?: string } = {}) {
    const rows = await this.prisma.notificationTemplate.findMany({
      where: {
        ...(filter.key ? { key: filter.key } : {}),
        ...(filter.channel ? { channel: filter.channel } : {}),
      },
      include: { versions: true },
      orderBy: [{ key: 'asc' }, { channel: 'asc' }, { locale: 'asc' }, { createdAt: 'asc' }],
      take: MAX_LISTED,
    });
    return { templates: rows.map(templateView), markets: await this.markets.list() };
  }

  async get(id: string) {
    const row = await this.prisma.notificationTemplate.findUnique({
      where: { id },
      include: { versions: true },
    });
    if (!row) throw notFound();
    return templateView(row);
  }

  /** Checks a text and renders it with sample values only. Stores nothing. */
  preview(input: {
    key: string;
    channel: TemplateChannel;
    title?: string | null | undefined;
    body: string;
  }) {
    const def = this.definition(input.key, input.channel);
    const text = { title: input.title ?? null, body: input.body };
    const issues = validateText(def, input.channel, text);
    if (issues.length > 0) return { valid: false, issues, title: null, body: null };
    const values = sampleValues(def);
    const escape = input.channel === 'EMAIL' ? ('html' as const) : ('none' as const);
    const body = renderText(def, input.channel, 'body', text.body, values, { escape });
    const title =
      text.title === null
        ? null
        : renderText(def, input.channel, 'title', text.title, values, { escape });
    if (!body.ok || (title && !title.ok)) {
      const reason = !body.ok ? body.reason : title && !title.ok ? title.reason : 'SYNTAX';
      return {
        valid: false,
        issues: [{ field: 'body' as const, code: reason, detail: undefined }],
        title: null,
        body: null,
      };
    }
    return { valid: true, issues: [], title: title?.ok ? title.text : null, body: body.text };
  }

  /** Creates the slot when needed and creates or replaces its one draft. */
  async saveDraft(actor: Actor, input: DraftInput) {
    const def = this.definition(input.key, input.channel);
    const slot = await this.slotOf(input);
    const text = { title: input.title ?? null, body: input.body };
    const issues = validateText(def, input.channel, text);
    if (issues.length > 0) throw issueError(issues);

    const templateId = await this.ensureSlot(actor, input, slot);
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, templateId);
      const draft = await tx.notificationTemplateVersion.findFirst({
        where: { templateId, status: 'DRAFT' },
      });
      let versionNumber: number;
      if (draft) {
        versionNumber = draft.version;
        await tx.notificationTemplateVersion.update({
          where: { id: draft.id },
          data: {
            title: text.title,
            body: text.body,
            whatsappApproval: 'NOT_SUBMITTED',
            whatsappTemplateName: null,
          },
        });
      } else {
        versionNumber = await this.nextVersion(tx, templateId);
        await tx.notificationTemplateVersion.create({
          data: { templateId, version: versionNumber, ...text, createdBy: actor.userId },
        });
      }
      await this.record(
        tx,
        actor,
        'notification_template.draft_saved',
        templateId,
        input,
        versionNumber,
      );
    });
    return this.get(templateId);
  }

  /** Publishes the draft; the previously published version is archived in the same transaction. */
  async publish(actor: Actor, templateId: string, version: number) {
    await this.transition(templateId, async (tx, template) => {
      const row = await this.version(tx, templateId, version);
      if (row.status !== 'DRAFT') {
        throw conflict('VERSION_NOT_DRAFT', 'Only a draft can be published.');
      }
      // The registry may have changed since the draft was saved: check again.
      const def = this.definition(template.key, template.channel as TemplateChannel);
      const issues = validateText(def, template.channel as TemplateChannel, row);
      if (issues.length > 0) throw issueError(issues);
      await this.archivePublished(tx, templateId);
      await tx.notificationTemplateVersion.update({
        where: { id: row.id },
        data: { status: 'PUBLISHED', publishedBy: actor.userId, publishedAt: new Date() },
      });
      await this.record(
        tx,
        actor,
        'notification_template.published',
        templateId,
        template,
        version,
      );
    });
    return this.get(templateId);
  }

  /** Publishes a new version copied from an earlier one; history is kept, nothing is rewritten. */
  async rollback(actor: Actor, templateId: string, fromVersion: number) {
    await this.transition(templateId, async (tx, template) => {
      const source = await this.version(tx, templateId, fromVersion);
      if (source.status === 'DRAFT') {
        throw conflict('VERSION_IS_DRAFT', 'A draft has never been live; publish it instead.');
      }
      if (source.status === 'PUBLISHED') {
        throw conflict('VERSION_ALREADY_PUBLISHED', 'That version is the one that is live.');
      }
      const def = this.definition(template.key, template.channel as TemplateChannel);
      const issues = validateText(def, template.channel as TemplateChannel, source);
      if (issues.length > 0) throw issueError(issues);
      await this.archivePublished(tx, templateId);
      const next = await this.nextVersion(tx, templateId);
      await tx.notificationTemplateVersion.create({
        data: {
          templateId,
          version: next,
          status: 'PUBLISHED',
          title: source.title,
          body: source.body,
          sourceVersion: source.version,
          // The same text, so the external approval of the original still applies.
          whatsappApproval: source.whatsappApproval,
          whatsappTemplateName: source.whatsappTemplateName,
          createdBy: actor.userId,
          publishedBy: actor.userId,
          publishedAt: new Date(),
        },
      });
      await this.record(
        tx,
        actor,
        'notification_template.rolled_back',
        templateId,
        template,
        next,
        {
          fromVersion,
        },
      );
    });
    return this.get(templateId);
  }

  /** Takes a published version out of use (the built-in text applies) or discards a draft. */
  async archive(actor: Actor, templateId: string, version: number) {
    await this.transition(templateId, async (tx, template) => {
      const row = await this.version(tx, templateId, version);
      if (row.status === 'ARCHIVED') {
        throw conflict('VERSION_ARCHIVED', 'That version is already archived.');
      }
      await tx.notificationTemplateVersion.update({
        where: { id: row.id },
        data: { status: 'ARCHIVED', archivedAt: new Date() },
      });
      await this.record(
        tx,
        actor,
        'notification_template.archived',
        templateId,
        template,
        version,
        {
          was: row.status,
        },
      );
    });
    return this.get(templateId);
  }

  /** The external approval of a WhatsApp text, decided by the provider, recorded here. */
  async setWhatsappApproval(
    actor: Actor,
    templateId: string,
    version: number,
    input: { status: WhatsappApproval; providerTemplateName?: string | null | undefined },
  ) {
    await this.transition(templateId, async (tx, template) => {
      if (template.channel !== 'WHATSAPP') {
        throw new DomainError(
          'INVALID_INPUT',
          'NOT_A_WHATSAPP_TEMPLATE',
          'Only WhatsApp templates have an external approval.',
        );
      }
      const row = await this.version(tx, templateId, version);
      if (row.status === 'ARCHIVED') {
        throw conflict('VERSION_ARCHIVED', 'An archived version cannot be approved.');
      }
      const name = input.providerTemplateName ?? row.whatsappTemplateName;
      if ((input.status === 'PENDING' || input.status === 'APPROVED') && !name) {
        throw new DomainError(
          'INVALID_INPUT',
          'PROVIDER_TEMPLATE_NAME_REQUIRED',
          'The provider’s template name is needed to submit or approve a text.',
          [{ field: 'providerTemplateName', issue: 'required' }],
        );
      }
      await tx.notificationTemplateVersion.update({
        where: { id: row.id },
        data: {
          whatsappApproval: input.status,
          whatsappTemplateName: input.status === 'NOT_SUBMITTED' ? null : name,
        },
      });
      await this.record(
        tx,
        actor,
        'notification_template.whatsapp_approval_set',
        templateId,
        template,
        version,
        { status: input.status },
      );
    });
    return this.get(templateId);
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  private definition(key: string, channel: TemplateChannel): TemplateKeyDef {
    const def = templateKey(key);
    if (!def) {
      throw new DomainError(
        'INVALID_INPUT',
        'TEMPLATE_KEY_UNKNOWN',
        'There is no such template key.',
        [{ field: 'key', issue: 'unknown' }],
      );
    }
    if (!def.channels.includes(channel)) {
      throw new DomainError(
        'INVALID_INPUT',
        'TEMPLATE_CHANNEL_NOT_ALLOWED',
        'This template key is not sent on that channel.',
        [{ field: 'channel', issue: 'not_allowed' }],
      );
    }
    return def;
  }

  private async slotOf(input: DraftInput) {
    if (input.scope === 'GLOBAL' && (input.country || input.marketId)) {
      throw new DomainError(
        'INVALID_INPUT',
        'SCOPE_INVALID',
        'A global template has no country or market.',
      );
    }
    if (input.scope === 'COUNTRY' && (!input.country || input.marketId)) {
      throw new DomainError(
        'INVALID_INPUT',
        'SCOPE_INVALID',
        'A country template needs a country only.',
      );
    }
    if (input.scope === 'MARKET') {
      if (!input.marketId || input.country) {
        throw new DomainError(
          'INVALID_INPUT',
          'SCOPE_INVALID',
          'A market template needs a market only.',
        );
      }
      if (!(await this.markets.languageOf(input.marketId))) {
        throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'There is no such market.');
      }
    }
    return {
      country: input.scope === 'COUNTRY' ? (input.country ?? null) : null,
      marketId: input.scope === 'MARKET' ? (input.marketId ?? null) : null,
    };
  }

  /** Slots are identities that are never changed, so one is created outside the draft's transaction. */
  private async ensureSlot(
    actor: Actor,
    input: DraftInput,
    slot: { country: string | null; marketId: string | null },
  ): Promise<string> {
    const where = {
      key: input.key,
      channel: input.channel,
      locale: input.locale,
      scope: input.scope,
      country: slot.country,
      marketId: slot.marketId,
    };
    const existing = await this.prisma.notificationTemplate.findFirst({
      where,
      select: { id: true },
    });
    if (existing) return existing.id;
    try {
      const created = await this.prisma.notificationTemplate.create({
        data: { ...where, createdBy: actor.userId },
        select: { id: true },
      });
      return created.id;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // A concurrent request created the same slot first.
      const again = await this.prisma.notificationTemplate.findFirst({
        where,
        select: { id: true },
      });
      if (!again) throw error;
      return again.id;
    }
  }

  /** Runs one change under the template's row lock, in one transaction. */
  private async transition(
    templateId: string,
    work: (
      tx: TransactionClient,
      template: { id: string; key: string; channel: string; locale: string; scope: string },
    ) => Promise<void>,
  ): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, templateId);
        const template = await tx.notificationTemplate.findUnique({ where: { id: templateId } });
        if (!template) throw notFound();
        await work(tx, template);
      });
    } catch (error) {
      if (error instanceof DomainError) throw error;
      // The partial unique indexes are the backstop behind the lock.
      if (isUniqueViolation(error)) {
        throw conflict('TEMPLATE_CHANGED', 'The template was changed at the same time; try again.');
      }
      throw error;
    }
  }

  private async lock(tx: TransactionClient, templateId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "notification_templates" WHERE "id" = ${templateId}::uuid FOR UPDATE`;
    if (rows.length === 0) throw notFound();
  }

  private async nextVersion(tx: TransactionClient, templateId: string): Promise<number> {
    const last = await tx.notificationTemplateVersion.aggregate({
      where: { templateId },
      _max: { version: true },
    });
    return (last._max.version ?? 0) + 1;
  }

  private async version(tx: TransactionClient, templateId: string, version: number) {
    const row = await tx.notificationTemplateVersion.findUnique({
      where: { templateId_version: { templateId, version } },
    });
    if (!row) throw notFound();
    return row;
  }

  private async archivePublished(tx: TransactionClient, templateId: string): Promise<void> {
    await tx.notificationTemplateVersion.updateMany({
      where: { templateId, status: 'PUBLISHED' },
      data: { status: 'ARCHIVED', archivedAt: new Date() },
    });
  }

  private record(
    tx: TransactionClient,
    actor: Actor,
    action: string,
    templateId: string,
    slot: { key: string; channel: string; locale: string; scope: string },
    version: number,
    extra: Record<string, unknown> = {},
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        action,
        resourceType: 'notification_template',
        resourceId: templateId,
        requestId: actor.requestId ?? null,
        metadata: {
          key: slot.key,
          channel: slot.channel,
          locale: slot.locale,
          scope: slot.scope,
          version,
          ...extra,
        },
      },
      tx,
    );
  }
}
