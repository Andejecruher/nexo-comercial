'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ArrowUpRight, Menu, X, Layers2 } from 'lucide-react';
export function Mark({ size = 32 }: { size?: number }) {
  return <Layers2 aria-hidden size={size} strokeWidth={2.8} />;
}
export function Brand() {
  return (
    <Link className="nx-brand" href="/" aria-label="Nexo Comercial, inicio">
      <span>
        <Mark />
      </span>
      Nexo <b>Comercial</b>
    </Link>
  );
}
const links = [
  ['Producto', 'producto'],
  ['Funcionalidades', 'funcionalidades'],
  ['Soluciones', 'soluciones'],
  ['Cómo funciona', 'como-funciona'],
];
export function LandingHeader() {
  const [open, setOpen] = useState(false);
  return (
    <header className="nx-header">
      <div className="nx-wrap nx-nav">
        <Brand />
        <nav aria-label="Principal" className={open ? 'nx-links open' : 'nx-links'}>
          {links.map(([name, id]) => (
            <a key={id} href={'/#' + id} onClick={() => setOpen(false)}>
              {name}
            </a>
          ))}
          <Link className="mobile-login" href="/login">
            Iniciar sesión
          </Link>
        </nav>
        <div className="nx-actions">
          <Link className="nx-login" href="/login">
            Iniciar sesión
          </Link>
          <Link className="nx-btn small" href="/registro">
            Crear espacio de trabajo <ArrowUpRight size={16} />
          </Link>
          <button
            className="nx-menu"
            aria-label={open ? 'Cerrar menú' : 'Abrir menú'}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? <X /> : <Menu />}
          </button>
        </div>
      </div>
    </header>
  );
}
export function RegisterLink() {
  return (
    <Link className="nx-btn" href="/registro">
      Crear mi espacio de trabajo <ArrowUpRight size={18} />
    </Link>
  );
}
export function LandingFooter() {
  return (
    <footer className="nx-wrap nx-footer">
      <Brand />
      <div>
        <a href="#producto">Producto</a>
        <a href="#como-funciona">Empresa</a>
        <Link href="/registro">Registro y contacto</Link>
        <Link href="/politica-y-privacidad">Privacidad</Link>
        <Link href="/terminos-y-condiciones">Términos</Link>
      </div>
    </footer>
  );
}
