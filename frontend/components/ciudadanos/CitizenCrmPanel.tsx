'use client';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type { PanelUserDto } from '@/lib/shared/admin-users-api';
import {
  CRM_STAGES,
  CRM_STAGE_LABELS,
  UNASSIGNED_FILTER,
  type Citizen,
  type CitizenCrmStage,
  type UpdateCitizenPayload,
} from '@/lib/shared/citizens-api';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

const NOTES_MAX = 4000;

function agentLabel(agent?: PanelUserDto): string {
  if (!agent) return '';
  return (agent.fullName ?? agent.email ?? '').trim();
}

interface CitizenCrmPanelProps {
  citizen: Citizen;
  agents: PanelUserDto[];
  onSave: (payload: UpdateCitizenPayload) => Promise<boolean>;
}

export function CitizenCrmPanel({ citizen, agents, onSave }: CitizenCrmPanelProps) {
  const [stage, setStage] = useState<CitizenCrmStage>(
    (citizen.crmStage as CitizenCrmStage) ?? 'lead',
  );
  const [ownerId, setOwnerId] = useState<string>(citizen.assignedUserId ?? UNASSIGNED_FILTER);
  const [notes, setNotes] = useState<string>(citizen.notes ?? '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setStage((citizen.crmStage as CitizenCrmStage) ?? 'lead');
    setOwnerId(citizen.assignedUserId ?? UNASSIGNED_FILTER);
    setNotes(citizen.notes ?? '');
  }, [citizen.crmStage, citizen.assignedUserId, citizen.notes]);

  const baseStage = (citizen.crmStage as CitizenCrmStage) ?? 'lead';
  const dirty =
    stage !== baseStage ||
    ownerId !== (citizen.assignedUserId ?? UNASSIGNED_FILTER) ||
    notes.trim() !== (citizen.notes ?? '');

  const save = async () => {
    if (!dirty || busy) return;
    setBusy(true);

    const payload: UpdateCitizenPayload = {};
    if (stage !== baseStage) payload.crmStage = stage;
    const nextOwner = ownerId === UNASSIGNED_FILTER ? null : ownerId;
    if (nextOwner !== (citizen.assignedUserId ?? null)) payload.assignedUserId = nextOwner;
    const trimmedNotes = notes.trim();
    if (trimmedNotes !== (citizen.notes ?? '')) payload.notes = trimmedNotes;

    const ok = await onSave(payload);
    setBusy(false);
    if (ok) toast.success('Cambios de CRM guardados');
  };

  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 shadow-sm md:p-5">
      <h2 className="text-base font-black text-foreground">Datos de CRM</h2>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="crm-stage">Etapa</Label>
          <Select value={stage} onValueChange={(value) => setStage(value as CitizenCrmStage)}>
            <SelectTrigger id="crm-stage" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CRM_STAGES.map((value) => (
                <SelectItem key={value} value={value}>
                  {CRM_STAGE_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="crm-owner">Dueño / Agente</Label>
          <Select value={ownerId} onValueChange={setOwnerId}>
            <SelectTrigger id="crm-owner" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNASSIGNED_FILTER}>Sin asignar</SelectItem>
              {agents.map((agent) => (
                <SelectItem key={agent.id} value={agent.id}>
                  {agentLabel(agent)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="crm-notes">Notas internas</Label>
        <Textarea
          id="crm-notes"
          value={notes}
          maxLength={NOTES_MAX}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="Observaciones sobre el contacto (no visibles para él)"
          className="min-h-24"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {notes.length} / {NOTES_MAX}
          </span>
          <Button type="button" size="sm" disabled={!dirty || busy} onClick={() => void save()}>
            {busy ? 'Guardando…' : 'Guardar cambios'}
          </Button>
        </div>
      </div>
    </section>
  );
}
