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
import type { CitizenCrmStage, CitizenLeadStatus } from '@/lib/shared/citizens-api';
import { ChevronDown, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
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

const LEAD_STATUS_OPTIONS: Array<{ value: CitizenLeadStatus; label: string }> = [
  { value: 'new', label: 'Nuevo Reporte' },
  { value: 'contacted', label: 'En Gestión' },
  { value: 'engaged', label: 'Canalizado' },
  { value: 'converted', label: 'Caso Resuelto' },
  { value: 'unsubscribed', label: 'Sin seguimiento' },
];

const CRM_STAGE_OPTIONS: Array<{ value: CitizenCrmStage; label: string }> = [
  { value: 'lead', label: 'Lead' },
  { value: 'prospect', label: 'Prospecto' },
  { value: 'customer', label: 'Cliente' },
  { value: 'inactive', label: 'Inactivo' },
  { value: 'blocked', label: 'Bloqueado' },
];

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
  const [postalLabel, setPostalLabel] = useState<PostalArea>();

  const selectedAgent = agents.find((agent) => agent.id === assignedUserId);
  const activeFiltersCount =
    (search.trim() ? 1 : 0) +
    (phone.trim() ? 1 : 0) +
    (leadStatus ? 1 : 0) +
    (crmStage ? 1 : 0) +
    (assignedUserId ? 1 : 0) +
    (tagIds.length > 0 ? 1 : 0) +
    (asentamientoId || codigoPostal ? 1 : 0);

  const toggleTag = (tagId: string) => {
    const next = tagIds.includes(tagId) ? tagIds.filter((id) => id !== tagId) : [...tagIds, tagId];
    onTagIdsChange(next);
  };

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex min-w-0 flex-wrap items-stretch gap-3">
        <div className="relative min-w-0 grow basis-full sm:basis-[18rem]">
          <Search className="size-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            className="min-w-0 pl-9"
            placeholder="Buscar por nombre, email o teléfono"
          />
        </div>

        <Select
          value={leadStatus ?? 'all'}
          onValueChange={(value) =>
            onLeadStatusChange(value === 'all' ? undefined : (value as CitizenLeadStatus))
          }
        >
          <SelectTrigger className="w-full min-w-0 grow basis-full sm:basis-40 sm:max-w-56">
            <SelectValue placeholder="Estado de seguimiento" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos los estatus</SelectItem>
            {LEAD_STATUS_OPTIONS.map((status) => (
              <SelectItem key={status.value} value={status.value}>
                {status.label}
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
          <SelectTrigger className="w-full min-w-0 grow basis-full sm:basis-36 sm:max-w-48">
            <SelectValue placeholder="Etapa" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todas las etapas</SelectItem>
            {CRM_STAGE_OPTIONS.map((stage) => (
              <SelectItem key={stage.value} value={stage.value}>
                {stage.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={assignedUserId ?? 'all'}
          onValueChange={(value) => onAssignedUserIdChange(value === 'all' ? undefined : value)}
        >
          <SelectTrigger className="w-full min-w-0 grow basis-full sm:basis-40 sm:max-w-56">
            <SelectValue placeholder="Dueño" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos los dueños</SelectItem>
            <SelectItem value="unassigned">Sin asignar</SelectItem>
            {agents.map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                {agentLabel(agent)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              className="w-full min-w-0 gap-2 grow basis-full sm:w-auto sm:grow-0"
            >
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

        {(can('campanas_whatsapp.create') || can('plantillas.view')) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                className="ml-auto w-full gap-2 border-primary bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary sm:w-auto"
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

      <details className="rounded-md border px-3">
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">
          Filtrar por código postal o colonia
        </summary>
        <div className="pb-3">
          <PostalAreaPicker
            onSelect={(area) => {
              setPostalLabel(area);
              onPostalAreaChange(area);
            }}
          />
        </div>
      </details>

      {activeFiltersCount > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {search.trim() && <Badge variant="secondary">Búsqueda: {search.trim()}</Badge>}
          {phone.trim() && <Badge variant="secondary">Tel: {phone.trim()}</Badge>}
          {leadStatus && (
            <Badge variant="secondary">
              Estado:{' '}
              {LEAD_STATUS_OPTIONS.find((item) => item.value === leadStatus)?.label ?? leadStatus}
            </Badge>
          )}
          {crmStage && (
            <Badge variant="secondary">
              Etapa: {CRM_STAGE_OPTIONS.find((item) => item.value === crmStage)?.label ?? crmStage}
            </Badge>
          )}
          {assignedUserId && (
            <Badge variant="secondary">
              Dueño: {assignedUserId === 'unassigned' ? 'Sin asignar' : agentLabel(selectedAgent)}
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
              Colonia: {postalLabel?.id === asentamientoId ? postalLabel.label : 'Seleccionada'}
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
