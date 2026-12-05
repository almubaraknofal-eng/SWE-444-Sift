/**
 * Sending email (T-15, SFT-85).
 *
 * Everything that sends mail goes through the `Mailer` interface, so the provider can change
 * without touching the features, and tests can record messages instead of sending them.
 *
 * - With RESEND_API_KEY and EMAIL_FROM set, mail goes out through Resend's HTTP API.
 * - Without them, mail is written to the server log (local development, previews, tests).
 *   Production without a key logs a warning per message and sends nothing; it never crashes.
 */

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Extra headers, e.g. List-Unsubscribe for the digest (RFC 8058). */
  headers?: Record<string, string>;
  /** Same key => the provider sends at most once (protects a retried digest run). */
  idempotencyKey?: string;
}

export interface SendResult {
  /** The provider's message id ("log" for the log mailer). */
  id: string;
}

export interface Mailer {
  readonly name: string;
  send(message: EmailMessage): Promise<SendResult>;
}

export class EmailSendError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "EmailSendError";
  }
}

const RESEND_ENDPOINT = "https://api.resend.com/emails";

/** Resend over plain fetch: no SDK dependency. Docs: https://resend.com/docs/api-reference */
export class ResendMailer implements Mailer {
  readonly name = "resend";

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(message: EmailMessage): Promise<SendResult> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
    };
    if (message.idempotencyKey) headers["Idempotency-Key"] = message.idempotencyKey;
    const response = await this.fetcher(RESEND_ENDPOINT, {
      method: "POST",
      headers,
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        headers: message.headers,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      // Never include the API key or the message body in the error.
      throw new EmailSendError(
        `Resend rejected the message (HTTP ${response.status})`,
        response.status,
      );
    }
    const body = (await response.json().catch(() => ({}))) as { id?: unknown };
    if (typeof body.id !== "string") throw new EmailSendError("Resend returned no message id");
    return { id: body.id };
  }
}

/** Writes each message to the log instead of sending it. */
export class LogMailer implements Mailer {
  readonly name = "log";
  readonly sent: EmailMessage[] = [];

  constructor(private readonly warn = false) {}

  async send(message: EmailMessage): Promise<SendResult> {
    this.sent.push(message);
    const line = `[email:${this.warn ? "not sent, no RESEND_API_KEY" : "log"}] to=${message.to} subject=${JSON.stringify(message.subject)}`;
    if (this.warn) console.warn(line);
    // In development the text body is printed so the verification link can be clicked.
    else console.info(`${line}\n${message.text}`);
    return { id: "log" };
  }
}

let cached: Mailer | undefined;

/** The mailer for this process, chosen from the environment once. */
export function getMailer(env: NodeJS.ProcessEnv = process.env): Mailer {
  if (cached && env === process.env) return cached;
  const key = env.RESEND_API_KEY?.trim();
  const from = env.EMAIL_FROM?.trim();
  const mailer =
    key && from ? new ResendMailer(key, from) : new LogMailer(env.NODE_ENV === "production");
  if (env === process.env) cached = mailer;
  return mailer;
}

/** Absolute base URL for links in emails, e.g. https://sift.example. No trailing slash. */
export function siteUrl(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.NEXT_PUBLIC_SITE_URL?.trim() || env.SITE_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return "http://localhost:3000";
}
