import { ImageResponse } from 'next/og';
import {
  BRAND_BUBBLE_PATH,
  BRAND_FIGURE_PATH,
  BRAND_VIEW_BOX,
} from '@/components/shared/brand/logo-paths.generated';

export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpenGraphImage() {
  return new ImageResponse(
    <div
      style={{
        position: 'relative',
        display: 'flex',
        width: '100%',
        height: '100%',
        flexDirection: 'column',
        justifyContent: 'space-between',
        overflow: 'hidden',
        background: 'linear-gradient(135deg, #080C0E 0%, #101719 65%, #080C0E 100%)',
        color: '#F3F7F6',
        padding: '66px 76px',
        fontFamily: 'Arial, sans-serif',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 17 }}>
        <svg width="62" height="62" viewBox={BRAND_VIEW_BOX}>
          <path d={BRAND_BUBBLE_PATH} fill="#10B981" />
          <path d={BRAND_FIGURE_PATH} fill="#080C0E" />
        </svg>
        <span style={{ fontSize: 28, fontWeight: 700, letterSpacing: '-1px' }}>Nexo Comercial</span>
      </div>
      <div style={{ display: 'flex', maxWidth: 870, flexDirection: 'column', gap: 20 }}>
        <span
          style={{
            display: 'flex',
            alignSelf: 'flex-start',
            border: '1px solid rgba(16,185,129,.3)',
            borderRadius: 999,
            background: 'rgba(16,185,129,.1)',
            color: '#6EE7B7',
            padding: '8px 15px',
            fontSize: 15,
            fontWeight: 700,
            letterSpacing: '1px',
            textTransform: 'uppercase',
          }}
        >
          Plataforma comercial multi-empresa
        </span>
        <strong style={{ fontSize: 66, fontWeight: 700, letterSpacing: '-3px', lineHeight: 1.08 }}>
          Todo tu negocio, conectado en un solo lugar.
        </strong>
        <span style={{ color: '#A9B5B1', fontSize: 23, lineHeight: 1.45 }}>
          WhatsApp, CRM, automatización y operación comercial en espacios independientes.
        </span>
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          color: '#6EE7B7',
          fontSize: 17,
          fontWeight: 600,
        }}
      >
        <span style={{ width: 8, height: 8, borderRadius: 999, background: '#10B981' }} />
        Conversaciones · Clientes · Operación
      </div>
    </div>,
    { ...size },
  );
}
