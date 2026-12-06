import type { Metadata } from 'next';

import { SaasWorkbench } from '@/features/saas/workbench';
import './workbench.css';

export const metadata: Metadata = {
  title: 'Espacio empresarial',
  robots: { index: false, follow: false },
};

export default async function SaasPage({
  searchParams,
}: {
  searchParams: Promise<{ empresa?: string }>;
}) {
  const { empresa } = await searchParams;
  const slug = typeof empresa === 'string' ? empresa : undefined;
  return <SaasWorkbench slug={slug} />;
}
