import {
  ArrowRight,
  ArrowRightLeft,
  Bot,
  ChevronRight,
  GitBranch,
  Globe,
  Shield,
  Sparkles,
  User,
  Wrench,
} from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import {
  TicketAiTraceLlmDetails,
  TicketAiTraceToolDetails,
  TraceText,
} from '@/components/tickets/TicketAiTraceStepDetails';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/shared/utils';
import type {
  TicketTraceRun,
  TicketTraceStep,
  TraceDeliveryStatus,
  TraceJson,
} from '@/lib/tickets/ai-traces-api';

const dateFormat = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
const numberFormat = new Intl.NumberFormat('es-MX');
const routingLabels = new Map([
  ['keyword_match', 'por palabra clave'],
  ['default_topic', 'predeterminado'],
  ['first_active', 'primer tópico activo'],
  ['explicit_preference', 'preferencia explícita'],
  ['fsm_registering', 'flujo de registro'],
]);
const terminationLabels = new Map([
  ['max_steps', 'Límite de pasos'],
  ['blocked_state', 'Estado bloqueado'],
  ['guardrail', 'Control de seguridad'],
  ['aborted', 'Interrumpida'],
]);
const categoryStyles = {
  user: {
    icon: User,
    color: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
  },
  routing: {
    icon: GitBranch,
    color: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  },
  llm: {
    icon: Sparkles,
    color: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200',
  },
  tool: {
    icon: Wrench,
    color: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  },
  state: {
    icon: ArrowRightLeft,
    color: 'bg-teal-100 text-teal-900 dark:bg-teal-950 dark:text-teal-200',
  },
  outbound: {
    icon: Bot,
    color: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200',
  },
  other: { icon: Shield, color: 'bg-muted text-foreground' },
};
type Category = keyof typeof categoryStyles;
type StepCategory = Exclude<Category, 'user'>;
type Tone = 'neutral' | 'success' | 'warning' | 'danger';
const badgeStyles: Record<Tone, string> = {
  neutral: 'border-border bg-muted/40 text-foreground',
  success:
    'border-green-200 bg-green-50 text-green-900 dark:border-green-800 dark:bg-green-950 dark:text-green-200',
  warning:
    'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
  danger:
    'border-red-200 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
};
const deliveryLabels = new Map<TraceDeliveryStatus, [string, Tone]>([
  ['sent', ['Enviado', 'success']],
  ['delivered', ['Entregado', 'success']],
  ['read', ['Leído', 'success']],
  ['failed', ['Fallido', 'danger']],
  ['pending', ['En cola', 'warning']],
  ['uncertain', ['Sin confirmar', 'warning']],
]);
const filters = [
  { id: 'all', label: 'Todo' },
  { id: 'llm', label: 'LLM' },
  { id: 'tool', label: 'Tools' },
  { id: 'state', label: 'Estado' },
  { id: 'errors', label: 'Errores' },
] as const;
type Filter = (typeof filters)[number]['id'];

function categoryOf(step: TicketTraceStep): StepCategory {
  switch (step.stepType) {
    case 'routing':
      return 'routing';
    case 'llm_call':
      return 'llm';
    case 'tool_call':
    case 'tool_rejected':
      return 'tool';
    case 'state_transition':
      return 'state';
    case 'outbound':
      return 'outbound';
    default:
      return 'other';
  }
}

function isError(step: TicketTraceStep) {
  return ['error', 'failed', 'blocked'].includes(step.status) || step.stepType === 'tool_rejected';
}

function runStatus(run: TicketTraceRun): [string, Tone] {
  if (run.status === 'failed' || run.status === 'error') return ['Error', 'danger'];
  if (run.status === 'escalated' || run.terminationCode === 'handoff')
    return ['Escalado', 'warning'];
  if (run.status === 'completed') return ['Completado', 'success'];
  if (run.status === 'running') return ['En curso', 'neutral'];
  if (run.status === 'skipped') return ['Omitido', 'neutral'];
  return ['Estado desconocido', 'neutral'];
}

function deliveryStatus(run: TicketTraceRun): TraceDeliveryStatus | undefined {
  if (run.deliveryStatus !== undefined) return run.deliveryStatus ?? undefined;
  // Las trazas anteriores solo registraban el encolado; no prueban el envío.
  return run.steps.some(
    (step) => step.stepType === 'outbound' && step.name === 'enqueued' && step.status === 'ok',
  )
    ? 'pending'
    : undefined;
}

function text(value: TraceJson | undefined) {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function number(value: TraceJson | undefined) {
  return typeof value === 'number' ? numberFormat.format(value) : undefined;
}

function ms(value: number | null | undefined) {
  return value == null ? undefined : `${numberFormat.format(value)} ms`;
}

function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: Tone }) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-xs font-medium',
        badgeStyles[tone],
      )}
    >
      {children}
    </span>
  );
}

