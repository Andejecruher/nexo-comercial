-- Phase 2.8F.5.2 - local OCR budget operation.
--
-- OCR reserves the same `document_pages` unit as native extraction but under a
-- distinct operation (`document.ocr`), so:
--   * a native reservation can never authorize OCR;
--   * native and OCR have independent policies, periods and holds;
--   * each stage settles its own reservation exactly once.
--
-- No unit, enum, column, table, index, foreign key or grant changes. Only the
-- two closed operation CHECKs are widened, which is additive: every value that
-- was valid before stays valid.

ALTER TABLE "resource_budget_policies"
  DROP CONSTRAINT "resource_budget_policies_operation_check";
ALTER TABLE "resource_budget_policies"
  ADD CONSTRAINT "resource_budget_policies_operation_check"
  CHECK ("operation" IN (
    'ai.generate', 'ai.tool', 'quotation.request',
    'document.process', 'document.ocr', 'extraction.structured'
  ));

ALTER TABLE "resource_budget_periods"
  DROP CONSTRAINT "resource_budget_periods_operation_check";
ALTER TABLE "resource_budget_periods"
  ADD CONSTRAINT "resource_budget_periods_operation_check"
  CHECK ("operation" IN (
    'ai.generate', 'ai.tool', 'quotation.request',
    'document.process', 'document.ocr', 'extraction.structured'
  ));
