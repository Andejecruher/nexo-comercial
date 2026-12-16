import { ConversationChannel } from '@prisma/client';
import {
  buildMetaMediaUrl,
  buildMetaMessagesUrl,
  DEFAULT_META_HTTP_TIMEOUT_MS,
} from '../../config/meta.config';
import { getCommunicationLineCached } from '../communication-line-cache.service';
import { PrismaService } from '../prisma.service';

export interface WhatsAppLineContext {
  lineId?: string;
  lineExternalIdentifier?: string;
  /**
   * Owner constraint for the resolved line. `null` means the historical
   * partition; a UUID means that tenant; `undefined` means unconstrained
   * (legacy provider webhook paths that already carry a verified line).
   */
  tenantId?: string | null;
  allowDefault?: boolean;
  /**
   * Private context: requires an explicit tenant owner, disables the global
   * default fallback and never resolves a line or credential from another
   * tenant. Historical/platform callers leave it undefined to preserve the
   * legacy behaviour.
   */
  requireTenantOwnership?: boolean;
  /**
   * Security-sensitive operations (tenant-owned sends, media downloads, HMAC
   * verification) set this so a deactivated line or rotated credential is
   * never used from a still-valid cache entry.
   */
  bypassCache?: boolean;
}

export interface WhatsAppLineRuntimeConfig {
  lineId: string;
  /**
   * Local tenant owner of the line, when known. It is evidence of ownership, not
   * an authorization by itself; callers must still enforce their own scope.
   */
  tenantId?: string | null;
  externalIdentifier: string;
  accessToken: string;
  appSecret: string;
  phoneNumberId: string;
  businessAccountId?: string;
  appId?: string;
  httpTimeoutMs: number;
  messagesUrl: string;
  mediaUrl: string;
}

type RawLine = {
  id?: string;
  isActive?: boolean;
  tenantId?: string | null;
  externalIdentifier?: string | null;
  whatsappAccessToken?: string | null;
  whatsappAppSecret?: string | null;
  whatsappPhoneNumberId?: string | null;
  whatsappBusinessAccountId?: string | null;
  whatsappAppId?: string | null;
};

export class WhatsAppLineConfigResolver {
  constructor(
    private readonly prisma: PrismaService,
    /**
     * Optional per-process dirty markers. When a line was invalidated by a
     * distributed event, its cached entry is bypassed even if the caller did
     * not request it. Sensitive callers still set `bypassCache` explicitly:
     * the marker can be lost and is never the security boundary.
     */
    private readonly dirtyTracker?: {
      shouldBypassLineCache(lineId: string): boolean;
    },
  ) {}

  async resolve(input: WhatsAppLineContext): Promise<WhatsAppLineRuntimeConfig> {
    const allowDefault = input.allowDefault !== false;

    const line = await this.resolveLine(input, allowDefault);
    return this.toRuntimeConfig(line);
  }

  private async resolveLine(input: WhatsAppLineContext, allowDefault: boolean): Promise<RawLine> {
    const hasExplicitTenant =
      Object.prototype.hasOwnProperty.call(input, 'tenantId') &&
      typeof input.tenantId === 'string' &&
      input.tenantId.length > 0;
    if (input.requireTenantOwnership && !hasExplicitTenant) {
      throw new Error('Private line context requires an explicit tenant owner');
    }
    const bypassCache =
      input.bypassCache === true ||
      (input.lineId !== undefined && this.dirtyTracker?.shouldBypassLineCache(input.lineId) === true);
    const cacheOptions = bypassCache ? { bypassCache: true } : {};
    if (input.lineId) {
      const byLineId = await getCommunicationLineCached(this.prisma, {
        lineId: input.lineId,
        ...(Object.prototype.hasOwnProperty.call(input, 'tenantId')
          ? { tenantId: input.tenantId }
          : {}),
        ...cacheOptions,
      });
      if (byLineId) {
        return byLineId;
      }
    }

    if (input.lineExternalIdentifier) {
      const byExternalIdentifier = await getCommunicationLineCached(this.prisma, {
        externalIdentifier: input.lineExternalIdentifier,
        ...(Object.prototype.hasOwnProperty.call(input, 'tenantId')
          ? { tenantId: input.tenantId }
          : {}),
        ...cacheOptions,
      });
      if (byExternalIdentifier) {
        return byExternalIdentifier;
      }
    }

    // A private caller that named a line and did not resolve it must never be
    // silently redirected to a default line: that would hide a foreign or
    // inactive line behind a different credential.
    if (
      !allowDefault ||
      (input.requireTenantOwnership && (input.lineId !== undefined || input.lineExternalIdentifier !== undefined))
    ) {
      throw new Error('No communication line resolved');
    }

    const defaultLine = await this.prisma.communicationLine.findFirst({
      where: {
        ...(Object.prototype.hasOwnProperty.call(input, 'tenantId')
          ? { tenantId: input.tenantId }
          : {}),
        channel: ConversationChannel.whatsapp,
        isActive: true,
        isDefault: true,
      },
      select: {
        id: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    if (!defaultLine?.id) {
      throw new Error('No default active WhatsApp communication line configured');
    }

    const cachedDefaultLine = await getCommunicationLineCached(this.prisma, {
      lineId: defaultLine.id,
      // The default line is still owned by a tenant (or the historical
      // partition). Carrying the owner into the cache key prevents a default
      // entry from being reused by an unconstrained or foreign lookup.
      ...(Object.prototype.hasOwnProperty.call(input, 'tenantId')
        ? { tenantId: input.tenantId }
        : {}),
      ...cacheOptions,
    });
    if (!cachedDefaultLine) {
      throw new Error('Default WhatsApp communication line could not be loaded');
    }

    return cachedDefaultLine;
  }

  private toRuntimeConfig(line: RawLine): WhatsAppLineRuntimeConfig {
    if (!line.id) {
      throw new Error('Communication line id is required');
    }

    if (line.isActive === false) {
      throw new Error(`Communication line ${line.id} is inactive`);
    }

    const accessToken = this.readRequired(line.whatsappAccessToken, 'whatsappAccessToken', line.id);
    const appSecret = this.readRequired(line.whatsappAppSecret, 'whatsappAppSecret', line.id);
    const phoneNumberId = this.readRequired(
      line.whatsappPhoneNumberId,
      'whatsappPhoneNumberId',
      line.id,
    );

    return {
      lineId: line.id,
      tenantId: line.tenantId ?? null,
      externalIdentifier: line.externalIdentifier ?? phoneNumberId,
      accessToken,
      appSecret,
      phoneNumberId,
      businessAccountId: this.readOptional(line.whatsappBusinessAccountId),
      appId: this.readOptional(line.whatsappAppId),
      httpTimeoutMs: DEFAULT_META_HTTP_TIMEOUT_MS,
      messagesUrl: buildMetaMessagesUrl(phoneNumberId),
      mediaUrl: buildMetaMediaUrl(phoneNumberId),
    };
  }

  private readRequired(value: unknown, fieldName: string, lineId: string): string {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }
    throw new Error(`Communication line ${lineId} missing required field ${fieldName}`);
  }

  private readOptional(value: unknown): string | undefined {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }
    return undefined;
  }
}
