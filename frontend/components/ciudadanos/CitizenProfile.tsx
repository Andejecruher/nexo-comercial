'use client';

import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import type { Citizen } from '@/lib/shared/citizens-api';
import {
  getCrmStageLabel,
  getLeadStatusLabel,
  getSourceChannelLabel,
} from '@/lib/shared/citizen-labels';
import { formatDateTime, formatRelativeTime } from '@/lib/ciudadanos/date-utils';
import type { PanelUserDto } from '@/lib/shared/admin-users-api';
import { buildConversationsHref } from '@/lib/shared/conversations-navigation';
import { messagingApi } from '@/lib/shared/messaging-api';
import { Mail, MapPin, Phone } from 'lucide-react';
import { WhatsAppIcon } from '@/components/ciudadanos/citizen-whatsapp-actions';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

function initials(name?: string, lastName?: string) {
  const letters = [name, lastName]
    .map((part) => part?.trim()?.[0])
    .filter(Boolean)
    .join('');
  return letters.toUpperCase() || '?';
}

interface CitizenProfileProps {
  citizen: Citizen;
  agentsMap?: Map<string, PanelUserDto>;
}

export function CitizenProfile({ citizen, agentsMap }: CitizenProfileProps) {
  const router = useRouter();
  const [opening, setOpening] = useState(false);
  const fullName = [citizen.name, citizen.lastName].filter(Boolean).join(' ').trim();
  const owner = citizen.assignedUserId ? agentsMap?.get(citizen.assignedUserId) : undefined;
  const ownerLabel = owner ? (owner.fullName ?? owner.email) : undefined;

  const openConversation = async () => {
    if (opening || !citizen.phone) return;
    setOpening(true);
    try {
      const listed = await messagingApi.listConversations({ citizenId: citizen.id, limit: 20 });
      if (!listed.ok) {
        toast.error('No se pudo abrir la conversación', { description: listed.message });
        return;
      }
      let conversationId = [...listed.data.items].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      )[0]?.id;
      if (!conversationId) {
        const ensured = await messagingApi.ensureOpen(citizen.id);
        if (!ensured.ok) {
          toast.error('No se pudo abrir la conversación', { description: ensured.message });
          return;
        }
        conversationId = ensured.data.conversation.id;
      }
      router.push(buildConversationsHref({ conversationId }));
    } catch {
      toast.error('No se pudo abrir la conversación');
    } finally {
      setOpening(false);
    }
  };

  return (
    <Card>
      <CardContent className="p-5 md:p-6">
        <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
            <Avatar className="size-20 shrink-0">
              <AvatarFallback className="bg-primary/10 text-xl font-black text-primary">
                {initials(citizen.name, citizen.lastName)}
              </AvatarFallback>
            </Avatar>

            <div className="space-y-2 text-center sm:text-left">
              <h1 className="text-xl font-black uppercase leading-tight text-foreground md:text-2xl">
                {fullName || 'Sin nombre'}
              </h1>

              <div className="flex flex-col gap-1 text-sm text-muted-foreground sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4">
                {citizen.phone ? (
                  <span className="inline-flex items-center justify-center gap-1.5 sm:justify-start">
                    <Phone className="size-3.5" />
                    {citizen.phone}
                  </span>
                ) : (
                  <></>
                )}
                {citizen.email ? (
                  <span className="inline-flex items-center justify-center gap-1.5 sm:justify-start">
                    <Mail className="size-3.5" />
                    {citizen.email}
                  </span>
                ) : (
                  <></>
                )}
                {(citizen.colonia ??
                citizen.neighborhood ??
                citizen.municipio ??
                citizen.codigoPostal) ? (
                  <span className="inline-flex items-center justify-center gap-1.5 sm:justify-start">
                    <MapPin className="size-3.5" />
                    {[
                      citizen.colonia ?? citizen.neighborhood,
                      citizen.municipio,
                      citizen.codigoPostal,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                ) : (
                  <></>
                )}
              </div>

              <div className="flex flex-wrap justify-center gap-2 pt-1 sm:justify-start">
                <Badge variant={citizen.consentGiven ? 'default' : 'outline'}>
                  {citizen.consentGiven ? 'Opt-in WhatsApp' : 'Sin opt-in de WhatsApp'}
                </Badge>
                <Badge variant="secondary">Etapa: {getCrmStageLabel(citizen.crmStage)}</Badge>
                <Badge variant="secondary">
                  Seguimiento: {getLeadStatusLabel(citizen.leadStatus)}
                </Badge>
                {ownerLabel && <Badge variant="outline">Dueño: {ownerLabel}</Badge>}
                <Badge variant="outline">
                  Origen: {getSourceChannelLabel(citizen.sourceChannel)}
                </Badge>
              </div>
            </div>
          </div>

          {citizen.phone ? (
            <Button
              className="w-full gap-2 md:w-auto"
              disabled={opening}
              onClick={() => void openConversation()}
            >
              <WhatsAppIcon className="size-4" />
              {opening ? 'Abriendo…' : 'Enviar WhatsApp Directo'}
            </Button>
          ) : (
            <></>
          )}
        </div>

        <div className="mt-5 space-y-1 border-t pt-4 text-xs text-muted-foreground">
          <p>
            Registrado: {formatDateTime(citizen.createdAt)} · Actualizado:{' '}
            {formatDateTime(citizen.updatedAt)}
          </p>
          <p>
            Última interacción:{' '}
            <time
              title={
                citizen.lastInteractionAt ? formatDateTime(citizen.lastInteractionAt) : undefined
              }
            >
              {formatRelativeTime(citizen.lastInteractionAt)}
            </time>
            {citizen.consentGiven && citizen.consentAt
              ? ` · Opt-in desde: ${formatDateTime(citizen.consentAt)}`
              : ''}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
