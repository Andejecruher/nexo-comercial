'use client';

import { useState, type ReactNode } from 'react';
import { TicketAiTraces } from '@/components/tickets/TicketAiTraces';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTenant } from '@/hooks/shared/useTenant';

export function TicketActivityTabs({
  ticketId,
  aiTraceTenantId,
  children,
}: {
  ticketId: string;
  aiTraceTenantId?: string;
  children: ReactNode;
}) {
  const { activeTenant } = useTenant();
  const canViewTraces = Boolean(aiTraceTenantId && activeTenant?.tenant.id === aiTraceTenantId);
  const [tab, setTab] = useState('messages');
  if (!canViewTraces && tab !== 'messages') setTab('messages');

  return (
    <Tabs
      value={tab}
      onValueChange={setTab}
      activationMode="manual"
      className="min-h-0 min-w-0 flex-1"
    >
      {canViewTraces && (
        <TabsList aria-label="Actividad del ticket" className="h-auto min-h-11 shrink-0">
          <TabsTrigger value="messages" className="min-h-11 px-3">
            Mensajes
          </TabsTrigger>
          <TabsTrigger value="traces" className="min-h-11 px-3">
            Trazas de IA
          </TabsTrigger>
        </TabsList>
      )}
      <TabsContent
        value="messages"
        forceMount
        {...(!canViewTraces && {
          role: undefined,
          'aria-labelledby': undefined,
          tabIndex: undefined,
        })}
        className="flex min-h-0 min-w-0 flex-col overflow-hidden data-[state=inactive]:hidden"
      >
        {children}
      </TabsContent>
      {canViewTraces && (
        <TabsContent
          value="traces"
          className="min-h-0 overflow-y-auto overscroll-contain focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <TicketAiTraces key={`${aiTraceTenantId}:${ticketId}`} ticketId={ticketId} />
        </TabsContent>
      )}
    </Tabs>
  );
}
