import {
  Body,
  Container,
  Head,
  Hr,
  Html,
  Img,
  Link,
  Preview,
  Section,
  Text,
} from '@react-email/components';
import * as React from 'react';
import { env } from '../../../config/env.config';
import {
  BRAND_LOCATION,
  BRAND_NAME,
  CONTENT_WIDTH,
  EmailBrandingContext,
  brand,
  fontStack,
  frontendUrl,
} from './branding';

export type BrandLayoutProps = {
  /** Texto de vista previa en la bandeja de entrada. */
  preview: string;
  /** Bajada que acompaña al logo en el encabezado. */
  eyebrow: string;
  children: React.ReactNode;
};

const bodyStyle: React.CSSProperties = {
  margin: 0,
  padding: '24px 0',
  backgroundColor: brand.mutedSurface,
  color: brand.text,
  fontFamily: fontStack,
};

const containerStyle: React.CSSProperties = {
  width: '100%',
  maxWidth: `${CONTENT_WIDTH}px`,
  margin: '0 auto',
  backgroundColor: brand.surface,
  border: `1px solid ${brand.border}`,
  borderRadius: '16px',
  overflow: 'hidden',
};

const headerStyle: React.CSSProperties = {
  padding: '24px 32px',
};

const contentStyle: React.CSSProperties = {
  padding: '32px',
};

const footerStyle: React.CSSProperties = {
  padding: '24px 32px 28px',
  backgroundColor: brand.mutedSurface,
  borderTop: `1px solid ${brand.border}`,
};

const footerTextStyle: React.CSSProperties = {
  margin: '0 0 6px',
  fontSize: '12px',
  lineHeight: '18px',
  color: brand.muted,
};

export function BrandLayout({ preview, eyebrow, children }: BrandLayoutProps): React.ReactElement {
  const year = new Date().getFullYear();
  const supportEmail = env.MAIL_SUPPORT_EMAIL;
  const { name, primary, secondary, onPrimary, logo, isTenant } =
    React.useContext(EmailBrandingContext);
  const footerLinkStyle: React.CSSProperties = {
    color: brand.text,
    textDecoration: 'underline',
  };

  return (
    <Html lang="es">
      <Head />
      <Preview>{preview}</Preview>
      <Body style={bodyStyle}>
        <Container style={containerStyle}>
          <Section style={{ ...headerStyle, backgroundColor: primary }}>
            {logo ? (
              <Img
                src={logo.src}
                alt={name}
                width={logo.width}
                height={logo.height}
                style={{
                  marginBottom: '14px',
                  display: 'block',
                  border: 0,
                  outline: 'none',
                  textDecoration: 'none',
                }}
              />
            ) : null}
            <Text
              style={{
                margin: 0,
                fontSize: '18px',
                lineHeight: '24px',
                fontWeight: 'bold',
                color: onPrimary,
              }}
            >
              {name}
            </Text>
            <Text
              style={{
                margin: '4px 0 0',
                fontSize: '11px',
                lineHeight: '16px',
                letterSpacing: '1.6px',
                textTransform: 'uppercase',
                fontWeight: 'bold',
                color: onPrimary,
              }}
            >
              {eyebrow}
            </Text>
          </Section>

          <Section style={contentStyle}>{children}</Section>

          <Section style={{ ...footerStyle, borderTopColor: secondary }}>
            <Text style={{ ...footerTextStyle, fontWeight: 'bold', color: brand.text }}>
              {name}
              {isTenant ? '' : ` — ${BRAND_LOCATION}`}
            </Text>
            {supportEmail ? (
              <Text style={footerTextStyle}>
                ¿Necesitas ayuda? Escríbenos a{' '}
                <Link href={`mailto:${supportEmail}`} style={footerLinkStyle}>
                  {supportEmail}
                </Link>
              </Text>
            ) : null}
            <Text style={footerTextStyle}>
              <Link href={frontendUrl('/politica-y-privacidad')} style={footerLinkStyle}>
                Aviso de privacidad
              </Link>
              {'  ·  '}
              <Link href={frontendUrl('/terminos-y-condiciones')} style={footerLinkStyle}>
                Términos y condiciones
              </Link>
            </Text>
            <Hr style={{ borderColor: brand.border, margin: '14px 0 10px' }} />
            <Text style={footerTextStyle}>
              © {year} {name}. Todos los derechos reservados.
            </Text>
            <Text
              style={{ ...footerTextStyle, margin: 0 }}
            >{`Con tecnología de ${BRAND_NAME}`}</Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}
