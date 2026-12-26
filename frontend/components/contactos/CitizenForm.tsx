'use client';

import { PostalAddressLookup } from '@/components/shared/catalogs/PostalAddressLookup';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { PanelUserDto } from '@/lib/shared/admin-users-api';
import { getSourceChannelLabel, SOURCE_CHANNEL_LABELS } from '@/lib/shared/citizen-labels';
import {
  citizensApi,
  CRM_STAGE_LABELS,
  CRM_STAGES,
  type Citizen,
  type CitizenCrmStage,
  type CitizenSourceChannel,
  type UpdateCitizenPayload,
} from '@/lib/shared/citizens-api';
import type { GeoAddressValue } from '@/lib/shared/geo-api';
import { useId, useState, type FormEvent } from 'react';

const NOTES_LIMIT = 4000;
const fields = ['name', 'lastName', 'email'] as const;
const addressFields = ['codigoPostal', 'estado', 'municipio', 'colonia'] as const;
const selectClass =
  'border-input bg-background w-full min-w-0 min-h-11 rounded-md border px-3 text-base shadow-xs focus-visible:outline-2 focus-visible:outline-ring sm:text-sm';

type CitizenCrmStageDraft = CitizenCrmStage | '';

interface CitizenFormDraft {
  name: string;
  lastName: string;
  phone: string;
  email: string;
  consentGiven: boolean;
  crmStage: CitizenCrmStageDraft;
  assignedUserId: string;
  notes: string;
  sourceChannel: CitizenSourceChannel;
}

function isCitizenCrmStage(value: string): value is CitizenCrmStage {
  return CRM_STAGES.some((stage) => stage === value);
}

function crmStageFromCitizen(citizen?: Citizen): CitizenCrmStageDraft {
  const match = CRM_STAGES.find((stage) => stage === citizen?.crmStage);
  if (match) return match;
  return citizen ? '' : 'lead';
}

function addressFromCitizen(citizen?: Citizen): GeoAddressValue {
  return {
    asentamientoId: citizen?.asentamientoId ?? null,
    codigoPostal: citizen?.codigoPostal ?? '',
    estado: citizen?.estado ?? '',
    municipio: citizen?.municipio ?? '',
    colonia: citizen?.colonia ?? '',
  };
}

function draftFromCitizen(citizen?: Citizen): CitizenFormDraft {
  return {
    name: citizen?.name ?? '',
    lastName: citizen?.lastName ?? '',
    phone: citizen?.phone ?? '',
    email: citizen?.email ?? '',
    consentGiven: citizen?.consentGiven ?? false,
    crmStage: crmStageFromCitizen(citizen),
    assignedUserId: citizen?.assignedUserId ?? '',
    notes: citizen?.notes ?? '',
    sourceChannel: 'manual' as CitizenSourceChannel,
  };
}

interface CitizenFormProps {
  citizen?: Citizen;
  agents: PanelUserDto[];
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onCancel: () => void;
  onSaved: (saved?: Citizen) => void;
}

