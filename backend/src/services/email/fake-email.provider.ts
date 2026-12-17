import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EmailDeliveryResult, EmailMessage, EmailProvider } from '../email.types';

/**
 * Local-only email provider.
 *
 * Without an outbox directory it only keeps messages in memory (tests). When
 * `MAIL_FAKE_OUTBOX_DIR` is configured, every rendered message is also written
 * to a private JSON file so a developer can recover invitation links locally
 * without a real mail provider or a public endpoint. It never logs content.
 */
export class FakeEmailProvider implements EmailProvider {
  public readonly sent: EmailMessage[] = [];
  private sequence = 0;

  constructor(private readonly outboxDir?: string) {}

  async send(message: EmailMessage): Promise<EmailDeliveryResult> {
    this.sent.push(message);
    this.sequence += 1;
    if (this.outboxDir) {
      await this.persist(message);
    }
    return {
      success: true,
      provider: 'fake',
      messageId: `fake-${this.sent.length}`,
      durationMs: 0,
    };
  }

  private async persist(message: EmailMessage): Promise<void> {
    const directory = this.outboxDir as string;
    await mkdir(directory, { recursive: true, mode: 0o700 });

    const sequence = String(this.sequence).padStart(4, '0');
    const filename = `${Date.now()}-${sequence}.json`;
    const target = join(directory, filename);
    const temporary = `${target}.tmp`;

    const payload = JSON.stringify(
      {
        sentAt: new Date().toISOString(),
        to: message.to,
        subject: message.subject,
        category: message.category ?? null,
        text: message.text,
        html: message.html,
      },
      null,
      2,
    );

    await writeFile(temporary, payload, { encoding: 'utf8', mode: 0o600 });
    await rename(temporary, target);
  }
}
