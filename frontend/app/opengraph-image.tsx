import { ImageResponse } from 'next/og';

export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpenGraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        position: 'relative',
        overflow: 'hidden',
        background: 'linear-gradient(135deg, #080C0E 0%, #0E1618 55%, #080C0E 100%)',
        color: '#F3F7F6',
        padding: '64px 72px',
        fontFamily: 'Arial, sans-serif',
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backgroundImage:
            'radial-gradient(circle at 1px 1px, rgba(255,255,255,0.06) 1px, transparent 0)',
          backgroundSize: '28px 28px',
          opacity: 0.5,
        }}
      />
      <div
        style={{
          position: 'absolute',
          right: -80,
          top: -80,
          width: 420,
          height: 420,
          borderRadius: 999,
          background: 'radial-gradient(circle, rgba(16,185,129,0.22) 0%, rgba(16,185,129,0) 70%)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          right: 120,
          bottom: 70,
          width: 260,
          height: 260,
          border: '1px solid rgba(16,185,129,0.18)',
          borderRadius: 28,
          transform: 'rotate(12deg)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          right: 170,
          bottom: 120,
          width: 160,
          height: 160,
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 22,
          transform: 'rotate(12deg)',
        }}
      />

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          width: '100%',
          position: 'relative',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <svg width="58" height="58" viewBox="0 0 64 64" fill="none">
            <defs>
              <linearGradient id="og" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#34D399" />
                <stop offset="100%" stopColor="#059669" />
              </linearGradient>
            </defs>
            <path
              fill="url(#og)"
              d="M32 5L51.5 16.2Q54 17.7 54 20.8V43.2Q54 46.3 51.5 47.8L32 59L12.5 47.8Q10 46.3 10 43.2V20.8Q10 17.7 12.5 16.2Z"
            />
            <path
              fill="#0A1210"
              fillOpacity="0.92"
              d="M19 23H25V41H19Z M25 23H27.8L45 36.2V41H42.2L25 27.8Z M39 23H45V41H39Z M18.5 20A3.5 3.5 0 1 0 25.5 20A3.5 3.5 0 1 0 18.5 20Z M18.5 44A3.5 3.5 0 1 0 25.5 44A3.5 3.5 0 1 0 18.5 44Z M38.5 20A3.5 3.5 0 1 0 45.5 20A3.5 3.5 0 1 0 38.5 20Z M38.5 44A3.5 3.5 0 1 0 45.5 44A3.5 3.5 0 1 0 38.5 44Z"
            />
          </svg>
          <div style={{ display: 'flex', fontSize: 30, letterSpacing: '-1px' }}>
            <span style={{ fontWeight: 800, color: '#F3F7F6' }}>Nexo</span>
            <span style={{ fontWeight: 500, color: '#9BA8A7', marginLeft: 8 }}>Comercial</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', maxWidth: 860, gap: 22 }}>
          <div
            style={{
              display: 'flex',
              alignSelf: 'flex-start',
              border: '1px solid rgba(16,185,129,.28)',
              borderRadius: 999,
              background: 'rgba(16,185,129,.10)',
              color: '#6EE7B7',
              padding: '8px 16px',
              fontSize: 15,
              fontWeight: 700,
              letterSpacing: '1px',
              textTransform: 'uppercase',
            }}
          >
            Plataforma comercial multi-empresa
          </div>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              fontSize: 68,
              fontWeight: 800,
              letterSpacing: '-3px',
              lineHeight: 1.06,
            }}
          >
            <span>Todo tu negocio,</span>
            <span style={{ color: '#34D399' }}>conectado en un solo lugar.</span>
          </div>
          <div style={{ color: '#A9B5B1', fontSize: 24, lineHeight: 1.45, maxWidth: 760 }}>
            WhatsApp, CRM, automatización e inventario en un espacio seguro para cada empresa.
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            color: '#8FA39C',
            fontSize: 17,
            fontWeight: 600,
          }}
        >
          <span style={{ width: 8, height: 8, borderRadius: 999, background: '#10B981' }} />
          Conversaciones · Clientes · Operación comercial
        </div>
      </div>
    </div>,
    { ...size },
  );
}
