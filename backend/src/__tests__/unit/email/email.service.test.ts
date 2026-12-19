import { describe, expect, it, jest } from '@jest/globals';
import sharp from 'sharp';
import { getCurrentTenantId, runWithTenant } from '../../../database/tenant-context';
import type { TenantWithBranding } from '../../../repositories/tenant.repository';
import { TenantEmailBrandingService } from '../../../services/email/tenant-email-branding.service';
import { tenantLogoKey } from '../../../services/tenants/tenant-logo.storage';
import { EmailService } from '../../../services/email/email.service';
import { FakeEmailProvider } from '../../../services/email/fake-email.provider';
import { LOGO_CID } from '../../../services/email/templates/branding';

const props = {
  recipientName: 'Ana',
  platformName: 'Nexo Comercial',
  activationUrl: 'https://app.example.test/activate-account?token=abc',
  expirationDate: '15 de julio de 2026',
  expirationTime: '10:00',
};

describe('EmailService.send', () => {
  it('renderiza la plantilla y deriva asunto y categoría del registro', async () => {
    const provider = new FakeEmailProvider();
    await new EmailService(provider).send({
      to: { email: 'ana@example.test', name: 'Ana' },
      template: 'user-invitation',
      props,
    });

    const [message] = provider.sent;
    expect(message?.subject).toBe('Te invitaron a formar parte de Nexo Comercial');
    expect(message?.category).toBe('user-invitation');
    expect(message?.html).toContain('Configurar mi acceso');
    expect(message?.text.length).toBeGreaterThan(0);
  });

  it('adjunta el logo en línea referenciado por el HTML', async () => {
    const provider = new FakeEmailProvider();
    await new EmailService(provider).send({
      to: { email: 'ana@example.test' },
      template: 'user-invitation',
      props,
    });

    const [message] = provider.sent;
    expect(message?.html).toContain(`cid:${LOGO_CID}`);
    expect(message?.attachments).toEqual([
      expect.objectContaining({
        filename: 'email-logo.png',
        type: 'image/png',
        disposition: 'inline',
        contentId: LOGO_CID,
      }),
    ]);
    expect(message?.attachments?.[0]?.content.length).toBeGreaterThan(0);
  });

  it('permite sobrescribir asunto y categoría para previsualizaciones', async () => {
    const provider = new FakeEmailProvider();
    await new EmailService(provider).send({
      to: { email: 'ana@example.test' },
      template: 'user-invitation',
      props,
      subject: '[PRUEBA] Invitación',
      category: 'email-diagnostics-invitation',
    });

    const [message] = provider.sent;
    expect(message?.subject).toBe('[PRUEBA] Invitación');
    expect(message?.category).toBe('email-diagnostics-invitation');
  });

  it('sendRawText no adjunta el logo ni renderiza HTML', async () => {
    const provider = new FakeEmailProvider();
    await new EmailService(provider).sendRawText({
      to: { email: 'ana@example.test' },
      subject: 'Prueba',
      text: 'Hola',
    });

    const [message] = provider.sent;
    expect(message?.html).toBe('');
    expect(message?.attachments).toBeUndefined();
  });
});

describe('branding por tenant', () => {
  it('aísla dos envíos concurrentes y adjunta únicamente el logo configurado', async () => {
    const firstId = '11111111-1111-4111-8111-111111111111';
    const secondId = '22222222-2222-4222-8222-222222222222';
    const logoKey = tenantLogoKey(firstId, '33333333-3333-4333-8333-333333333333');
    const logo = await sharp({
      create: { width: 160, height: 80, channels: 3, background: '#009933' },
    })
      .webp()
      .toBuffer();
    const read = jest.fn(async (key: string) => (key === logoKey ? logo : undefined));
    const findById = async (id: string): Promise<TenantWithBranding> => {
      expect(getCurrentTenantId()).toBe(id);
      const first = id === firstId;
      return {
        id,
        name: first ? 'Organización Verde' : 'Organización Azul',
        branding: {
          primaryColor: first ? '#F0F9A0' : '#0E407F',
          secondaryColor: first ? '#155E30' : '#6841AB',
          logoStorageKey: first ? logoKey : null,
        },
      } as TenantWithBranding;
    };
    const provider = new FakeEmailProvider();
    const service = new EmailService(
      provider,
      new TenantEmailBrandingService({ findById }, { read }),
    );

    await Promise.all([
      runWithTenant(firstId, () =>
        service.send({ to: { email: 'verde@example.test' }, template: 'user-invitation', props }),
      ),
      service.send({
        tenantId: secondId,
        to: { email: 'azul@example.test' },
        template: 'user-invitation',
        props,
      }),
    ]);

    const first = provider.sent.find(({ to }) => to.email === 'verde@example.test');
    const second = provider.sent.find(({ to }) => to.email === 'azul@example.test');
    expect(first?.subject).toBe('Te invitaron a formar parte de Organización Verde');
    expect(first?.html).toContain('background-color:#F0F9A0;color:#000000');
    expect(first?.html).toContain('#155E30');
    const image = first?.html.match(/<img[^>]*>/)?.[0];
    expect(image).toContain('alt="Organización Verde"');
    expect(image).toContain('width="96"');
    expect(image).toContain('height="48"');
    expect(image).toContain(`src="cid:${LOGO_CID}"`);
    expect(first?.html).toContain('Con tecnología de Nexo Comercial');
    expect(first?.text).toContain('Con tecnología de Nexo Comercial');
    const attachment = first?.attachments?.[0];
    expect(attachment).toMatchObject({ type: 'image/png', contentId: LOGO_CID });
    const metadata = await sharp(Buffer.from(attachment!.content, 'base64')).metadata();
    expect(metadata).toMatchObject({ format: 'png', width: 96, height: 48 });

    expect(second?.subject).toContain('Organización Azul');
    expect(second?.html).toContain('background-color:#0E407F;color:#FFFFFF');
    expect(second?.html).toContain('#6841AB');
    expect(second?.html).not.toContain(`cid:${LOGO_CID}`);
    expect(second?.attachments).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(logoKey);
  });
});
