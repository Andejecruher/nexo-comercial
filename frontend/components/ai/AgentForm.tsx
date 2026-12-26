'use client';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import type { AiAgent, AIProvider, CreateAgentPayload } from '@/lib/shared/ai-api';
import {
  AI_PROVIDER_LABELS,
  AI_PROVIDER_MODELS,
  NVIDIA_MODEL_HELP,
} from '@/lib/ai/ai-model-config';
import { useEffect, useState } from 'react';

interface AgentFormProps {
  open: boolean;
  agent?: AiAgent;
  onClose: () => void;
  onSubmit: (payload: CreateAgentPayload) => Promise<{ success: boolean; error?: string }>;
}

type FormState = {
  slug: string;
  name: string;
  description: string;
  provider: AIProvider;
  model: string;
  temperature: string;
  maxTokens: string;
  isActive: boolean;
};

const EMPTY: FormState = {
  slug: '',
  name: '',
  description: '',
  provider: 'openai',
  model: '',
  temperature: '',
  maxTokens: '',
  isActive: true,
};

function toFormState(agent: AiAgent): FormState {
  return {
    slug: agent.slug,
    name: agent.name,
    description: agent.description ?? '',
    provider: agent.provider,
    model: agent.model,
    temperature: agent.temperature !== undefined ? String(agent.temperature) : '',
    maxTokens: agent.maxTokens !== undefined ? String(agent.maxTokens) : '',
    isActive: agent.isActive,
  };
}

