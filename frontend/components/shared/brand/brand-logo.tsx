import { cn } from '@/lib/shared/utils';

export const BRAND_NAME = 'Nexo Comercial';
export const BRAND_TAGLINE = 'Canales y operación';
export const BRAND_COLOR = '#10B981';
export const BRAND_COLOR_LIGHT = '#34D399';
export const BRAND_COLOR_DARK = '#059669';
export const BRAND_ON_COLOR = '#FFFFFF';

export type BrandLogoSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';

/** Square utilities so the mark never stretches, whatever the flex context. */
const SIZE_CLASS: Record<BrandLogoSize, string> = {
  xs: 'size-4',
  sm: 'size-6',
  md: 'size-8',
  lg: 'size-10',
  xl: 'size-12',
  '2xl': 'size-16',
};

export interface BrandLogoProps {
  /** Preset square size. Ignored when `className` sets explicit dimensions. */
  size?: BrandLogoSize;
  /** Kept for API compatibility. */
  variant?: 'onLight' | 'onDark';
  /**
   * Accessible name. Pass `''` for decorative use, i.e. when adjacent visible
   * text already conveys the brand.
   */
  label?: string;
  className?: string;
}

function useGradientId(suffix: string) {
  return `nexo-mark-${suffix}`;
}

/**
 * Nexo Comercial mark: geometric hexagon with an "N" node figure.
 * Original inline SVG, scalable, no external asset dependency.
 */
export function BrandLogo({
  size = 'md',
  variant = 'onLight',
  label = BRAND_NAME,
  className,
}: BrandLogoProps) {
  const decorative = label === '';
  const gid = useGradientId(variant);
  const figureFill = variant === 'onDark' ? '#080C0E' : '#0A1210';

  return (
    <svg
      viewBox="0 0 64 64"
      xmlns="http://www.w3.org/2000/svg"
      className={cn('shrink-0', SIZE_CLASS[size], className)}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      focusable="false"
    >
      <defs>
        <linearGradient id={gid} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={BRAND_COLOR_LIGHT} />
          <stop offset="100%" stopColor={BRAND_COLOR_DARK} />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${gid})`}
        d="M32 5L51.5 16.2Q54 17.7 54 20.8V43.2Q54 46.3 51.5 47.8L32 59L12.5 47.8Q10 46.3 10 43.2V20.8Q10 17.7 12.5 16.2Z"
      />
      <path
        fill={figureFill}
        fillOpacity="0.92"
        d="M19 23H25V41H19Z M25 23H27.8L45 36.2V41H42.2L25 27.8Z M39 23H45V41H39Z M18.5 20A3.5 3.5 0 1 0 25.5 20A3.5 3.5 0 1 0 18.5 20Z M18.5 44A3.5 3.5 0 1 0 25.5 44A3.5 3.5 0 1 0 18.5 44Z M38.5 20A3.5 3.5 0 1 0 45.5 20A3.5 3.5 0 1 0 38.5 20Z M38.5 44A3.5 3.5 0 1 0 45.5 44A3.5 3.5 0 1 0 38.5 44Z"
      />
    </svg>
  );
}

export interface BrandLockupProps extends Omit<BrandLogoProps, 'label'> {
  /** Render the platform tagline under the brand name. */
  showTagline?: boolean;
}

/**
 * Horizontal lockup: mark plus wordmark.
 */
export function BrandLockup({
  size = 'lg',
  variant = 'onLight',
  showTagline = true,
  className,
}: BrandLockupProps) {
  const inverted = variant === 'onDark';

  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <BrandLogo size={size} variant={variant} label="" />
      <span className="flex flex-col leading-none">
        <span
          className={cn('text-[18px] tracking-tight', inverted ? 'text-white' : 'text-foreground')}
        >
          <span className="font-black">Nexo</span>{' '}
          <span className={cn('font-medium', inverted ? 'text-white/72' : 'text-muted-foreground')}>
            Comercial
          </span>
        </span>
        {showTagline ? (
          <span
            className={cn(
              'mt-0.5 text-[9.5px] font-bold uppercase tracking-[0.18em]',
              inverted ? 'text-white/55' : 'text-muted-foreground/80',
            )}
          >
            {BRAND_TAGLINE}
          </span>
        ) : null}
      </span>
    </span>
  );
}
