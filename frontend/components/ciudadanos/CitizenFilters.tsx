'use client';

import { PostalAreaPicker, type PostalArea } from '@/components/shared/catalogs/PostalAreaPicker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { usePermissions } from '@/hooks/shared/usePermissions';
import type { PanelUserDto } from '@/lib/shared/admin-users-api';
import type { Tag } from '@/lib/shared/catalog-api';
import {
  getCrmStageLabel,
  getLeadStatusLabel,
  LEAD_STATUS_LABELS,
} from '@/lib/shared/citizen-labels';
import {
  CRM_STAGES,
  type CitizenCrmStage,
  type CitizenLeadStatus,
} from '@/lib/shared/citizens-api';
import { ChevronDown, MapPin, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';
import { campaignUrl, WhatsAppIcon } from '@/components/ciudadanos/citizen-whatsapp-actions';

interface CitizenFiltersProps {
  search: string;
  phone: string;
  leadStatus?: CitizenLeadStatus;
  crmStage?: CitizenCrmStage;
  assignedUserId?: string;
  tagIds?: string[];
  asentamientoId?: string;
  codigoPostal?: string;
  selectedCitizenIds?: string[];
  tags: Tag[];
  agents: PanelUserDto[];
  onSearchChange: (value: string) => void;
  onLeadStatusChange: (value?: CitizenLeadStatus) => void;
  onCrmStageChange: (value?: CitizenCrmStage) => void;
  onAssignedUserIdChange: (value?: string) => void;
  onTagIdsChange: (value: string[]) => void;
  onPostalAreaChange: (area?: PostalArea) => void;
  onClear: () => void;
}

const filterControl = 'w-fit min-h-11 min-w-0 max-w-full sm:min-h-9';
const AGENT_LABEL_MAX = 40;

function agentLabel(agent?: PanelUserDto): string {
  if (!agent) return '';
  const label = (agent.fullName ?? agent.email ?? '').trim();
  return label.length > AGENT_LABEL_MAX ? `${label.slice(0, AGENT_LABEL_MAX - 1)}…` : label;
}

export function CitizenFilters({
  search,
  phone,
  leadStatus,
  crmStage,
  assignedUserId,
  tagIds = [],
  asentamientoId,
  codigoPostal,
  selectedCitizenIds = [],
  tags,
  agents,
  onSearchChange,
  onLeadStatusChange,
  onCrmStageChange,
  onAssignedUserIdChange,
  onTagIdsChange,
  onPostalAreaChange,
  onClear,
}: CitizenFiltersProps) {
  const { can } = usePermissions();
  const [locationOpen, setLocationOpen] = useState(false);
  const [postalLabel, setPostalLabel] = useState<PostalArea>();
  const locationId = useId();

  const selectedAgent = agents.find((agent) => agent.id === assignedUserId);
  const locationFilterCount = Number(Boolean(asentamientoId)) + Number(Boolean(codigoPostal));
  const activeFiltersCount =
    (search.trim() ? 1 : 0) +
    (phone.trim() ? 1 : 0) +
    (leadStatus ? 1 : 0) +
    (crmStage ? 1 : 0) +
    (assignedUserId ? 1 : 0) +
    (tagIds.length > 0 ? 1 : 0) +
    locationFilterCount;

  const toggleTag = (tagId: string) => {
    const next = tagIds.includes(tagId) ? tagIds.filter((id) => id !== tagId) : [...tagIds, tagId];
    onTagIdsChange(next);
  };

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="relative min-w-0 grow basis-full sm:basis-56">
          <Search className="size-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            className="min-h-11 min-w-0 pl-9 sm:min-h-9"
            aria-label="Buscar contactos"
            placeholder="Nombre, correo o teléfono"
          />
        </div>

        <Select
          value={leadStatus ?? 'all'}
          onValueChange={(value) =>
            onLeadStatusChange(value === 'all' ? undefined : (value as CitizenLeadStatus))
          }
        >
          <SelectTrigger aria-label="Estatus de seguimiento" className={filterControl}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Estatus: todos</SelectItem>
            {Object.entries(LEAD_STATUS_LABELS).map(([status, label]) => (
              <SelectItem key={status} value={status}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={crmStage ?? 'all'}
          onValueChange={(value) =>
            onCrmStageChange(value === 'all' ? undefined : (value as CitizenCrmStage))
          }
        >
          <SelectTrigger aria-label="Etapa" className={filterControl}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Etapa: todas</SelectItem>
            {CRM_STAGES.map((stage) => (
              <SelectItem key={stage} value={stage}>
                {getCrmStageLabel(stage)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={assignedUserId ?? 'all'}
          onValueChange={(value) => onAssignedUserIdChange(value === 'all' ? undefined : value)}
        >
          <SelectTrigger aria-label="Dueño" className={`${filterControl} sm:max-w-44`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Dueño: todos</SelectItem>
            <SelectItem value="unassigned">Sin asignar</SelectItem>
            {assignedUserId && assignedUserId !== 'unassigned' && !selectedAgent && (
              <SelectItem value={assignedUserId}>Agente asignado</SelectItem>
            )}
            {agents.map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                {agentLabel(agent)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className={filterControl}>
              Etiquetas {tagIds.length > 0 ? `(${tagIds.length})` : ''}
              <ChevronDown className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
            {tags.length === 0 ? (
              <div className="px-3 py-2 text-sm text-muted-foreground">Sin etiquetas</div>
            ) : (
              tags.map((tag) => (
                <DropdownMenuCheckboxItem
                  key={tag.id}
                  checked={tagIds.includes(tag.id)}
                  onCheckedChange={() => toggleTag(tag.id)}
                  onSelect={(event) => event.preventDefault()}
                >
                  {tag.name}
                </DropdownMenuCheckboxItem>
              ))
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <Button
          type="button"
          variant="outline"
          className={filterControl}
          aria-expanded={locationOpen}
          aria-controls={locationId}
          onClick={() => setLocationOpen((open) => !open)}
        >
          <MapPin aria-hidden="true" />
          Filtros de ubicación{locationFilterCount > 0 ? ` (${locationFilterCount})` : ''}
        </Button>

        {(can('campanas_whatsapp.create') || can('plantillas.view')) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                className="min-h-11 gap-2 border-primary bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary sm:ml-auto sm:min-h-9"
              >
                <WhatsAppIcon className="size-4" />
                Acciones WhatsApp
                <ChevronDown className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {can('campanas_whatsapp.create') && can('plantillas.view') && (
                <DropdownMenuItem asChild disabled={selectedCitizenIds.length === 0}>
                  <Link href={selectedCitizenIds.length ? campaignUrl(selectedCitizenIds) : '#'}>
                    Crear Campaña ({selectedCitizenIds.length})
                  </Link>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div id={locationId} hidden={!locationOpen} className="rounded-md border p-3">
        <PostalAreaPicker
          layout="filter"
          activeArea={
            asentamientoId
              ? {
                  kind: 'asentamientoId',
                  id: asentamientoId,
                  label:
                    postalLabel?.id === asentamientoId ? postalLabel.label : 'Colonia seleccionada',
                }
              : codigoPostal
                ? { kind: 'codigoPostal', id: codigoPostal, label: codigoPostal }
                : undefined
          }
          onSelect={(area) => {
            setPostalLabel(area);
            onPostalAreaChange(area);
          }}
        />
      </div>

      {activeFiltersCount > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {search.trim() && <Badge variant="secondary">Búsqueda: {search.trim()}</Badge>}
          {phone.trim() && <Badge variant="secondary">Tel: {phone.trim()}</Badge>}
          {leadStatus && (
            <Badge variant="secondary">Estatus: {getLeadStatusLabel(leadStatus)}</Badge>
          )}
          {crmStage && <Badge variant="secondary">Etapa: {getCrmStageLabel(crmStage)}</Badge>}
          {assignedUserId && (
            <Badge variant="secondary">
              Dueño:{' '}
              {assignedUserId === 'unassigned'
                ? 'Sin asignar'
                : agentLabel(selectedAgent) || 'Agente asignado'}
            </Badge>
          )}
          {tagIds.length > 0 &&
            tagIds.map((tagId) => (
              <Badge key={tagId} variant="secondary">
                {tags.find((tag) => tag.id === tagId)?.name ?? tagId}
              </Badge>
            ))}
          {codigoPostal && <Badge variant="secondary">CP: {codigoPostal}</Badge>}
          {asentamientoId && (
            <Badge variant="secondary">
              Colonia:{' '}
              {postalLabel?.id === asentamientoId ? postalLabel.label : 'Colonia seleccionada'}
            </Badge>
          )}
          {(codigoPostal || asentamientoId) && (
            <Button type="button" variant="ghost" size="sm" onClick={() => onPostalAreaChange()}>
              Quitar filtro postal
            </Button>
          )}
          <Button variant="ghost" size="sm" className="gap-1" onClick={onClear}>
            <X className="size-3.5" />
            Limpiar filtros
          </Button>
        </div>
      )}
    </div>
  );
}
