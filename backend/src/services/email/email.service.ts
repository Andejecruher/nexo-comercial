import { getCurrentTenantId } from '../../database/tenant-context';
import type { TenantEmailBrandingService } from './tenant-email-branding.service';
import { logoHttpUrl, platformEmailBranding } from './templates/branding';
import type { EmailAddress, EmailDeliveryResult, EmailProvider } from '../email.types';
import { loadLogoAttachment } from './logo-attachment';
import { renderEmailTemplate } from './render';
import type { EmailTemplateName, EmailTemplateProps } from './templates/registry';

export type SendEmailInput<TName extends EmailTemplateName> = {
  to: EmailAddress;
  /** En ausencia de un valor explícito se usa el contexto activo. */
  tenantId?: string | null;
  template: TName;
  props: EmailTemplateProps<TName>;
  /** Sobrescribe el asunto derivado de la plantilla (p. ej. prefijo `[PRUEBA]`). */
  subject?: string;
  subjectPrefix?: string;
  /** Sobrescribe la categoría reportada al proveedor. */
  category?: string;
  metadata?: Record<string, string>;
};

export class EmailService {
  constructor(
    private readonly provider: EmailProvider,
    private readonly tenantBranding?: Pick<TenantEmailBrandingService, 'resolve'>,
  ) {}

  /**
   * Único punto de envío: renderiza la plantilla solicitada, adjunta el logo en
   * línea y delega en el proveedor configurado.
   */
  async send<TName extends EmailTemplateName>(
    input: SendEmailInput<TName>,
  ): Promise<EmailDeliveryResult> {
    const tenantId = input.tenantId === undefined ? getCurrentTenantId() : input.tenantId;
    const tenant = tenantId ? await this.tenantBranding?.resolve(tenantId) : undefined;
    const logo = tenant ? tenant.attachment : loadLogoAttachment();
    const branding = tenant?.branding ?? {
      ...platformEmailBranding,
      logo:
        !logo && platformEmailBranding.logo
          ? { ...platformEmailBranding.logo, src: logoHttpUrl() }
          : platformEmailBranding.logo,
    };
    const rendered = await renderEmailTemplate(input.template, input.props, branding);

    return this.provider.send({
      to: input.to,
      subject: input.subject ?? `${input.subjectPrefix ?? ''}${rendered.subject}`,
      html: rendered.html,
      text: rendered.text,
      category: input.category ?? rendered.category,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(logo ? { attachments: [logo] } : {}),
    });
  }

  /** Envío sin plantilla, reservado para los diagnósticos de texto plano. */
  async sendRawText(input: {
    to: EmailAddress;
    subject: string;
    text: string;
    category?: string;
  }): Promise<EmailDeliveryResult> {
    return this.provider.send({
      to: input.to,
      subject: input.subject,
      html: '',
      text: input.text,
      category: input.category ?? 'email-diagnostics-text',
    });
  }
}