function DeliveryBadge({ status }: { status?: TraceDeliveryStatus }) {
  const [label, tone] = (status && deliveryLabels.get(status)) || [
    'Sin datos de entrega',
    'neutral',
  ];
  return <Badge tone={tone}>WhatsApp: {label}</Badge>;
}

function TimelineItem({
  category,
  external = false,
  children,
}: {
  category: Category;
  external?: boolean;
  children: ReactNode;
}) {
  const { icon: Icon, color } = categoryStyles[category];
  const Marker = external ? Globe : Icon;
  return (
    <li data-category={category} className="relative min-w-0 ps-10 [overflow-wrap:anywhere]">
      <span
        className={cn(
          'absolute start-0 top-1 flex size-7 items-center justify-center rounded-full',
          color,
        )}
      >
        <Marker aria-hidden="true" className="size-4" />
      </span>
      {children}
    </li>
  );
}

function DetailDisclosure({
  category,
  title,
  open,
  onToggle,
  children,
}: {
  category: 'llm' | 'tool';
  title: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        'min-w-0 rounded-md border border-s-2 bg-background/60',
        category === 'llm'
          ? 'border-s-indigo-500 dark:border-s-indigo-400'
          : 'border-s-amber-500 dark:border-s-amber-400',
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        className="flex min-h-11 w-full cursor-pointer items-start gap-1.5 rounded-md px-2.5 py-2 text-start focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn('mt-0.5 size-4 shrink-0', open && 'rotate-90')}
        />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
          {title}
        </span>
      </button>
      <div id={id} hidden={!open} className="min-w-0 border-t p-2.5">
        {open && children}
      </div>
    </div>
  );
}

function stateSnapshot(value: TraceJson | undefined) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'No registrado';
  const mode = text(value.attendanceMode);
  const modeLabel =
    mode?.toLowerCase() === 'human' ? 'Humano' : mode?.toLowerCase() === 'bot' ? 'Bot' : mode;
  const botFlag =
    typeof value.botEnabled === 'boolean'
      ? `Bot activo: ${value.botEnabled ? 'Sí' : 'No'}`
      : undefined;
  const department = text(value.departmentSlug);
  return (
    [text(value.flowState), modeLabel, department && `Departamento: ${department}`, botFlag]
      .filter(Boolean)
      .join(' · ') || 'No registrado'
  );
}

