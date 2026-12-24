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
import type { PanelUserDto } from '@/lib/shared/admin-users-api';
import {
  getCrmStageLabel,
  getLeadStatusLabel,
  getSourceChannelLabel,
} from '@/lib/shared/citizen-labels';
import { formatDateTime, formatRelativeTime } from '@/lib/shared/date-utils';
import { whatsappHref } from '@/lib/shared/phone-utils';
import { cn } from '@/lib/shared/utils';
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
  agentsMap?: ReadonlyMap<string, Pick<PanelUserDto, 'fullName' | 'email'>>;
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
  agentsMap,
}: CitizenTableProps) {
  const compact = agentsMap !== undefined;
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
      <div className="max-w-full">
        <Table
          className={compact ? 'min-w-[46rem]' : 'min-w-[1080px]'}
          containerProps={{
            className: 'overscroll-x-contain',
            ...(compact && { role: 'region', 'aria-label': 'Tabla de contactos', tabIndex: 0 }),
          }}
        >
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
              {!compact && <TableHead>Colonia</TableHead>}
              {!compact && <TableHead>Estado de seguimiento</TableHead>}
              <TableHead>Etapa</TableHead>
              {compact && <TableHead>Dueño</TableHead>}
              <TableHead>Etiquetas</TableHead>
              <TableHead>Última interacción</TableHead>
              {!compact && <TableHead>Canal</TableHead>}
              <TableHead className="text-right">Acciones</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading &&
              Array.from({ length: 5 }, (_, index) => (
                <TableRow key={index}>
                  {Array.from({ length: compact ? 8 : 10 }, (_, cell) => (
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
                const owner = citizen.assignedUserId
                  ? agentsMap?.get(citizen.assignedUserId)
                  : undefined;
                const ownerName =
                  owner?.fullName?.trim() ||
                  owner?.email ||
                  (citizen.assignedUserId ? 'Agente asignado' : 'Sin asignar');
                return (
                  <TableRow key={citizen.id}>
                    <TableCell>
                      <Checkbox
                        checked={selectedCitizenIds.includes(citizen.id)}
                        onCheckedChange={() => onToggleCitizen(citizen.id)}
                        aria-label={`Seleccionar ${fullName || citizen.phone || 'contacto sin nombre'}`}
                      />
                    </TableCell>
                    <TableCell
                      className={cn(compact && 'min-w-36 whitespace-normal wrap-anywhere')}
                    >
                      <div className="font-medium">{fullName || 'Sin nombre'}</div>
                      {citizen.email && (
                        <div className="text-xs text-muted-foreground">{citizen.email}</div>
                      )}
                      {compact && (
                        <p className="text-xs text-muted-foreground">
                          {[
                            citizen.colonia ??
                              citizen.neighborhood ??
                              citizen.municipio ??
                              citizen.codigoPostal,
                            getSourceChannelLabel(citizen.sourceChannel),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{citizen.phone}</TableCell>
                    {!compact && (
                      <>
                        <TableCell>
                          {citizen.colonia ?? citizen.neighborhood ?? '—'}
                          {(citizen.municipio || citizen.codigoPostal) && (
                            <div className="text-xs text-muted-foreground">
                              {[citizen.municipio, citizen.codigoPostal]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">
                            {getLeadStatusLabel(citizen.leadStatus)}
                          </Badge>
                        </TableCell>
                      </>
                    )}
                    <TableCell>
                      <Badge variant="outline">{getCrmStageLabel(citizen.crmStage)}</Badge>
                      {compact && (
                        <p className="mt-1 text-xs text-muted-foreground whitespace-normal">
                          {getLeadStatusLabel(citizen.leadStatus)}
                        </p>
                      )}
                    </TableCell>
                    {compact && (
                      <TableCell className="max-w-36 whitespace-normal wrap-anywhere">
                        {ownerName}
                      </TableCell>
                    )}
                    <TableCell>
                      {tags.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          {visibleTags.map((tag) => (
                            <Badge
                              key={tag.id}
                              variant="outline"
                              className={cn(
                                'px-1.5 py-0 text-xs',
                                compact && 'max-w-32 whitespace-normal wrap-anywhere',
                              )}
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
                    {!compact && <TableCell>{citizen.sourceChannel}</TableCell>}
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
