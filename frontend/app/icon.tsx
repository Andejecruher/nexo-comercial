import { ImageResponse } from 'next/og';
import {
  BRAND_BUBBLE_PATH,
  BRAND_FIGURE_PATH,
  BRAND_VIEW_BOX,
} from '@/components/shared/brand/logo-paths.generated';

export const size = { width: 32, height: 32 };
export const contentType = 'image/png';

export default function Icon() {
  return new ImageResponse(
    <div
      style={{
        display: 'flex',
        width: '100%',
        height: '100%',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 8,
        background: '#080C0E',
      }}
    >
      <svg width="28" height="28" viewBox={BRAND_VIEW_BOX}>
        <path d={BRAND_BUBBLE_PATH} fill="#10B981" />
        <path d={BRAND_FIGURE_PATH} fill="#080C0E" />
      </svg>
    </div>,
    { ...size },
  );
}
