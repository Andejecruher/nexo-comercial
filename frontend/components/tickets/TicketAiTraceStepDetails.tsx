import { Brain, ChevronRight, Copy } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { TicketTraceRun, TicketTraceStep, TraceJson } from '@/lib/tickets/ai-traces-api';

const roleLabels = new Map([
  ['user', 'Usuario'],
  ['system', 'Sistema'],
  ['assistant', 'Asistente'],
  ['tool', 'Herramienta'],
  ['developer', 'Desarrollador'],
]);

const textClass = 'whitespace-pre-wrap [overflow-wrap:anywhere] text-sm';
const tabClass = 'min-h-11 flex-none px-3 text-xs transition-none';
const panelClass =
  'min-w-0 space-y-3 rounded-sm pt-2 focus-visible:outline-2 focus-visible:outline-ring';

export function TraceText({ children }: { children: string }) {
  return <p className={textClass}>{children}</p>;
}

function Unavailable({ children }: { children: string }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

function TraceJsonSection({ title, value }: { title: string; value?: TraceJson }) {
  const headingId = useId();
  const [notice, setNotice] = useState('');
  const [copying, setCopying] = useState(false);
  const json = value == null ? undefined : JSON.stringify(value, undefined, 2);

  async function copy() {
    if (json === undefined) return;
    setNotice('');
    setCopying(true);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(json);
      setNotice('JSON copiado.');
    } catch {
      setNotice('No se pudo copiar. Selecciona el JSON para copiarlo manualmente.');
    } finally {
      setCopying(false);
    }
  }

  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h4 id={headingId} className="text-xs font-medium">
          {title}
        </h4>
        {json !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11"
            disabled={copying}
            onClick={() => void copy()}
          >
            <Copy aria-hidden="true" />
            Copiar JSON
          </Button>
        )}
      </div>
      {json === undefined ? (
        <Unavailable>No se registró este JSON.</Unavailable>
      ) : (
        <>
          <pre
            tabIndex={0}
            aria-labelledby={headingId}
            className="max-h-72 overflow-x-auto overflow-y-auto rounded-md border bg-muted/40 p-3 text-xs focus-visible:outline-2 focus-visible:outline-ring"
          >
            <code>{json}</code>
          </pre>
          <p role="status" className={notice ? 'text-xs text-muted-foreground' : 'sr-only'}>
            {notice}
          </p>
        </>
      )}
    </section>
  );
}

export function TicketAiTraceToolDetails({ step }: { step: TicketTraceStep }) {
  return (
    <div className="grid min-w-0 gap-4">
      <TraceJsonSection title="Argumentos enviados por la IA" value={step.metadata?.input} />
      <TraceJsonSection
        title="Resultado devuelto por la herramienta"
        value={step.metadata?.output}
      />
    </div>
  );
}

export function TicketAiTraceLlmDetails({
  step,
  promptSnapshot,
}: {
  step: TicketTraceStep;
  promptSnapshot: TicketTraceRun['promptSnapshot'];
}) {
  const { messagesSent, toolsOffered, reasoning, assistantText, toolCallsRequested } =
    step.metadata ?? {};
  return (
    <Tabs defaultValue="sent" className="min-w-0">
      <TabsList
        aria-label="Detalle de la llamada al modelo"
        className="h-auto w-full flex-wrap justify-start gap-1"
      >
        <TabsTrigger value="sent" className={tabClass}>
          Enviado al agente
        </TabsTrigger>
        <TabsTrigger value="reasoning" className={tabClass}>
          <Brain aria-hidden="true" className="text-violet-700 dark:text-violet-300" />
          Razonamiento
        </TabsTrigger>
        <TabsTrigger value="output" className={tabClass}>
          Salida del LLM
        </TabsTrigger>
      </TabsList>
      <TabsContent value="sent" className={panelClass}>
        <details className="group rounded-md border bg-muted/25 px-2">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open:rotate-90" />
            Instrucciones del sistema
          </summary>
          <div className="border-t py-2">
            {promptSnapshot ? (
              <TraceText>{promptSnapshot}</TraceText>
            ) : (
              <Unavailable>No se guardaron las instrucciones del sistema.</Unavailable>
            )}
          </div>
        </details>
        <section aria-label="Mensajes enviados">
          <h4 className="mb-1 text-xs font-medium">Mensajes enviados</h4>
          {messagesSent?.length ? (
            <ol className="space-y-2 border-s ps-3">
              {messagesSent.map(({ role, contentPreview, toolCallId, toolName }, index) => (
                <li key={`${index}-${role}`} className="space-y-0.5">
                  <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    <span className="font-medium">
                      {index + 1}. {roleLabels.get(role) ?? role}
                    </span>
                    {toolName && (
                      <>
                        {' '}
                        · <span>{toolName}</span>
                      </>
                    )}
                    {toolCallId && (
                      <>
                        {' '}
                        · <code>{toolCallId}</code>
                      </>
                    )}
                  </p>
                  {contentPreview && <TraceText>{contentPreview}</TraceText>}
                </li>
              ))}
            </ol>
          ) : (
            <Unavailable>
              {messagesSent
                ? 'No se enviaron mensajes.'
                : 'No se registraron los mensajes enviados.'}
            </Unavailable>
          )}
        </section>
        <section aria-label="Herramientas ofrecidas">
          <h4 className="mb-1 text-xs font-medium">Herramientas ofrecidas</h4>
          {toolsOffered?.length ? (
            <div className="flex flex-wrap gap-1">
              {toolsOffered.map((name, index) => (
                <code
                  key={`${index}-${name}`}
                  className="max-w-full rounded-md border bg-muted/35 px-1.5 py-0.5 text-xs [overflow-wrap:anywhere]"
                >
                  {name}
                </code>
              ))}
            </div>
          ) : (
            <Unavailable>
              {toolsOffered
                ? 'No se ofrecieron herramientas.'
                : 'No se registraron las herramientas ofrecidas.'}
            </Unavailable>
          )}
        </section>
      </TabsContent>
      <TabsContent value="reasoning" className={panelClass}>
        {reasoning ? (
          <div className="flex items-start gap-2 border-s-2 border-violet-400 bg-violet-50 p-3 dark:border-violet-700 dark:bg-violet-950/25">
            <Brain
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-violet-700 dark:text-violet-300"
            />
            <TraceText>{reasoning}</TraceText>
          </div>
        ) : (
          <Unavailable>Este modelo no expone razonamiento interno</Unavailable>
        )}
      </TabsContent>
      <TabsContent value="output" className={panelClass}>
        {assistantText ? (
          <TraceText>{assistantText}</TraceText>
        ) : (
          <Unavailable>No se registró una salida de texto.</Unavailable>
        )}
        <section aria-label="Herramientas solicitadas">
          <h4 className="mb-1 text-xs font-medium">Herramientas solicitadas</h4>
          {toolCallsRequested?.length ? (
            <ul className="space-y-1 text-sm">
              {toolCallsRequested.map(({ id, name }, index) => (
                <li key={`${index}-${id}`} className="[overflow-wrap:anywhere]">
                  {name} <code className="text-xs text-muted-foreground">{id}</code>
                </li>
              ))}
            </ul>
          ) : (
            <Unavailable>
              {toolCallsRequested
                ? 'No se solicitaron herramientas.'
                : 'No se registraron las herramientas solicitadas.'}
            </Unavailable>
          )}
        </section>
      </TabsContent>
    </Tabs>
  );
}
