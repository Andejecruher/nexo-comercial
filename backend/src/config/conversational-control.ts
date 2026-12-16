/**
 * Conversational control state machine (Phase 2.8E.2).
 *
 * It derives an explicit control state from the fields that already exist on
 * `Conversation` / `ConversationMeta`. It adds no column and no second source
 * of truth: the persisted rows remain authoritative and every caller passes
 * facts read from them inside its own transaction.
 *
 * Fail-closed rule: an unknown attendance value, a missing flow state, a
 * non-boolean kill switch or a combination the system cannot explain is
 * `inconsistent`, never `automated`. Only `automated` authorizes automated
 * execution.
 */
import type { ConversationFlowState } from '../types/whatsapp.types';

export type ConversationalControlState =
  /** Bot attendance, bot enabled, no handover, flow admits AI. */
  | 'automated'
  /** A human (agent or department) owns attendance. */
  | 'human_control'
  /** Attendance still says bot but a handover timestamp is pending. */
  | 'handover'
  /** The operational kill switch is off. */
  | 'bot_disabled'
  /** The conversation is closed; nothing may run. */
  | 'closed'
  /** Contradictory or unknown facts. Always treated as a denial. */
  | 'inconsistent';

export interface ConversationalControlFacts {
  attendanceMode: string | null | undefined;
  botEnabled: boolean | null | undefined;
  flowState: string | null | undefined;
  conversationStatus: string | null | undefined;
  handoverAt: Date | string | null | undefined;
}

const KNOWN_FLOW_STATES: ReadonlySet<string> = new Set<ConversationFlowState>([
  'BOT_FLOW',
  'REGISTERING',
  'DEPARTMENT_ROUTING',
  'HUMAN_FLOW',
  'ESCALATED',
  'CLOSED',
]);

/** Flow states in which automated execution is semantically allowed. */
const AUTOMATED_FLOW_STATES: ReadonlySet<string> = new Set([
  'BOT_FLOW',
  'REGISTERING',
  'DEPARTMENT_ROUTING',
]);

/** Flow states that mean a human is at the wheel. */
const HUMAN_FLOW_STATES: ReadonlySet<string> = new Set(['HUMAN_FLOW', 'ESCALATED']);

export function evaluateConversationalControl(
  facts: ConversationalControlFacts,
): ConversationalControlState {
  const flow = facts.flowState ?? null;

  if (facts.conversationStatus === 'closed' || flow === 'CLOSED') return 'closed';
  if (flow === null || !KNOWN_FLOW_STATES.has(flow)) return 'inconsistent';
  if (facts.attendanceMode !== 'bot' && facts.attendanceMode !== 'human') return 'inconsistent';
  if (typeof facts.botEnabled !== 'boolean') return 'inconsistent';
  if (facts.attendanceMode === 'human') return 'human_control';
  if (!facts.botEnabled) return 'bot_disabled';
  if (facts.handoverAt !== null && facts.handoverAt !== undefined) return 'handover';
  // A bot in a human-owned flow is a contradiction, not permission.
  if (HUMAN_FLOW_STATES.has(flow)) return 'inconsistent';
  if (AUTOMATED_FLOW_STATES.has(flow)) return 'automated';
  return 'inconsistent';
}

/** The only state that authorizes automated execution or effects. */
export function automatedControlAllowed(state: ConversationalControlState): boolean {
  return state === 'automated';
}

/** States from which an explicit return of control may be requested. */
export function isHumanControlState(state: ConversationalControlState): boolean {
  return state === 'human_control' || state === 'handover' || state === 'bot_disabled';
}

/**
 * Flow state to keep or move to when control returns to the bot.
 *
 * `HUMAN_FLOW` and `ESCALATED` have an explicit FSM edge to `BOT_FLOW`.
 * `DEPARTMENT_ROUTING` has no edge back to `BOT_FLOW`, so it is kept as-is
 * (the AI contract admits it) and the department assignment is cleared.
 * Returns undefined for anything else: the caller must fail closed.
 */
export function returnControlTargetFlow(
  flowState: string | null | undefined,
): ConversationFlowState | undefined {
  switch (flowState) {
    case 'BOT_FLOW':
      return 'BOT_FLOW';
    case 'REGISTERING':
      return 'REGISTERING';
    case 'DEPARTMENT_ROUTING':
      return 'DEPARTMENT_ROUTING';
    case 'HUMAN_FLOW':
    case 'ESCALATED':
      return 'BOT_FLOW';
    default:
      return undefined;
  }
}
