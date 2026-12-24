import {
  CRM_STAGE_LABELS,
  type CitizenCrmStage,
  type CitizenLeadStatus,
  type CitizenSourceChannel,
} from '@/lib/shared/citizens-api';

export const LEAD_STATUS_LABELS: Record<CitizenLeadStatus, string> = {
  new: 'Nuevo',
  contacted: 'Contactado',
  engaged: 'En seguimiento',
  converted: 'Convertido',
  unsubscribed: 'Baja',
};

export const SOURCE_CHANNEL_LABELS: Record<CitizenSourceChannel, string> = {
  whatsapp: 'WhatsApp',
  web: 'Sitio web',
  event: 'Evento',
  referral: 'Referido',
  other: 'Otro',
  campaign: 'Campaña',
  manual: 'Manual',
  import: 'Importación',
};

export function getLeadStatusLabel(status: string) {
  return LEAD_STATUS_LABELS[status as CitizenLeadStatus] ?? status;
}

export function getCrmStageLabel(stage?: string) {
  return stage ? (CRM_STAGE_LABELS[stage as CitizenCrmStage] ?? stage) : '—';
}

export function getSourceChannelLabel(channel: string) {
  return SOURCE_CHANNEL_LABELS[channel as CitizenSourceChannel] ?? channel;
}
