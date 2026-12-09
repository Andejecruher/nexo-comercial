import {
  LayoutDashboard,
  MessageCircle,
  UsersRound,
  Megaphone,
  CalendarDays,
  PanelLeft,
  ChevronRight,
  Bell,
  ChartNoAxesCombined,
  TrendingUp,
} from 'lucide-react';
import { Mark } from './navigation';
import { activity, conversations } from '@/lib/shared/product-demo';
export function ProductPreview() {
  return (
    <section id="producto" className="nx-wrap nx-preview">
      <div className="nx-frame">
        <div className="nx-window">
          <div className="nx-dots">
            <i />
            <i />
            <i />
          </div>
          <span>VISTA PREVIA DEL PRODUCTO</span>
          <small>
            <i /> Datos demostrativos
          </small>
        </div>
        <div className="nx-screen">
          <aside>
            <div className="nx-side-brand">
              <Mark size={20} /> Nexo Comercial
            </div>
            <label>ESPACIO DE TRABAJO</label>
            {[
              [LayoutDashboard, 'Vista general'],
              [MessageCircle, 'Conversaciones'],
              [UsersRound, 'Contactos'],
              [Megaphone, 'Campañas'],
              [ChartNoAxesCombined, 'Analítica'],
            ].map(([Icon, name], i) => {
              const I = Icon as typeof LayoutDashboard;
              return (
                <div className={'nx-side-item ' + (!i ? 'active' : '')} key={String(name)}>
                  <I size={15} />
                  {String(name)}
                </div>
              );
            })}
          </aside>
          <div className="nx-board">
            <div className="nx-crumb">
              <PanelLeft size={15} /> Espacio de trabajo <ChevronRight size={12} />{' '}
              <b>Vista general</b>
              <Bell className="push" size={15} />
              <span className="nx-avatar">NC</span>
            </div>
            <div className="nx-boardbody">
              <div className="nx-board-title">
                <div>
                  <span className="nx-overline">PANEL COMERCIAL</span>
                  <h3>Resumen de actividad</h3>
                </div>
                <span className="nx-date">
                  <CalendarDays size={13} /> Últimos 7 días
                </span>
              </div>
              <div className="nx-metrics">
                {[
                  [MessageCircle, 'Conversaciones', '248'],
                  [UsersRound, 'Contactos activos', '1.284'],
                  [Megaphone, 'Campañas activas', '12'],
                ].map(([Icon, name, n]) => {
                  const I = Icon as typeof MessageCircle;
                  return (
                    <div key={String(name)}>
                      <I size={17} />
                      <span>{String(name)}</span>
                      <strong>{String(n)}</strong>
                    </div>
                  );
                })}
              </div>
              <div className="nx-charts">
                <div>
                  <b>Actividad comercial</b>
                  <TrendingUp size={15} />
                  <div className="nx-bars" aria-label="Actividad de muestra">
                    {activity.map((v, i) => (
                      <i key={i} style={{ height: v + 'px' }} />
                    ))}
                  </div>
                </div>
                <div>
                  <b>Conversaciones recientes</b>
                  {conversations.map(([a, n, msg, t]) => (
                    <div key={n} className="nx-convo">
                      <span>{a}</span>
                      <div>
                        <b>{n}</b>
                        <small>{msg}</small>
                      </div>
                      <time>{t}</time>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
