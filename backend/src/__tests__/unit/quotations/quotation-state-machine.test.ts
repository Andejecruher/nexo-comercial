import { describe, expect, it } from '@jest/globals';
import {
  QUOTATION_CASE_STATUSES,
  QUOTATION_CASE_TRANSITIONS,
  canTransition,
  isTerminalStatus,
} from '../../../services/quotations/quotation.contract';

describe('quotation case state machine', () => {
  it('is closed: every target is a declared status', () => {
    for (const from of QUOTATION_CASE_STATUSES) {
      for (const to of QUOTATION_CASE_TRANSITIONS[from]) {
        expect(QUOTATION_CASE_STATUSES).toContain(to);
      }
    }
  });

  it('never reopens a terminal state', () => {
    for (const status of QUOTATION_CASE_STATUSES) {
      if (!isTerminalStatus(status)) continue;
      expect(QUOTATION_CASE_TRANSITIONS[status]).toEqual([]);
    }
  });

  it('requires a quotation request before quoting and a result before quoted', () => {
    expect(canTransition('ready_for_quotation', 'quoting')).toBe(true);
    expect(canTransition('collecting_information', 'quoting')).toBe(false);
    expect(canTransition('quoting', 'quoted')).toBe(true);
    expect(canTransition('quoting', 'completed')).toBe(false);
  });

  it('keeps a blocked case recoverable only through explicit admission', () => {
    expect(canTransition('blocked', 'collecting_information')).toBe(true);
    expect(canTransition('blocked', 'quoting')).toBe(false);
    expect(canTransition('cancelled', 'draft')).toBe(false);
  });
});
