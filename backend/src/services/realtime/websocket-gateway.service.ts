import { PubSub } from '@google-cloud/pubsub';
import { createAdapter } from '@socket.io/gcp-pubsub-adapter';
import { Server as HttpServer } from 'http';
import { Socket, Server as SocketIOServer } from 'socket.io';
import { verifyAccessToken } from '../../utils/token.util';
import { hasPanelAccess } from '../../middlewares/panel-role.middleware';
import { TENANT_MESSAGING_READ_PERMISSION_SLUG, TENANT_TICKETS_MANAGE_PERMISSION_SLUG, TENANT_TICKETS_READ_PERMISSION_SLUG, TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG, TENANT_CAMPAIGNS_READ_PERMISSION_SLUG } from '../../repositories/tenant-membership.repository';
import {
  ConversationHandoverEvent,
  ConversationTypingEvent,
  ConversationUpdatedEvent,
  MessageCreatedEvent,
  MessageReceivedEvent,
  eventBus,
} from '../events/event-bus.service';
import { AIStreamChunkPubSubEvent, AIStreamDonePubSubEvent } from './ai-stream-pubsub.service';
import {
  RealtimeDurableEvent,
  RealtimeEphemeralEvent,
  SocketEventName,
  isRealtimeDurableEvent,
} from './realtime-event.contracts';
import {
  logRealtimeBoundary,
  noopRealtimeMetrics,
  type RealtimeMetrics,
} from './realtime-observability.service';

const ADMIN_NAMESPACE = '/admin';
const PRESENCE_TTL_MS = 30_000;
const PRESENCE_HEARTBEAT_MS = 20_000;
/** How often an open socket revalidates its tenant rooms and subscriptions. */
const AUTHORIZATION_REVALIDATE_MS = 60_000;
/**
 * Fail-closed bound: if authoritative revalidation keeps failing (database
 * unavailable), a socket is closed once its last successful validation is
 * older than this. It is a demonstrated bound, not an SLA: process pauses and
 * network partitions can delay the timer itself, which is why access tokens
 * also carry their own expiry.
 */
const MAX_AUTHORIZATION_STALENESS_MS = 120_000;
const PLATFORM_ADMIN_ROOM = 'platform:admin';

/**
 * Minimal capability resolver. The real TenantCapabilityService is injected at
 * composition; a missing resolver means "disabled" (fail closed).
 */
export interface RealtimeCapabilityResolver {
  isEnabledForTenant(tenantId: string, capability: 'tickets' | 'campaigns'): Promise<boolean>;
}

type AdminSocketData = {
  userId: string;
  email: string;
  roles: string[];
  /** jti de la sesión de refresh que emitió el access token, si está presente. */
  sessionId?: string;
  /** Expiración del access token en epoch ms. */
  accessTokenExpiresAt?: number;
  /** Last successful authoritative revalidation (epoch ms). */
  lastAuthorizedAt?: number;
};

export type SubscribeAuthorizer = (
  user: AdminSocketData,
  conversationId: string,
) => Promise<boolean>;

function conversationRoom(conversationId: string): string {
  return `conversation:${conversationId}`;
}

function tenantRoom(tenantId: string): string {
  return `tenant:${tenantId}`;
}

/**
 * Ticket events have their own room family so membership in the messaging room
 * never implies access to ticket payloads (and vice versa).
 */
function ticketRoom(tenantId: string): string {
  return `tenant:${tenantId}:tickets`;
}

/**
 * Campaign events have their own room family. It is authorized by campaign
 * read permission + the campaigns capability, never by messaging or ticket
 * membership.
 */
function campaignRoom(tenantId: string): string {
  return `tenant:${tenantId}:campaigns`;
}

function userRoom(userId: string): string {
  return `user:${userId}`;
}

function extractBearerToken(socket: Socket): string | undefined {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.trim().length > 0) {
    return authToken.trim().replace(/^Bearer\s+/i, '');
  }

  const header = socket.handshake.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    return header.slice('Bearer '.length).trim();
  }

  const queryToken = socket.handshake.query?.token;
  if (typeof queryToken === 'string' && queryToken.trim().length === 0) {
    return undefined;
  }
  if (typeof queryToken === 'string' && queryToken.trim().length > 0) {
    return queryToken.trim().replace(/^Bearer\s+/i, '');
  }

  return undefined;
}

