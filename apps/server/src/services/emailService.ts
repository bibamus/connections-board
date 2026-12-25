export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  meta?: {
    kind: 'magic-link' | 'graph-invite';
    url: string;
  };
}

export interface EmailTransport {
  readonly name: string;
  send(message: OutgoingEmail): Promise<void>;
}

export class ConsoleEmailTransport implements EmailTransport {
  public readonly name = 'console';
  public readonly sentMessages: OutgoingEmail[] = [];

  constructor(private readonly silent = false) {}

  async send(message: OutgoingEmail): Promise<void> {
    this.sentMessages.push(message);
    if (!this.silent) {
      console.log(
        [
          '',
          '================ [Connections Dev Email] ================',
          `To:      ${message.to}`,
          `Subject: ${message.subject}`,
          message.meta?.url ? `Link:    ${message.meta.url}` : '',
          '---------------------------------------------------------',
          message.text,
          '=========================================================',
          '',
        ]
          .filter(Boolean)
          .join('\n'),
      );
    }
  }
}

export class ResendEmailTransport implements EmailTransport {
  public readonly name = 'resend';

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  async send(message: OutgoingEmail): Promise<void> {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Resend email delivery failed (${res.status}): ${body}`);
    }
  }
}

export class WebhookEmailTransport implements EmailTransport {
  public readonly name = 'webhook';

  constructor(
    private readonly webhookUrl: string,
    private readonly from: string,
  ) {}

  async send(message: OutgoingEmail): Promise<void> {
    const res = await fetch(this.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: this.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Email webhook delivery failed (${res.status}): ${body}`);
    }
  }
}

export class EmailService {
  public readonly transport: EmailTransport;

  constructor(transport?: EmailTransport) {
    if (transport) {
      this.transport = transport;
      return;
    }

    const from = process.env.EMAIL_FROM ?? 'Connections <noreply@localhost>';
    if (process.env.RESEND_API_KEY) {
      this.transport = new ResendEmailTransport(process.env.RESEND_API_KEY, from);
    } else if (process.env.EMAIL_WEBHOOK_URL) {
      this.transport = new WebhookEmailTransport(process.env.EMAIL_WEBHOOK_URL, from);
    } else {
      const silent = process.env.NODE_ENV === 'test';
      this.transport = new ConsoleEmailTransport(silent);
    }
  }

  get isDevConsoleTransport(): boolean {
    return this.transport instanceof ConsoleEmailTransport;
  }

  async sendMagicLinkEmail(params: {
    to: string;
    magicLinkUrl: string;
    expiresMinutes: number;
  }): Promise<void> {
    const { to, magicLinkUrl, expiresMinutes } = params;
    const escapedUrl = escapeHtml(magicLinkUrl);
    await this.transport.send({
      to,
      subject: 'Your Connections sign-in link',
      text: [
        'Sign in to Connections using the magic link below:',
        '',
        magicLinkUrl,
        '',
        `This single-use link expires in ${expiresMinutes} minutes.`,
        'Once signed in, your session stays active for 30 days.',
        'If you did not request this email, you can safely ignore it.',
      ].join('\n'),
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #0f172a;">
          <h2 style="margin: 0 0 12px;">Sign in to Connections</h2>
          <p style="margin: 0 0 20px; color: #475569; line-height: 1.5;">
            Click the button below to verify your email and sign in. Your session will remain active for 30 days.
          </p>
          <p style="margin: 0 0 24px;">
            <a href="${escapedUrl}" style="display: inline-block; padding: 11px 20px; background: #4f46e5; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600;">
              Sign In to Connections
            </a>
          </p>
          <p style="margin: 0 0 8px; font-size: 13px; color: #64748b;">
            Or copy and paste this link into your browser:
          </p>
          <p style="margin: 0 0 20px; font-size: 12px; word-break: break-all; color: #4f46e5;">
            ${escapedUrl}
          </p>
          <p style="margin: 0; font-size: 12px; color: #94a3b8;">
            This single-use link expires in ${expiresMinutes} minutes. If you did not request it, you can ignore this email.
          </p>
        </div>
      `,
      meta: { kind: 'magic-link', url: magicLinkUrl },
    });
  }

  async sendGraphInviteEmail(params: {
    to: string;
    graphName: string;
    inviterName: string;
    role: string;
    inviteUrl: string;
  }): Promise<void> {
    const { to, graphName, inviterName, role, inviteUrl } = params;
    const escapedUrl = escapeHtml(inviteUrl);
    const escapedGraph = escapeHtml(graphName);
    const escapedInviter = escapeHtml(inviterName);
    const escapedRole = escapeHtml(role);

    await this.transport.send({
      to,
      subject: `${inviterName} invited you to "${graphName}" on Connections`,
      text: [
        `${inviterName} invited you to collaborate on "${graphName}" as a ${role}.`,
        '',
        `Accept invitation: ${inviteUrl}`,
      ].join('\n'),
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #0f172a;">
          <h2 style="margin: 0 0 12px;">You're invited to ${escapedGraph}</h2>
          <p style="margin: 0 0 20px; color: #475569; line-height: 1.5;">
            <strong>${escapedInviter}</strong> invited you to collaborate on <strong>${escapedGraph}</strong> with <strong>${escapedRole}</strong> access.
          </p>
          <p style="margin: 0 0 24px;">
            <a href="${escapedUrl}" style="display: inline-block; padding: 11px 20px; background: #4f46e5; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600;">
              Accept Invitation
            </a>
          </p>
          <p style="margin: 0; font-size: 12px; word-break: break-all; color: #64748b;">
            ${escapedUrl}
          </p>
        </div>
      `,
      meta: { kind: 'graph-invite', url: inviteUrl },
    });
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
