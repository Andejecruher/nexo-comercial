import { redirect } from 'next/navigation';

export default function HomePage() {
  if (process.env.NEXO_SAAS_DEV_ENTRY === 'true') redirect('/saas');
  redirect('/admin');
}