function socketAuthMiddleware(socket: Socket, next: (err?: Error) => void): void {
  const token = extractBearerToken(socket);
  if (!token) {
    next(new Error('Missing auth token'));
    return;
  }

  try {
    const decoded = verifyAccessToken(token);
    if (decoded.type !== 'access') {
      next(new Error('Invalid token type'));
      return;
    }

    // Identity and session are validated here. Tenant/panel authorization is
    // resolved asynchronously on connection and on every subscription.
    socket.data.user = {
      userId: decoded.sub,
      email: decoded.email,
      roles: decoded.roles,
      ...(decoded.sid ? { sessionId: decoded.sid } : {}),
      ...(typeof decoded.exp === 'number' ? { accessTokenExpiresAt: decoded.exp * 1000 } : {}),
    } satisfies AdminSocketData;

    next();
  } catch {
    next(new Error('Invalid auth token'));
  }
}

export class WebsocketGatewayService {
  private readonly io: SocketIOServer;
  private readonly legacyCriticalEventBusBridgeEnabled: boolean;
  private readonly authorizeSubscribe?: SubscribeAuthorizer;
  private readonly prisma?: import('../prisma.service').PrismaService;
  private readonly capabilities?: RealtimeCapabilityResolver;
  private readonly metrics: RealtimeMetrics;
  private readonly connectedUsers = new Map<string, number>();
  private readonly connectedSockets = new Map<string, { socket: Socket; userId: string }>();
  private presenceHeartbeat?: NodeJS.Timeout;
  private authorizationHeartbeat?: NodeJS.Timeout;

  private readonly onMessageReceived = (payload: MessageReceivedEvent): void => {
    this.emitAdminNotification({
      type: 'message.received',
      conversationId: payload.conversationId,
      occurredAt: new Date().toISOString(),
    });
  };

  private readonly onMessageCreated = (payload: MessageCreatedEvent): void => {
    this.io
      .of(ADMIN_NAMESPACE)
      .to(conversationRoom(payload.conversationId))
      .emit('conversation.message.new', payload);
  };

  private readonly onConversationUpdated = (payload: ConversationUpdatedEvent): void => {
    this.emitConversationEvent('conversation.updated', payload);
  };

  private readonly onConversationHandover = (payload: ConversationHandoverEvent): void => {
    this.emitConversationEvent('conversation.handover', payload);
    this.emitAdminNotification({
      type: 'conversation.handover',
      conversationId: payload.conversationId,
      occurredAt: new Date().toISOString(),
    });
  };

  private readonly onConversationTyping = (payload: ConversationTypingEvent): void => {
    this.io
      .of(ADMIN_NAMESPACE)
      .to(conversationRoom(payload.conversationId))
      .emit('conversation.typing', payload);
  };

  /**
   * Puente legacy para cambios de status de entrega. El webhook emite el
   * envelope durable por el bus cuando `REALTIME_DURABLE_ENABLED=false`; se
   * reusa `emitRealtimeEvent` para enrutar a la room con la misma lógica,
   * métricas y logs que el path durable.
   */
  private readonly onMessageStatusChanged = (event: RealtimeDurableEvent): void => {
    if (!isRealtimeDurableEvent(event)) return;
    this.emitRealtimeEvent(event);
  };

  /** Mutación de un mensaje existente (p. ej. reacción). Mismo routing que el status. */
  private readonly onMessageUpdated = (event: RealtimeDurableEvent): void => {
    if (!isRealtimeDurableEvent(event)) return;
    this.emitRealtimeEvent(event);
  };

  constructor(
    io: SocketIOServer,
    options: {
      legacyCriticalEventBusBridgeEnabled?: boolean;
      authorizeSubscribe?: SubscribeAuthorizer;
      metrics?: RealtimeMetrics;
      prisma?: import('../prisma.service').PrismaService;
      capabilities?: RealtimeCapabilityResolver;
    } = {},
  ) {
    this.io = io;
    this.legacyCriticalEventBusBridgeEnabled = options.legacyCriticalEventBusBridgeEnabled ?? false;
    this.authorizeSubscribe = options.authorizeSubscribe;
    this.metrics = options.metrics ?? noopRealtimeMetrics;
    this.prisma = options.prisma;
    this.capabilities = options.capabilities;
    this.configureNamespace();
    this.bindEventBus();
  }

  private configureNamespace(): void {
    const adminNamespace = this.io.of(ADMIN_NAMESPACE);
    adminNamespace.use(socketAuthMiddleware);

    adminNamespace.on('connection', (socket) => {
      void this.handleConnection(socket);
    });
  }

