import { redirect } from 'next/navigation';

/** `/admin/indicadores` has no page of its own; keep the parent link valid. */
export default function IndicadoresIndexPage() {
  redirect('/admin/indicadores/atencion');
}