function StepRow({
  run,
  step,
  iteration,
  open,
  onToggle,
}: {
  run: TicketTraceRun;
  step: TicketTraceStep;
  iteration?: number;
  open: boolean;
  onToggle: () => void;
}) {
  const metadata = step.metadata ?? {};
  const category = categoryOf(step);
  const duration = ms(step.durationMs);
  const blocked = step.stepType === 'tool_rejected' || step.status === 'blocked';
  const error = isError(step);
  const mark = blocked ? (
    <Badge tone="warning">Bloqueada</Badge>
  ) : error ? (
    <Badge tone="danger">Error</Badge>
  ) : undefined;
  const rowMeta = 'text-xs text-muted-foreground tabular-nums';

  if (category === 'routing') {
    const topic = text(metadata.topicSlug) ?? run.topicSlug;
    const reason = text(metadata.routingReason) ?? run.routingReason;
    const prompt = number(metadata.promptVersion);
    return (
      <TimelineItem category="routing">
        <p className="mt-1 inline-block max-w-full rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
          {[
            topic && `Tópico ${topic}`,
            reason && (routingLabels.get(reason) ?? reason),
            prompt && `Prompt v${prompt}`,
          ]
            .filter(Boolean)
            .join(' · ') || 'Sin detalle de enrutamiento'}
        </p>
      </TimelineItem>
    );
  }

  if (category === 'llm') {
    const model = text(metadata.reportedModel) ?? text(metadata.requestedModel) ?? run.model;
    const finishReason = text(metadata.finishReason);
    const tokens = number(metadata.totalTokens);
    const input = number(metadata.inputTokens);
    const output = number(metadata.outputTokens);
    const tokenParts = [input && `Entrada: ${input}`, output && `Salida: ${output}`]
      .filter(Boolean)
      .join(' · ');
    return (
      <TimelineItem category="llm">
        <DetailDisclosure
          category="llm"
          open={open}
          onToggle={onToggle}
          title={
            <>
              <span className="font-semibold">LLM #{iteration}</span>
              <span className="sr-only">Llamada al modelo</span>
              {mark ?? (step.status === 'skipped' && <Badge>Omitida</Badge>)}
              {model && <span className={rowMeta}>Modelo: {model}</span>}
              {tokens && <span className={rowMeta}>{tokens} tokens</span>}
              {tokenParts && <span className={rowMeta}>{tokenParts}</span>}
              {duration && <span className={rowMeta}>{duration}</span>}
              {finishReason && (
                <span className={rowMeta}>Motivo de finalización: {finishReason}</span>
              )}
            </>
          }
        >
          <TicketAiTraceLlmDetails step={step} promptSnapshot={run.promptSnapshot} />
        </DetailDisclosure>
      </TimelineItem>
    );
  }

  if (category === 'tool') {
    const external = metadata.toolKind === 'external';
    const http = [text(metadata.httpMethod), number(metadata.httpStatus)].filter(Boolean).join(' ');
    const reason = text(metadata.rejectionReason) ?? text(metadata.errorCategory);
    return (
      <TimelineItem category="tool" external={external}>
        <DetailDisclosure
          category="tool"
          open={open}
          onToggle={onToggle}
          title={
            <>
              <span className="font-semibold">
                {text(metadata.toolName) ?? step.name ?? 'Herramienta'}
              </span>
              {mark ??
                (step.status === 'ok' || step.status === 'completed' ? (
                  <Badge tone="success">OK</Badge>
                ) : (
                  <Badge>{step.status === 'skipped' ? 'Omitida' : 'Estado desconocido'}</Badge>
                ))}
              {http && <span className={rowMeta}>HTTP {http}</span>}
              {duration && <span className={rowMeta}>{duration}</span>}
              {reason && <span className={rowMeta}>Motivo: {reason}</span>}
            </>
          }
        >
          <TicketAiTraceToolDetails step={step} />
        </DetailDisclosure>
      </TimelineItem>
    );
  }

  if (category === 'state') {
    return (
      <TimelineItem category="state">
        <div className="space-y-2 rounded-md border border-teal-200 bg-teal-50 px-3 py-2 dark:border-teal-800 dark:bg-teal-950/40">
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
            <span className="font-semibold">Cambio de estado</span>
            {mark ?? (metadata.confirmed === false && <Badge>No confirmado</Badge>)}
            {step.name && step.name !== step.stepType && (
              <span className={rowMeta}>{step.name}</span>
            )}
          </p>
          <div className="grid gap-1 text-xs @lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] @lg:items-center @lg:gap-3">
            <dl className="min-w-0">
              <dt className="font-medium text-teal-800 dark:text-teal-200">Antes</dt>
              <dd>{stateSnapshot(metadata.before)}</dd>
            </dl>
            <ArrowRight
              aria-hidden="true"
              className="size-4 rotate-90 text-teal-700 @lg:rotate-0 dark:text-teal-300"
            />
            <dl className="min-w-0">
              <dt className="font-medium text-teal-800 dark:text-teal-200">Después</dt>
              <dd>{stateSnapshot(metadata.after)}</dd>
            </dl>
          </div>
        </div>
      </TimelineItem>
    );
  }

  const reason = text(metadata.reason);
  const action = text(metadata.action);
  return (
    <TimelineItem category="other">
      <p className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-medium">
          {step.stepType === 'guardrail' ? 'Control de seguridad' : 'Paso registrado'}
        </span>
        {mark}
        {step.name && step.name !== step.stepType && <span className={rowMeta}>{step.name}</span>}
        {reason && <span className={rowMeta}>Motivo: {reason}</span>}
        {action && <span className={rowMeta}>Acción: {action}</span>}
      </p>
    </TimelineItem>
  );
}