export function AgentForm({ open, agent, onClose, onSubmit }: AgentFormProps) {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setForm(agent ? toFormState(agent) : EMPTY);
      setErrors({});
    }
  }, [open, agent]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const validate = (): boolean => {
    const next: Partial<Record<keyof FormState, string>> = {};
    if (!form.slug.trim()) next.slug = 'El slug es requerido';
    if (!/^[a-z0-9-_]+$/.test(form.slug.trim())) next.slug = 'Solo minúsculas, números, guiones';
    if (!form.name.trim()) next.name = 'El nombre es requerido';
    if (!form.model.trim()) next.model = 'El modelo es requerido';
    if (form.temperature !== '') {
      const t = parseFloat(form.temperature);
      if (isNaN(t) || t < 0 || t > 2) next.temperature = 'Entre 0 y 2';
    }
    if (form.maxTokens !== '') {
      const m = parseInt(form.maxTokens);
      if (isNaN(m) || m < 1) next.maxTokens = 'Debe ser un número positivo';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async () => {
    if (!validate()) return;
    setSubmitting(true);
    const payload: CreateAgentPayload = {
      slug: form.slug.trim(),
      name: form.name.trim(),
      description: form.description.trim() || undefined,
      provider: form.provider,
      model: form.model.trim(),
      temperature: form.temperature !== '' ? parseFloat(form.temperature) : undefined,
      maxTokens: form.maxTokens !== '' ? parseInt(form.maxTokens) : undefined,
      isActive: form.isActive,
    };
    const result = await onSubmit(payload);
    setSubmitting(false);
    if (result.success) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="@container/agent-form flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-2xl [&>[data-slot=dialog-close]]:top-2 [&>[data-slot=dialog-close]]:right-2 [&>[data-slot=dialog-close]]:grid [&>[data-slot=dialog-close]]:size-11 [&>[data-slot=dialog-close]]:place-items-center">
        <DialogHeader className="shrink-0 border-b px-4 pt-4 pr-14 pb-3 text-left @md/agent-form:px-6 @md/agent-form:pt-5 @md/agent-form:pr-16 @md/agent-form:pb-4">
          <DialogTitle>{agent ? 'Editar agente' : 'Nuevo agente'}</DialogTitle>
          <DialogDescription>
            Después de crear el agente, conecta sus tópicos y prompts desde su detalle y asígnalo a
            una línea con IA habilitada.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-5 overflow-y-auto overscroll-contain px-4 py-4 @md/agent-form:px-6 @md/agent-form:py-5">
          <fieldset className="min-w-0">
            <legend className="mb-3 text-sm font-semibold">Datos del agente</legend>
            <div className="grid items-start gap-4 @md/agent-form:grid-cols-2">
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="agent-name">
                  Nombre <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="agent-name"
                  value={form.name}
                  onChange={(e) => set('name', e.target.value)}
                  placeholder="Agente de atención ciudadana"
                />
                {errors.name && <p className="text-xs text-destructive">{errors.name}</p>}
              </div>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="agent-slug">
                  Slug <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="agent-slug"
                  value={form.slug}
                  onChange={(e) => set('slug', e.target.value.toLowerCase())}
                  placeholder="agente-ciudadano"
                  className="font-mono text-sm"
                />
                {errors.slug && <p className="text-xs text-destructive">{errors.slug}</p>}
              </div>
              <div className="col-span-full grid gap-1.5">
                <Label htmlFor="agent-desc">Descripción</Label>
                <Textarea
                  id="agent-desc"
                  value={form.description}
                  onChange={(e) => set('description', e.target.value)}
                  placeholder="Descripción del agente…"
                  rows={2}
                  className="resize-y"
                />
              </div>
            </div>
          </fieldset>

          <div className="border-t pt-4">
            <fieldset className="min-w-0">
              <legend className="mb-3 text-sm font-semibold">Configuración del modelo</legend>
              <div className="grid items-start gap-4 @md/agent-form:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="agent-provider">
                    Proveedor <span className="text-destructive">*</span>
                  </Label>
                  <Select
                    value={form.provider}
                    onValueChange={(v) => {
                      set('provider', v as AIProvider);
                      set('model', '');
                    }}
                  >
                    <SelectTrigger id="agent-provider" className="w-full min-w-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="openai">{AI_PROVIDER_LABELS.openai}</SelectItem>
                      <SelectItem value="anthropic">{AI_PROVIDER_LABELS.anthropic}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="agent-model">
                    Modelo <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="agent-model"
                    value={form.model}
                    list="model-suggestions"
                    onChange={(e) => set('model', e.target.value)}
                    placeholder={AI_PROVIDER_MODELS[form.provider][0]}
                    className="font-mono text-sm"
                  />
                  <datalist id="model-suggestions">
                    {AI_PROVIDER_MODELS[form.provider].map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  {errors.model && <p className="text-xs text-destructive">{errors.model}</p>}
                </div>
                {form.provider === 'openai' && (
                  <p className="col-span-full -mt-2 text-xs leading-relaxed text-muted-foreground">
                    {NVIDIA_MODEL_HELP}
                  </p>
                )}
              </div>
              <div className="mt-4 grid items-start gap-4 @xs/agent-form:grid-cols-2">
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="agent-temp" className="leading-snug">
                    Temperatura (0–2)
                  </Label>
                  <Input
                    id="agent-temp"
                    type="number"
                    min="0"
                    max="2"
                    step="0.1"
                    value={form.temperature}
                    onChange={(e) => set('temperature', e.target.value)}
                    placeholder="0.7"
                  />
                  {errors.temperature && (
                    <p className="text-xs text-destructive">{errors.temperature}</p>
                  )}
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="agent-tokens" className="leading-snug">
                    Max tokens
                  </Label>
                  <Input
                    id="agent-tokens"
                    type="number"
                    min="1"
                    value={form.maxTokens}
                    onChange={(e) => set('maxTokens', e.target.value)}
                    placeholder="2048"
                  />
                  {errors.maxTokens && (
                    <p className="text-xs text-destructive">{errors.maxTokens}</p>
                  )}
                </div>
              </div>
            </fieldset>
          </div>

          <div className="flex items-center gap-3 rounded-lg border bg-muted/40 px-3">
            <Label htmlFor="agent-active" className="min-h-11 flex-1 cursor-pointer">
              Agente activo
            </Label>
            <Switch
              id="agent-active"
              checked={form.isActive}
              onCheckedChange={(v) => set('isActive', v)}
            />
          </div>
        </div>

        <DialogFooter className="grid shrink-0 grid-cols-2 border-t px-4 py-3 @md/agent-form:flex @md/agent-form:flex-row @md/agent-form:justify-end @md/agent-form:px-6">
          <Button
            variant="outline"
            className="h-auto min-h-11"
            onClick={onClose}
            disabled={submitting}
          >
            Cancelar
          </Button>
          <Button
            className="h-auto min-h-11 whitespace-normal"
            onClick={handleSubmit}
            disabled={submitting}
          >
            {submitting ? 'Guardando…' : agent ? 'Guardar cambios' : 'Crear agente'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
