'use client';

import { useState, type CSSProperties, type KeyboardEvent } from 'react';
import Link from 'next/link';
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Bot,
  Check,
  ChevronRight,
  CircleUserRound,
  ClipboardList,
  Headset,
  Layers3,
  LayoutDashboard,
  Megaphone,
  Menu,
  MessageCircle,
  PackageCheck,
  PanelTop,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Users,
  Workflow,
  X,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  BRAND_BUBBLE_PATH,
  BRAND_FIGURE_PATH,
  BRAND_VIEW_BOX,
} from '@/components/shared/brand/logo-paths.generated';

type FeaturePreviewKind = 'pipeline' | 'campaign' | 'inventory' | 'analytics';

type Feature = {
  title: string;
  description: string;
  Icon: LucideIcon;
  preview: FeaturePreviewKind;
};

function NexoMark({ size = 32 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={BRAND_VIEW_BOX}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
    >
      <path fill="var(--lc-emerald)" d={BRAND_BUBBLE_PATH} />
      <path fill="#080C0E" d={BRAND_FIGURE_PATH} />
    </svg>
  );
}

const productLinks = [
  { label: 'Producto', href: '#producto' },
  { label: 'Funcionalidades', href: '#funcionalidades' },
  { label: 'Multi-empresa', href: '#multiempresa' },
  { label: 'Casos de uso', href: '#casos-de-uso' },
  { label: 'FAQ', href: '#faq' },
];

const features: Feature[] = [
  {
    title: 'CRM y embudo de ventas',
    description: 'Organiza contactos, oportunidades y próximos pasos en un solo flujo.',
    Icon: Users,
    preview: 'pipeline',
  },
  {
    title: 'Marketing y campañas',
    description: 'Prepara comunicaciones segmentadas para acompañar cada etapa.',
    Icon: Megaphone,
    preview: 'campaign',
  },
  {
    title: 'Catálogo e inventario',
    description: 'Presenta tus productos y mantén el control de la operación comercial.',
    Icon: PackageCheck,
    preview: 'inventory',
  },
  {
    title: 'Analítica en tiempo real',
    description: 'Consulta actividad, seguimiento y resultados desde tu espacio.',
    Icon: BarChart3,
    preview: 'analytics',
  },
];

const tenants = [
  {
    id: 'taller',
    name: 'Taller Norte',
    initials: 'TN',
    domain: 'tallernorte.nexocomercial.com',
    color: '#10B981',
    tint: 'rgba(16, 185, 129, .14)',
    description: 'Servicio técnico · Equipo de 8 personas',
    metric: '38',
    metricLabel: 'conversaciones activas',
    chart: [35, 56, 43, 72, 61, 88, 68],
  },
  {
    id: 'prisma',
    name: 'Estudio Prisma',
    initials: 'EP',
    domain: 'estudioprisma.nexocomercial.com',
    color: '#528BFF',
    tint: 'rgba(82, 139, 255, .15)',
    description: 'Agencia creativa · Equipo de 12 personas',
    metric: '64',
    metricLabel: 'oportunidades en curso',
    chart: [48, 37, 68, 54, 83, 63, 94],
  },
  {
    id: 'alba',
    name: 'Grupo Alba',
    initials: 'GA',
    domain: 'grupoalba.nexocomercial.com',
    color: '#F4B544',
    tint: 'rgba(244, 181, 68, .15)',
    description: 'Comercio y distribución · Equipo de 24 personas',
    metric: '126',
    metricLabel: 'pedidos en seguimiento',
    chart: [53, 72, 61, 45, 78, 91, 70],
  },
] as const;

