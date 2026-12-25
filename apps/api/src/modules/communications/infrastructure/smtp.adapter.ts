import { Inject, Injectable, Optional } from '@nestjs/common';
import { createTransport } from 'nodemailer';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import type { OutboundMessage, ProviderAdapter, ProviderResult } from '../domain/delivery.js';
import { EmailTemplateText } from '../application/email-template-text.js';
import { renderEmail, type EmailTemplate } from '../domain/email-templates.js';
import { smtpDestinationProblem } from '../domain/smtp-destination.js';
import { classifySmtpError, type SmtpFailure } from '../domain/smtp-outcome.js';

interface SmtpSettings {
  host: string;
  port: number;
  secure: boolean;
  username?: string | undefined;
  password?: string | undefined;
  from: string;
}

/**
 * Email over SMTP with Nodemailer (T-NOTIFY-004). Settings come from the provider's encrypted
 * credentials, or from SMTP_URL and EMAIL_FROM (Mailpit in development). Production always uses
 * TLS. Nothing is logged here: server replies and messages carry addresses and codes.
 */
@Injectable()
export class SmtpAdapter implements ProviderAdapter {
  readonly key = 'smtp';
  readonly developmentOnly = false;
  readonly channels = ['EMAIL'] as const;
  readonly credentialFields = ['host', 'port', 'username', 'password', 'from'] as const;

  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly policies: PolicyResolver,
    @Optional() private readonly texts?: EmailTemplateText,
  ) {}

  refuseCredentials(credentials: Record<string, string>) {
    const problem = this.destinationProblem(credentials['host'] ?? '', Number(credentials['port']));
    if (!problem) return null;
    return problem === 'HOST'
      ? {
          code: 'SMTP_HOST_NOT_ALLOWED',
          message: 'This mail server is not in the allowed list of this installation.',
        }
      : {
          code: 'SMTP_PORT_NOT_ALLOWED',
          message: 'This mail server port is not allowed by this installation.',
        };
  }

  private destinationProblem(host: string, port: number) {
    return smtpDestinationProblem(host, port, {
      hosts: this.env.SMTP_ALLOWED_HOSTS,
      ports: this.env.SMTP_ALLOWED_PORTS,
      deployed: this.env.NODE_ENV === 'production' || this.env.NODE_ENV === 'staging',
    });
  }

  async send(
    message: OutboundMessage,
    credentials?: Record<string, string>,
  ): Promise<ProviderResult> {
    const settings = this.settings(credentials);
    if (!settings) return { outcome: 'REJECTED', errorClass: 'NOT_CONFIGURED' };
    // Checked again here: the list may have changed since these settings were saved.
    if (credentials && this.destinationProblem(settings.host, settings.port)) {
      return { outcome: 'REJECTED', errorClass: 'DESTINATION_NOT_ALLOWED' };
    }
    // A database hiccup here means nothing was sent yet, so it may be tried again.
    const brand = await this.policies.require('platform.branding', {}).catch(() => undefined);
    if (!brand) return { outcome: 'RETRYABLE', errorClass: 'BRANDING_UNAVAILABLE' };
    // A text notice is for phones.
    if (!('template' in message) && !('code' in message)) {
      return { outcome: 'REJECTED', errorClass: 'CHANNEL_NOT_SUPPORTED' };
    }
    const template: EmailTemplate =
      'template' in message
        ? message.template
        : { kind: 'code', purpose: message.purpose, code: message.code };
    // Published template text, per language; without it the built-in email is sent unchanged.
    const overrides = (await this.texts?.overridesFor(template, brand, message.marketId)) ?? {};
    const email = renderEmail(template, brand, overrides);
    const transport = createTransport({
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      requireTLS: this.env.NODE_ENV === 'production' && !settings.secure,
      ...(settings.username
        ? { auth: { user: settings.username, pass: settings.password ?? '' } }
        : {}),
      // Together below the router's 10 s limit for one provider.
      connectionTimeout: 3000,
      greetingTimeout: 3000,
      socketTimeout: 8000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    try {
      await transport.sendMail({
        from: { name: brand.nameEn, address: settings.from },
        to: { name: '', address: message.target },
        subject: email.subject,
        text: email.text,
        html: email.html,
        // The same id on a redelivery, so a duplicate is recognisable.
        messageId: `<${message.referenceId}@${settings.from.split('@')[1] ?? 'localhost'}>`,
      });
      return { outcome: 'ACCEPTED' };
    } catch (error) {
      return classifySmtpError(error as SmtpFailure);
    } finally {
      transport.close();
    }
  }

  private settings(credentials?: Record<string, string>): SmtpSettings | undefined {
    if (credentials) {
      const { host, username, password, from } = credentials;
      const port = Number(credentials['port']);
      if (!host || !from || !Number.isInteger(port)) return undefined;
      return { host, port, secure: port === 465, username, password, from };
    }
    const { SMTP_URL, EMAIL_FROM } = this.env;
    if (!SMTP_URL || !EMAIL_FROM) return undefined;
    const url = new URL(SMTP_URL);
    const secure = url.protocol === 'smtps:';
    return {
      host: url.hostname,
      port: Number(url.port || (secure ? 465 : 587)),
      secure,
      username: decodeURIComponent(url.username) || undefined,
      password: decodeURIComponent(url.password) || undefined,
      from: EMAIL_FROM,
    };
  }
}
