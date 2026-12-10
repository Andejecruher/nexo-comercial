-- Add tenant ownership to CommunicationLine.
--
-- External identity decision: `(channel, external_identifier)` is the provider
-- routing key and stays GLOBALLY unique (see `uq_communication_lines_channel_external`
-- created in migration 59). Webhook routing resolves the line from the provider
-- `phone_number_id` before any tenant is known, so two tenants can never own the
-- same external resource. `communication_line_tenant_id` only records ownership;
-- it must not be part of the external routing uniqueness.
--
-- This migration was originally written against a non-existent quoted
-- `"externalIdentifier"` column and could never apply. It is corrected in place
-- (never applied anywhere) to the minimal additive change; migration 66 carries
-- the corrective ownership/foreign-key policies.

ALTER TABLE "communication_lines" ADD COLUMN "communication_line_tenant_id" UUID;

CREATE INDEX "communication_lines_communication_line_tenant_id_idx"
  ON "communication_lines"("communication_line_tenant_id");

ALTER TABLE "communication_lines"
  ADD CONSTRAINT "communication_lines_communication_line_tenant_id_fkey"
  FOREIGN KEY ("communication_line_tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
