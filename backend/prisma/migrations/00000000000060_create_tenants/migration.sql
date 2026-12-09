-- Phase 1: Tenant Management & Branding.
-- Additive migration: creates only the objects required by Tenant and TenantBranding.

CREATE TYPE public.tenant_status AS ENUM (
    'pending',
    'active',
    'inactive',
    'suspended'
);

-- CreateTable
CREATE TABLE public.tenants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(150) NOT NULL,
    slug character varying(100) NOT NULL,
    contact_email character varying(254) NOT NULL,
    contact_phone character varying(30),
    timezone character varying(64) NOT NULL,
    currency character varying(3) NOT NULL,
    status public.tenant_status DEFAULT 'pending'::public.tenant_status NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp(6) with time zone NOT NULL,
    CONSTRAINT tenants_pkey PRIMARY KEY (id)
);

-- CreateTable
CREATE TABLE public.tenant_branding (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    primary_color character varying(7) NOT NULL,
    secondary_color character varying(7) NOT NULL,
    logo_storage_key character varying(1024),
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp(6) with time zone NOT NULL,
    CONSTRAINT tenant_branding_pkey PRIMARY KEY (id)
);

-- CreateIndex
CREATE INDEX tenants_status_idx ON public.tenants USING btree (status);

-- CreateIndex
CREATE INDEX tenants_created_at_idx ON public.tenants USING btree (created_at);

-- CreateIndex
CREATE UNIQUE INDEX uq_tenants_slug ON public.tenants USING btree (slug);

-- CreateIndex
CREATE UNIQUE INDEX uq_tenant_branding_tenant_id ON public.tenant_branding USING btree (tenant_id);

-- AddForeignKey
ALTER TABLE ONLY public.tenant_branding
    ADD CONSTRAINT tenant_branding_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE ON UPDATE NO ACTION;
