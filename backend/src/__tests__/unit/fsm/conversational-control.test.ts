import { describe, expect, it } from '@jest/globals';
import {
  automatedControlAllowed,
  evaluateConversationalControl,
  isHumanControlState,
  returnControlTargetFlow,
  type ConversationalControlFacts,
} from '../../../config/conversational-control';

function facts(overrides: Partial<ConversationalControlFacts> = {}): ConversationalControlFacts {
  return {
    attendanceMode: 'bot',
    botEnabled: true,
    flowState: 'BOT_FLOW',
    conversationStatus: 'open',
    handoverAt: null,
    ...overrides,
  };
}

describe('conversational control state machine', () => {
  it('authorizes automation only when every fact agrees', () => {
    for (const flowState of ['BOT_FLOW', 'REGISTERING', 'DEPARTMENT_ROUTING']) {
      const state = evaluateConversationalControl(facts({ flowState }));
      expect(state).toBe('automated');
      expect(automatedControlAllowed(state)).toBe(true);
    }
  });

  it('reports human control, handover, kill switch and closure as distinct states', () => {
    expect(evaluateConversationalControl(facts({ attendanceMode: 'human' }))).toBe(
      'human_control',
    );
    expect(evaluateConversationalControl(facts({ handoverAt: new Date() }))).toBe('handover');
    expect(evaluateConversationalControl(facts({ botEnabled: false }))).toBe('bot_disabled');
    expect(
      evaluateConversationalControl(facts({ conversationStatus: 'closed' })),
    ).toBe('closed');
    expect(evaluateConversationalControl(facts({ flowState: 'CLOSED' }))).toBe('closed');
  });

  it('fails closed on unknown or contradictory facts', () => {
    const inconsistent: Partial<ConversationalControlFacts>[] = [
      { flowState: null },
      { flowState: 'NOT_A_STATE' },
      { attendanceMode: null },
      { attendanceMode: 'robot' },
      { botEnabled: null },
      { flowState: 'HUMAN_FLOW' },
      { flowState: 'ESCALATED' },
    ];
    for (const override of inconsistent) {
      const state = evaluateConversationalControl(facts(override));
      expect(state).toBe('inconsistent');
      expect(automatedControlAllowed(state)).toBe(false);
    }
  });

  it('classifies only recognized human states as recoverable by an explicit return', () => {
    expect(isHumanControlState('human_control')).toBe(true);
    expect(isHumanControlState('handover')).toBe(true);
    expect(isHumanControlState('bot_disabled')).toBe(true);
    expect(isHumanControlState('inconsistent')).toBe(false);
    expect(isHumanControlState('closed')).toBe(false);
    expect(isHumanControlState('automated')).toBe(false);
  });

  it('maps a return of control only through an existing FSM edge', () => {
    expect(returnControlTargetFlow('HUMAN_FLOW')).toBe('BOT_FLOW');
    expect(returnControlTargetFlow('ESCALATED')).toBe('BOT_FLOW');
    expect(returnControlTargetFlow('DEPARTMENT_ROUTING')).toBe('DEPARTMENT_ROUTING');
    expect(returnControlTargetFlow('BOT_FLOW')).toBe('BOT_FLOW');
    expect(returnControlTargetFlow('REGISTERING')).toBe('REGISTERING');
    expect(returnControlTargetFlow('CLOSED')).toBeUndefined();
    expect(returnControlTargetFlow(null)).toBeUndefined();
  });
});
