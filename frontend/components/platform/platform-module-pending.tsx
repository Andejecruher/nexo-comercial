import Link from 'next/link';
import { Construction } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';

/**
 * Honest placeholder for a module whose backend contract does not exist yet.
 * It never renders fixture data as if it were real.
 */
export function PlatformModulePending({
  title,
  phase,
  description,
  missing,
}: {
  title: string;
  phase: string;
  description: string;
  missing: string[];
}) {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        <Badge variant="secondary">{phase}</Badge>
        <Badge variant="outline">Pendiente de backend</Badge>
      </div>
      <Empty className="min-h-[360px] border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Construction />
          </EmptyMedia>
          <EmptyTitle>La estructura existe; el módulo todavía no</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <div className="w-full max-w-xl text-left">
            <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Falta definir e implementar
            </p>
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {missing.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <Button asChild variant="outline">
            <Link href="/platform/tenants">Administrar empresas existentes</Link>
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  );
}
