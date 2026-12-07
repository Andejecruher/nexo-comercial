FROM postgres:16-alpine
COPY --chmod=0644 backend/prisma/saas/roles.sql backend/prisma/saas/seed-catalog.sql \
  deploy/saas-local/bootstrap-postgres.sh deploy/saas-local/seed-contacts.sql deploy/saas-local/seed-simulation.sql \
  deploy/saas-dev/seed-identities.sql deploy/saas-dev/seed-campaigns.sql \
  deploy/saas-dev/seed-inbox-events.sql deploy/saas-dev/seed-admit-inbox.sql /nexo/
RUN install -d -m 0755 /docker-entrypoint-initdb.d/nexo /seed \
    && mv /nexo/bootstrap-postgres.sh /docker-entrypoint-initdb.d/10-nexo-bootstrap.sh \
    && mv /nexo/roles.sql /docker-entrypoint-initdb.d/nexo/roles.sql \
    && mv /nexo/seed-catalog.sql /seed/catalog.sql \
    && mv /nexo/seed-identities.sql /seed/dev.sql \
    && mv /nexo/seed-contacts.sql /seed/contacts.sql \
    && mv /nexo/seed-simulation.sql /seed/simulation.sql \
    && mv /nexo/seed-campaigns.sql /seed/campaigns.sql \
    && mv /nexo/seed-inbox-events.sql /seed/inbox-events.sql \
    && mv /nexo/seed-admit-inbox.sql /seed/admit-inbox.sql \
    && rmdir /nexo