export function CitizenForm({
  citizen,
  agents,
  busy,
  onBusyChange,
  onCancel,
  onSaved,
}: CitizenFormProps) {
  const id = useId();
  const [draft, setDraft] = useState(() => draftFromCitizen(citizen));
  const [address, setAddress] = useState(() => addressFromCitizen(citizen));
  const [addressEdited, setAddressEdited] = useState(false);
  const [lookupBlocked, setLookupBlocked] = useState(false);
  const [error, setError] = useState<string>();
  const saveBlocked = busy || (addressEdited && lookupBlocked);

  function setField<K extends keyof typeof draft>(field: K, value: (typeof draft)[K]) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saveBlocked) return;

    const phone = draft.phone.trim();
    const notes = draft.notes.trim();
    const assignedUserId = draft.assignedUserId || null;
    const failure = citizen
      ? 'No se pudo actualizar el contacto.'
      : 'No se pudo crear el contacto.';
    setError(undefined);
    onBusyChange(true);
    try {
      const result = citizen
        ? await update()
        : await citizensApi.create({
            phone,
            name: draft.name.trim() || undefined,
            lastName: draft.lastName.trim() || undefined,
            email: draft.email.trim() || undefined,
            sourceChannel: draft.sourceChannel,
            crmStage: draft.crmStage || undefined,
            assignedUserId,
            consentGiven: draft.consentGiven,
            notes: notes || undefined,
            asentamientoId: address.asentamientoId ?? undefined,
            codigoPostal: address.codigoPostal || undefined,
            estado: address.estado || undefined,
            municipio: address.municipio || undefined,
            colonia: address.colonia.trim() || undefined,
          });
      if (!result) {
        onSaved();
      } else if (result.ok) {
        onSaved(result.data.citizen);
      } else {
        setError(
          result.status === 409
            ? 'Ya existe un contacto con ese teléfono.'
            : result.message || failure,
        );
      }
    } catch {
      setError(failure);
    } finally {
      onBusyChange(false);
    }

    function update() {
      if (!citizen) return;
      const initial = draftFromCitizen(citizen);
      const payload: UpdateCitizenPayload = {};
      for (const field of fields) {
        if (draft[field].trim() !== initial[field]) payload[field] = draft[field].trim() || null;
      }
      if (phone !== initial.phone) payload.phone = phone;
      if (notes !== initial.notes.trim()) payload.notes = notes || null;
      if (draft.crmStage && draft.crmStage !== initial.crmStage) payload.crmStage = draft.crmStage;
      if (draft.assignedUserId !== initial.assignedUserId) payload.assignedUserId = assignedUserId;
      if (draft.consentGiven !== initial.consentGiven) payload.consentGiven = draft.consentGiven;
      const originalAddress = addressFromCitizen(citizen);
      if (
        addressEdited &&
        (address.asentamientoId !== originalAddress.asentamientoId ||
          addressFields.some((field) => address[field].trim() !== originalAddress[field]))
      ) {
        payload.asentamientoId = address.asentamientoId;
        for (const field of addressFields) payload[field] = address[field].trim() || null;
      }
      return Object.keys(payload).length ? citizensApi.update(citizen.id, payload) : undefined;
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <legend className="sr-only">Datos de contacto</legend>
        <label className="space-y-1 text-sm">
          Nombre
          <Input
            maxLength={255}
            autoComplete="given-name"
            value={draft.name}
            onChange={(event) => setField('name', event.target.value)}
          />
        </label>
        <label className="space-y-1 text-sm">
          Apellido
          <Input
            maxLength={255}
            autoComplete="family-name"
            value={draft.lastName}
            onChange={(event) => setField('lastName', event.target.value)}
          />
        </label>
        <label className="space-y-1 text-sm">
          Teléfono
          <Input
            required
            minLength={6}
            maxLength={30}
            type="tel"
            autoComplete="tel"
            value={draft.phone}
            onChange={(event) => setField('phone', event.target.value)}
          />
        </label>
        <label className="space-y-1 text-sm">
          Correo electrónico
          <Input
            type="email"
            autoComplete="email"
            value={draft.email}
            onChange={(event) => setField('email', event.target.value)}
          />
        </label>
      </fieldset>

      <fieldset disabled={busy} className="grid gap-3 border-t pt-3 sm:grid-cols-3">
        <legend className="pr-2 text-sm font-semibold">Datos del CRM</legend>
        <div className="min-w-0 space-y-1 text-sm">
          <label htmlFor={`${id}-source`}>Origen</label>
          {citizen ? (
            <Input
              id={`${id}-source`}
              readOnly
              className="min-h-11"
              value={getSourceChannelLabel(citizen.sourceChannel)}
              aria-describedby={`${id}-source-hint`}
            />
          ) : (
            <select
              id={`${id}-source`}
              className={selectClass}
              value={draft.sourceChannel}
              onChange={(event) =>
                setField('sourceChannel', event.target.value as CitizenSourceChannel)
              }
            >
              {Object.entries(SOURCE_CHANNEL_LABELS).map(([channel, label]) => (
                <option key={channel} value={channel}>
                  {label}
                </option>
              ))}
            </select>
          )}
          {citizen && (
            <p id={`${id}-source-hint`} className="text-xs text-muted-foreground">
              Se registra al crear el contacto.
            </p>
          )}
        </div>
        <label className="min-w-0 space-y-1 text-sm">
          Etapa
          <select
            className={selectClass}
            value={draft.crmStage}
            onChange={(event) => {
              const nextStage = event.target.value;
              if (nextStage === '' || isCitizenCrmStage(nextStage)) {
                setField('crmStage', nextStage);
              }
            }}
          >
            <option value="" disabled>
              Sin etapa
            </option>
            {CRM_STAGES.map((stage) => (
              <option key={stage} value={stage}>
                {CRM_STAGE_LABELS[stage]}
              </option>
            ))}
          </select>
        </label>
        <div className="min-w-0 space-y-1 text-sm">
          <label htmlFor={`${id}-owner`}>Dueño / Agente</label>
          <select
            id={`${id}-owner`}
            className={selectClass}
            aria-describedby={agents.length ? undefined : `${id}-owner-hint`}
            value={draft.assignedUserId}
            onChange={(event) => setField('assignedUserId', event.target.value)}
          >
            <option value="">Sin asignar</option>
            {citizen?.assignedUserId &&
              !agents.some((agent) => agent.id === citizen.assignedUserId) && (
                <option value={citizen.assignedUserId}>Agente asignado</option>
              )}
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.fullName?.trim() || agent.email}
              </option>
            ))}
          </select>
          {!agents.length && (
            <p id={`${id}-owner-hint`} className="text-xs text-muted-foreground">
              No hay agentes disponibles para elegir.
            </p>
          )}
        </div>
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:col-span-full">
          <input
            className="size-5 shrink-0 accent-primary"
            type="checkbox"
            checked={draft.consentGiven}
            onChange={(event) => setField('consentGiven', event.target.checked)}
          />
          Aceptó recibir mensajes de WhatsApp
        </label>
        <div className="min-w-0 space-y-1 text-sm sm:col-span-full">
          <label htmlFor={`${id}-notes`}>Notas internas</label>
          <Textarea
            id={`${id}-notes`}
            aria-describedby={`${id}-notes-hint`}
            maxLength={NOTES_LIMIT}
            rows={3}
            value={draft.notes}
            onChange={(event) => setField('notes', event.target.value)}
          />
          <p id={`${id}-notes-hint`} className="text-xs text-muted-foreground">
            Máximo 4,000 caracteres.
          </p>
        </div>
      </fieldset>

      <fieldset className="min-w-0 border-t pt-3">
        <legend className="pr-2 text-sm font-semibold">Dirección (SEPOMEX)</legend>
        <PostalAddressLookup
          value={address}
          onChange={setAddress}
          onEdit={() => setAddressEdited(true)}
          onLookupBlockedChange={setLookupBlocked}
          disabled={busy}
        />
      </fieldset>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" disabled={saveBlocked}>
          {busy ? 'Guardando…' : citizen ? 'Guardar cambios' : 'Crear contacto'}
        </Button>
      </DialogFooter>
    </form>
  );
}
