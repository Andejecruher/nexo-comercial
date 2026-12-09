-- Owner provisioning for tenants.
-- Additive migration: adds a nullable owner reference so historical tenants stay valid.
-- New tenants are always created with an owner by TenantProvisioningService.

ALTER TABLE public.tenants
    ADD COLUMN owner_id uuid;

CREATE INDEX idx_tenants_owner_id ON public.tenants USING btree (owner_id);

ALTER TABLE ONLY public.tenants
    ADD CONSTRAINT tenants_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE NO ACTION;
