import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { ShieldAlert } from 'lucide-react';

export function AccessDeniedState({
  onRetry,
  title = 'No tenés acceso a esta sección',
  description = 'Tu usuario no cuenta con los permisos necesarios para consultar o modificar accesos.',
  action,
}: {
  onRetry?: () => void;
  title?: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <Empty className="min-h-[320px]">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ShieldAlert />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {(onRetry || action) && (
        <EmptyContent>
          {action}
          {onRetry && (
            <Button variant="outline" onClick={onRetry}>
              Reintentar
            </Button>
          )}
        </EmptyContent>
      )}
    </Empty>
  );
}
