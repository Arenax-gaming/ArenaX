import nodemailer from 'nodemailer';
import { getDatabaseClient } from './database.service';
import { i18nService, DEFAULT_LOCALE } from './i18n.service';
import { logger } from './logger.service';

interface EmailConfig {
  host: string;
  port: number;
  secure: boolean;
  auth: {
    user: string;
    pass: string;
  };
}

interface EmailTemplate {
  subject: string;
  html: string;
  text: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Substitute {{variable}} placeholders. */
function interpolate(template: string, vars: Record<string, string> = {}): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? `{{${key}}}`);
}

/**
 * Translate a key for the given locale, falling back to the English bundle,
 * then to the raw key string if neither has a value.
 */
function t(locale: string, key: string, vars: Record<string, string> = {}): string {
  const value =
    i18nService.t(locale, key) ||
    i18nService.t(DEFAULT_LOCALE, key) ||
    key;
  return interpolate(value, vars);
}

/** Minimal HTML wrapper for a localised transactional email. */
function htmlWrapper(heading: string, body: string, ctaLabel?: string, ctaUrl?: string): string {
  const ctaBlock = ctaLabel && ctaUrl
    ? `<div style="text-align:center;margin:30px 0;">
         <a href="${ctaUrl}"
            style="background-color:#6366f1;color:white;padding:12px 24px;text-decoration:none;border-radius:5px;display:inline-block;">
           ${ctaLabel}
         </a>
       </div>`
    : '';
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="font-family:Arial,sans-serif;line-height:1.6;color:#333;">
  <div style="max-width:600px;margin:0 auto;padding:20px;">
    <h2 style="color:#6366f1;">${heading}</h2>
    <p>${body}</p>
    ${ctaBlock}
  </div>
</body>
</html>`;
}

// ─── Service ──────────────────────────────────────────────────────────────────

class EmailService {
  private transporter: nodemailer.Transporter | null = null;
  private fromAddress: string;

  constructor() {
    this.fromAddress = process.env.EMAIL_FROM || 'noreply@arenax.gg';
    this.initializeTransporter();
  }

  private initializeTransporter(): void {
    const config: EmailConfig = {
      host:   process.env.EMAIL_HOST   || 'localhost',
      port:   parseInt(process.env.EMAIL_PORT || '587', 10),
      secure: process.env.EMAIL_SECURE === 'true',
      auth: {
        user: process.env.EMAIL_USER     || '',
        pass: process.env.EMAIL_PASSWORD || '',
      },
    };
    this.transporter = nodemailer.createTransport(config);
  }

  // Captured for test inspection
  public lastSentEmail?: { to: string; subject: string; html: string; text: string; token?: string };
  public lastSentToken?: string;

  // ── Core send ─────────────────────────────────────────────────────────────

  private async sendEmail(
    to: string,
    template: EmailTemplate,
    locale: string = DEFAULT_LOCALE,
  ): Promise<void> {
    this.lastSentEmail = { to, ...template };

    if (process.env.NODE_ENV === 'test' && !process.env.EMAIL_HOST) {
      return;
    }

    if (!this.transporter) {
      throw new Error('Email transporter not initialized');
    }

    try {
      await this.transporter.sendMail({
        from:    this.fromAddress,
        to,
        subject: template.subject,
        html:    template.html,
        text:    template.text,
        headers: {
          'X-Email-Locale': locale,
        },
      });
    } catch (error) {
      logger.error('Failed to send email', { to, error });
      throw error;
    }
  }

  // ── Locale resolution ─────────────────────────────────────────────────────

  /** Read the user's preferred language from their profile. Falls back to 'en'. */
  private async getUserLocale(userId: string): Promise<string> {
    try {
      const db = getDatabaseClient();
      const user = await (db as any).user.findUnique({
        where: { id: userId },
        select: { language: true },
      });
      return (user?.language as string | null) ?? DEFAULT_LOCALE;
    } catch {
      return DEFAULT_LOCALE;
    }
  }

  /** Ensure translation bundles for the target locale and 'en' fallback are loaded. */
  private async ensureLocale(locale: string): Promise<string> {
    await i18nService.loadLocale(locale);
    if (locale !== DEFAULT_LOCALE) {
      await i18nService.loadLocale(DEFAULT_LOCALE);
    }
    return locale;
  }

  /** Resolve locale for a userId (or fall back immediately if no userId). */
  private async resolveLocale(userId?: string): Promise<string> {
    const raw = userId ? await this.getUserLocale(userId) : DEFAULT_LOCALE;
    return this.ensureLocale(raw);
  }

  // ── System emails — English-only ──────────────────────────────────────────

  async sendVerificationEmail(email: string, token: string): Promise<void> {
    this.lastSentToken = token;
    const frontendUrl     = process.env.FRONTEND_URL || 'http://localhost:3000';
    const verificationUrl = `${frontendUrl}/auth/verify-email?token=${token}`;

    const template: EmailTemplate = {
      subject: 'Verify your ArenaX account',
      html: htmlWrapper(
        'Welcome to ArenaX!',
        'Thank you for registering with ArenaX. Please verify your email address to complete your registration. This link expires in 24 hours.',
        'Verify Email',
        verificationUrl,
      ),
      text: `Welcome to ArenaX!\n\nVerify your email: ${verificationUrl}\n\nThis link expires in 24 hours.`,
    };

    await this.sendEmail(email, template, DEFAULT_LOCALE);
  }

  async sendPasswordResetEmail(email: string, token: string): Promise<void> {
    const resetUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/reset-password?token=${token}`;

    const template: EmailTemplate = {
      subject: 'Reset your ArenaX password',
      html: htmlWrapper(
        'Password Reset Request',
        'We received a request to reset your ArenaX password. This link expires in 1 hour.',
        'Reset Password',
        resetUrl,
      ),
      text: `Password Reset Request\n\nReset your password: ${resetUrl}\n\nThis link expires in 1 hour.`,
    };

    await this.sendEmail(email, template, DEFAULT_LOCALE);
  }

  // ── Localised emails ──────────────────────────────────────────────────────

  async sendWelcomeEmail(email: string, username: string, userId?: string): Promise<void> {
    const locale  = await this.resolveLocale(userId);
    const vars    = { username };
    const subject = t(locale, 'email.welcome.subject', vars);
    const heading = t(locale, 'email.welcome.heading', vars);
    const body    = t(locale, 'email.welcome.body',    vars);
    const cta     = t(locale, 'email.welcome.cta',     vars);
    const url     = process.env.FRONTEND_URL ?? 'http://localhost:3000';

    const template: EmailTemplate = {
      subject,
      html: htmlWrapper(heading, body, cta, url),
      text: `${heading}\n\n${body}\n\n${cta}: ${url}`,
    };

    await this.sendEmail(email, template, locale);
    logger.info('Welcome email sent', { locale, email });
  }

  async sendMatchInviteEmail(
    email: string,
    opts: { inviterName: string; gameName: string; inviteUrl: string; userId?: string },
  ): Promise<void> {
    const locale  = await this.resolveLocale(opts.userId);
    const vars    = { inviterName: opts.inviterName, gameName: opts.gameName };
    const subject = t(locale, 'email.match_invite.subject', vars);
    const heading = t(locale, 'email.match_invite.heading', vars);
    const body    = t(locale, 'email.match_invite.body',    vars);
    const cta     = t(locale, 'email.match_invite.cta',     vars);

    const template: EmailTemplate = {
      subject,
      html: htmlWrapper(heading, body, cta, opts.inviteUrl),
      text: `${heading}\n\n${body}\n\n${cta}: ${opts.inviteUrl}`,
    };

    await this.sendEmail(email, template, locale);
  }

  async sendTournamentResultEmail(
    email: string,
    opts: { tournamentName: string; placement: string; resultsUrl: string; userId?: string },
  ): Promise<void> {
    const locale  = await this.resolveLocale(opts.userId);
    const vars    = { tournamentName: opts.tournamentName, placement: opts.placement };
    const subject = t(locale, 'email.tournament_result.subject', vars);
    const heading = t(locale, 'email.tournament_result.heading', vars);
    const body    = t(locale, 'email.tournament_result.body',    vars);
    const cta     = t(locale, 'email.tournament_result.cta',     vars);

    const template: EmailTemplate = {
      subject,
      html: htmlWrapper(heading, body, cta, opts.resultsUrl),
      text: `${heading}\n\n${body}\n\n${cta}: ${opts.resultsUrl}`,
    };

    await this.sendEmail(email, template, locale);
  }

  async sendWithdrawalEmail(
    email: string,
    opts: { amount: string; currency: string; txUrl: string; userId?: string },
  ): Promise<void> {
    const locale  = await this.resolveLocale(opts.userId);
    const vars    = { amount: opts.amount, currency: opts.currency };
    const subject = t(locale, 'email.withdrawal.subject', vars);
    const heading = t(locale, 'email.withdrawal.heading', vars);
    const body    = t(locale, 'email.withdrawal.body',    vars);
    const cta     = t(locale, 'email.withdrawal.cta',     vars);

    const template: EmailTemplate = {
      subject,
      html: htmlWrapper(heading, body, cta, opts.txUrl),
      text: `${heading}\n\n${body}\n\n${cta}: ${opts.txUrl}`,
    };

    await this.sendEmail(email, template, locale);
  }

  async send2FAEmail(
    email: string,
    opts: { code: string; userId?: string },
  ): Promise<void> {
    const locale  = await this.resolveLocale(opts.userId);
    const vars    = { code: opts.code };
    const subject = t(locale, 'email.2fa.subject', vars);
    const heading = t(locale, 'email.2fa.heading', vars);
    const body    = t(locale, 'email.2fa.body',    vars);
    const note    = t(locale, 'email.2fa.note',    vars);

    const template: EmailTemplate = {
      subject,
      html: `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:Arial,sans-serif;line-height:1.6;color:#333;">
  <div style="max-width:600px;margin:0 auto;padding:20px;">
    <h2 style="color:#6366f1;">${heading}</h2>
    <p>${body}</p>
    <p style="font-size:12px;color:#666;">${note}</p>
  </div>
</body>
</html>`,
      text: `${heading}\n\n${body}\n\n${note}`,
    };

    await this.sendEmail(email, template, locale);
  }

  async sendDataExportEmail(
    email: string,
    opts: { downloadUrl: string; userId?: string },
  ): Promise<void> {
    const locale  = await this.resolveLocale(opts.userId);
    const subject = t(locale, 'email.data_export.subject');
    const heading = t(locale, 'email.data_export.heading');
    const body    = t(locale, 'email.data_export.body');
    const cta     = t(locale, 'email.data_export.cta');

    const template: EmailTemplate = {
      subject,
      html: htmlWrapper(heading, body, cta, opts.downloadUrl),
      text: `${heading}\n\n${body}\n\n${cta}: ${opts.downloadUrl}`,
    };

    await this.sendEmail(email, template, locale);
  }
}

export const emailService = new EmailService();
export default emailService;
