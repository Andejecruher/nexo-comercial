'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export function requestBoardNavigation(href: string, continueNavigation: () => void) {
  const request = new CustomEvent('boards:navigation', {
    cancelable: true,
    detail: { href, continueNavigation },
  });
  if (window.dispatchEvent(request)) continueNavigation();
}

/** Permite que el tablero confirme los cambios pendientes antes de seguir un enlace. */
export function BoardNavigationGuard() {
  const router = useRouter();
  useEffect(() => {
    let followingConfirmedLink = false;
    const handleClick = (event: MouseEvent) => {
      if (
        followingConfirmedLink ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const link = target.closest('a[href]');
      if (!(link instanceof HTMLAnchorElement) || link.target || link.hasAttribute('download'))
        return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || url.href === window.location.href) return;
      const href = `${url.pathname}${url.search}${url.hash}`;
      const request = new CustomEvent('boards:navigation', {
        cancelable: true,
        detail: {
          href,
          continueNavigation: () => {
            if (!link.isConnected || link.href !== url.href) {
              router.push(href);
              return;
            }
            // Ejecuta los handlers del enlace original, incluido el cierre del menú móvil.
            followingConfirmedLink = true;
            try {
              link.click();
            } finally {
              followingConfirmedLink = false;
            }
          },
        },
      });
      if (!window.dispatchEvent(request)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener('click', handleClick, true);
    return () => document.removeEventListener('click', handleClick, true);
  }, [router]);
  return null;
}
