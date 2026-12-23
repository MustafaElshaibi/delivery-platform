import { Injectable } from '@nestjs/common';
import {
  KEY_OF_CODE_PURPOSE,
  KEY_OF_NOTICE,
  TemplateResolver,
} from '../../notifications/notifications.public.js';
import type { EmailBrand, EmailOverrides, EmailTemplate } from '../domain/email-templates.js';

const LOCALES = ['ar', 'en'] as const;

/**
 * The published text of an email's template, per language (T-NOTIFY-002, ADR-0037). A language
 * without a published (and renderable) template keeps its built-in text, so one half of the
 * bilingual email can change without the other. Values are plain here; the email renderer
 * escapes the whole text for HTML.
 */
@Injectable()
export class EmailTemplateText {
  constructor(private readonly templates: TemplateResolver) {}

  async overridesFor(
    template: EmailTemplate,
    brand: EmailBrand,
    marketId?: string,
  ): Promise<EmailOverrides> {
    const overrides: EmailOverrides = {};
    for (const locale of LOCALES) {
      const request = this.requestFor(template, brand, locale);
      if (!request) continue;
      const rendered = await this.templates.render({
        ...request,
        channel: 'EMAIL',
        requestedLocale: locale,
        marketId,
      });
      // Only a text in the asked language fills that half; the other half keeps its own rule.
      if (rendered && rendered.title && rendered.locale === locale) {
        overrides[locale] = { title: rendered.title, body: rendered.body };
      }
    }
    return overrides;
  }

  private requestFor(template: EmailTemplate, brand: EmailBrand, locale: 'ar' | 'en') {
    const ar = locale === 'ar';
    const platformName = ar ? brand.nameAr : brand.nameEn;
    switch (template.kind) {
      case 'code': {
        const key = KEY_OF_CODE_PURPOSE.get(template.purpose);
        return key ? { key, values: { code: template.code, platformName } } : undefined;
      }
      case 'account_notice': {
        const key = KEY_OF_NOTICE.get(template.notice);
        return key ? { key, values: { platformName } } : undefined;
      }
      case 'merchant_invitation':
        return {
          key: 'merchant.invitation',
          values: {
            merchantName: ar ? template.merchantNameAr : template.merchantNameEn,
            portalName: ar ? brand.merchantPortalNameAr : brand.merchantPortalNameEn,
            code: template.token,
            expiresAt: `${template.expiresAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
            link: template.link,
            platformName,
          },
        };
      case 'staff_invitation':
        return {
          key: 'staff.invitation',
          values: {
            portalName: ar ? brand.adminPortalNameAr : brand.adminPortalNameEn,
            link: template.link,
            platformName,
          },
        };
    }
  }
}
