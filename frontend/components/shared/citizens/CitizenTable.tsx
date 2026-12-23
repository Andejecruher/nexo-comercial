'use client';

import { Badge } from '@/components/ui/badge';
import { TableAction } from '@/components/ui/table-action';
import { Checkbox } from '@/components/ui/checkbox';
import { Eye, Pencil, Trash2, Users } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { TableEmptyState } from '@/components/ui/table-states';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { Citizen } from '@/lib/shared/citizens-api';
import { formatDateTime, formatRelativeTime } from '@/lib/shared/date-utils';
import { whatsappHref } from '@/lib/shared/phone-utils';
import { MessageSquare } from 'lucide-react';
export type CitizenTableRow = Citizen;
import Link from 'next/link';

interface CitizenTableProps {
  citizens: CitizenTableRow[];
  loading: boolean;
  selectedCitizenIds: string[];
  onToggleCitizen: (citizenId: string) => void;
  onToggleSelectAll: () => void;
  onEdit?: (citizen: CitizenTableRow) => void;
  onDelete?: (citizen: CitizenTableRow) => void;
  emptyMessage?: string;
}

function getLeadStatusLabel(status: string) {
  switch (status) {
    case 'new':
      return 'Nuevo Reporte';
    case 'contacted':
      return 'En Gestión';
    case 'engaged':
      return 'Canalizado';
    case 'converted':
      return 'Caso Resuelto';
    case 'unsubscribed':
      return 'Sin seguimiento';
    default:
      return status;
  }
}

function getCrmStageLabel(stage?: string) {
  switch (stage) {
    case 'lead':
      return 'Lead';
    case 'prospect':
      return 'Prospecto';
    case 'customer':
      return 'Cliente';
    case 'inactive':
      return 'Inactivo';
    case 'blocked':
      return 'Bloqueado';
    default:
      return stage || '—';
  }
}

const MAX_VISIBLE_TAGS = 2;

export function CitizenTable({
  citizens,
  loading,
  selectedCitizenIds,
  onToggleCitizen,
  onToggleSelectAll,
  onEdit,
  onDelete,
  emptyMessage = 'No hay ciudadanos para los filtros seleccionados',
}: CitizenTableProps) {
  const allSelected =
    citizens.length > 0 && citizens.every((citizen) => selectedCitizenIds.includes(citizen.id));

  if (!loading && citizens.length === 0) {
    return <TableEmptyState icon={Users} title={emptyMessage} />;
  }

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-card shadow-sm">
      <p className="border-b px-4 py-2 text-xs text-muted-foreground md:hidden">
        Desliza horizontalmente para ver todos los datos y acciones.
      </p>
      <div className="max-w-full overflow-x-auto overscroll-x-contain">
        <Table className="min-w-[1080px]">
          <TableHeader>
            <TableRow>
              <TableHead className="w-12">
                <Checkbox
                  disabled={loading || !citizens.length}
                  checked={allSelected}
                  onCheckedChange={() => onToggleSelectAll()}
                  aria-label="Seleccionar todos"
                />
              </TableHead>
              <TableHead>Contacto</TableHead>
              <TableHead>Teléfono</TableHead>
              <TableHead>Colonia</TableHead>
              <TableHead>Estado de seguimiento</TableHead>
              <TableHead>Etapa</TableHead>
              <TableHead>Etiquetas</TableHead>
              <TableHead>Última interacción</TableHead>
              <TableHead>Canal</TableHead>
              <TableHead className="text-right">Acciones</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading &&
              Array.from({ length: 5 }, (_, index) => (
                <TableRow key={index}>
                  {Array.from({ length: 10 }, (_, cell) => (
                    <TableCell key={cell}>
                      <Skeleton className="h-4 w-full max-w-32 bg-muted" />
                    </TableCell>
                  ))}
                </TableRow>
              ))}

            {!loading &&
              citizens.map((citizen) => {
                const fullName = [citizen.name, citizen.lastName].filter(Boolean).join(' ').trim();
                const tags = citizen.tags ?? [];
                const visibleTags = tags.slice(0, MAX_VISIBLE_TAGS);
                const extraTags = tags.length - visibleTags.length;
                return (
                  <TableRow key={citizen.id}>
                    <TableCell>
                      <Checkbox
                        checked={selectedCitizenIds.includes(citizen.id)}
                        onCheckedChange={() => onToggleCitizen(citizen.id)}
                        aria-label={`Seleccionar ${fullName || citizen.phone}`}
                      />
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{fullName || 'Sin nombre'}</div>
                      {citizen.email && (
                        <div className="text-xs text-muted-foreground">{citizen.email}</div>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{citizen.phone}</TableCell>
                    <TableCell>
                      {citizen.colonia ?? citizen.neighborhood ?? '—'}
                      {(citizen.municipio || citizen.codigoPostal) && (
                        <div className="text-xs text-muted-foreground">
                          {[citizen.municipio, citizen.codigoPostal].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary">{getLeadStatusLabel(citizen.leadStatus)}</Badge>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{getCrmStageLabel(citizen.crmStage)}</Badge>
                    </TableCell>
                    <TableCell>
                      {tags.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          {visibleTags.map((tag) => (
                            <Badge
                              key={tag.id}
                              variant="outline"
                              className="px-1.5 py-0 text-[10px]"
                            >
                              {tag.name}
                            </Badge>
                          ))}
                          {extraTags > 0 && (
                            <span className="text-xs text-muted-foreground">+{extraTags}</span>
                          )}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <time
                        className="text-muted-foreground"
                        title={
                          citizen.lastInteractionAt
                            ? formatDateTime(citizen.lastInteractionAt)
                            : undefined
                        }
                      >
                        {formatRelativeTime(citizen.lastInteractionAt)}
                      </time>
                    </TableCell>
                    <TableCell>{citizen.sourceChannel}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        <TableAction
                          asChild
                          label={`Ver perfil de ${fullName || citizen.phone}`}
                          touch
                        >
                          <Link href={`/admin/ciudadanos/${citizen.id}`}>
                            <Eye className="size-4" />
                          </Link>
                        </TableAction>
                        {citizen.phone && (
                          <TableAction
                            asChild
                            touch
                            label={`Enviar WhatsApp a ${fullName || citizen.phone}`}
                          >
                            <a
                              href={whatsappHref(citizen.phone)}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              <MessageSquare className="size-4" />
                            </a>
                          </TableAction>
                        )}
                        {onEdit && (
                          <TableAction
                            tone="primary"
                            touch
                            label={`Editar ${fullName || citizen.phone}`}
                            onClick={() => onEdit(citizen)}
                          >
                            <Pencil className="size-4" />
                          </TableAction>
                        )}
                        {onDelete && (
                          <TableAction
                            tone="danger"
                            touch
                            label={`Eliminar ${fullName || citizen.phone}`}
                            onClick={() => onDelete(citizen)}
                          >
                            <Trash2 className="size-4" />
                          </TableAction>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