  /**
   * Connection authorization. A socket may represent a platform administrator
   * (panel role) and/or a tenant member. It only joins the rooms it is
   * authorized for, and that set is revalidated while the socket is open.
   */
  private handleConnection(socket: Socket): void {
    const user = socket.data.user as AdminSocketData | undefined;
    if (!user) {
      socket.disconnect(true);
      return;
    }

    // Handlers are registered synchronously; every one of them authorizes
    // independently, so a slow membership lookup cannot create an open window.
    socket.on(
      'conversation.subscribe',
      (
        conversationId: unknown,
        ack?: (result: { ok: boolean; conversationId?: string; error?: string }) => void,
      ) => {
        void this.handleSubscribe(socket, user, conversationId)
          .then((ok) =>
            ack?.({
              ok,
              conversationId: typeof conversationId === 'string' ? conversationId : undefined,
            }),
          )
          .catch(() => ack?.({ ok: false, error: 'subscribe_failed' }));
      },
    );

    socket.on('conversation.unsubscribe', (conversationId: unknown) => {
      if (typeof conversationId !== 'string' || conversationId.trim().length === 0) return;
      void socket.leave(conversationRoom(conversationId));
    });

    socket.on('disconnect', () => {
      // Presence is counted once per tracked socket; a socket already dropped
      // by a revocation must not decrement twice.
      if (this.connectedSockets.delete(socket.id)) {
        this.trackUserConnection(user.userId, -1);
      }
    });

    void this.joinAuthorizedRooms(socket, user);
  }

  private async joinAuthorizedRooms(socket: Socket, user: AdminSocketData): Promise<void> {
    const panelAccess = hasPanelAccess(user.roles);
    if (!(await this.isSessionAuthorized(user))) {
      socket.disconnect(true);
      return;
    }
    const tenantIds = this.prisma ? await this.authorizedTenantIds(user.userId) : [];
    const ticketTenantIds = this.prisma
      ? await this.authorizedTicketTenantIds(user.userId)
      : [];
    const campaignTenantIds = this.prisma
      ? await this.authorizedCampaignTenantIds(user.userId)
      : [];
    if (
      !panelAccess &&
      tenantIds.length === 0 &&
      ticketTenantIds.length === 0 &&
      campaignTenantIds.length === 0
    ) {
      // Authenticated but not authorized for any workspace.
      socket.disconnect(true);
      return;
    }

    if (panelAccess) await socket.join(PLATFORM_ADMIN_ROOM);
    for (const tenantId of tenantIds) await socket.join(tenantRoom(tenantId));
    for (const tenantId of ticketTenantIds) await socket.join(ticketRoom(tenantId));
    for (const tenantId of campaignTenantIds) await socket.join(campaignRoom(tenantId));
    await socket.join(userRoom(user.userId));
    user.lastAuthorizedAt = Date.now();
    this.connectedSockets.set(socket.id, { socket, userId: user.userId });
    this.trackUserConnection(user.userId, 1);

    socket.emit('socket.ready', {
      connectedAt: new Date().toISOString(),
      userId: user.userId,
    });
  }

  /**
   * A tenant room carries private operational events (messages, contacts,
   * conversations). Active membership alone is NOT enough: the member must
   * hold the operational read permission for that event family. This phase
   * delivers messaging events, so `tenant.messaging.read` is required.
   *
   * Other tenant event families (tickets, CRM) must get their own capability
   * rooms before they can be delivered through a tenant room.
   */
  private async authorizedTenantIds(userId: string): Promise<string[]> {
    if (!this.prisma) return [];
    const memberships = await this.prisma.tenantMembership.findMany({
      where: {
        userId,
        status: 'active',
        tenant: { status: 'active' },
        user: { isActive: true },
        tenantRoles: {
          some: {
            tenantRole: {
              permissions: {
                some: {
                  permission: {
                    slug: TENANT_MESSAGING_READ_PERMISSION_SLUG,
                    isActive: true,
                  },
                },
              },
            },
          },
        },
      },
      select: { tenantId: true },
    });
    return [...new Set(memberships.map((membership) => membership.tenantId))];
  }

  /**
   * Ticket room authorization: active membership + tenant.tickets.read|manage
   * + the `tickets` capability. It is resolved independently from the
   * messaging room; holding one domain permission never subscribes a socket to
   * the other domain.
   */
  private async authorizedTicketTenantIds(userId: string): Promise<string[]> {
    if (!this.prisma) return [];
    const memberships = await this.prisma.tenantMembership.findMany({
      where: {
        userId,
        status: 'active',
        tenant: { status: 'active' },
        user: { isActive: true },
        tenantRoles: {
          some: {
            tenantRole: {
              permissions: {
                some: {
                  permission: {
                    slug: {
                      in: [
                        TENANT_TICKETS_READ_PERMISSION_SLUG,
                        TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
                      ],
                    },
                    isActive: true,
                  },
                },
              },
            },
          },
        },
      },
      select: { tenantId: true },
    });
    if (!this.capabilities) return [];
    const unique = [...new Set(memberships.map((membership) => membership.tenantId))];
    const enabled = await Promise.all(
      unique.map(
        async (tenantId) =>
          [tenantId, await this.capabilities!.isEnabledForTenant(tenantId, 'tickets')] as const,
      ),
    );
    return enabled.filter(([, isEnabled]) => isEnabled).map(([tenantId]) => tenantId);
  }