const useCases = [
  {
    id: 'pymes',
    label: 'Pymes',
    title: 'Más claridad para hacer crecer cada venta.',
    problem:
      'Las conversaciones, los datos de clientes y las tareas comerciales suelen quedar repartidos entre distintas herramientas.',
    benefits: [
      'Reúne conversaciones y contactos en un mismo espacio.',
      'Asigna responsables y da seguimiento a cada oportunidad.',
      'Consulta el avance del equipo sin consolidar reportes manuales.',
    ],
    impact: 'Una operación diaria más ordenada',
    metric: 'Un solo espacio',
    Icon: LayoutDashboard,
  },
  {
    id: 'retail',
    label: 'Comercios y retail',
    title: 'Conecta la consulta del producto con la venta.',
    problem:
      'Responder preguntas sobre disponibilidad y coordinar pedidos se vuelve difícil cuando la demanda crece.',
    benefits: [
      'Comparte un catálogo digital desde tus conversaciones.',
      'Mantén productos y existencias dentro de la operación.',
      'Da continuidad a consultas, cotizaciones y pedidos.',
    ],
    impact: 'Del catálogo al seguimiento comercial',
    metric: 'Ventas conectadas',
    Icon: PackageCheck,
  },
  {
    id: 'agencias',
    label: 'Agencias de marketing',
    title: 'Administra marcas y equipos con mayor control.',
    problem:
      'Coordinar campañas y conversaciones entre varias cuentas puede fragmentar la visibilidad del trabajo.',
    benefits: [
      'Separa los espacios de trabajo por empresa o marca.',
      'Coordina contactos, campañas y responsables desde un mismo lugar.',
      'Revisa actividad y seguimiento sin mezclar operaciones.',
    ],
    impact: 'Operaciones por marca, con contexto propio',
    metric: 'Cada marca, su espacio',
    Icon: Megaphone,
  },
  {
    id: 'ventas',
    label: 'Equipos comerciales',
    title: 'Un proceso visible desde el primer contacto.',
    problem:
      'Sin responsables ni próximos pasos claros, las oportunidades se enfrían y el seguimiento se hace irregular.',
    benefits: [
      'Distribuye conversaciones entre agentes.',
      'Visualiza etapas y próximos pasos del embudo.',
      'Automatiza recordatorios y tareas repetitivas.',
    ],
    impact: 'Seguimiento constante, sin perder contexto',
    metric: 'Más continuidad',
    Icon: TrendingUp,
  },
  {
    id: 'servicios',
    label: 'Empresas de servicios',
    title: 'Una atención consistente para cada cliente.',
    problem:
      'Las solicitudes entran por distintos canales y el equipo necesita responder sin perder el historial.',
    benefits: [
      'Centraliza el historial de atención y las conversaciones.',
      'Asigna solicitudes según equipo o responsabilidad.',
      'Da seguimiento hasta resolver cada requerimiento.',
    ],
    impact: 'Atención con contexto de principio a fin',
    metric: 'Historial compartido',
    Icon: Headset,
  },
] as const;

const faqs = [
  {
    question: '¿Cómo se mantienen separados los datos de cada empresa?',
    answer:
      'Cada empresa opera dentro de su propio espacio de trabajo. Los usuarios y permisos se gestionan desde ese entorno para que la información comercial no se mezcle entre organizaciones.',
  },
  {
    question: '¿Puedo conectar mi número actual de WhatsApp?',
    answer:
      'La conexión depende de la configuración y elegibilidad del número en WhatsApp Business Platform. El equipo puede revisar el escenario de tu empresa antes de iniciar la configuración.',
  },
  {
    question: '¿Puedo personalizar el espacio con mi marca?',
    answer:
      'El espacio puede mostrar la identidad visual de cada empresa. La disponibilidad de logotipo, colores y subdominio depende de la configuración del entorno contratado.',
  },
  {
    question: '¿La plataforma puede crecer con mi equipo?',
    answer:
      'La operación está pensada para equipos que necesitan coordinar más conversaciones, usuarios y procesos. Las funciones disponibles se definen según la configuración de cada organización.',
  },
];

function LandingNavigation() {
  const [menuOpen, setMenuOpen] = useState(false);

  function closeMenu() {
    setMenuOpen(false);
  }

  return (
    <header className="lc-nav-shell">
      <nav className="lc-nav lc-shell" aria-label="Navegación principal">
        <Link className="lc-brand" href="/" onClick={closeMenu} aria-label="Nexo Comercial, inicio">
          <NexoMark size={40} />
          <span className="lc-brand-name">Nexo Comercial</span>
        </Link>

        <div className="lc-nav-links" id="lc-navigation-links" data-open={menuOpen}>
          {productLinks.map((item) => (
            <a key={item.href} href={item.href} onClick={closeMenu}>
              {item.label}
            </a>
          ))}
          <div className="lc-mobile-actions">
            <Link className="lc-button lc-button--quiet" href="/login" onClick={closeMenu}>
              Iniciar sesión
            </Link>
            <Link className="lc-button lc-button--primary" href="/registro" onClick={closeMenu}>
              Crear mi espacio de trabajo
              <ArrowUpRight aria-hidden="true" />
            </Link>
          </div>
        </div>

        <div className="lc-desktop-actions">
          <Link className="lc-login-link" href="/login">
            Iniciar sesión
          </Link>
          <Link className="lc-button lc-button--primary lc-button--nav" href="/registro">
            Crear mi espacio de trabajo
            <ArrowUpRight aria-hidden="true" />
          </Link>
        </div>

        <button
          className="lc-menu-toggle"
          type="button"
          aria-label={menuOpen ? 'Cerrar menú' : 'Abrir menú'}
          aria-expanded={menuOpen}
          aria-controls="lc-navigation-links"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
        </button>
      </nav>
    </header>
  );
}

