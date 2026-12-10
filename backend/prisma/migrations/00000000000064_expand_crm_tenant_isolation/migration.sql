-- Expand-only CRM tenant isolation. Historical rows keep NULL tenant ownership
-- until an explicit, auditable backfill confirms it. No data is assigned here.

ALTER TABLE "citizens" ADD COLUMN "citizen_tenant_id" UUID;
ALTER TABLE "tags" ADD COLUMN "tag_tenant_id" UUID;
ALTER TABLE "departments" ADD COLUMN "department_tenant_id" UUID;
ALTER TABLE "citizen_tags" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "department_schedules" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "department_schedule_intervals" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "department_schedule_exceptions" ADD COLUMN "tenant_id" UUID;
ALTER TABLE "department_exception_intervals" ADD COLUMN "tenant_id" UUID;

-- Replace global identity uniqueness with per-tenant uniqueness. PostgreSQL's
-- standard NULL semantics intentionally leave historical unassigned rows outside
-- these constraints until their ownership is confirmed.
DROP INDEX "citizens_phone_key";
DROP INDEX "uq_citizens_voter_key_fingerprint";
DROP INDEX "uq_citizens_curp_fingerprint";
DROP INDEX "tags_name_key";
DROP INDEX "departments_slug_key";

CREATE INDEX "citizens_citizen_tenant_id_idx" ON "citizens"("citizen_tenant_id");
CREATE INDEX "tags_tag_tenant_id_idx" ON "tags"("tag_tenant_id");
CREATE INDEX "departments_department_tenant_id_idx" ON "departments"("department_tenant_id");
CREATE INDEX "citizen_tags_tenant_id_idx" ON "citizen_tags"("tenant_id");
CREATE INDEX "department_schedules_tenant_id_idx" ON "department_schedules"("tenant_id");
CREATE INDEX "department_schedule_intervals_tenant_id_idx" ON "department_schedule_intervals"("tenant_id");
CREATE INDEX "department_schedule_exceptions_tenant_id_idx" ON "department_schedule_exceptions"("tenant_id");
CREATE INDEX "department_exception_intervals_tenant_id_idx" ON "department_exception_intervals"("tenant_id");

CREATE UNIQUE INDEX "uq_citizens_tenant_id_id" ON "citizens"("citizen_tenant_id", "id");
CREATE UNIQUE INDEX "uq_citizens_tenant_phone" ON "citizens"("citizen_tenant_id", "phone");
CREATE UNIQUE INDEX "uq_citizens_voter_key_fingerprint" ON "citizens"("citizen_tenant_id", "voter_key_fingerprint");
CREATE UNIQUE INDEX "uq_citizens_curp_fingerprint" ON "citizens"("citizen_tenant_id", "curp_fingerprint");
CREATE UNIQUE INDEX "uq_tags_tenant_id_id" ON "tags"("tag_tenant_id", "id");
CREATE UNIQUE INDEX "uq_tags_tenant_name" ON "tags"("tag_tenant_id", "name");
CREATE UNIQUE INDEX "uq_departments_tenant_id_id" ON "departments"("department_tenant_id", "id");
CREATE UNIQUE INDEX "uq_departments_tenant_slug" ON "departments"("department_tenant_id", "slug");
CREATE UNIQUE INDEX "uq_department_schedules_tenant_id_id" ON "department_schedules"("tenant_id", "id");
CREATE UNIQUE INDEX "uq_department_schedule_exceptions_tenant_id_id" ON "department_schedule_exceptions"("tenant_id", "id");

-- Preserve the former global-uniqueness behavior only for historical,
-- unassigned rows. Assigned rows use the per-tenant constraints above.
CREATE UNIQUE INDEX "uq_citizens_unassigned_phone" ON "citizens"("phone") WHERE "citizen_tenant_id" IS NULL;
CREATE UNIQUE INDEX "uq_citizens_unassigned_voter_key" ON "citizens"("voter_key_fingerprint") WHERE "citizen_tenant_id" IS NULL;
CREATE UNIQUE INDEX "uq_citizens_unassigned_curp" ON "citizens"("curp_fingerprint") WHERE "citizen_tenant_id" IS NULL;
CREATE UNIQUE INDEX "uq_tags_unassigned_name" ON "tags"("name") WHERE "tag_tenant_id" IS NULL;
CREATE UNIQUE INDEX "uq_departments_unassigned_slug" ON "departments"("slug") WHERE "department_tenant_id" IS NULL;

ALTER TABLE "citizens"
  ADD CONSTRAINT "citizens_citizen_tenant_id_fkey"
  FOREIGN KEY ("citizen_tenant_id") REFERENCES "tenants"("id")
  ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "tags"
  ADD CONSTRAINT "tags_tag_tenant_id_fkey"
  FOREIGN KEY ("tag_tenant_id") REFERENCES "tenants"("id")
  ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "departments"
  ADD CONSTRAINT "departments_department_tenant_id_fkey"
  FOREIGN KEY ("department_tenant_id") REFERENCES "tenants"("id")
  ON DELETE SET NULL ON UPDATE NO ACTION;

-- Composite FKs reject new cross-tenant references directly in PostgreSQL.
-- NOT VALID preserves ambiguous historical links for explicit regularization;
-- every new or updated row is still checked immediately.
ALTER TABLE "citizen_tags"
  ADD CONSTRAINT "citizen_tags_tenant_citizen_fkey"
  FOREIGN KEY ("tenant_id", "citizen_id") REFERENCES "citizens"("citizen_tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
ALTER TABLE "citizen_tags"
  ADD CONSTRAINT "citizen_tags_tenant_tag_fkey"
  FOREIGN KEY ("tenant_id", "tag_id") REFERENCES "tags"("tag_tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
ALTER TABLE "department_schedules"
  ADD CONSTRAINT "department_schedules_tenant_department_fkey"
  FOREIGN KEY ("tenant_id", "department_id") REFERENCES "departments"("department_tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
ALTER TABLE "department_schedule_intervals"
  ADD CONSTRAINT "department_schedule_intervals_tenant_schedule_fkey"
  FOREIGN KEY ("tenant_id", "schedule_id") REFERENCES "department_schedules"("tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
ALTER TABLE "department_schedule_exceptions"
  ADD CONSTRAINT "department_schedule_exceptions_tenant_department_fkey"
  FOREIGN KEY ("tenant_id", "department_id") REFERENCES "departments"("department_tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
ALTER TABLE "department_exception_intervals"
  ADD CONSTRAINT "department_exception_intervals_tenant_exception_fkey"
  FOREIGN KEY ("tenant_id", "exception_id") REFERENCES "department_schedule_exceptions"("tenant_id", "id")
  ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
