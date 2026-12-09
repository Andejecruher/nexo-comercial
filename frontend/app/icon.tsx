import { ImageResponse } from 'next/og';

export const size = { width: 32, height: 32 };
export const contentType = 'image/png';

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#080C0E',
          borderRadius: 8,
          border: '1px solid rgba(16,185,129,0.30)',
        }}
      >
        <svg width="22" height="22" viewBox="0 0 64 64" fill="none">
          <defs>
            <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#34D399" />
              <stop offset="100%" stopColor="#059669" />
            </linearGradient>
          </defs>
          <path
            fill="url(#g)"
            d="M32 5L51.5 16.2Q54 17.7 54 20.8V43.2Q54 46.3 51.5 47.8L32 59L12.5 47.8Q10 46.3 10 43.2V20.8Q10 17.7 12.5 16.2Z"
          />
          <path
            fill="#0A1210"
            fillOpacity="0.92"
            d="M19 23H25V41H19Z M25 23H27.8L45 36.2V41H42.2L25 27.8Z M39 23H45V41H39Z M18.5 20A3.5 3.5 0 1 0 25.5 20A3.5 3.5 0 1 0 18.5 20Z M18.5 44A3.5 3.5 0 1 0 25.5 44A3.5 3.5 0 1 0 18.5 44Z M38.5 20A3.5 3.5 0 1 0 45.5 20A3.5 3.5 0 1 0 38.5 20Z M38.5 44A3.5 3.5 0 1 0 45.5 44A3.5 3.5 0 1 0 38.5 44Z"
          />
        </svg>
      </div>
    ),
    { ...size },
  );
}
