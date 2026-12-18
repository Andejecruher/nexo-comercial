'use client';

import { useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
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
  X,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { BrandLogo } from '@/components/shared/brand/brand-logo';

type FeaturePreviewKind = 'pipeline' | 'campaign' | 'inventory' | 'analytics';

type Feature = {
  title: string;
  description: string;
  Icon: LucideIcon;
  preview: FeaturePreviewKind;
};

const productLinks = [
  { label: 'Producto', href: '#producto' },
  { label: 'Funcionalidades', href: '#funcionalidades' },
  { label: 'Multi-empresa', href: '#multiempresa' },
  { label: 'Casos de uso', href: '#casos-de-uso' },
  { label: 'Precios', href: '#precios' },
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
    impact: '12 de 20 ventas cerradas · demo en vivo',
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
    impact: '8 unidades en stock · ajustables en vivo',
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
    impact: '3 marcas · espacios de trabajo separados',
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
    impact: 'Meta de 20 ventas · progreso interactivo',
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
    impact: '3 solicitudes · estados actualizables',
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
          <BrandLogo size="lg" label="" />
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
            <Link className="lc-button lc-button--primary" href="/register" onClick={closeMenu}>
              Crear mi espacio de trabajo
              <ArrowUpRight aria-hidden="true" />
            </Link>
          </div>
        </div>

        <div className="lc-desktop-actions">
          <Link className="lc-login-link" href="/login">
            Iniciar sesión
          </Link>
          <Link className="lc-button lc-button--primary lc-button--nav" href="/register">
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
          <BrandLogo size="xl" label="" className="size-12" />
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
          <Link className="lc-button lc-button--primary lc-button--large" href="/register">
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

function DemoBadge({ className = '' }: { className?: string }) {
  return (
    <span className={`lc-demo-pill lc-demo-pill--interactive ${className}`.trim()}>
      <span aria-hidden="true" /> Demo interactiva — Haz clic para probar
    </span>
  );
}

function ProductDashboard() {
  const [view, setView] = useState<'resumen' | 'conversaciones' | 'clientes' | 'campanas'>(
    'resumen',
  );
  const [period, setPeriod] = useState<'hoy' | '7d' | 'mes'>('7d');
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState<'todos' | 'nuevo' | 'negociacion' | 'cerrado'>('todos');
  const [activeChat, setActiveChat] = useState(0);
  const [draft, setDraft] = useState('');
  const [campaigns, setCampaigns] = useState([
    { name: 'Lanzamiento temporada', channel: 'WhatsApp', sent: 1240, rate: '42%', active: true },
    {
      name: 'Recuperación de carrito',
      channel: 'WhatsApp + Email',
      sent: 860,
      rate: '38%',
      active: true,
    },
    { name: 'Seguimiento postventa', channel: 'WhatsApp', sent: 420, rate: '51%', active: false },
  ]);
  const [chatState, setChatState] = useState([
    {
      initials: 'MC',
      name: 'María Cárdenas',
      channel: 'WhatsApp',
      status: 'Nuevo lead',
      tone: 'green' as const,
      time: '10:42',
      messages: [
        {
          from: 'client' as const,
          text: '¿Tienen disponibilidad para esta semana?',
          time: '10:41',
        },
        {
          from: 'agent' as const,
          text: 'Hola María, sí tenemos disponibilidad. ¿Qué día te funciona?',
          time: '10:42',
        },
      ],
    },
    {
      initials: 'JR',
      name: 'Julián Ríos',
      channel: 'WhatsApp',
      status: 'Cotización',
      tone: 'blue' as const,
      time: '10:18',
      messages: [
        { from: 'agent' as const, text: 'Te comparto la cotización actualizada.', time: '10:16' },
        { from: 'client' as const, text: 'Perfecto, la reviso y te confirmo.', time: '10:18' },
      ],
    },
    {
      initials: 'LV',
      name: 'Lucía Vega',
      channel: 'WhatsApp',
      status: 'Cerrado',
      tone: 'amber' as const,
      time: '09:56',
      messages: [
        { from: 'client' as const, text: 'Perfecto, confirmamos el pedido.', time: '09:55' },
        {
          from: 'agent' as const,
          text: '¡Listo! Queda registrado. Gracias por confirmar.',
          time: '09:56',
        },
      ],
    },
  ]);

  const periodData = {
    hoy: {
      label: 'Hoy',
      conv: 48,
      leads: 12,
      sales: 5,
      convDelta: '+8% vs ayer',
      leadsDelta: '+3 hoy',
      salesDelta: '+2 hoy',
      bars: [24, 38, 30, 52, 40, 60, 48, 72, 55, 62, 46, 70, 52, 78, 58, 66],
    },
    '7d': {
      label: 'Últimos 7 días',
      conv: 248,
      leads: 128,
      sales: 34,
      convDelta: '+12% esta semana',
      leadsDelta: '+18% esta semana',
      salesDelta: '+6% esta semana',
      bars: [40, 56, 44, 72, 58, 82, 66, 95, 69, 76, 58, 88, 63, 100, 72, 84],
    },
    mes: {
      label: 'Este mes',
      conv: 1042,
      leads: 486,
      sales: 132,
      convDelta: '+21% este mes',
      leadsDelta: '+15% este mes',
      salesDelta: '+11% este mes',
      bars: [30, 42, 55, 48, 66, 72, 60, 84, 90, 76, 88, 94, 80, 98, 92, 100],
    },
  } as const;
  const current = periodData[period];
  const maxBar = Math.max(...current.bars);

  const crmRows = [
    {
      name: 'María Cárdenas',
      company: 'Taller Norte',
      stageKey: 'nuevo' as const,
      stage: 'Nuevo lead',
      value: '$1,200',
    },
    {
      name: 'Julián Ríos',
      company: 'Grupo Alba',
      stageKey: 'negociacion' as const,
      stage: 'En negociación',
      value: '$3,800',
    },
    {
      name: 'Lucía Vega',
      company: 'Estudio Prisma',
      stageKey: 'cerrado' as const,
      stage: 'Cerrado',
      value: '$2,150',
    },
    {
      name: 'Andrés Mora',
      company: 'Taller Norte',
      stageKey: 'nuevo' as const,
      stage: 'Nuevo lead',
      value: '$940',
    },
    {
      name: 'Sofía León',
      company: 'Grupo Alba',
      stageKey: 'negociacion' as const,
      stage: 'En negociación',
      value: '$5,200',
    },
  ];
  const filteredRows = crmRows.filter(
    (r) =>
      (stage === 'todos' || r.stageKey === stage) &&
      (r.name + ' ' + r.company).toLowerCase().includes(query.toLowerCase()),
  );

  const active = chatState[activeChat];
  function sendMessage() {
    const text = draft.trim();
    if (!text) return;
    setChatState((prev) =>
      prev.map((c, i) =>
        i === activeChat
          ? {
              ...c,
              time: 'Ahora',
              messages: [...c.messages, { from: 'agent' as const, text, time: 'Ahora' }],
            }
          : c,
      ),
    );
    setDraft('');
  }

  const nav = [
    { id: 'resumen' as const, label: 'Resumen', Icon: LayoutDashboard },
    { id: 'conversaciones' as const, label: 'Conversaciones', Icon: MessageCircle },
    { id: 'clientes' as const, label: 'Clientes', Icon: Users },
    { id: 'campanas' as const, label: 'Campañas', Icon: Megaphone },
  ];

  return (
    <div
      className="lc-dashboard-window"
      aria-label="Demo interactiva del panel comercial de Nexo Comercial"
    >
      <div className="lc-window-chrome">
        <div className="lc-window-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <span>app.nexocomercial.com / {nav.find((n) => n.id === view)?.label.toLowerCase()}</span>
        <DemoBadge />
      </div>
      <div className="lc-dashboard">
        <aside className="lc-dashboard-sidebar" aria-label="Menú del demo interactivo">
          <div className="lc-dashboard-brand">
            <BrandLogo size="md" label="" />
            <span>Nexo</span>
          </div>
          <span className="lc-sidebar-label">ESPACIO DE TRABAJO</span>
          {nav.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`lc-sidebar-item lc-sidebar-item-btn ${view === item.id ? 'is-active' : ''}`}
              onClick={() => setView(item.id)}
              aria-pressed={view === item.id}
            >
              <item.Icon aria-hidden="true" /> {item.label}
            </button>
          ))}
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
              Operación comercial <ChevronRight aria-hidden="true" />{' '}
              {nav.find((n) => n.id === view)?.label}
            </span>
            <span className="lc-toolbar-date">
              <span aria-hidden="true" /> Datos de ejemplo
            </span>
          </div>

          {view === 'resumen' && (
            <div className="lc-demo-view">
              <div className="lc-dashboard-heading">
                <div>
                  <span>VISTA GENERAL</span>
                  <h3>Resumen de rendimiento</h3>
                  <p>Revisa la actividad de tu equipo y las oportunidades abiertas.</p>
                </div>
                <label className="lc-period-select-wrap">
                  <span className="sr-only">Seleccionar periodo</span>
                  <select
                    className="lc-period-select lc-period-select-input"
                    value={period}
                    onChange={(e) => setPeriod(e.target.value as 'hoy' | '7d' | 'mes')}
                  >
                    <option value="hoy">Hoy</option>
                    <option value="7d">Últimos 7 días</option>
                    <option value="mes">Este mes</option>
                  </select>
                </label>
              </div>
              <div className="lc-metric-grid">
                <MetricCard
                  label="Conversaciones"
                  value={String(current.conv)}
                  delta={current.convDelta}
                  Icon={MessageCircle}
                />
                <MetricCard
                  label="Leads calificados"
                  value={String(current.leads)}
                  delta={current.leadsDelta}
                  Icon={Users}
                />
                <MetricCard
                  label="Ventas cerradas"
                  value={String(current.sales)}
                  delta={current.salesDelta}
                  Icon={TrendingUp}
                />
              </div>
              <div className="lc-dashboard-panels">
                <section className="lc-chart-card" aria-labelledby="lc-chart-title">
                  <div className="lc-panel-heading">
                    <div>
                      <h4 id="lc-chart-title">Actividad comercial</h4>
                      <p>Conversaciones y oportunidades</p>
                    </div>
                    <span className="lc-chart-period">{current.label}</span>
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
                    className="lc-chart-area lc-chart-area--interactive"
                    role="img"
                    aria-label={`Gráfico de actividad comercial para ${current.label}`}
                  >
                    <div className="lc-chart-y-axis">
                      <span>100</span>
                      <span>75</span>
                      <span>50</span>
                      <span>25</span>
                    </div>
                    <div className="lc-chart-bars">
                      {current.bars.map((height, index) => (
                        <button
                          key={`${period}-${index}`}
                          type="button"
                          className="lc-chart-bar-btn"
                          style={{ height: `${(height / maxBar) * 100}%` }}
                          aria-label={`Punto ${index + 1}: ${height} interacciones`}
                        >
                          <span className="lc-chart-tooltip">{height}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="lc-chart-x-axis">
                    {[
                      'Lun',
                      'Mar',
                      'Mié',
                      'Jue',
                      'Vie',
                      'Sáb',
                      'Dom',
                      'Lun',
                      'Mar',
                      'Mié',
                      'Jue',
                      'Vie',
                      'Sáb',
                      'Dom',
                      'Lun',
                      'Mar',
                    ]
                      .slice(0, current.bars.length)
                      .map((d, i) => (
                        <span key={i}>{d}</span>
                      ))}
                  </div>
                  <div className="lc-chart-x-axis lc-chart-x-axis--mobile" aria-hidden="true">
                    <span>Lun</span>
                    <span>Mié</span>
                    <span>Vie</span>
                    <span>Dom</span>
                  </div>
                </section>
                <section className="lc-conversation-card" aria-labelledby="lc-conversation-title">
                  <div className="lc-panel-heading">
                    <div>
                      <h4 id="lc-conversation-title">Actividad reciente</h4>
                      <p>Lo último de tu equipo</p>
                    </div>
                    <button
                      type="button"
                      className="lc-icon-btn"
                      onClick={() => setView('conversaciones')}
                      aria-label="Ver conversaciones"
                    >
                      <ArrowUpRight aria-hidden="true" />
                    </button>
                  </div>
                  <div className="lc-conversation-list">
                    {chatState.map((conversation, i) => (
                      <button
                        type="button"
                        className="lc-conversation-row lc-conversation-row-btn"
                        key={conversation.initials}
                        onClick={() => {
                          setActiveChat(i);
                          setView('conversaciones');
                        }}
                      >
                        <span className={`lc-avatar lc-avatar--${conversation.tone}`}>
                          {conversation.initials}
                        </span>
                        <div className="lc-conversation-copy">
                          <div className="lc-conversation-name">
                            <strong>{conversation.name}</strong>
                            <time>{conversation.time}</time>
                          </div>
                          <p>{conversation.messages[conversation.messages.length - 1]?.text}</p>
                          <span className={`lc-status lc-status--${conversation.tone}`}>
                            <i aria-hidden="true" />
                            {conversation.status}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          )}

          {view === 'conversaciones' && (
            <div className="lc-demo-view">
              <div className="lc-dashboard-heading">
                <div>
                  <span>BANDEJA</span>
                  <h3>Conversaciones</h3>
                  <p>Selecciona un chat y envía un mensaje de prueba.</p>
                </div>
              </div>
              <div className="lc-chat-sim">
                <div className="lc-chat-sim-list">
                  {chatState.map((c, i) => (
                    <button
                      key={c.initials}
                      type="button"
                      className={`lc-chat-sim-item ${activeChat === i ? 'is-active' : ''}`}
                      onClick={() => setActiveChat(i)}
                    >
                      <span className={`lc-avatar lc-avatar--${c.tone}`}>{c.initials}</span>
                      <span className="lc-chat-sim-meta">
                        <strong>{c.name}</strong>
                        <small>{c.messages[c.messages.length - 1]?.text}</small>
                      </span>
                      <time>{c.time}</time>
                    </button>
                  ))}
                </div>
                <div className="lc-chat-sim-thread">
                  <div className="lc-chat-demo-header">
                    <span className={`lc-avatar lc-avatar--${active.tone}`}>{active.initials}</span>
                    <span>
                      <strong>{active.name}</strong>
                      <small>
                        {active.channel} · {active.status}
                      </small>
                    </span>
                  </div>
                  <div className="lc-chat-sim-messages">
                    {active.messages.map((m, idx) => (
                      <div
                        key={idx}
                        className={`lc-chat-message ${m.from === 'agent' ? 'lc-chat-message--outgoing' : 'lc-chat-message--incoming'}`}
                      >
                        {m.text}
                        <time>{m.time}</time>
                      </div>
                    ))}
                  </div>
                  <div className="lc-chat-compose">
                    <input
                      className="lc-chat-input"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          sendMessage();
                        }
                      }}
                      placeholder="Escribe un mensaje de prueba..."
                      aria-label="Mensaje de prueba"
                    />
                    <button type="button" className="lc-send-btn" onClick={sendMessage}>
                      Enviar
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {view === 'clientes' && (
            <div className="lc-demo-view">
              <div className="lc-dashboard-heading">
                <div>
                  <span>CRM</span>
                  <h3>Clientes y oportunidades</h3>
                  <p>Busca y filtra por etapa del embudo.</p>
                </div>
              </div>
              <div className="lc-crm-controls">
                <input
                  className="lc-chat-input lc-crm-search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar cliente o empresa..."
                  aria-label="Buscar cliente"
                />
                <div className="lc-filter-pills" role="group" aria-label="Filtrar por etapa">
                  {(
                    [
                      ['todos', 'Todos'],
                      ['nuevo', 'Nuevo lead'],
                      ['negociacion', 'En negociación'],
                      ['cerrado', 'Cerrado'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`lc-pill ${stage === id ? 'is-active' : ''}`}
                      onClick={() => setStage(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="lc-crm-table-wrap">
                <table className="lc-crm-table">
                  <thead>
                    <tr>
                      <th>Cliente</th>
                      <th>Empresa</th>
                      <th>Etapa</th>
                      <th>Valor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.map((r) => (
                      <tr key={r.name}>
                        <td>
                          <strong>{r.name}</strong>
                        </td>
                        <td>{r.company}</td>
                        <td>
                          <span className={`lc-stage lc-stage--${r.stageKey}`}>{r.stage}</span>
                        </td>
                        <td>{r.value}</td>
                      </tr>
                    ))}
                    {filteredRows.length === 0 && (
                      <tr>
                        <td colSpan={4} className="lc-empty">
                          No hay resultados para este filtro.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {view === 'campanas' && (
            <div className="lc-demo-view">
              <div className="lc-dashboard-heading">
                <div>
                  <span>MARKETING</span>
                  <h3>Campañas</h3>
                  <p>Activa o pausa campañas y revisa su rendimiento.</p>
                </div>
              </div>
              <div className="lc-campaign-grid">
                {campaigns.map((c, i) => (
                  <article
                    key={c.name}
                    className={`lc-campaign-card ${c.active ? 'is-active' : ''}`}
                  >
                    <div className="lc-campaign-top">
                      <span className={`lc-campaign-badge ${c.active ? 'is-on' : ''}`}>
                        {c.active ? 'Activa' : 'Pausada'}
                      </span>
                      <button
                        type="button"
                        className={`lc-switch ${c.active ? 'is-on' : ''}`}
                        role="switch"
                        aria-checked={c.active}
                        aria-label={`Cambiar estado de ${c.name}`}
                        onClick={() =>
                          setCampaigns((prev) =>
                            prev.map((x, idx) => (idx === i ? { ...x, active: !x.active } : x)),
                          )
                        }
                      >
                        <span className="lc-switch-thumb" />
                      </button>
                    </div>
                    <h4>{c.name}</h4>
                    <p>{c.channel}</p>
                    <div className="lc-campaign-stats">
                      <span>
                        <strong>{c.sent.toLocaleString('es-MX')}</strong>
                        <small>Enviados</small>
                      </span>
                      <span>
                        <strong>{c.rate}</strong>
                        <small>Respuesta</small>
                      </span>
                      <span>
                        <strong>{c.active ? 'En curso' : 'En pausa'}</strong>
                        <small>Estado</small>
                      </span>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}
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
    { label: '+99.9% uptime', detail: 'Disponibilidad de plataforma', Icon: Zap },
    { label: '3× velocidad de respuesta', detail: 'Atención más ágil', Icon: MessageCircle },
    { label: 'Datos 100% aislados', detail: 'Por espacio de trabajo', Icon: ShieldCheck },
    {
      label: 'Integración oficial Meta',
      detail: 'WhatsApp Cloud API',
      Icon: Layers3,
    },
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

function FeatureCard({ feature, index = 0 }: { feature: Feature; index?: number }) {
  const { Icon } = feature;
  return (
    <motion.article
      className="lc-feature-card lc-feature-card--compact"
      initial={{ opacity: 0, y: 16 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.2 }}
      transition={{ duration: 0.45, delay: index * 0.06 }}
      whileHover={{ y: -4 }}
    >
      <span className="lc-feature-icon">
        <Icon aria-hidden="true" />
      </span>
      <h3>{feature.title}</h3>
      <p>{feature.description}</p>
      <FeatureCardPreview kind={feature.preview} />
    </motion.article>
  );
}

function WhatsAppFeatureVisual() {
  const [agent, setAgent] = useState('Ana R.');
  const [tags, setTags] = useState<string[]>(['Nuevo lead']);
  const agents = ['Ana R.', 'Carlos M.', 'Bot IA'];
  const quickTags = ['Urgente', 'Cotización', 'VIP'];
  function toggleTag(tag: string) {
    setTags((prev) => (prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]));
  }
  return (
    <div
      className="lc-chat-demo lc-interactive-card"
      aria-label="Simulación interactiva de conversación"
    >
      <div className="lc-demo-mini-head">
        <span className="lc-demo-mini-label">● Prueba en vivo</span>
        <label className="lc-inline-select-wrap">
          <span className="sr-only">Asignar agente</span>
          <select
            className="lc-inline-select"
            value={agent}
            onChange={(e) => setAgent(e.target.value)}
            aria-label="Cambiar agente asignado"
          >
            {agents.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
      </div>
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
        {agent === 'Bot IA'
          ? '¡Hola, María! Soy el asistente de Nexo. Puedo enviarte el catálogo y agendar una llamada.'
          : `¡Hola, María! Soy ${agent.split(' ')[0]}, te comparto el catálogo para que puedas revisarlo.`}
        <time>10:33</time>
      </div>
      <div className="lc-tag-row">
        {quickTags.map((tag) => (
          <button
            key={tag}
            type="button"
            className={`lc-tag-btn ${tags.includes(tag) ? 'is-active' : ''}`}
            onClick={() => toggleTag(tag)}
            aria-pressed={tags.includes(tag)}
          >
            {tag}
          </button>
        ))}
      </div>
      <div className="lc-chat-demo-footer">
        <span>
          <CircleUserRound aria-hidden="true" /> Asignada a <strong>{agent}</strong>
        </span>
        <span className="lc-status lc-status--green">
          <i aria-hidden="true" /> {tags[tags.length - 1] ?? 'Sin etiqueta'}
        </span>
      </div>
    </div>
  );
}

function AutomationFeatureVisual() {
  const [step, setStep] = useState(-1);
  const [running, setRunning] = useState(false);
  const steps = [
    {
      icon: MessageCircle,
      title: 'Nuevo mensaje',
      detail: '“Quiero una cotización”',
      status: 'Recibido',
    },
    {
      icon: Sparkles,
      title: 'IA detecta intención',
      detail: 'Intención de compra detectada',
      status: 'Analizado',
    },
    {
      icon: ClipboardList,
      title: 'Acción automática',
      detail: 'Envía catálogo y agenda cita',
      status: 'Ejecutado',
    },
  ];
  function run() {
    if (running) return;
    setRunning(true);
    setStep(0);
    setTimeout(() => setStep(1), 800);
    setTimeout(() => setStep(2), 1600);
    setTimeout(() => setRunning(false), 2200);
  }
  return (
    <div className="lc-flow-demo lc-interactive-card" aria-label="Simulación de automatización">
      <div className="lc-demo-mini-head">
        <span className="lc-demo-mini-label">● Prueba en vivo</span>
        <button type="button" className="lc-mini-action" onClick={run} disabled={running}>
          {running ? 'Simulando…' : 'Simular mensaje de cliente'}
        </button>
      </div>
      {steps.map((s, i) => {
        const Icon = s.icon;
        const active = step === i;
        const done = step > i;
        return (
          <div key={s.title}>
            <div className={`lc-flow-step ${active ? 'is-live' : ''} ${done ? 'is-done' : ''}`}>
              <span
                className={`lc-flow-icon ${i === 1 ? 'lc-flow-icon--spark' : ''} ${i === 2 ? 'lc-flow-icon--task' : ''}`}
              >
                <Icon aria-hidden="true" />
              </span>
              <span>
                <strong>{s.title}</strong>
                <small>{s.detail}</small>
              </span>
              <span className={`lc-flow-status ${active || done ? 'lc-flow-status--active' : ''}`}>
                {done ? 'Listo' : active ? s.status : 'En espera'}
              </span>
            </div>
            {i < steps.length - 1 && (
              <span
                className={`lc-flow-connector ${step > i ? 'is-live' : ''}`}
                aria-hidden="true"
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function InventoryFeatureVisual() {
  const [stock, setStock] = useState(12);
  const [orders, setOrders] = useState(0);
  function order() {
    if (stock <= 0) return;
    setStock((s) => s - 1);
    setOrders((o) => o + 1);
  }
  function restock() {
    setStock(12);
    setOrders(0);
  }
  return (
    <div
      className="lc-feature-mini lc-mini-inventory lc-inventory-live"
      aria-label="Simulación de inventario"
    >
      <div className="lc-inventory-row">
        <span className="lc-mini-product-mark">NC</span>
        <span>
          <strong>Kit corporativo</strong>
          <small>
            {stock} disponibles · {orders} pedidos simulados
          </small>
        </span>
        <b className={stock > 0 ? '' : 'is-out'}>{stock > 0 ? 'En stock' : 'Agotado'}</b>
      </div>
      <div className="lc-inventory-actions">
        <button type="button" className="lc-mini-action" onClick={order} disabled={stock <= 0}>
          Simular pedido
        </button>
        <button type="button" className="lc-mini-action lc-mini-action--ghost" onClick={restock}>
          Reponer
        </button>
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
      <div className="lc-section-heading lc-section-heading--row">
        <div>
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
        <DemoBadge className="lc-demo-pill--section" />
      </div>
      <div className="lc-feature-grid">
        <motion.article
          className="lc-feature-card lc-feature-card--wide lc-feature-card--showcase"
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.2 }}
          transition={{ duration: 0.45 }}
          whileHover={{ y: -4 }}
        >
          <span className="lc-feature-icon">
            <MessageCircle aria-hidden="true" />
          </span>
          <span className="lc-feature-overline">ATENCIÓN EN EQUIPO</span>
          <h3>WhatsApp Business multiagente</h3>
          <p>
            Centraliza conversaciones, asigna responsables y mantén el contexto de cada cliente.
          </p>
          <WhatsAppFeatureVisual />
        </motion.article>
        <motion.article
          className="lc-feature-card lc-feature-card--wide lc-feature-card--showcase"
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.2 }}
          transition={{ duration: 0.45, delay: 0.08 }}
          whileHover={{ y: -4 }}
        >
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
        </motion.article>
        {features.map((feature, index) =>
          feature.preview === 'inventory' ? (
            <motion.article
              className="lc-feature-card lc-feature-card--compact"
              key={feature.title}
              initial={{ opacity: 0, y: 16 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{ duration: 0.45, delay: index * 0.06 }}
              whileHover={{ y: -4 }}
            >
              <span className="lc-feature-icon">
                <feature.Icon aria-hidden="true" />
              </span>
              <h3>{feature.title}</h3>
              <p>{feature.description}</p>
              <InventoryFeatureVisual />
            </motion.article>
          ) : (
            <FeatureCard feature={feature} index={index} key={feature.title} />
          ),
        )}
      </div>
    </section>
  );
}

function TenantWorkspacePreview({
  name,
  initials,
  domain,
  color,
  tint,
  description,
}: {
  name: string;
  initials: string;
  domain: string;
  color: string;
  tint: string;
  description: string;
}) {
  const style = { '--tenant-accent': color, '--tenant-tint': tint } as CSSProperties;
  const bars = [35, 56, 43, 72, 61, 88, 68];
  return (
    <div
      className="lc-tenant-preview"
      id="tenant-demo-panel"
      role="tabpanel"
      aria-label={`Vista previa de ${name}`}
      style={style}
    >
      <div className="lc-tenant-window-top">
        <span className="lc-tenant-domain">
          <span aria-hidden="true" />
          {domain}
        </span>
        <span className="lc-tenant-demo-label">Vista de ejemplo</span>
      </div>
      <div className="lc-tenant-app">
        <aside className="lc-tenant-sidebar" aria-label={`Menú de ejemplo de ${name}`}>
          <div className="lc-tenant-brand">
            <span className="lc-tenant-monogram">{initials}</span>
            <strong>{name}</strong>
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
            <span className="lc-tenant-avatar">{initials}</span>
            <span>
              <strong>Equipo {name.split(' ')[0]}</strong>
              <small>Espacio de trabajo</small>
            </span>
          </div>
        </aside>
        <div className="lc-tenant-main">
          <div className="lc-tenant-heading">
            <div>
              <span>{description}</span>
              <h3>Hola, equipo {name.split(' ')[0]}</h3>
              <p>Este es el resumen de tu operación.</p>
            </div>
            <button type="button" aria-label="Crear una nueva oportunidad">
              + Nueva oportunidad
            </button>
          </div>
          <div className="lc-tenant-metric">
            <span>
              <small>conversaciones activas</small>
              <strong>38</strong>
              <em>
                <TrendingUp aria-hidden="true" /> Actividad de esta semana
              </em>
            </span>
            <div
              className="lc-tenant-chart"
              role="img"
              aria-label={`Actividad de ejemplo para ${name}`}
            >
              {bars.map((height, index) => (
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
  const [customName, setCustomName] = useState('');
  const [brandColor, setBrandColor] = useState('#10B981');
  const palette = [
    { name: 'Esmeralda', color: '#10B981', tint: 'rgba(16,185,129,.14)' },
    { name: 'Azul Cobalto', color: '#528BFF', tint: 'rgba(82,139,255,.15)' },
    { name: 'Ámbar', color: '#F4B544', tint: 'rgba(244,181,68,.15)' },
    { name: 'Violeta', color: '#A78BFA', tint: 'rgba(167,139,250,.15)' },
  ];
  const base = tenants[activeTenant];
  const name = customName.trim() || base.name;
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? '')
      .join('') || 'NC';
  const slug =
    (customName.trim() || base.name)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, 24) || 'tuempresa';
  const selectedColor = palette.find((p) => p.color === brandColor) ?? palette[0];
  const tint = selectedColor.tint;

  function handleTenantKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const nextIndex = (activeTenant + direction + tenants.length) % tenants.length;
    setActiveTenant(nextIndex);
    setCustomName('');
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
          <div className="lc-demo-center">
            <DemoBadge />
          </div>
        </div>
        <div className="lc-tenant-demo">
          <div className="lc-tenant-config">
            <div className="lc-tenant-config-field">
              <label htmlFor="tenant-name-input" className="lc-config-label">
                Nombre de tu empresa
              </label>
              <input
                id="tenant-name-input"
                className="lc-chat-input lc-tenant-name-input"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder={base.name}
                maxLength={28}
              />
            </div>
            <div className="lc-tenant-config-field">
              <span className="lc-config-label">Color de marca</span>
              <div className="lc-color-picks" role="radiogroup" aria-label="Color de marca">
                {palette.map((p) => (
                  <button
                    key={p.color}
                    type="button"
                    role="radio"
                    aria-checked={brandColor === p.color}
                    aria-label={p.name}
                    className={`lc-color-pick ${brandColor === p.color ? 'is-active' : ''}`}
                    style={{ '--pick': p.color } as CSSProperties}
                    onClick={() => setBrandColor(p.color)}
                  />
                ))}
              </div>
            </div>
          </div>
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
                onClick={() => {
                  setActiveTenant(index);
                  setCustomName('');
                }}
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
          <TenantWorkspacePreview
            name={name}
            initials={initials}
            domain={`${slug}.nexocomercial.com`}
            color={brandColor}
            tint={tint}
            description={base.description}
          />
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
        {steps.map((step, index) => (
          <motion.li
            className="lc-step"
            key={step.number}
            initial={{ opacity: 0, y: 14 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ duration: 0.45, delay: index * 0.08 }}
            whileHover={{ y: -4 }}
          >
            <span className="lc-step-number">{step.number}</span>
            <h3>{step.title}</h3>
            <p>{step.text}</p>
          </motion.li>
        ))}
      </ol>
    </section>
  );
}

function AnimatedValue({ value }: { value: string | number }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={String(value)}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4 }}
        transition={{ duration: 0.16 }}
        className="lc-animated-value"
      >
        {value}
      </motion.span>
    </AnimatePresence>
  );
}

function PymesCaseSim() {
  const [step, setStep] = useState(0);
  const steps = [
    'Lead entra por WhatsApp',
    'Se asigna vendedor',
    'Se agenda seguimiento',
    'Venta cerrada',
  ];
  return (
    <div className="lc-case-sim">
      <div className="lc-case-sim-head">
        <span className="lc-demo-mini-label">● Flujo comercial</span>
        <button
          type="button"
          className="lc-mini-action"
          onClick={() => setStep((s) => (s + 1) % (steps.length + 1))}
        >
          {step >= steps.length ? 'Reiniciar' : 'Avanzar paso'}
        </button>
      </div>
      <div className="lc-case-steps">
        {steps.map((s, i) => (
          <div
            key={s}
            className={`lc-case-step ${i < step ? 'is-done' : ''} ${i === step ? 'is-live' : ''}`}
          >
            <span className="lc-case-step-dot">{i < step ? '✓' : i + 1}</span>
            <span>{s}</span>
          </div>
        ))}
      </div>
      <div className="lc-case-result" aria-live="polite">
        <AnimatedValue
          value={
            step >= steps.length
              ? 'Oportunidad cerrada y registrada.'
              : `Siguiente: ${steps[step] ?? steps[0]}`
          }
        />
      </div>
    </div>
  );
}

function RetailCaseSim() {
  const [stock, setStock] = useState(8);
  const [status, setStatus] = useState('Carrito pendiente');
  return (
    <div className="lc-case-sim">
      <div className="lc-case-sim-head">
        <span className="lc-demo-mini-label">● Recuperación por WhatsApp</span>
        <span className="lc-campaign-badge is-on">En vivo</span>
      </div>
      <div className="lc-case-cart">
        <div className="lc-case-cart-row">
          <span>🛍️ Pedido #1842</span>
          <strong>
            <AnimatedValue value={status} />
          </strong>
        </div>
        <p className="lc-case-cart-msg">
          “Hola, vimos que dejaste productos en tu carrito. ¿Te ayudo a completar tu compra?”
        </p>
        <div className="lc-case-cart-actions">
          <button
            type="button"
            className="lc-mini-action"
            disabled={stock <= 0}
            onClick={() => {
              setStock((s) => Math.max(0, s - 1));
              setStatus('Compra recuperada');
            }}
          >
            Simular compra
          </button>
          <button
            type="button"
            className="lc-mini-action lc-mini-action--ghost"
            onClick={() => {
              setStock(8);
              setStatus('Carrito pendiente');
            }}
          >
            Reiniciar
          </button>
        </div>
        <div className="lc-case-cart-meta">
          <span>
            Stock:{' '}
            <strong>
              <AnimatedValue value={stock} />
            </strong>
          </span>
          <span>
            Estado:{' '}
            <strong>
              <AnimatedValue value={status} />
            </strong>
          </span>
        </div>
      </div>
    </div>
  );
}

function AgenciasCaseSim() {
  const [client, setClient] = useState('Marca Nova');
  const data: Record<string, { leads: number; resp: string; camp: string }> = {
    'Marca Nova': { leads: 34, resp: '92%', camp: 'Lanzamiento' },
    'Café Luma': { leads: 18, resp: '88%', camp: 'Promo mensual' },
    FitClub: { leads: 52, resp: '95%', camp: 'Reto 30 días' },
  };
  const d = data[client];
  return (
    <div className="lc-case-sim">
      <div className="lc-case-sim-head">
        <span className="lc-demo-mini-label">● Cuentas de clientes</span>
        <select
          className="lc-inline-select"
          value={client}
          onChange={(e) => setClient(e.target.value)}
          aria-label="Seleccionar cliente"
        >
          {Object.keys(data).map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </div>
      <div className="lc-case-metrics">
        <span>
          <strong>
            <AnimatedValue value={d.leads} />
          </strong>
          <small>Leads</small>
        </span>
        <span>
          <strong>
            <AnimatedValue value={d.resp} />
          </strong>
          <small>Respuesta</small>
        </span>
        <span>
          <strong>
            <AnimatedValue value={d.camp} />
          </strong>
          <small>Campaña activa</small>
        </span>
      </div>
      <p className="lc-case-note">Cada marca opera en su propio espacio aislado.</p>
    </div>
  );
}

function VentasCaseSim() {
  const [won, setWon] = useState(12);
  const goal = 20;
  const pct = Math.min(100, Math.round((won / goal) * 100));
  return (
    <div className="lc-case-sim">
      <div className="lc-case-sim-head">
        <span className="lc-demo-mini-label">● Embudo de cierre</span>
        <button
          type="button"
          className="lc-mini-action"
          onClick={() => setWon((w) => Math.min(goal, w + 1))}
          disabled={won >= goal}
        >
          + Cerrar venta
        </button>
      </div>
      <div className="lc-case-funnel">
        <div className="lc-case-funnel-row">
          <span>Meta mensual</span>
          <strong>
            <AnimatedValue value={won} />/{goal}
          </strong>
        </div>
        <div className="lc-case-progress">
          <i style={{ width: `${pct}%` }} />
        </div>
        <div className="lc-case-funnel-stages">
          <span>Prospectos 48</span>
          <span>Negociación 9</span>
          <span className="is-won">
            Ganadas <AnimatedValue value={won} />
          </span>
        </div>
      </div>
    </div>
  );
}

function ServiciosCaseSim() {
  const [tickets, setTickets] = useState([
    { id: 'T-21', t: 'Instalación', s: 'Abierto' },
    { id: 'T-22', t: 'Soporte técnico', s: 'En curso' },
    { id: 'T-23', t: 'Garantía', s: 'Abierto' },
  ]);
  function resolve(i: number) {
    setTickets((p) => p.map((x, idx) => (idx === i ? { ...x, s: 'Resuelto' } : x)));
  }
  return (
    <div className="lc-case-sim">
      <div className="lc-case-sim-head">
        <span className="lc-demo-mini-label">● Solicitudes de servicio</span>
        <span className="lc-case-cart-meta">
          <strong>
            <AnimatedValue value={tickets.filter((tk) => tk.s !== 'Resuelto').length} />
          </strong>{' '}
          pendientes
        </span>
      </div>
      <div className="lc-case-tickets">
        {tickets.map((tk, i) => (
          <div key={tk.id} className="lc-case-ticket">
            <span>
              <strong>{tk.id}</strong> {tk.t}
            </span>
            <button
              type="button"
              className={`lc-pill ${tk.s === 'Resuelto' ? 'is-active' : ''}`}
              onClick={() => resolve(i)}
            >
              {tk.s}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function UseCaseSimulation({ id }: { id: string }) {
  if (id === 'pymes') return <PymesCaseSim />;
  if (id === 'retail') return <RetailCaseSim />;
  if (id === 'agencias') return <AgenciasCaseSim />;
  if (id === 'ventas') return <VentasCaseSim />;
  return <ServiciosCaseSim />;
}

function UseCaseVisual({ id }: { id: (typeof useCases)[number]['id'] }) {
  const previews = {
    pymes: {
      eyebrow: 'EMBUDO COMERCIAL',
      title: 'Oportunidades',
      value: '24 activas',
      rows: [
        ['María López', 'Seguimiento hoy', '68%'],
        ['Casa Olivo', 'Propuesta enviada', '42%'],
        ['Norte Estudio', 'Primera llamada', '24%'],
      ],
    },
    retail: {
      eyebrow: 'CATÁLOGO',
      title: 'Productos destacados',
      value: '12 disponibles',
      rows: [
        ['Lámpara Aura', 'En existencia', '18'],
        ['Silla Roble', 'Últimas piezas', '04'],
        ['Mesa Nido', 'En existencia', '11'],
      ],
    },
    agencias: {
      eyebrow: 'ESPACIOS DE MARCA',
      title: 'Cuentas activas',
      value: '3 equipos',
      rows: [
        ['Casa Olivo', 'Campaña de temporada', 'Activa'],
        ['Norte Estudio', 'Lanzamiento Q3', 'En revisión'],
        ['Lumen Co.', 'Audiencia nueva', 'Borrador'],
      ],
    },
    ventas: {
      eyebrow: 'PIPELINE',
      title: 'Oportunidades por etapa',
      value: 'Hoy · 9 tareas',
      rows: [
        ['Nuevo contacto', '4 oportunidades', '04'],
        ['En negociación', '7 oportunidades', '07'],
        ['Por cerrar', '3 oportunidades', '03'],
      ],
    },
    servicios: {
      eyebrow: 'BANDEJA DE SERVICIO',
      title: 'Solicitudes recientes',
      value: '5 por atender',
      rows: [
        ['Instalación', 'Asignada a Ana', 'Abierta'],
        ['Soporte técnico', 'Respuesta pendiente', 'En curso'],
        ['Garantía', 'Historial actualizado', 'Nueva'],
      ],
    },
  } as const;
  const preview = previews[id];

  return (
    <aside className="lc-impact-card" aria-label={`Vista previa: ${preview.title}`}>
      <div className="lc-preview-topline">
        <span className="lc-preview-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span>nexo / equipo</span>
        <span className="lc-preview-live">
          <i /> En vivo
        </span>
      </div>
      <div className="lc-preview-content">
        <div className="lc-preview-heading">
          <span className="lc-impact-label">{preview.eyebrow}</span>
          <span className="lc-preview-menu" aria-hidden="true">
            ···
          </span>
        </div>
        <div className="lc-preview-summary">
          <strong>{preview.title}</strong>
          <span>{preview.value}</span>
        </div>
        <div className={`lc-preview-rows lc-preview-rows--${id}`}>
          {preview.rows.map(([name, detail, status]) => (
            <div className="lc-preview-row" key={name}>
              <span className="lc-preview-avatar" aria-hidden="true">
                {name.slice(0, 1)}
              </span>
              <span className="lc-preview-row-copy">
                <strong>{name}</strong>
                <small>{detail}</small>
              </span>
              <span className="lc-preview-status">{status}</span>
            </div>
          ))}
        </div>
        <div className="lc-preview-footer">
          <span>
            <i /> Actividad del equipo
          </span>
          <span>
            Ver detalles <ChevronRight aria-hidden="true" />
          </span>
        </div>
      </div>
    </aside>
  );
}

function UseCases() {
  const [activeCase, setActiveCase] = useState(0);
  const selectedCase = useCases[activeCase];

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
        <div className="lc-section-heading lc-section-heading--row">
          <div>
            <span className="lc-eyebrow">
              <span className="lc-eyebrow-dot" aria-hidden="true" /> Una plataforma, distintos
              equipos
            </span>
            <h2 id="lc-usecase-title">
              Un solo espacio. <span>Hecho para cada equipo.</span>
            </h2>
            <p>
              Selecciona tu tipo de operación para explorar cómo Nexo puede acompañar a tu equipo.
            </p>
          </div>
          <DemoBadge className="lc-demo-pill--section" />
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
                {activeCase === index && (
                  <motion.span className="lc-usecase-active-pill" layoutId="usecase-active-pill" />
                )}
                <Icon aria-hidden="true" /> <span>{useCase.label}</span>
              </button>
            );
          })}
        </div>
        <motion.div className="lc-usecase-panel-shell" layout="size">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              className="lc-usecase-panel"
              layout
              id="lc-usecase-panel"
              key={selectedCase.id}
              role="tabpanel"
              aria-labelledby={`use-case-tab-${selectedCase.id}`}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.24 }}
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
                <span className="lc-usecase-impact-pill">
                  <TrendingUp aria-hidden="true" /> {selectedCase.impact}
                </span>
              </div>
              <div className="lc-usecase-visual-transition">
                <UseCaseVisual id={selectedCase.id} />
                <UseCaseSimulation id={selectedCase.id} />
              </div>
            </motion.div>
          </AnimatePresence>
        </motion.div>
      </div>
    </section>
  );
}

function PricingSection() {
  const [billing, setBilling] = useState<'monthly' | 'annual'>('monthly');
  const plans = [
    {
      name: 'Starter',
      price: billing === 'monthly' ? '$49' : '$39',
      period: '/ mes',
      description: 'Todo lo esencial para ordenar tu operación comercial.',
      features: [
        '1 espacio de trabajo',
        '1 número de WhatsApp Cloud API',
        'Hasta 3 agentes',
        'CRM y embudo básico',
        'Catálogo de productos',
      ],
      action: 'Comenzar prueba gratis',
      featured: false,
    },
    {
      name: 'Crecimiento',
      price: billing === 'monthly' ? '$119' : '$95',
      period: '/ mes',
      description: 'Más capacidad y automatización para equipos en expansión.',
      features: [
        'Hasta 10 agentes',
        'Automatización con IA incluida',
        'Campañas y segmentación',
        'Inventario avanzado',
        'Analítica en tiempo real',
        'Personalización de marca',
      ],
      action: 'Crear mi espacio de trabajo',
      featured: true,
    },
    {
      name: 'Enterprise / Multi-empresa',
      price: billing === 'monthly' ? 'Desde $299' : 'Personalizado',
      period: billing === 'monthly' ? '/ mes' : '',
      description: 'Control central para operaciones con varias empresas.',
      features: [
        'Múltiples espacios aislados',
        'Arquitectura multi-tenant completa',
        'Agentes ilimitados',
        'Roles y permisos avanzados',
        'Soporte dedicado',
        'Onboarding guiado',
      ],
      action: 'Hablar con ventas',
      featured: false,
    },
  ];

  return (
    <section
      className="lc-pricing-section lc-shell"
      id="precios"
      aria-labelledby="lc-pricing-title"
    >
      <div className="lc-section-heading lc-section-heading--center">
        <span className="lc-eyebrow lc-eyebrow--center">
          <span className="lc-eyebrow-dot" aria-hidden="true" /> Planes transparentes
        </span>
        <h2 id="lc-pricing-title">Escala tu operación sin sorpresas.</h2>
        <p>Empieza con lo esencial y suma capacidad cuando tu equipo esté listo.</p>
      </div>

      <div className="lc-pricing-toggle" role="group" aria-label="Frecuencia de facturación">
        <button
          type="button"
          aria-pressed={billing === 'monthly'}
          className={billing === 'monthly' ? 'is-selected' : ''}
          onClick={() => setBilling('monthly')}
        >
          {billing === 'monthly' && (
            <motion.span className="lc-pricing-active-pill" layoutId="pricing-active-pill" />
          )}
          <span>Mensual</span>
        </button>
        <button
          type="button"
          aria-pressed={billing === 'annual'}
          className={billing === 'annual' ? 'is-selected' : ''}
          onClick={() => setBilling('annual')}
        >
          {billing === 'annual' && (
            <motion.span className="lc-pricing-active-pill" layoutId="pricing-active-pill" />
          )}
          <span>Anual</span> <span className="lc-pricing-savings">Ahorra 20%</span>
        </button>
      </div>

      <div className="lc-pricing-grid">
        {plans.map((plan, index) => (
          <motion.article
            className={`lc-pricing-card${plan.featured ? ' is-featured' : ''}`}
            key={plan.name}
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ duration: 0.45, delay: index * 0.07 }}
            whileHover={{ y: -4 }}
          >
            {plan.featured && <span className="lc-pricing-popular">Más popular</span>}
            <div className="lc-pricing-plan-heading">
              <h3>{plan.name}</h3>
              <p>{plan.description}</p>
            </div>
            <div className="lc-pricing-amount" aria-live="polite" aria-atomic="true">
              <AnimatePresence mode="wait" initial={false}>
                <motion.strong
                  key={`${billing}-${plan.price}`}
                  initial={{ opacity: 0, y: 7 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -7 }}
                  transition={{ duration: 0.18 }}
                >
                  {plan.price}
                </motion.strong>
              </AnimatePresence>
              <span>{plan.period}</span>
            </div>
            <ul>
              {plan.features.map((feature) => (
                <li key={feature}>
                  <Check aria-hidden="true" /> {feature}
                </li>
              ))}
            </ul>
            <Link
              className={`lc-button ${plan.featured ? 'lc-button--primary' : 'lc-button--outline'} lc-pricing-action`}
              href="/register"
            >
              {plan.action} <ArrowRight aria-hidden="true" />
            </Link>
          </motion.article>
        ))}
      </div>
      <p className="lc-pricing-note">
        Todos los planes incluyen 14 días de prueba gratis · Sin tarjeta de crédito · Cancela cuando
        quieras
      </p>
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
        <Link className="lc-text-link" href="/register">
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
          href="/register"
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
          <BrandLogo size="md" label="" />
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

function LandingReveal({ children, delay = 0 }: { children: ReactNode; delay?: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.2 }}
      transition={{ duration: 0.45, delay }}
    >
      {children}
    </motion.div>
  );
}

export function LandingPage() {
  return (
    <MotionConfig reducedMotion="user">
      <div className="nexo-landing">
        <LandingNavigation />
        <main>
          <LandingReveal>
            <HeroSection />
          </LandingReveal>
          <LandingReveal delay={0.04}>
            <ProductSection />
          </LandingReveal>
          <LandingReveal delay={0.08}>
            <TrustBar />
          </LandingReveal>
          <LandingReveal delay={0.12}>
            <FeaturesSection />
          </LandingReveal>
          <LandingReveal delay={0.16}>
            <TenantDemo />
          </LandingReveal>
          <LandingReveal delay={0.2}>
            <HowItWorks />
          </LandingReveal>
          <LandingReveal delay={0.24}>
            <UseCases />
          </LandingReveal>
          <LandingReveal delay={0.28}>
            <PricingSection />
          </LandingReveal>
          <LandingReveal delay={0.32}>
            <FAQSection />
          </LandingReveal>
          <LandingReveal delay={0.36}>
            <FinalCTA />
          </LandingReveal>
        </main>
        <LandingFooter />
      </div>
    </MotionConfig>
  );
}
