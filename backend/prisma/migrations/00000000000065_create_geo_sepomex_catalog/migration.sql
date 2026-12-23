-- CreateTable
CREATE TABLE "geo_estados" (
    "clave" VARCHAR(2) NOT NULL,
    "nombre" VARCHAR(100) NOT NULL,

    CONSTRAINT "geo_estados_pkey" PRIMARY KEY ("clave")
);

-- CreateTable
CREATE TABLE "geo_municipios" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "c_estado" VARCHAR(2) NOT NULL,
    "clave" VARCHAR(3) NOT NULL,
    "nombre" VARCHAR(120) NOT NULL,

    CONSTRAINT "geo_municipios_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "geo_asentamientos" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "c_estado" VARCHAR(2) NOT NULL,
    "municipio_id" UUID NOT NULL,
    "codigo_postal" VARCHAR(5) NOT NULL,
    "id_asenta_cpcons" VARCHAR(10) NOT NULL,
    "nombre" VARCHAR(255) NOT NULL,
    "match_key" VARCHAR(255) NOT NULL,
    "tipo_asentamiento" VARCHAR(100),
    "ciudad" VARCHAR(120),
    "zona" VARCHAR(50),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "geo_asentamientos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "geo_municipios_c_estado_idx" ON "geo_municipios"("c_estado");

-- CreateIndex
CREATE UNIQUE INDEX "geo_municipios_c_estado_clave_key" ON "geo_municipios"("c_estado", "clave");

-- CreateIndex
CREATE INDEX "geo_asentamientos_codigo_postal_idx" ON "geo_asentamientos"("codigo_postal");

-- CreateIndex
CREATE INDEX "geo_asentamientos_c_estado_municipio_id_idx" ON "geo_asentamientos"("c_estado", "municipio_id");

-- CreateIndex
CREATE INDEX "geo_asentamientos_match_key_idx" ON "geo_asentamientos" USING GIN ("match_key" public.gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "geo_asentamientos_codigo_postal_id_asenta_cpcons_c_estado_key" ON "geo_asentamientos"("codigo_postal", "id_asenta_cpcons", "c_estado");

-- AddForeignKey
ALTER TABLE "geo_municipios" ADD CONSTRAINT "geo_municipios_c_estado_fkey" FOREIGN KEY ("c_estado") REFERENCES "geo_estados"("clave") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "geo_asentamientos" ADD CONSTRAINT "geo_asentamientos_c_estado_fkey" FOREIGN KEY ("c_estado") REFERENCES "geo_estados"("clave") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "geo_asentamientos" ADD CONSTRAINT "geo_asentamientos_municipio_id_fkey" FOREIGN KEY ("municipio_id") REFERENCES "geo_municipios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
