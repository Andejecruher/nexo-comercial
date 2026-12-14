const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const pattern = new RegExp(`^v1:(historical|${uuid}):(${uuid}):(${uuid})$`);

export function inboxBatchKey(
  tenantId: string | null,
  lineId: string,
  conversationId: string,
): string {
  return `v1:${tenantId ?? 'historical'}:${lineId}:${conversationId}`;
}

export function parseInboxBatchKey(key: string): {
  tenantId: string | null;
  lineId: string;
  conversationId: string;
} | undefined {
  const match = pattern.exec(key);
  if (!match) return undefined;
  return {
    tenantId: match[1] === 'historical' ? null : match[1],
    lineId: match[2],
    conversationId: match[3],
  };
}
