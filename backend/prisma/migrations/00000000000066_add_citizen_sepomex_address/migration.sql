ALTER TABLE "citizens"
  ADD COLUMN "asentamiento_id" UUID,
  ADD COLUMN "codigo_postal" VARCHAR(5),
  ADD COLUMN "estado" VARCHAR(100),
  ADD COLUMN "municipio" VARCHAR(120),
  ADD COLUMN "colonia" VARCHAR(255);

CREATE INDEX "citizens_asentamiento_id_idx" ON "citizens"("asentamiento_id");
CREATE INDEX "citizens_codigo_postal_idx" ON "citizens"("codigo_postal");

ALTER TABLE "citizens"
  ADD CONSTRAINT "citizens_asentamiento_id_fkey"
  FOREIGN KEY ("asentamiento_id") REFERENCES "geo_asentamientos"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
