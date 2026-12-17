import { describe, expect, it } from '@jest/globals';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeEmailProvider } from '../../../services/email/fake-email.provider';

const message = {
  to: { email: 'ana@example.test', name: 'Ana' },
  subject: 'Activa tu cuenta',
  html: '<a href="https://app.example.test/activate-account?token=abc">Activar</a>',
  text: 'Activar: https://app.example.test/activate-account?token=abc',
  category: 'tenant-owner-invitation',
};

describe('FakeEmailProvider', () => {
  it('mantiene los mensajes en memoria sin outbox', async () => {
    const provider = new FakeEmailProvider();
    const result = await provider.send(message);

    expect(result).toEqual(expect.objectContaining({ success: true, provider: 'fake' }));
    expect(provider.sent).toEqual([message]);
  });

  it('persiste un JSON privado por mensaje cuando hay outbox', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mail-outbox-'));
    const provider = new FakeEmailProvider(directory);

    await provider.send(message);
    await provider.send({ ...message, subject: 'Segundo' });

    const files = (await readdir(directory)).filter((name) => name.endsWith('.json')).sort();
    expect(files).toHaveLength(2);

    const first = JSON.parse(await readFile(join(directory, files[0]!), 'utf8'));
    expect(first).toEqual(
      expect.objectContaining({
        to: message.to,
        subject: message.subject,
        category: message.category,
        text: message.text,
      }),
    );
    expect(first.sentAt).toEqual(expect.any(String));
  });
});
