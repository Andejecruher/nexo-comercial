/**
 * Phase 2.7E — invalidation handlers.
 *
 * Every handler treats the event as a hint to re-evaluate, never as state.
 * Handlers must be idempotent: a duplicate or a retry re-runs them.
 */
import { invalidateCommunicationLineCacheById } from '../communication-line-cache.service';
import type { AuthorizationInvalidationMessage } from './authorization-invalidation.contracts';
import type { AuthorizationInvalidationHandler } from './authorization-invalidation.consumer';

/** Structural dependency of the WebSocket gateway (SI-08). */
export interface RealtimeAuthorizationInvalidator {
  applyAuthorizationInvalidation(message: AuthorizationInvalidationMessage): Promise<void>;
}

export class GatewayAuthorizationInvalidationHandler implements AuthorizationInvalidationHandler {
  readonly name = 'websocket-gateway';
  constructor(private readonly gateway: RealtimeAuthorizationInvalidator) {}

  async handle(message: AuthorizationInvalidationMessage): Promise<void> {
    await this.gateway.applyAuthorizationInvalidation(message);
  }
}

/**
 * Per-process dirty markers. They are an accelerator for cache-bypassing
 * reads, not an authorization source: sensitive paths already pass
 * `bypassCache`, and a lost marker only means the bounded TTL applies.
 */
export class AuthorizationDirtyTracker {
  private readonly dirty = new Map<string, number>();

  constructor(private readonly ttlMs = 300_000) {}

  mark(message: { subject: string; subjectId: string; tenantId?: string }): void {
    const expiresAt = Date.now() + this.ttlMs;
    this.dirty.set(`subject:${message.subject}:${message.subjectId}`, expiresAt);
    if (message.tenantId) this.dirty.set(`tenant:${message.tenantId}`, expiresAt);
    if (message.subject === 'line' || message.subject === 'credential') {
      this.dirty.set(`line:${message.subjectId}`, expiresAt);
    }
  }

  isDirty(key: string): boolean {
    const expiresAt = this.dirty.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= Date.now()) {
      this.dirty.delete(key);
      return false;
    }
    return true;
  }

  /** True when a line must be read authoritatively instead of from cache. */
  shouldBypassLineCache(lineId: string): boolean {
    return this.isDirty(`line:${lineId}`);
  }

  clear(key: string): void {
    this.dirty.delete(key);
  }

  clearAll(): void {
    this.dirty.clear();
  }
}

export class AuthorizationDirtyTrackerHandler implements AuthorizationInvalidationHandler {
  readonly name = 'authorization-dirty-tracker';
  constructor(private readonly tracker: AuthorizationDirtyTracker) {}

  handle(message: AuthorizationInvalidationMessage): Promise<void> {
    this.tracker.mark(message);
    return Promise.resolve();
  }
}

/**
 * Communication-line cache invalidation (SI-09). The subject id is the
 * persisted line id; dropping it removes every alias (`ext:`, `id:`, `line:`)
 * that carries the same row. Credentials never travel in the event.
 */
export class CommunicationLineInvalidationHandler implements AuthorizationInvalidationHandler {
  readonly name = 'communication-line-cache';

  handle(message: AuthorizationInvalidationMessage): Promise<void> {
    if (message.subject === 'line' || message.subject === 'credential') {
      invalidateCommunicationLineCacheById(message.subjectId);
    }
    return Promise.resolve();
  }
}

/** Structural dependency of the Inbox parked-reactivation service. */
export interface ParkedReactivationTarget {
  reactivateForInvalidation(message: AuthorizationInvalidationMessage): Promise<number>;
}

export class InboxParkedReactivationHandler implements AuthorizationInvalidationHandler {
  readonly name = 'inbox-parked-reactivation';
  constructor(private readonly target?: ParkedReactivationTarget) {}

  async handle(message: AuthorizationInvalidationMessage): Promise<void> {
    if (!this.target) return;
    if (
      message.subject !== 'capability' &&
      message.subject !== 'tenant' &&
      message.subject !== 'line' &&
      message.subject !== 'membership'
    ) {
      return;
    }
    await this.target.reactivateForInvalidation(message);
  }
}