function NetworkDiagram() {
  const nodes = [
    { label: 'WhatsApp API', Icon: MessageCircle, position: 'lc-node--top-left' },
    { label: 'CRM y clientes', Icon: Users, position: 'lc-node--top-right' },
    { label: 'Automatización IA', Icon: Bot, position: 'lc-node--bottom-left' },
    { label: 'Catálogo y ventas', Icon: PanelTop, position: 'lc-node--bottom-right' },
  ];

  return (
    <div
      className="lc-network"
      role="img"
      aria-label="Nexo Comercial conecta WhatsApp, CRM, automatización con inteligencia artificial, catálogo y ventas."
    >
      <svg className="lc-network-lines" viewBox="0 0 480 360" aria-hidden="true">
        <path d="M240 180 105 85M240 180 375 85M240 180 105 275M240 180 375 275" />
        <circle cx="240" cy="180" r="112" />
      </svg>
      {nodes.map(({ label, Icon, position }) => (
        <div className={`lc-network-node ${position}`} key={label}>
          <span className="lc-network-icon">
            <Icon aria-hidden="true" />
          </span>
          <span>{label}</span>
        </div>
      ))}
      <div className="lc-network-core">
        <span className="lc-core-logo">
          <NexoMark size={48} />
        </span>
        <span className="lc-core-caption">NEXO</span>
      </div>
      <span className="lc-network-orbit lc-network-orbit--one" aria-hidden="true" />
      <span className="lc-network-orbit lc-network-orbit--two" aria-hidden="true" />
    </div>
  );
}

function HeroSection() {
  return (
    <section className="lc-hero lc-shell" aria-labelledby="lc-hero-title">
      <div className="lc-hero-copy">
        <span className="lc-eyebrow">
          <span className="lc-eyebrow-dot" aria-hidden="true" />
          Plataforma comercial multi-empresa
        </span>
        <h1 id="lc-hero-title">
          Todo tu negocio, <span>conectado en un solo lugar.</span>
        </h1>
        <p className="lc-hero-description">
          Centraliza WhatsApp, CRM, inventario y automatización con IA en un entorno aislado, seguro
          y personalizado con la identidad de tu empresa.
        </p>
        <div className="lc-hero-actions">
          <Link className="lc-button lc-button--primary lc-button--large" href="/registro">
            Crear mi espacio de trabajo
            <ArrowRight aria-hidden="true" />
          </Link>
          <a className="lc-button lc-button--outline lc-button--large" href="#funcionalidades">
            Explorar funcionalidades
            <ArrowDown aria-hidden="true" />
          </a>
        </div>
        <ul className="lc-proof-list" aria-label="Ventajas de Nexo Comercial">
          <li>
            <Check aria-hidden="true" /> Configuración en 3 minutos
          </li>
          <li>
            <Check aria-hidden="true" /> Datos 100% aislados por empresa
          </li>
          <li>
            <Check aria-hidden="true" /> Sin tarjeta de crédito
          </li>
        </ul>
      </div>
      <div className="lc-hero-visual">
        <NetworkDiagram />
        <p className="lc-hero-visual-caption">
          Una operación conectada. Cada empresa, en su espacio.
        </p>
      </div>
    </section>
  );
}

function MetricCard({
  label,
  value,
  delta,
  Icon,
}: {
  label: string;
  value: string;
  delta: string;
  Icon: LucideIcon;
}) {
  return (
    <article className="lc-metric-card">
      <div className="lc-metric-topline">
        <span>{label}</span>
        <Icon aria-hidden="true" />
      </div>
      <strong>{value}</strong>
      <span className="lc-metric-delta">
        <TrendingUp aria-hidden="true" /> {delta}
      </span>
    </article>
  );
}