export function TicketAiTraceRun({ run }: { run: TicketTraceRun }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [expandedSteps, setExpandedSteps] = useState<Set<string>>(() => new Set());
  const [status, tone] = runStatus(run);
  const delivery = deliveryStatus(run);
  const routing = run.steps.find((step) => step.stepType === 'routing');
  const topic = run.topicSlug ?? text(routing?.metadata?.topicSlug);
  const outboundExists = run.steps.some((step) => step.stepType === 'outbound');
  const finalMessage = run.deliveredMessage ?? run.modelResponse;
  const hasFinal = finalMessage != null || delivery !== undefined || outboundExists;
  const metrics = [
    { name: 'Duración', value: ms(run.totalDurationMs) },
    { name: 'Tokens', value: number(run.totalTokens) },
    { name: 'Entrada', value: number(run.totalInputTokens) },
    { name: 'Salida', value: number(run.totalOutputTokens) },
    {
      name: 'Herramientas',
      value: number(
        run.toolCallsCount ??
          (run.stepsTruncated
            ? undefined
            : run.steps.filter((step) => step.stepType === 'tool_call').length),
      ),
    },
  ];
  const termination = run.terminationCode && terminationLabels.get(run.terminationCode);
  const expandableSteps = run.steps.filter((step) => ['llm', 'tool'].includes(categoryOf(step)));
  const allExpanded =
    expandableSteps.length > 0 && expandableSteps.every(({ id }) => expandedSteps.has(id));
  let llmOrdinal = 0;
  const steps = run.steps
    .map((step) => ({ step, ordinal: step.stepType === 'llm_call' ? ++llmOrdinal : undefined }))
    .filter(
      ({ step }) =>
        step.stepType !== 'outbound' &&
        (filter === 'all' || (filter === 'errors' ? isError(step) : categoryOf(step) === filter)),
    );
  const showInput = filter === 'all' && run.inputMessage != null;
  const deliveryNeedsAttention = delivery === 'failed' || delivery === 'uncertain';
  const showFinal =
    hasFinal && (filter === 'all' || (filter === 'errors' && deliveryNeedsAttention));

  function toggleStep(id: string) {
    setExpandedSteps((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <details className="@container min-w-0 rounded-lg border bg-card px-3">
      <summary className="min-h-11 cursor-pointer py-3 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring [overflow-wrap:anywhere]">
        <time dateTime={run.createdAt} className="text-sm font-semibold">
          {dateFormat.format(new Date(run.createdAt))}
        </time>
        <span className="ms-2 inline-flex flex-wrap items-baseline gap-1.5 align-middle">
          <Badge tone={tone}>{status}</Badge>
          <DeliveryBadge status={delivery} />
        </span>
        <span className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
          {topic && <span>Tópico: {topic}</span>}
          <span className="text-muted-foreground">{run.model ?? run.provider}</span>
          {termination && <span className="text-xs text-muted-foreground">{termination}</span>}
        </span>
        <span className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
          {metrics.map(
            ({ name, value }) =>
              value !== undefined && (
                <span key={name}>
                  <span className="text-muted-foreground">{name}: </span>
                  <span>{value}</span>
                </span>
              ),
          )}
        </span>
      </summary>
      <div className="space-y-3 border-t py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div
            role="group"
            aria-label="Filtrar pasos de esta ejecución"
            className="flex flex-wrap gap-1"
          >
            {filters.map(({ id, label }) => (
              <Button
                key={id}
                type="button"
                variant={filter === id ? 'secondary' : 'ghost'}
                size="sm"
                className="min-h-11 transition-none"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
              >
                {label}
              </Button>
            ))}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 transition-none"
            disabled={!expandableSteps.length}
            onClick={() =>
              setExpandedSteps(
                allExpanded ? new Set() : new Set(expandableSteps.map(({ id }) => id)),
              )
            }
          >
            {allExpanded ? 'Colapsar todo' : 'Expandir todo'}
          </Button>
        </div>
        {showInput || showFinal || steps.length ? (
          <ol
            aria-label="Línea de tiempo de la ejecución"
            className="relative min-w-0 space-y-3 before:absolute before:inset-y-4 before:start-3.5 before:w-px before:bg-border"
          >
            {showInput && run.inputMessage != null && (
              <TimelineItem category="user">
                <div className="space-y-1 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 dark:border-blue-800 dark:bg-blue-950/40">
                  <p className="text-sm font-semibold">Mensaje recibido</p>
                  <TraceText>{run.inputMessage}</TraceText>
                </div>
              </TimelineItem>
            )}
            {steps.map(({ step, ordinal }) => (
              <StepRow
                key={step.id}
                run={run}
                step={step}
                iteration={step.iteration ?? ordinal}
                open={expandedSteps.has(step.id)}
                onToggle={() => toggleStep(step.id)}
              />
            ))}
            {showFinal && (
              <TimelineItem category="outbound">
                <div className="space-y-1 rounded-md border border-green-200 bg-green-50 px-3 py-2 dark:border-green-800 dark:bg-green-950/40">
                  <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
                    <span className="font-semibold">Respuesta final del bot</span>
                    <DeliveryBadge status={delivery} />
                  </p>
                  {finalMessage != null ? (
                    <>
                      {run.deliveredMessage == null && (
                        <p className="text-xs text-muted-foreground">
                          Texto generado por el modelo
                        </p>
                      )}
                      <TraceText>{finalMessage}</TraceText>
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      No se registró el texto de la respuesta.
                    </p>
                  )}
                </div>
              </TimelineItem>
            )}
          </ol>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {filter === 'all'
              ? 'No se registraron pasos para esta ejecución.'
              : 'No hay pasos para este filtro.'}
          </p>
        )}
        {run.stepsTruncated && (
          <p className="text-xs text-muted-foreground">Se muestran los primeros 100 pasos.</p>
        )}
      </div>
    </details>
  );
}