  /**
   * Campaign room authorization: active membership + tenant.campaigns.read or
   * manage + the `campaigns` capability. Independent from messaging/tickets:
   * a messaging member without campaign permission never receives campaign
   * events, and a campaign member never receives message payloads.
   */
  private async authorizedCampaignTenantIds(userId: string): Promise<string[]> {
    if (!this.prisma) return [];
    const memberships = await this.prisma.tenantMembership.findMany({
      where: {
        userId,
        status: 'active',
        tenant: { status: 'active' },
        user: { isActive: true },
        tenantRoles: {
          some: {
            tenantRole: {
              permissions: {
                some: {
                  permission: {
                    slug: {
                      in: [
                        TENANT_CAMPAIGNS_READ_PERMISSION_SLUG,
                        TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG,
                      ],
                    },
                    isActive: true,
                  },
                },
              },
            },
          },
        },
      },
      select: { tenantId: true },
    });
    if (!this.capabilities) return [];
    const unique = [...new Set(memberships.map((membership) => membership.tenantId))];
    const enabled = await Promise.all(
      unique.map(
        async (tenantId) =>
          [
            tenantId,
            await this.capabilities!.isEnabledForTenant(tenantId, 'campaigns'),
          ] as const,
      ),
    );
    return enabled.filter(([, isEnabled]) => isEnabled).map(([tenantId]) => tenantId);
  }