function ProductDashboard() {
  const bars = [40, 56, 44, 72, 58, 82, 66, 95, 69, 76, 58, 88, 63, 100, 72, 84];
  const conversations = [
    {
      initials: 'MC',
      name: 'María Cárdenas',
      message: '¿Tienen disponibilidad para esta semana?',
      status: 'Nuevo lead',
      tone: 'green',
      time: '10:42',
    },
    {
      initials: 'JR',
      name: 'Julián Ríos',
      message: 'Te comparto la cotización actualizada.',
      status: 'Cotización enviada',
      tone: 'blue',
      time: '10:18',
    },
    {
      initials: 'LV',
      name: 'Lucía Vega',
      message: 'Perfecto, confirmamos el pedido.',
      status: 'Cerrado',
      tone: 'amber',
      time: '09:56',
    },
  ];

  return (
    <div
      className="lc-dashboard-window"
      aria-label="Vista demostrativa del panel comercial de Nexo Comercial"
    >
      <div className="lc-window-chrome">
        <div className="lc-window-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <span>app.nexocomercial.com / resumen</span>
        <span className="lc-demo-pill">
          <span aria-hidden="true" /> Vista de demostración
        </span>
      </div>
      <div className="lc-dashboard">
        <aside className="lc-dashboard-sidebar" aria-label="Menú de ejemplo del producto">
          <div className="lc-dashboard-brand">
            <NexoMark size={32} />
            <span>Nexo</span>
          </div>
          <span className="lc-sidebar-label">ESPACIO DE TRABAJO</span>
          <a className="lc-sidebar-item is-active" href="#producto" aria-current="page">
            <LayoutDashboard aria-hidden="true" /> Resumen
          </a>
          <a className="lc-sidebar-item" href="#funcionalidades">
            <MessageCircle aria-hidden="true" /> Conversaciones
          </a>
          <a className="lc-sidebar-item" href="#funcionalidades">
            <Users aria-hidden="true" /> Clientes
          </a>
          <a className="lc-sidebar-item" href="#funcionalidades">
            <Workflow aria-hidden="true" /> Automatizaciones
          </a>
          <a className="lc-sidebar-item" href="#funcionalidades">
            <BarChart3 aria-hidden="true" /> Analítica
          </a>
          <div className="lc-sidebar-profile">
            <span className="lc-avatar lc-avatar--profile">LC</span>
            <span>
              <strong>Laura C.</strong>
              <small>Administradora</small>
            </span>
            <ChevronRight aria-hidden="true" />
          </div>
        </aside>
        <div className="lc-dashboard-main">
          <div className="lc-dashboard-toolbar">
            <span>
              Operación comercial <ChevronRight aria-hidden="true" /> Resumen
            </span>
            <span className="lc-toolbar-date">
              <span aria-hidden="true" /> Actividad de hoy
            </span>
          </div>
          <div className="lc-dashboard-heading">
            <div>
              <span>VISTA GENERAL</span>
              <h3>Resumen de hoy</h3>
              <p>Revisa la actividad de tu equipo y las oportunidades abiertas.</p>
            </div>
            <button
              className="lc-period-select"
              type="button"
              aria-label="Periodo seleccionado: últimos 7 días"
            >
              Últimos 7 días <ChevronRight aria-hidden="true" />
            </button>
          </div>
          <div className="lc-metric-grid">
            <MetricCard
              label="Conversaciones activas"
              value="248"
              delta="12% esta semana"
              Icon={MessageCircle}
            />
            <MetricCard
              label="Leads calificados"
              value="1.284"
              delta="18% esta semana"
              Icon={Users}
            />
            <MetricCard label="Tasa de cierre" value="+34%" delta="6% este mes" Icon={TrendingUp} />
          </div>
          <div className="lc-dashboard-panels">
            <section className="lc-chart-card" aria-labelledby="lc-chart-title">
              <div className="lc-panel-heading">
                <div>
                  <h4 id="lc-chart-title">Actividad comercial</h4>
                  <p>Conversaciones y oportunidades</p>
                </div>
                <span className="lc-chart-period">
                  Últimos 7 días <ChevronRight aria-hidden="true" />
                </span>
              </div>
              <div className="lc-chart-legend">
                <span>
                  <i className="lc-legend-dot" /> Conversaciones
                </span>
                <span>
                  <i className="lc-legend-dot lc-legend-dot--muted" /> Oportunidades
                </span>
              </div>
              <div
                className="lc-chart-area"
                role="img"
                aria-label="Gráfico de actividad comercial con tendencia al alza en los últimos siete días"
              >
                <div className="lc-chart-y-axis">
                  <span>120</span>
                  <span>80</span>
                  <span>40</span>
                  <span>0</span>
                </div>
                <div className="lc-chart-bars">
                  {bars.map((height, index) => (
                    <span key={index} style={{ height: `${height}%` }} />
                  ))}
                </div>
              </div>
              <div className="lc-chart-x-axis">
                <span>Lun</span>
                <span>Mar</span>
                <span>Mié</span>
                <span>Jue</span>
                <span>Vie</span>
                <span>Sáb</span>
                <span>Dom</span>
              </div>
            </section>
            <section className="lc-conversation-card" aria-labelledby="lc-conversation-title">
              <div className="lc-panel-heading">
                <div>
                  <h4 id="lc-conversation-title">Conversaciones recientes</h4>
                  <p>Actividad de WhatsApp</p>
                </div>
                <a href="#funcionalidades" aria-label="Ver funcionalidades de conversaciones">
                  <ArrowUpRight aria-hidden="true" />
                </a>
              </div>
              <div className="lc-conversation-list">
                {conversations.map((conversation) => (
                  <article className="lc-conversation-row" key={conversation.initials}>
                    <span className={`lc-avatar lc-avatar--${conversation.tone}`}>
                      {conversation.initials}
                    </span>
                    <div className="lc-conversation-copy">
                      <div className="lc-conversation-name">
                        <strong>{conversation.name}</strong>
                        <time>{conversation.time}</time>
                      </div>
                      <p>{conversation.message}</p>
                      <span className={`lc-status lc-status--${conversation.tone}`}>
                        <i aria-hidden="true" />
                        {conversation.status}
                      </span>
                    </div>
                  </article>
                ))}
              </div>
              <a className="lc-all-conversations" href="#funcionalidades">
                Ver actividad del equipo <ArrowRight aria-hidden="true" />
              </a>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

function ProductSection() {
  return (
    <section
      className="lc-product-section lc-shell"
      id="producto"
      aria-labelledby="lc-product-title"
    >
      <div className="lc-product-intro">
        <span className="lc-eyebrow lc-eyebrow--center">
          <span className="lc-eyebrow-dot" aria-hidden="true" /> Control comercial, de un vistazo
        </span>
        <h2 id="lc-product-title">
          La operación completa. <span>Una vista clara.</span>
        </h2>
        <p>
          Conversaciones, oportunidades y actividad del equipo en un espacio diseñado para trabajar
          mejor.
        </p>
      </div>
      <ProductDashboard />
    </section>
  );
}

function TrustBar() {
  const trustItems = [
    {
      label: 'Arquitectura multi-tenant aislada',
      detail: 'Espacios independientes',
      Icon: Layers3,
    },
    {
      label: 'Integración oficial WhatsApp Cloud API',
      detail: 'Conexión empresarial',
      Icon: MessageCircle,
    },
    { label: 'Roles y permisos granulares', detail: 'Accesos por equipo', Icon: ShieldCheck },
    { label: 'Cifrado y respaldo continuo', detail: 'Protección de datos', Icon: ClipboardList },
  ];

  return (
    <section className="lc-trust-section" aria-label="Arquitectura y confianza">
      <div className="lc-trust-bar lc-shell">
        {trustItems.map(({ label, detail, Icon }) => (
          <div className="lc-trust-item" key={label}>
            <Icon aria-hidden="true" />
            <span>
              <strong>{label}</strong>
              <small>{detail}</small>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

function FeatureCardPreview({ kind }: { kind: FeaturePreviewKind }) {
  if (kind === 'pipeline') {
    return (
      <div className="lc-feature-mini lc-mini-pipeline" aria-hidden="true">
        <span>
          <strong>Nuevo</strong>
          <small>12</small>
        </span>
        <span>
          <strong>En curso</strong>
          <small>08</small>
        </span>
        <span>
          <strong>Ganado</strong>
          <small>04</small>
        </span>
      </div>
    );
  }

  if (kind === 'campaign') {
    return (
      <div className="lc-feature-mini lc-mini-campaign" aria-hidden="true">
        <span>
          <strong>Campaña de temporada</strong>
          <b>68%</b>
        </span>
        <span className="lc-mini-progress">
          <i />
        </span>
        <small>Audiencia segmentada · En curso</small>
      </div>
    );
  }

  if (kind === 'inventory') {
    return (
      <div className="lc-feature-mini lc-mini-inventory" aria-hidden="true">
        <span className="lc-mini-product-mark">NC</span>
        <span>
          <strong>Kit corporativo</strong>
          <small>12 disponibles</small>
        </span>
        <b>En stock</b>
      </div>
    );
  }

  return (
    <div className="lc-feature-mini lc-mini-analytics" aria-hidden="true">
      <span>
        <small>Oportunidades</small>
        <strong>+18%</strong>
      </span>
      <div>
        {[44, 62, 50, 78, 64, 92, 74].map((height, index) => (
          <i key={index} style={{ height: `${height}%` }} />
        ))}
      </div>
    </div>
  );
}

function FeatureCard({ feature, wide = false }: { feature: Feature; wide?: boolean }) {
  const { Icon } = feature;
  return (
    <article className={`lc-feature-card${wide ? ' lc-feature-card--wide' : ''}`}>
      <span className="lc-feature-icon">
        <Icon aria-hidden="true" />
      </span>
      <h3>{feature.title}</h3>
      <p>{feature.description}</p>
      <FeatureCardPreview kind={feature.preview} />
    </article>
  );
}

function WhatsAppFeatureVisual() {
  return (
    <div className="lc-chat-demo" aria-label="Ejemplo visual de conversación asignada a una agente">
      <div className="lc-chat-demo-header">
        <span className="lc-avatar lc-avatar--green">MC</span>
        <span>
          <strong>María Cárdenas</strong>
          <small>En línea · WhatsApp</small>
        </span>
        <span className="lc-chat-menu" aria-hidden="true">
          •••
        </span>
      </div>
      <div className="lc-chat-message lc-chat-message--incoming">
        Hola, quisiera conocer las opciones disponibles.<time>10:32</time>
      </div>
      <div className="lc-chat-message lc-chat-message--outgoing">
        ¡Hola, María! Claro, te comparto el catálogo para que puedas revisarlo.<time>10:33</time>
      </div>
      <div className="lc-chat-demo-footer">
        <span>
          <CircleUserRound aria-hidden="true" /> Asignada a <strong>Valentina R.</strong>
        </span>
        <span className="lc-status lc-status--green">
          <i aria-hidden="true" /> Nuevo lead
        </span>
      </div>
    </div>
  );
}

function AutomationFeatureVisual() {
  return (
    <div
      className="lc-flow-demo"
      aria-label="Ejemplo de flujo de automatización para calificar prospectos"
    >
      <div className="lc-flow-step">
        <span className="lc-flow-icon">
          <MessageCircle aria-hidden="true" />
        </span>
        <span>
          <strong>Nuevo mensaje</strong>
          <small>Canal · WhatsApp</small>
        </span>
        <span className="lc-flow-status">Recibido</span>
      </div>
      <span className="lc-flow-connector" aria-hidden="true" />
      <div className="lc-flow-step">
        <span className="lc-flow-icon lc-flow-icon--spark">
          <Sparkles aria-hidden="true" />
        </span>
        <span>
          <strong>Asistente IA</strong>
          <small>Responde y califica el lead</small>
        </span>
        <span className="lc-flow-status lc-flow-status--active">Activo</span>
      </div>
      <span className="lc-flow-connector" aria-hidden="true" />
      <div className="lc-flow-step">
        <span className="lc-flow-icon lc-flow-icon--task">
          <ClipboardList aria-hidden="true" />
        </span>
        <span>
          <strong>Seguimiento asignado</strong>
          <small>Agente comercial · Próximo paso</small>
        </span>
        <span className="lc-flow-status">Listo</span>
      </div>
    </div>
  );
}

function FeaturesSection() {
  return (
    <section
      className="lc-section lc-shell"
      id="funcionalidades"
      aria-labelledby="lc-features-title"
    >
      <div className="lc-section-heading">
        <span className="lc-eyebrow">
          <span className="lc-eyebrow-dot" aria-hidden="true" /> Funcionalidades conectadas
        </span>
        <h2 id="lc-features-title">
          Todo trabaja mejor <span>cuando trabaja unido.</span>
        </h2>
        <p>
          Herramientas para coordinar conversaciones, equipos y ventas en un solo flujo comercial.
        </p>
      </div>
      <div className="lc-feature-grid">
        <article className="lc-feature-card lc-feature-card--wide lc-feature-card--showcase">
          <span className="lc-feature-icon">
            <MessageCircle aria-hidden="true" />
          </span>
          <span className="lc-feature-overline">ATENCIÓN EN EQUIPO</span>
          <h3>WhatsApp Business multiagente</h3>
          <p>
            Centraliza conversaciones, asigna responsables y mantén el contexto de cada cliente.
          </p>
          <WhatsAppFeatureVisual />
        </article>
        <article className="lc-feature-card lc-feature-card--wide lc-feature-card--showcase">
          <span className="lc-feature-icon">
            <Bot aria-hidden="true" />
          </span>
          <span className="lc-feature-overline">AUTOMATIZACIÓN INTELIGENTE</span>
          <h3>IA para dar seguimiento comercial</h3>
          <p>
            Automatiza respuestas y calificación inicial para que el equipo se enfoque en avanzar
            oportunidades.
          </p>
          <AutomationFeatureVisual />
        </article>
        {features.map((feature) => (
          <FeatureCard feature={feature} key={feature.title} />
        ))}
      </div>
    </section>
  );
}

function TenantWorkspacePreview({ tenantIndex }: { tenantIndex: number }) {
  const tenant = tenants[tenantIndex];
  const style = {
    '--tenant-accent': tenant.color,
    '--tenant-tint': tenant.tint,
  } as CSSProperties;

  return (
    <div
      className="lc-tenant-preview"
      id="tenant-demo-panel"
      role="tabpanel"
      aria-labelledby={`tenant-tab-${tenant.id}`}
      style={style}
    >
      <div className="lc-tenant-window-top">
        <span className="lc-tenant-domain">
          <span aria-hidden="true" />
          {tenant.domain}
        </span>
        <span className="lc-tenant-demo-label">Vista de ejemplo</span>
      </div>
      <div className="lc-tenant-app">
        <aside className="lc-tenant-sidebar" aria-label={`Menú de ejemplo de ${tenant.name}`}>
          <div className="lc-tenant-brand">
            <span className="lc-tenant-monogram">{tenant.initials}</span>
            <strong>{tenant.name}</strong>
          </div>
          <span className="lc-tenant-nav-active">
            <LayoutDashboard aria-hidden="true" /> Resumen
          </span>
          <span className="lc-tenant-nav-item">
            <MessageCircle aria-hidden="true" /> Conversaciones
          </span>
          <span className="lc-tenant-nav-item">
            <Users aria-hidden="true" /> Clientes
          </span>
          <span className="lc-tenant-nav-item">
            <BarChart3 aria-hidden="true" /> Reportes
          </span>
          <div className="lc-tenant-sidebar-foot">
            <span className="lc-tenant-avatar">{tenant.initials}</span>
            <span>
              <strong>Equipo {tenant.name.split(' ')[0]}</strong>
              <small>Espacio de trabajo</small>
            </span>
          </div>
        </aside>
        <div className="lc-tenant-main">
          <div className="lc-tenant-heading">
            <div>
              <span>{tenant.description}</span>
              <h3>Hola, equipo</h3>
              <p>Este es el resumen de tu operación.</p>
            </div>
            <button type="button" aria-label="Crear una nueva oportunidad">
              + Nueva oportunidad
            </button>
          </div>
          <div className="lc-tenant-metric">
            <span>
              <small>{tenant.metricLabel}</small>
              <strong>{tenant.metric}</strong>
              <em>
                <TrendingUp aria-hidden="true" /> Actividad de esta semana
              </em>
            </span>
            <div
              className="lc-tenant-chart"
              role="img"
              aria-label={`Actividad de ejemplo para ${tenant.name}`}
            >
              {tenant.chart.map((height, index) => (
                <i key={index} style={{ height: `${height}%` }} />
              ))}
            </div>
          </div>
          <div className="lc-tenant-lower">
            <span>
              <i aria-hidden="true" /> Tu equipo tiene actividad pendiente
            </span>
            <span>Marca y espacio independientes</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function TenantDemo() {
  const [activeTenant, setActiveTenant] = useState(0);

  function handleTenantKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const nextIndex = (activeTenant + direction + tenants.length) % tenants.length;
    setActiveTenant(nextIndex);
    document.getElementById(`tenant-tab-${tenants[nextIndex].id}`)?.focus();
  }

  return (
    <section className="lc-tenant-section" id="multiempresa" aria-labelledby="lc-tenant-title">
      <div className="lc-shell">
        <div className="lc-section-heading lc-section-heading--center">
          <span className="lc-eyebrow lc-eyebrow--center">
            <span className="lc-eyebrow-dot" aria-hidden="true" /> Arquitectura multi-tenant
          </span>
          <h2 id="lc-tenant-title">
            Tu empresa. Tu identidad. <span>Tu plataforma.</span>
          </h2>
          <p>
            Cada organización cuenta con un espacio propio, una identidad visual y un contexto de
            trabajo independiente.
          </p>
        </div>
        <div className="lc-tenant-demo">
          <div
            className="lc-tenant-selector"
            role="tablist"
            aria-label="Selecciona una empresa de ejemplo"
          >
            {tenants.map((tenant, index) => (
              <button
                aria-controls="tenant-demo-panel"
                aria-selected={activeTenant === index}
                className="lc-tenant-tab"
                id={`tenant-tab-${tenant.id}`}
                key={tenant.id}
                onClick={() => setActiveTenant(index)}
                onKeyDown={handleTenantKeyDown}
                role="tab"
                tabIndex={activeTenant === index ? 0 : -1}
                type="button"
                style={
                  { '--tenant-accent': tenant.color, '--tenant-tint': tenant.tint } as CSSProperties
                }
              >
                <span className="lc-tenant-tab-mark">{tenant.initials}</span>
                <span>
                  <strong>{tenant.name}</strong>
                  <small>{tenant.description.split(' · ')[0]}</small>
                </span>
                <span className="lc-tab-indicator" aria-hidden="true" />
              </button>
            ))}
          </div>
          <TenantWorkspacePreview tenantIndex={activeTenant} />
          <p className="lc-example-note">
            <ShieldCheck aria-hidden="true" /> Vista ilustrativa. Los nombres, dominios y datos
            mostrados son ejemplos.
          </p>
        </div>
      </div>
    </section>
  );
}

function HowItWorks() {
  const steps = [
    {
      number: '01',
      title: 'Registra tu empresa',
      text: 'Crea la solicitud de espacio y define la estructura base de tu operación.',
    },
    {
      number: '02',
      title: 'Personaliza tu espacio',
      text: 'Configura la identidad de marca, el equipo, los permisos y los canales.',
    },
    {
      number: '03',
      title: 'Comienza a operar',
      text: 'Centraliza conversaciones, organiza seguimientos y consulta resultados.',
    },
  ];

  return (
    <section className="lc-section lc-shell" aria-labelledby="lc-steps-title">
      <div className="lc-section-heading">
        <span className="lc-eyebrow">
          <span className="lc-eyebrow-dot" aria-hidden="true" /> Un camino claro para tu equipo
        </span>
        <h2 id="lc-steps-title">
          De la configuración <span>a la operación.</span>
        </h2>
        <p>Un proceso guiado para que cada empresa prepare su entorno y su equipo.</p>
      </div>
      <ol className="lc-steps">
        {steps.map((step) => (
          <li className="lc-step" key={step.number}>
            <span className="lc-step-number">{step.number}</span>
            <h3>{step.title}</h3>
            <p>{step.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function UseCases() {
  const [activeCase, setActiveCase] = useState(0);
  const selectedCase = useCases[activeCase];
  const CaseIcon = selectedCase.Icon;

  function handleCaseKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const nextIndex = (activeCase + direction + useCases.length) % useCases.length;
    setActiveCase(nextIndex);
    document.getElementById(`use-case-tab-${useCases[nextIndex].id}`)?.focus();
  }

  return (
    <section className="lc-usecase-section" id="casos-de-uso" aria-labelledby="lc-usecase-title">
      <div className="lc-shell">
        <div className="lc-section-heading">
          <span className="lc-eyebrow">
            <span className="lc-eyebrow-dot" aria-hidden="true" /> Una plataforma, distintos equipos
          </span>
          <h2 id="lc-usecase-title">
            Hecha para la forma <span>en que vendes.</span>
          </h2>
          <p>
            Selecciona tu tipo de operación para explorar cómo Nexo puede acompañar a tu equipo.
          </p>
        </div>
        <div
          className="lc-usecase-tabs"
          role="tablist"
          aria-label="Casos de uso por tipo de equipo"
        >
          {useCases.map((useCase, index) => {
            const Icon = useCase.Icon;
            return (
              <button
                aria-controls="lc-usecase-panel"
                aria-selected={activeCase === index}
                className="lc-usecase-tab"
                id={`use-case-tab-${useCase.id}`}
                key={useCase.id}
                onClick={() => setActiveCase(index)}
                onKeyDown={handleCaseKeyDown}
                role="tab"
                tabIndex={activeCase === index ? 0 : -1}
                type="button"
              >
                <Icon aria-hidden="true" /> {useCase.label}
              </button>
            );
          })}
        </div>
        <div
          className="lc-usecase-panel"
          id="lc-usecase-panel"
          role="tabpanel"
          aria-labelledby={`use-case-tab-${selectedCase.id}`}
        >
          <div className="lc-usecase-copy">
            <span className="lc-usecase-panel-label">{selectedCase.label}</span>
            <h3>{selectedCase.title}</h3>
            <p className="lc-usecase-problem">{selectedCase.problem}</p>
            <ul>
              {selectedCase.benefits.map((benefit) => (
                <li key={benefit}>
                  <Check aria-hidden="true" />
                  {benefit}
                </li>
              ))}
            </ul>
          </div>
          <aside className="lc-impact-card" aria-label={`Impacto para ${selectedCase.label}`}>
            <span className="lc-impact-icon">
              <CaseIcon aria-hidden="true" />
            </span>
            <span className="lc-impact-label">FOCO OPERATIVO</span>
            <strong>{selectedCase.metric}</strong>
            <p>{selectedCase.impact}</p>
            <span className="lc-impact-note">
              <Sparkles aria-hidden="true" /> Diseñado para dar claridad al equipo
            </span>
          </aside>
        </div>
      </div>
    </section>
  );
}

function FAQSection() {
  return (
    <section className="lc-faq-section lc-shell" id="faq" aria-labelledby="lc-faq-title">
      <div className="lc-faq-intro">
        <span className="lc-eyebrow">
          <span className="lc-eyebrow-dot" aria-hidden="true" /> Resolvemos tus dudas
        </span>
        <h2 id="lc-faq-title">
          Preguntas <span>frecuentes.</span>
        </h2>
        <p>Lo esencial para entender cómo funciona Nexo Comercial y qué necesita tu equipo.</p>
        <Link className="lc-text-link" href="/registro">
          Explorar el registro <ArrowRight aria-hidden="true" />
        </Link>
      </div>
      <div className="lc-faq-list">
        {faqs.map((faq, index) => (
          <details className="lc-faq-item" key={faq.question} open={index === 0}>
            <summary>
              <span>{faq.question}</span>
              <span className="lc-faq-plus" aria-hidden="true" />
            </summary>
            <p>{faq.answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function FinalCTA() {
  return (
    <section className="lc-final-section lc-shell" aria-labelledby="lc-final-title">
      <div className="lc-final-banner">
        <span className="lc-final-orb" aria-hidden="true">
          <Zap />
        </span>
        <span className="lc-eyebrow lc-eyebrow--final">
          <span className="lc-eyebrow-dot" aria-hidden="true" /> El siguiente paso empieza aquí
        </span>
        <h2 id="lc-final-title">
          Conecta tu operación comercial <span>y escala tus ventas.</span>
        </h2>
        <p>Conoce el flujo de registro y prepara el espacio de trabajo de tu empresa.</p>
        <Link
          className="lc-button lc-button--primary lc-button--large lc-button--final"
          href="/registro"
        >
          Crear mi espacio de trabajo <ArrowRight aria-hidden="true" />
        </Link>
        <span className="lc-final-note">
          ¿Ya tienes una cuenta?{' '}
          <Link href="/login">
            Inicia sesión <ArrowUpRight aria-hidden="true" />
          </Link>
        </span>
      </div>
    </section>
  );
}

function LandingFooter() {
  return (
    <footer className="lc-footer">
      <div className="lc-footer-inner lc-shell">
        <Link className="lc-brand" href="/" aria-label="Nexo Comercial, inicio">
          <NexoMark size={32} />
          <span className="lc-brand-name">Nexo Comercial</span>
        </Link>
        <p>Conversaciones, clientes y operación comercial en un solo espacio.</p>
        <div className="lc-footer-links">
          <a href="#funcionalidades">Producto</a>
          <a href="#faq">Preguntas frecuentes</a>
          <Link href="/login">Iniciar sesión</Link>
        </div>
        <span className="lc-copyright">© {new Date().getFullYear()} Nexo Comercial</span>
      </div>
    </footer>
  );
}

export function LandingPage() {
  return (
    <div className="nexo-landing">
      <LandingNavigation />
      <main>
        <HeroSection />
        <ProductSection />
        <TrustBar />
        <FeaturesSection />
        <TenantDemo />
        <HowItWorks />
        <UseCases />
        <FAQSection />
        <FinalCTA />
      </main>
      <LandingFooter />
    </div>
  );
}
