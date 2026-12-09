import {
  ArrowDown,
  MessageCircle,
  UsersRound,
  Megaphone,
  Workflow,
  ChartNoAxesColumnIncreasing,
  Headset,
  Network,
} from 'lucide-react';
import { Mark, RegisterLink } from './navigation';
const nodes = [
  [MessageCircle, 'WhatsApp', 'canal'],
  [UsersRound, 'Contactos', 'crm'],
  [Megaphone, 'Campañas', 'marketing'],
  [Workflow, 'Automatización', 'flujos'],
  [ChartNoAxesColumnIncreasing, 'Analítica', 'datos'],
  [Headset, 'Soporte', 'tickets'],
] as const;
export function Ecosystem() {
  return (
    <figure
      className="nx-figure"
      aria-label="Nexo conecta WhatsApp, contactos, campañas, automatización, analítica y soporte"
    >
      <div className="nx-schema">
        <svg className="nx-traces" viewBox="0 0 540 300" preserveAspectRatio="none" aria-hidden>
          <g fill="none" stroke="currentColor" strokeWidth="1.3">
            <path d="M130 54 H166 Q177 54 177 65 V103 Q177 114 188 114 H224 M100 150 H224 M136 246 H165 Q177 246 177 234 V199 Q177 187 189 187 H224 M316 114 H350 Q362 114 362 102 V66 Q362 54 374 54 H408 M316 150 H420 M316 187 H350 Q362 187 362 199 V234 Q362 246 374 246 H411" />
          </g>
          {[
            [177, 84],
            [187, 150],
            [177, 218],
            [362, 80],
            [389, 150],
            [362, 216],
          ].map(([x, y]) => (
            <circle key={`${x}${y}`} cx={x} cy={y} r="3" fill="var(--mint)" />
          ))}
        </svg>
        <div className="nx-core">
          <Mark size={58} />
        </div>
        {nodes.map(([Icon, label, tag], i) => (
          <div key={label} className={'nx-node pos' + i}>
            <span className="nx-node-icon">
              <Icon size={19} />
            </span>
            <span>
              <small>{tag}</small>
              <strong>{label}</strong>
            </span>
          </div>
        ))}
      </div>
      <figcaption>
        <span /> FIG. 01 &nbsp; / &nbsp; ECOSISTEMA CONECTADO
      </figcaption>
    </figure>
  );
}
export function HeroSection() {
  return (
    <section className="nx-hero nx-wrap">
      <div>
        <div className="nx-eyebrow">
          <Network size={14} /> PLATAFORMA COMERCIAL MODULAR
        </div>
        <h1>
          Todo tu negocio, <br />
          <em>conectado</em> en un <br />
          solo lugar.
        </h1>
        <p>
          Centraliza tus conversaciones, gestiona tus clientes, automatiza tus campañas y conecta la
          operación de tu empresa desde una sola plataforma.
        </p>
        <div className="nx-hero-actions">
          <RegisterLink />
          <a className="nx-secondary" href="#funcionalidades">
            Explorar funcionalidades <ArrowDown size={16} />
          </a>
        </div>
      </div>
      <Ecosystem />
    </section>
  );
}
