import {
  MessageCircle,
  UsersRound,
  Megaphone,
  Workflow,
  Headset,
  ChartNoAxesCombined,
  Boxes,
  BookOpen,
  Plus,
  Store,
  Aperture,
  Building2,
} from 'lucide-react';
import { RegisterLink } from './navigation';
const features = [
  [
    MessageCircle,
    'WhatsApp Business',
    'Reúne las conversaciones de tu equipo en una bandeja compartida.',
  ],
  [UsersRound, 'CRM y contactos', 'Conserva el contexto de cada relación en una ficha de cliente.'],
  [Megaphone, 'Marketing y campañas', 'Organiza tus comunicaciones por audiencia y objetivo.'],
  [
    Workflow,
    'Automatización e IA',
    'Delega tareas repetitivas y reserva tiempo para tus clientes.',
  ],
  [Headset, 'Atención al cliente', 'Asigna tickets y da continuidad a cada solicitud.'],
  [
    ChartNoAxesCombined,
    'Analítica comercial',
    'Lee la actividad de tus canales en una sola vista.',
  ],
  [Boxes, 'Inventario', 'Conecta las existencias con tu operación comercial.'],
  [BookOpen, 'Catálogo digital', 'Presenta tus productos y servicios desde tu espacio.'],
] as const;
export function FeaturesSection() {
  return (
    <section id="funcionalidades" className="nx-section nx-wrap">
      <label className="nx-kicker">FUNCIONALIDADES</label>
      <h2>Todo lo que tu equipo necesita.</h2>
      <div className="nx-grid">
        {features.map(([I, t, d], i) => (
          <article key={t}>
            <I />
            {i >= 6 && <small>Próximamente</small>}
            <h3>{t}</h3>
            <p>{d}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
export function BrandingShowcase() {
  return (
    <section className="nx-section nx-wrap">
      <label className="nx-kicker">IDENTIDAD VISUAL</label>
      <h2>Tu empresa. Tu identidad. Tu plataforma.</h2>
      <p>Un mismo espacio de trabajo, con tus colores y tu logotipo. Ejemplos demostrativos:</p>
      <div className="nx-brands">
        {[
          [Store, 'Taller Norte', 'verde'],
          [Aperture, 'Estudio Prisma', 'azul'],
          [Building2, 'Grupo Alba', 'arena'],
        ].map(([I, n, c]) => {
          const Icon = I as typeof Store;
          return (
            <div key={String(n)} className={'nx-brand-example ' + c}>
              <strong>
                <Icon />
                {String(n)}
              </strong>
              <span>Mi espacio de trabajo</span>
              <div>
                <i />
                <i />
                <i />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
export function HowItWorksSection() {
  return (
    <section id="como-funciona" className="nx-section nx-wrap">
      <label className="nx-kicker">CÓMO FUNCIONA</label>
      <h2>Un espacio propio, en tres pasos.</h2>
      <div className="nx-steps">
        {[
          'Registra tu empresa',
          'Personaliza tu espacio de trabajo',
          'Prepárate para comenzar a operar',
        ].map((s, i) => (
          <article key={s}>
            <small>0{i + 1} / 03</small>
            <h3>{s}</h3>
            <p>
              {
                [
                  'Define los datos de contacto y la configuración regional.',
                  'Combina tus colores y prueba tu logotipo en tiempo real.',
                  'Revisa tu configuración. La demostración no activa un espacio real.',
                ][i]
              }
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}
export function SolutionsSection() {
  return (
    <section id="soluciones" className="nx-section nx-wrap">
      <label className="nx-kicker">SOLUCIONES</label>
      <h2>Una plataforma, distintos equipos.</h2>
      <div className="nx-solutions">
        {[
          ['Pymes', 'Organiza contactos sin dispersar la información.'],
          ['Comercios', 'Atiende consultas sobre tus productos.'],
          ['Agencias de marketing', 'Coordina campañas y audiencias.'],
          ['Equipos comerciales', 'Da seguimiento a cada oportunidad.'],
          ['Atención al cliente', 'Comparte el historial de cada solicitud.'],
          ['Empresas de servicios', 'Centraliza las consultas de tus clientes.'],
        ].map(([t, d]) => (
          <article key={t}>
            <h3>{t}</h3>
            <p>{d}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
export function FAQSection() {
  return (
    <section className="nx-section nx-wrap" id="preguntas">
      <label className="nx-kicker">PREGUNTAS FRECUENTES</label>
      <h2>Antes de comenzar.</h2>
      {[
        [
          '¿Qué es Nexo Comercial?',
          'Una plataforma modular para conectar la comunicación, el marketing y la atención al cliente.',
        ],
        [
          '¿Cómo se integra WhatsApp?',
          'El módulo de WhatsApp Business reúne conversaciones en una bandeja de equipo. Esta demo no conecta números ni envía mensajes.',
        ],
        [
          '¿Puedo personalizar la identidad de mi empresa?',
          'Sí. Prueba tu logotipo, dos colores y distintas paletas durante el registro.',
        ],
        [
          '¿Qué módulos están previstos?',
          'Inventario y catálogo digital están en la hoja de ruta. No están disponibles en esta entrega.',
        ],
        [
          '¿El registro habilita mi empresa?',
          'No. El modo demostrativo conserva los datos solo mientras completas el flujo. No crea una empresa real ni habilita el panel.',
        ],
      ].map(([q, a]) => (
        <details key={q}>
          <summary>
            {q}
            <Plus size={18} />
          </summary>
          <p>{a}</p>
        </details>
      ))}
    </section>
  );
}
export function FinalCTA() {
  return (
    <section className="nx-final nx-wrap">
      <h2>El siguiente paso para conectar tu negocio comienza aquí.</h2>
      <RegisterLink />
    </section>
  );
}
