import { env } from '../../config/env.config';
import { AppError } from '../../utils/app-error';

/**
 * Operational availability gate for tenant outbound messaging.
 *
 * This is deliberately separate from RBAC. Holding `tenant.messaging.send`
 * (or being an Owner) is not enough to operate the module: the capability must
 * also be enabled by server configuration. The value is never read from the
 * request, so a client cannot turn the module on with a header, query or body.
 *
 * Default is disabled. Tests enable it by constructing the gate with `true`
 * and injecting a fake provider; there is no environment-name bypass.
 */
export class TenantOutboundMessagingGate {
  constructor(private readonly enabled: boolean) {}

  static fromServerConfig(): TenantOutboundMessagingGate {
    return new TenantOutboundMessagingGate(env.TENANT_OUTBOUND_MESSAGING_ENABLED);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  assertEnabled(): void {
    if (!this.enabled) {
      throw new AppError(
        'Tenant messaging send is not enabled',
        403,
        'TENANT_MESSAGING_SEND_NOT_ENABLED',
      );
    }
  }
}
