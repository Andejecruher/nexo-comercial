import * as React from 'react';
import { BrandLayout } from './BrandLayout';
import { CallToAction, Callout, LinkFallback, Paragraph, Title } from './components';

/**
 * Owner-specific variant of the existing invitation email.
 *
 * Reuses the same activation token and screen as the team invitation; the only
 * differences are the copy and the tenant name. Brand colors and the uploaded
 * logo are intentionally not injected as arbitrary HTML/CSS: email clients
 * block remote assets and tenant CSS would not be safe to embed.
 */
export type TenantOwnerInvitationProps = {
  recipientName: string;
  tenantName: string;
  platformName: string;
  activationUrl: string;
  expirationDate: string;
  expirationTime: string;
  supportEmail?: string;
  isResend?: boolean;
};

export const tenantOwnerInvitationSubject = (props: TenantOwnerInvitationProps): string =>
  props.isResend
    ? `Nueva invitación para activar ${props.tenantName}`
    : `Activa tu espacio ${props.tenantName} en ${props.platformName}`;

export function TenantOwnerInvitationEmail(
  props: TenantOwnerInvitationProps,
): React.ReactElement {
  const recipientName = props.recipientName || 'propietario';

  return (
    <BrandLayout
      preview={`Configura el acceso de ${props.tenantName}`}
      eyebrow="Tu espacio está listo"
    >
      <Title>Activa el acceso de {props.tenantName}</Title>
      <Paragraph>Hola {recipientName},</Paragraph>
      <Paragraph>
        Registramos {props.tenantName} en {props.platformName}. Tu cuenta de propietario ya existe,
        pero permanece inactiva hasta que configures tu contraseña desde el siguiente enlace de un
        solo uso.
      </Paragraph>
      <CallToAction href={props.activationUrl} label="Activar mi cuenta" />
      <Callout>
        Este enlace expira el {props.expirationDate} a las {props.expirationTime}. Si vence, podés
        solicitar uno nuevo desde la pantalla de registro.
      </Callout>
      <LinkFallback href={props.activationUrl} />
      <Paragraph muted>
        Si no reconoces este registro, ignora este mensaje.
        {props.supportEmail ? ` Si necesitas ayuda, escribe a ${props.supportEmail}.` : ''}
      </Paragraph>
    </BrandLayout>
  );
}
