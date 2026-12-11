import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { orderSlots, type ResolutionContext, type Slot } from '../domain/template-resolution.js';
import {
  templateKey,
  type TemplateChannel,
  type TemplateKeyDef,
  type TemplateScope,
} from '../domain/template-registry.js';
import { renderText } from '../domain/template-renderer.js';

export interface RenderRequest extends ResolutionContext {
  key: string;
  channel: TemplateChannel;
  values: Readonly<Record<string, string | null | undefined>>;
  /** `html` escapes the text and the values (the HTML part of an email). */
  escape?: 'html' | 'none';
}

export interface RenderedTemplate {
  title: string | null;
  body: string;
  templateId: string;
  version: number;
  locale: string;
  scope: TemplateScope;
}

/** A published version with the slot it belongs to. */
export interface PublishedRow extends Slot {
  templateId: string;
  version: number;
  title: string | null;
  body: string;
}

const valuesOf = (values: RenderRequest['values']): Map<string, string> =>
  new Map(Object.entries(values).filter((e): e is [string, string] => typeof e[1] === 'string'));

/**
 * Picks the first published row that renders: scope and language fallback (domain/template-
 * resolution), and a row whose text cannot be rendered with these values (a missing value, a
 * sensitive variable on push, text over the channel limit) is skipped, so the next one, and in
 * the end the built-in text of the caller, takes over. Pure, so it is easy to test.
 */
export function pickRendered(
  def: TemplateKeyDef,
  request: RenderRequest,
  rows: readonly PublishedRow[],
  onSkip?: (row: PublishedRow, reason: string) => void,
): RenderedTemplate | null {
  const values = valuesOf(request.values);
  const options = request.escape ? { escape: request.escape } : {};
  for (const row of orderSlots(rows, request)) {
    const body = renderText(def, request.channel, 'body', row.body, values, options);
    if (!body.ok) {
      onSkip?.(row, body.reason);
      continue;
    }
    let title: string | null = null;
    if (row.title !== null) {
      const t = renderText(def, request.channel, 'title', row.title, values, options);
      if (!t.ok) {
        onSkip?.(row, t.reason);
        continue;
      }
      title = t.text;
    }
    return {
      title,
      body: body.text,
      templateId: row.templateId,
      version: row.version,
      locale: row.locale,
      scope: row.scope,
    };
  }
  return null;
}

/**
 * The published text of a template for one message (T-NOTIFY-002, ADR-0037), or null when the
 * caller should use its built-in text. It never throws: a lookup problem is logged and the
 * built-in text is used, so a message (a sign-in code, an order notice) is never lost to this.
 * WhatsApp text needs the external approval as well as the internal publication.
 */
@Injectable()
export class TemplateResolver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly logger: PinoLogger,
  ) {}

  async render(request: RenderRequest): Promise<RenderedTemplate | null> {
    const def = templateKey(request.key);
    if (!def?.channels.includes(request.channel)) return null;
    try {
      const context = await this.contextOf(request);
      const rows = await this.published(request.key, request.channel, context);
      return pickRendered(def, { ...request, ...context }, rows, (row, reason) =>
        this.logger.warn(
          { key: request.key, channel: request.channel, templateId: row.templateId, reason },
          'A published template could not be rendered; trying the next one',
        ),
      );
    } catch (error) {
      this.logger.warn(
        { key: request.key, channel: request.channel, error: (error as Error).name },
        'Template lookup failed; using the built-in text',
      );
      return null;
    }
  }

  /**
   * Every published row of the given keys for one channel, to render many messages without a
   * query each (the in-app list). Only global templates apply, because a notification record
   * does not say which market it belongs to.
   */
  async publishedGlobal(channel: TemplateChannel, keys: readonly string[]) {
    const rows = await this.prisma.notificationTemplateVersion.findMany({
      where: {
        status: 'PUBLISHED',
        template: { channel, key: { in: [...keys] }, scope: 'GLOBAL' },
      },
      include: { template: true },
    });
    const byKey = new Map<string, PublishedRow[]>();
    for (const row of rows) {
      const list = byKey.get(row.template.key) ?? [];
      list.push(toRow(row, row.template));
      byKey.set(row.template.key, list);
    }
    return byKey;
  }

  private async contextOf(request: RenderRequest): Promise<ResolutionContext> {
    if (!request.marketId) return request;
    const market = await this.markets.languageOf(request.marketId);
    return {
      ...request,
      marketDefaultLanguage: request.marketDefaultLanguage ?? market?.defaultLanguage,
      country: request.country ?? market?.countryCode,
    };
  }

  private async published(
    key: string,
    channel: TemplateChannel,
    context: ResolutionContext,
  ): Promise<PublishedRow[]> {
    const scopes: object[] = [{ scope: 'GLOBAL' }];
    if (context.country) scopes.push({ scope: 'COUNTRY', country: context.country });
    if (context.marketId) scopes.push({ scope: 'MARKET', marketId: context.marketId });
    const rows = await this.prisma.notificationTemplateVersion.findMany({
      where: {
        status: 'PUBLISHED',
        ...(channel === 'WHATSAPP' ? { whatsappApproval: 'APPROVED' } : {}),
        template: { key, channel, OR: scopes },
      },
      include: { template: true },
    });
    return rows.map((r) => toRow(r, r.template));
  }
}

function toRow(
  row: { version: number; title: string | null; body: string },
  template: {
    id: string;
    locale: string;
    scope: string;
    country: string | null;
    marketId: string | null;
  },
): PublishedRow {
  return {
    templateId: template.id,
    version: row.version,
    title: row.title,
    body: row.body,
    locale: template.locale,
    scope: template.scope as TemplateScope,
    country: template.country,
    marketId: template.marketId,
  };
}