  /**
   * Session revocation check. An access token can outlive the session that
   * issued it (logout, rotation, admin revocation), so the socket revalidates
   * the session row and the user's current status. A token without a session id
   * is NOT accepted: there is no permanent fallback for historical tokens.
   */
  private async isSessionAuthorized(user: AdminSocketData): Promise<boolean> {
    if (user.accessTokenExpiresAt !== undefined && user.accessTokenExpiresAt <= Date.now()) {
      return false;
    }
    if (!this.prisma) return true;
    if (!user.sessionId) return false;
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.userId },
      select: { isActive: true },
    });
    if (!dbUser || !dbUser.isActive) return false;
    const session = await this.prisma.refreshSession.findFirst({
      where: { userId: user.userId, jti: user.sessionId },
      select: { revokedAt: true, expiresAt: true },
    });
    return session !== null && session.revokedAt === null && session.expiresAt > new Date();
  }

  /**
   * Revalidates an open socket. Revoked sessions, memberships, permissions or
   * tenants lose their rooms within one heartbeat interval. This is a bounded
   * window, not immediate revocation.
   */
  private async syncAuthorization(socket: Socket, userId: string): Promise<void> {
    const user = socket.data.user as AdminSocketData | undefined;
    if (!user) {
      socket.disconnect(true);
      return;
    }
    try {
      if (!(await this.isSessionAuthorized(user))) {
        this.dropSocket(socket, userId);
        return;
      }
      if (!this.prisma) return;
      // Platform roles are re-read from rows on every revalidation; the token
      // is a snapshot and a demoted platform admin must lose the room.
      const platformRoles = await this.prisma.userRole.findMany({
        where: { userId },
        select: { role: { select: { name: true } } },
      });
      user.roles = platformRoles.map((row) => row.role.name);
      if (hasPanelAccess(user.roles)) {
        await socket.join(PLATFORM_ADMIN_ROOM);
      } else {
        await socket.leave(PLATFORM_ADMIN_ROOM);
      }

      const allowedMessaging = new Set(
        (await this.authorizedTenantIds(userId)).map((tenantId) => tenantRoom(tenantId)),
      );
      const allowedTickets = new Set(
        (await this.authorizedTicketTenantIds(userId)).map((tenantId) => ticketRoom(tenantId)),
      );
      const allowedCampaigns = new Set(
        (await this.authorizedCampaignTenantIds(userId)).map((tenantId) => campaignRoom(tenantId)),
      );
      for (const room of [...socket.rooms]) {
        if (!room.startsWith('tenant:')) continue;
        const allowed = room.endsWith(':tickets')
          ? allowedTickets
          : room.endsWith(':campaigns')
            ? allowedCampaigns
            : allowedMessaging;
        if (!allowed.has(room)) await socket.leave(room);
      }
      for (const room of allowedMessaging) await socket.join(room);
      for (const room of allowedTickets) await socket.join(room);
      for (const room of allowedCampaigns) await socket.join(room);

      if (this.authorizeSubscribe) {
        for (const room of [...socket.rooms]) {
          if (!room.startsWith('conversation:')) continue;
          const conversationId = room.slice('conversation:'.length);
          if (!(await this.authorizeSubscribe(user, conversationId))) await socket.leave(room);
        }
      }
      user.lastAuthorizedAt = Date.now();
    } catch (error: unknown) {
      this.handleRevalidationFailure(socket, userId);
      throw error;
    }
  }

  /**
   * Fail closed on repeated revalidation errors: keep the socket only while a
   * recent successful authoritative check exists.
   */
  private handleRevalidationFailure(socket: Socket, userId: string): void {
    const user = socket.data.user as AdminSocketData | undefined;
    const lastAuthorizedAt = user?.lastAuthorizedAt ?? 0;
    if (Date.now() - lastAuthorizedAt > MAX_AUTHORIZATION_STALENESS_MS) {
      this.dropSocket(socket, userId);
    }
  }

  private dropSocket(socket: Socket, userId: string): void {
    if (this.connectedSockets.delete(socket.id)) {
      this.trackUserConnection(userId, -1);
    }
    socket.disconnect(true);
  }

  /**
   * Phase 2.7E (SI-08): applies an internal invalidation event to the sockets
   * owned by THIS instance. Every instance receives the event through its own
   * durable catch-up, so a single shared Pub/Sub subscription cannot leave
   * another replica with stale rooms. The event only triggers revalidation.
   */
  async applyAuthorizationInvalidation(message: {
    subject: string;
    subjectId: string;
    tenantId?: string;
  }): Promise<void> {
    if (!this.prisma) return;
    const targets: Array<{ socket: Socket; userId: string }> = [];

    if (message.subject === 'session') {
      for (const entry of this.connectedSockets.values()) {
        const user = entry.socket.data.user as AdminSocketData | undefined;
        if (user?.sessionId === message.subjectId) targets.push(entry);
      }
    } else if (message.subject === 'user') {
      for (const entry of this.connectedSockets.values()) {
        if (entry.userId === message.subjectId) targets.push(entry);
      }
    } else if (message.subject === 'platform_authorization') {
      for (const entry of this.connectedSockets.values()) {
        if (entry.userId === message.subjectId) targets.push(entry);
      }
    } else if (
      message.subject === 'membership' ||
      message.subject === 'role' ||
      message.subject === 'permission' ||
      message.subject === 'capability' ||
      message.subject === 'tenant'
    ) {
      const tenantRoomName = message.tenantId ? tenantRoom(message.tenantId) : null;
      for (const entry of this.connectedSockets.values()) {
        if (!tenantRoomName || entry.socket.rooms.has(tenantRoomName) ||
            entry.socket.rooms.has(ticketRoom(message.tenantId!)) ||
            entry.socket.rooms.has(campaignRoom(message.tenantId!))) {
          targets.push(entry);
        }
      }
    }

    await Promise.all(
      targets.map(({ socket, userId }) =>
        this.syncAuthorization(socket, userId).catch(() => {
          this.metrics.incrementCounter('socket_revalidation_failed', { status: 'error' });
        }),
      ),
    );
  }

  startAuthorizationHeartbeat(intervalMs = AUTHORIZATION_REVALIDATE_MS): void {
    this.authorizationHeartbeat = setInterval(() => {
      for (const { socket, userId } of this.connectedSockets.values()) {
        if (!socket.connected) continue;
        void this.syncAuthorization(socket, userId).catch(() => {
          this.metrics.incrementCounter('socket_revalidation_failed', { status: 'error' });
        });
      }
    }, intervalMs);
    this.authorizationHeartbeat.unref();
  }

  private async handleSubscribe(
    socket: Socket,
    user: AdminSocketData,
    conversationId: unknown,
  ): Promise<boolean> {
    if (typeof conversationId !== 'string' || conversationId.trim().length === 0) return false;

    if (this.authorizeSubscribe) {
      const allowed = await this.authorizeSubscribe(user, conversationId);
      if (!allowed) {
        this.metrics.incrementCounter('socket_subscribe_denied', {
          status: 'denied',
        });
        this.metrics.incrementCounter('gateway_discarded', {
          socketEventName: 'conversation.subscribe',
          status: 'denied',
        });
        socket.emit('conversation.subscribe.denied', { conversationId });
        return false;
      }
    }

    await socket.join(conversationRoom(conversationId));
    return true;
  }

  private trackUserConnection(userId: string, delta: 1 | -1): void {
    const next = (this.connectedUsers.get(userId) ?? 0) + delta;
    if (next <= 0) {
      this.connectedUsers.delete(userId);
      this.emitPresence(userId, 'offline');
      return;
    }
    this.connectedUsers.set(userId, next);
    if (delta > 0 && next === 1) {
      this.emitPresence(userId, 'online');
    }
  }

  startPresenceHeartbeat(): void {
    this.presenceHeartbeat = setInterval(() => {
      for (const userId of this.connectedUsers.keys()) {
        this.emitPresence(userId, 'online');
      }
    }, PRESENCE_HEARTBEAT_MS);
    this.presenceHeartbeat.unref();
  }

  private emitPresence(userId: string, status: 'online' | 'offline'): void {
    this.io.of(ADMIN_NAMESPACE).emit(SocketEventName.PresenceUpdate, {
      userId,
      status,
      ttlMs: PRESENCE_TTL_MS,
      occurredAt: new Date().toISOString(),
    });
  }

  private bindEventBus(): void {
    if (this.legacyCriticalEventBusBridgeEnabled) {
      eventBus.on('message.received', this.onMessageReceived);
      eventBus.on('message.created', this.onMessageCreated);
      eventBus.on('conversation.updated', this.onConversationUpdated);
      eventBus.on('conversation.handover', this.onConversationHandover);
      eventBus.on('message.status.changed', this.onMessageStatusChanged);
      eventBus.on('message.updated', this.onMessageUpdated);
    }
    eventBus.on('conversation.typing', this.onConversationTyping);
  }

  private emitAdminNotification(
    payload: {
      type: 'message.received' | 'conversation.handover';
      eventId?: string;
      ticketId?: string;
      conversationId: string;
      occurredAt: string;
      contactName?: string;
      phone?: string;
      messagePreview?: string;
      flowState?: string;
      channel?: string;
      priority?: string;
      departmentSlug?: string;
      assignedUserId?: string;
      /** UUID interno de la línea receptora (communication_lines.id). */
      communicationLineId?: string;
    },
    tenantId?: string,
  ): void {
    const namespace = this.io.of(ADMIN_NAMESPACE);
    if (tenantId) {
      // Private tenant-operational data goes ONLY to the authorized tenant room.
      // A global platform admin role never implies access to tenant content.
      namespace.to(tenantRoom(tenantId)).emit('admin.notification', payload);
      return;
    }
    // Historical/platform events: legacy panel operators, never the whole
    // namespace (which would include every authenticated tenant socket).
    namespace.to(PLATFORM_ADMIN_ROOM).emit('admin.notification', payload);
  }

  private emitConversationEvent<T extends object>(
    eventName: 'conversation.message.new' | 'conversation.updated' | 'conversation.handover',
    payload: T,
  ): void {
    const namespace = this.io.of(ADMIN_NAMESPACE);
    // Never broadcast to the whole namespace. Legacy panel operators receive
    // it through the platform room; conversation subscribers through their
    // authorized conversation room.
    namespace.to(PLATFORM_ADMIN_ROOM).emit(eventName, payload);
    const conversationId = (payload as { conversationId?: unknown }).conversationId;
    if (typeof conversationId === 'string' && conversationId.length > 0) {
      namespace.to(conversationRoom(conversationId)).emit(eventName, payload);
    }
  }

  emitAiStreamChunk(payload: AIStreamChunkPubSubEvent): void {
    this.io
      .of(ADMIN_NAMESPACE)
      .to(conversationRoom(payload.conversationId))
      .emit('conversation.ai.chunk', payload);
  }

  emitAiStreamDone(payload: AIStreamDonePubSubEvent): void {
    this.io
      .of(ADMIN_NAMESPACE)
      .to(conversationRoom(payload.conversationId))
      .emit('conversation.ai.done', payload);
  }

  /**
   * Emits a validated realtime event (durable or ephemeral) through the correct
   * Socket.IO room/namespace. Preserves existing frontend event names.
   */
  emitRealtimeEvent(event: RealtimeDurableEvent | RealtimeEphemeralEvent): void {
    const occurredAt = isRealtimeDurableEvent(event) ? Date.parse(event.occurredAt) : Number.NaN;
    if (Number.isFinite(occurredAt)) {
      this.metrics.observeHistogram('gateway_emit_latency_ms', Date.now() - occurredAt, {
        eventType: event.eventType,
        socketEventName: event.socketEventName,
      });
    }
    this.metrics.incrementCounter('gateway_emit', {
      eventType: event.eventType,
      socketEventName: event.socketEventName,
      status: 'emitted',
    });
    logRealtimeBoundary('info', 'WebsocketGatewayService', 'gateway.emit', {
      status: 'received',
      eventType: event.eventType,
      socketEventName: event.socketEventName,
      eventId: isRealtimeDurableEvent(event) ? event.eventId : undefined,
      correlationId: isRealtimeDurableEvent(event) ? event.correlationId : undefined,
      conversationId: isRealtimeDurableEvent(event)
        ? event.conversationId
        : (event.payload?.conversationId as string | undefined),
    });

    if (isRealtimeDurableEvent(event)) {
      this.emitDurableEvent(event);
      return;
    }

    this.emitEphemeralEvent(event);
  }

  private emitDurableEvent(event: RealtimeDurableEvent): void {
    const namespace = this.io.of(ADMIN_NAMESPACE);
    const assignedUserId =
      event.inboxPatch?.assignedUserId ??
      event.conversationPatch?.assignedUserId ??
      event.notificationPatch?.assignedUserId;
    const tenantId = event.tenantId;
    // Ticket events are routed to the ticket room family only. A messaging
    // member without ticket permission must never receive a ticket payload,
    // and a ticket member must not depend on messaging_realtime.
    const isTicketEvent =
      event.eventType.startsWith('ticket.') ||
      (event.socketEventName === SocketEventName.AdminNotification &&
        event.notificationPatch?.type.startsWith('ticket.') === true);
    // Tenant-owned events go only to the authorized tenant room. Historical
    // events (tenant NULL) go to the legacy platform room, never the whole
    // namespace. A global admin role is not operational authorization.
    const emitTenantScoped = (eventName: string): void => {
      const target = tenantId
        ? isTicketEvent
          ? namespace.to(ticketRoom(tenantId))
          : namespace.to(tenantRoom(tenantId))
        : namespace.to(PLATFORM_ADMIN_ROOM);
      target.emit(eventName, event);
    };

    switch (event.socketEventName) {
      case SocketEventName.ConversationMessageNew:
        if (!event.conversationId) break;
        namespace.to(conversationRoom(event.conversationId)).emit(event.socketEventName, event);
        if (event.messagePatch?.direction === 'inbound') {
          this.emitAdminNotification(
            {
              type: 'message.received',
              eventId: event.eventId,
              ticketId: event.notificationPatch?.ticketId,
              conversationId: event.conversationId,
              occurredAt: event.occurredAt,
              contactName: event.notificationPatch?.contactName,
              phone: event.notificationPatch?.phone,
              messagePreview: event.notificationPatch?.messagePreview,
              flowState: event.notificationPatch?.flowState,
              channel: event.notificationPatch?.channel,
              priority: event.notificationPatch?.priority,
              departmentSlug: event.notificationPatch?.departmentSlug,
              assignedUserId: event.notificationPatch?.assignedUserId,
              communicationLineId:
                event.notificationPatch?.communicationLineId ?? event.communicationLineId,
            },
            tenantId,
          );
        }
        break;

      case SocketEventName.ConversationHandover:
        emitTenantScoped(event.socketEventName);
        // The assigned-user room bypasses tenant room gating, so it is only
        // used for historical events. Tenant members already receive the event
        // through their authorized tenant room.
        if (!tenantId && typeof assignedUserId === 'string' && assignedUserId.length > 0) {
          namespace.to(userRoom(assignedUserId)).emit(event.socketEventName, event);
        }
        if (!event.conversationId) break;
        this.emitAdminNotification(
          {
            type: 'conversation.handover',
            conversationId: event.conversationId,
            occurredAt: new Date().toISOString(),
            departmentSlug:
              event.notificationPatch?.departmentSlug ??
              event.conversationPatch?.assignedDept ??
              undefined,
            contactName: event.notificationPatch?.contactName,
            phone: event.notificationPatch?.phone,
            assignedUserId: assignedUserId ?? undefined,
            communicationLineId:
              event.notificationPatch?.communicationLineId ?? event.communicationLineId,
          },
          tenantId,
        );
        break;

      case SocketEventName.AdminNotification:
        emitTenantScoped(event.socketEventName);
        break;

      case SocketEventName.ConversationUpdated:
        emitTenantScoped(event.socketEventName);
        if (!tenantId && typeof assignedUserId === 'string' && assignedUserId.length > 0) {
          namespace.to(userRoom(assignedUserId)).emit(event.socketEventName, event);
        }
        break;

      case SocketEventName.CampaignProgress:
        // Campaign events go only to the campaign room of their persisted
        // tenant. They are never emitted to platform:admin or to the
        // messaging/ticket rooms.
        if (tenantId) namespace.to(campaignRoom(tenantId)).emit(event.socketEventName, event);
        break;

      case SocketEventName.MessageStatusChanged:
        if (event.conversationId) {
          namespace.to(conversationRoom(event.conversationId)).emit(event.socketEventName, event);
        }
        if (tenantId) {
          namespace.to(tenantRoom(tenantId)).emit(event.socketEventName, event);
        }
        break;

      default:
        emitTenantScoped(event.socketEventName);
        break;
    }
  }

  private emitEphemeralEvent(event: RealtimeEphemeralEvent): void {
    const namespace = this.io.of(ADMIN_NAMESPACE);

    if (event.socketEventName === SocketEventName.ConversationTyping) {
      const conversationId = (event.payload?.conversationId as string) ?? '';
      if (conversationId.length > 0) {
        namespace.to(conversationRoom(conversationId)).emit(event.socketEventName, event.payload);
      }
      return;
    }

    if (event.socketEventName === SocketEventName.PresenceUpdate) {
      namespace.emit(event.socketEventName, event.payload ?? event);
      return;
    }

    // Unknown ephemeral events are not broadcast namespace-wide by default.
    namespace.to(PLATFORM_ADMIN_ROOM).emit(event.socketEventName, event.payload);
  }

  dispose(): void {
    if (this.presenceHeartbeat) {
      clearInterval(this.presenceHeartbeat);
      this.presenceHeartbeat = undefined;
    }
    if (this.authorizationHeartbeat) {
      clearInterval(this.authorizationHeartbeat);
      this.authorizationHeartbeat = undefined;
    }
    this.connectedSockets.clear();
    if (this.legacyCriticalEventBusBridgeEnabled) {
      eventBus.off('message.received', this.onMessageReceived);
      eventBus.off('message.created', this.onMessageCreated);
      eventBus.off('conversation.updated', this.onConversationUpdated);
      eventBus.off('conversation.handover', this.onConversationHandover);
      eventBus.off('message.status.changed', this.onMessageStatusChanged);
      eventBus.off('message.updated', this.onMessageUpdated);
    }
    eventBus.off('conversation.typing', this.onConversationTyping);
    if (typeof this.io.close === 'function') {
      void this.io.close();
    }
  }

  /**
   * Factory. Each API instance owns local Socket.IO rooms. Durable events still
   * arrive via Pub/Sub push to one instance; `@socket.io/gcp-pubsub-adapter`
   * then fans the resulting emit out to sockets on every Cloud Run replica.
   */
  static async create(
    httpServer: HttpServer,
    config: {
      corsOrigin: string;
      path: string;
      legacyCriticalEventBusBridgeEnabled?: boolean;
      authorizeSubscribe?: SubscribeAuthorizer;
      metrics?: RealtimeMetrics;
      prisma?: import('../prisma.service').PrismaService;
      capabilities?: RealtimeCapabilityResolver;
      pubsubAdapter?: {
        enabled: boolean;
        projectId?: string;
        topicName: string;
        subscriptionPrefix: string;
      };
    },
  ): Promise<WebsocketGatewayService> {
    const adapter = await buildSocketIoAdapter(config.pubsubAdapter);

    const io = new SocketIOServer(httpServer, {
      path: config.path,
      cors: {
        origin: config.corsOrigin,
        credentials: true,
      },
      ...(adapter ? { adapter } : {}),
    });

    const gateway = new WebsocketGatewayService(io, {
      legacyCriticalEventBusBridgeEnabled: config.legacyCriticalEventBusBridgeEnabled,
      authorizeSubscribe: config.authorizeSubscribe,
      metrics: config.metrics,
      prisma: config.prisma,
      capabilities: config.capabilities,
    });
    gateway.startPresenceHeartbeat();
    gateway.startAuthorizationHeartbeat();

    if (adapter) {
      await Promise.all([
        waitForAdapterInit(io.of('/')),
        waitForAdapterInit(io.of(ADMIN_NAMESPACE)),
      ]);
    }

    return gateway;
  }
}

async function waitForAdapterInit(namespace: {
  adapter?: { init?: () => Promise<void> | void };
}): Promise<void> {
  const init = namespace.adapter?.init;
  if (typeof init !== 'function') return;
  await init.call(namespace.adapter);
}

async function buildSocketIoAdapter(
  config:
    | {
        enabled: boolean;
        projectId?: string;
        topicName: string;
        subscriptionPrefix: string;
      }
    | undefined,
) {
  if (!config?.enabled) {
    return undefined;
  }

  const pubsub = new PubSub({
    ...(config.projectId ? { projectId: config.projectId } : {}),
  });
  const topic = pubsub.topic(config.topicName);
  const [exists] = await topic.exists();
  if (!exists) {
    await topic.create();
  }

  // Adapter types still pin @google-cloud/pubsub v4; Topic from v6 is runtime-compatible.
  return createAdapter(topic as never, {
    subscriptionPrefix: config.subscriptionPrefix,
  });
}
