#!/usr/bin/env node
const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');

const { PrismaClient } = createRequire(resolve(__dirname, '../../backend/package.json'))('@prisma/client');
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sourceName = /^[a-z0-9-]{1,60}$/;
const allowedSource = 'nexo_phase01_legacy_test';
const allowedTarget = 'nexo_phase01_saas_dev';
const differentTargets = {
  assignments: 'conversation_assignments',
  attachments: 'conversation_attachments',
  campaigns: 'whatsapp_campaigns',
  campaign_recipients: 'whatsapp_campaign_recipients',
};

const sourceFields = {
  users: 'id, is_active',
  communication_lines: 'id, channel::text AS channel',
  managed_templates: 'template_id AS id',
  citizens: 'id, phone, name, last_name, email, created_at, updated_at',
  tags: 'id, name, color, created_at',
  citizen_tags: 'id, citizen_id, tag_id, assigned_by_id, assigned_at',
  conversations: 'id, citizen_id, communication_line_id, status::text AS status, channel::text AS channel, is_canonical, attendance_mode::text AS attendance_mode, created_at, updated_at',
  tickets: 'id, conversation_id, citizen_id, status::text AS status, priority::text AS priority, title, close_reason, closed_at, created_at, updated_at',
  messages: 'id, conversation_id, body, direction::text AS direction, message_type::text AS message_type, external_message_id, created_at',
  ticket_messages: 'id, ticket_id, message_id, created_at',
  message_statuses: 'id, message_id, status::text AS status, "timestamp" AT TIME ZONE \'UTC\' AS occurred_at',
  attachments: 'id, message_id, citizen_id, communication_line_id, mime_type, file_size_bytes::text AS size, original_filename, created_at',
  assignments: 'id, conversation_id, user_id, assigned_at, released_at, is_active',
  campaigns: 'id, name, purpose, line_id, template_id, status::text AS status, created_by, idempotency_key, created_at, updated_at',
  campaign_recipients: 'id, campaign_id, citizen_id, phone, status::text AS status, dispatch_state::text AS dispatch_state, created_at',
  campaign_attachments: 'id, campaign_id',
};

function must(condition, code) {
  if (!condition) throw new Error(code);
}

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function stableId(source, entity, old, tenant) {
  const hex = hash([source, entity, old, tenant]);
  return [hex.slice(0, 8), hex.slice(8, 12), '5' + hex.slice(13, 16),
    '8' + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}

function client(variable, db, role, schema) {
  const url = new URL(process.env[variable] ?? 'file:/missing');
  must(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && url.port &&
    url.pathname === '/' + db && url.username === role && url.password && !url.hash &&
    url.search === '?schema=' + schema, 'invalid_local_database_selector');
  return new PrismaClient({ datasources: { db: { url: url.toString() } } });
}

async function snapshot(source) {
  return source.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
    const [check] = await tx.$queryRaw`
      SELECT current_database() = ${allowedSource} AND current_user = 'nexo_legacy_reader'
        AND current_setting('transaction_read_only') = 'on'
        AND current_setting('cluster_name') IN ('nexo-saas-migration-source', 'nexo-saas-local')
        AND EXISTS (SELECT FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
          WHERE e.extname = 'pgcrypto' AND n.nspname = 'public')
        AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication)
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
        AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
        AND NOT has_database_privilege(current_user, current_database(), 'CREATE,TEMP')
        AND NOT EXISTS (SELECT FROM pg_tables WHERE schemaname = 'public'
          AND has_table_privilege(current_user, format('%I.%I', schemaname, tablename), 'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER'))
        AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'saas' AND c.relname = 'tenants') AS safe
      FROM pg_roles r WHERE r.rolname = current_user
    `;
    must(check?.safe, 'unsafe_source_or_pgcrypto');
    const entries = [];
    // Identifiers and projections come exclusively from the sourceFields constants.
    for (const [entity, fields] of Object.entries(sourceFields)) {
      const rows = await tx.$queryRawUnsafe('SELECT ' + fields + ' FROM public.' + entity + ' ORDER BY id LIMIT 100001');
      must(rows.length <= 100000, 'source_entity_too_large');
      entries.push([entity, rows]);
    }
    return entries;
  }, { timeout: 60_000 });
}

function validateManifest(manifest) {
  must(manifest && sourceName.test(manifest.source), 'invalid_manifest_source');
  must(manifest.tenants && typeof manifest.tenants === 'object' && Object.keys(manifest.tenants).length > 0 &&
    Object.values(manifest.tenants).every((tenant) => uuid.test(tenant)) &&
    new Set(Object.values(manifest.tenants)).size === Object.keys(manifest.tenants).length, 'invalid_tenant_map');
  must(manifest.ownership && manifest.users && manifest.lines && manifest.templates, 'incomplete_manifest');
}

function transform({ tx, manifest, links }) {
  function tenantFor(entity, row) {
    const alias = manifest.ownership[entity]?.[row.id] ?? manifest.singleTenant;
    const tenant = Object.hasOwn(manifest.tenants, alias) ? manifest.tenants[alias] : undefined;
    must(tenant, 'explicit_tenant_required');
    return tenant;
  }
  function ref(entity, id, tenant) {
    const target = links.get(entity)?.get(String(id));
    must(target && (!tenant || target.tenant === tenant), 'orphan_or_cross_tenant');
    return target;
  }
  function user(old, tenant) {
    if (old) {
      const member = ref('users', old);
      must(member.tenant === tenant && member.active, 'unmapped_active_user');
      return member;
    }
    throw new Error('explicit_actor_required');
  }
  async function bind(row, entity, table, targetKey) {
    const tenant = tenantFor(entity, row);
    const id = manifest[table][row.id];
    must(uuid.test(id), 'explicit_target_id_required');
    if (targetKey === 'membership') {
      const [member] = await tx.$queryRaw`
        SELECT m.user_id AS "userId", m.status = 'active' AND u.status = 'active' AS active
        FROM saas.tenant_memberships m JOIN saas.users u ON u.id = m.user_id
        WHERE (m.tenant_id, m.id) = (${tenant}::uuid, ${id}::uuid)
      `;
      must(member && (!member.active || row.is_active), 'destination_identity_or_status_mismatch');
      return { tenant, id, ...member, binding: true };
    }
    if (targetKey === 'line') {
      must(row.channel === 'whatsapp', 'unsupported_channel');
      const [line] = await tx.$queryRaw`
        SELECT l.account_id AS "accountId", a.integration_id AS "integrationId"
        FROM saas.whatsapp_lines l JOIN saas.whatsapp_business_accounts a
          ON (a.tenant_id, a.id, a.waba_id) = (l.tenant_id, l.account_id, l.waba_id)
        WHERE (l.tenant_id, l.id) = (${tenant}::uuid, ${id}::uuid)
      `;
      must(line, 'destination_line_outside_tenant');
      return { tenant, id, ...line, binding: true };
    }
    const [template] = await tx.$queryRaw`
      SELECT account_id AS "accountId", version, body FROM saas.whatsapp_templates
      WHERE (tenant_id, id) = (${tenant}::uuid, ${id}::uuid)
    `;
    must(template, 'destination_template_outside_tenant');
    return { tenant, id, ...template, binding: true };
  }

  return async function plan(entity, r) {
    if (entity === 'users') return bind(r, entity, 'users', 'membership');
    if (entity === 'communication_lines') return bind(r, entity, 'lines', 'line');
    if (entity === 'managed_templates') return bind(r, entity, 'templates', 'template');
    let parent;
    if (entity === 'citizen_tags') parent = ref('citizens', r.citizen_id);
    if (['tickets', 'messages', 'assignments'].includes(entity)) parent = ref('conversations', r.conversation_id);
    if (['ticket_messages', 'message_statuses', 'attachments'].includes(entity)) parent = ref('messages', r.message_id);
    if (entity === 'campaign_recipients') parent = ref('campaigns', r.campaign_id);
    if (entity === 'campaign_attachments') throw new Error('external_attachment_bytes_require_manual_recovery');
    const tenant = parent?.tenant ?? tenantFor(entity, r);
    const id = stableId(manifest.source, entity, r.id, tenant);
    const result = { id, tenant, line: parent?.line, conversation: parent?.conversation };
    if (manifest.ownership[entity]?.[r.id]) must(tenantFor(entity, r) === tenant, 'explicit_owner_conflicts_with_parent');

    switch (entity) {
      case 'citizens': {
        must(typeof r.phone === 'string' && /^[1-9][0-9]{7,14}$/.test(r.phone), 'noncanonical_phone');
        const name = [r.name, r.last_name].filter(Boolean).join(' ');
        return { ...result, phone: r.phone, write: () => tx.$executeRaw`
          INSERT INTO saas.citizens (id, tenant_id, phone, name, email, created_at, updated_at)
          VALUES (${id}::uuid, ${tenant}::uuid, ${r.phone}, ${name}, ${r.email}, ${r.created_at}, ${r.updated_at})
        ` };
      }
      case 'tags':
        return { ...result, write: () => tx.$executeRaw`
          INSERT INTO saas.tags (id, tenant_id, name, color, created_at)
          VALUES (${id}::uuid, ${tenant}::uuid, ${r.name}, COALESCE(${r.color}, '#374151'), ${r.created_at})
        ` };
      case 'citizen_tags': {
        const tag = ref('tags', r.tag_id, tenant);
        const member = user(r.assigned_by_id ?? manifest.tagActors?.[r.id], tenant);
        return { ...result, exists: async () => {
          const [check] = await tx.$queryRaw`
            SELECT EXISTS (SELECT FROM saas.citizen_tags
              WHERE (tenant_id, citizen_id, tag_id) = (${tenant}::uuid, ${parent.id}::uuid, ${tag.id}::uuid)) AS present
          `;
          return check.present;
        }, write: () => tx.$executeRaw`
          INSERT INTO saas.citizen_tags (tenant_id, citizen_id, tag_id, assigned_by_member_id, assigned_at)
          VALUES (${tenant}::uuid, ${parent.id}::uuid, ${tag.id}::uuid, ${member.id}::uuid, ${r.assigned_at})
        ` };
      }
      case 'conversations': {
        const citizen = ref('citizens', r.citizen_id, tenant);
        const line = ref('communication_lines', r.communication_line_id, tenant);
        must(r.channel === 'whatsapp', 'unsupported_channel');
        return { ...result, line: line.id, conversation: id, citizen: citizen.id, write: () => tx.$executeRaw`
          INSERT INTO saas.conversations (id, tenant_id, line_id, citizen_id, status, is_canonical, attendance_mode, created_at, updated_at)
          VALUES (${id}::uuid, ${tenant}::uuid, ${line.id}::uuid, ${citizen.id}::uuid, ${r.status},
            ${r.is_canonical}, ${r.attendance_mode}, ${r.created_at}, ${r.updated_at})
        ` };
      }
      case 'tickets': {
        must(ref('citizens', r.citizen_id, tenant).id === parent.citizen, 'ticket_contact_mismatch');
        return { ...result, write: () => tx.$executeRaw`
          INSERT INTO saas.tickets (id, tenant_id, line_id, conversation_id, status, priority, title, close_reason, closed_at, created_at, updated_at)
          VALUES (${id}::uuid, ${tenant}::uuid, ${parent.line}::uuid, ${parent.id}::uuid, ${r.status}, ${r.priority},
            ${r.title}, ${r.close_reason}, ${r.closed_at}, ${r.created_at}, ${r.updated_at})
        ` };
      }
      case 'messages':
        return { ...result, citizen: parent.citizen, write: () => tx.$executeRaw`
          INSERT INTO saas.messages (id, tenant_id, line_id, conversation_id, direction, message_type, body,
            external_message_id, idempotency_key, created_at)
          VALUES (${id}::uuid, ${tenant}::uuid, ${parent.line}::uuid, ${parent.id}::uuid,
            ${r.direction}, ${r.message_type}, ${r.body}, ${r.external_message_id}, ${'legacy:' + id}, ${r.created_at})
        ` };
      case 'ticket_messages': {
        const ticket = ref('tickets', r.ticket_id, tenant);
        must(ticket.conversation === parent.conversation && ticket.line === parent.line, 'ticket_message_scope_mismatch');
        return { ...result, exists: async () => {
          const [check] = await tx.$queryRaw`
            SELECT EXISTS (SELECT FROM saas.ticket_messages WHERE
              (tenant_id, line_id, conversation_id, ticket_id, message_id) =
              (${tenant}::uuid, ${parent.line}::uuid, ${parent.conversation}::uuid, ${ticket.id}::uuid, ${parent.id}::uuid)) AS present
          `;
          return check.present;
        }, write: () => tx.$executeRaw`
          INSERT INTO saas.ticket_messages (tenant_id, line_id, conversation_id, ticket_id, message_id, created_at)
          VALUES (${tenant}::uuid, ${parent.line}::uuid, ${parent.conversation}::uuid, ${ticket.id}::uuid, ${parent.id}::uuid, ${r.created_at})
        ` };
      }
      case 'message_statuses':
        return { ...result, write: () => tx.$executeRaw`
          INSERT INTO saas.message_statuses (id, tenant_id, line_id, conversation_id, message_id, status, event_key, occurred_at)
          VALUES (${id}::uuid, ${tenant}::uuid, ${parent.line}::uuid, ${parent.conversation}::uuid,
            ${parent.id}::uuid, ${r.status}, ${'legacy:' + id}, ${r.occurred_at})
        ` };
      case 'attachments': {
        if (r.citizen_id) must(ref('citizens', r.citizen_id, tenant).id === parent.citizen, 'attachment_contact_mismatch');
        if (r.communication_line_id) {
          must(ref('communication_lines', r.communication_line_id, tenant).id === parent.line, 'attachment_line_mismatch');
        }
        return { ...result, write: () => tx.$executeRaw`
          INSERT INTO saas.conversation_attachments (id, tenant_id, line_id, conversation_id, message_id,
            file_name, mime_type, size_bytes, created_at)
          VALUES (${id}::uuid, ${tenant}::uuid, ${parent.line}::uuid, ${parent.conversation}::uuid, ${parent.id}::uuid,
            ${r.original_filename ?? 'archivo histórico'}, ${r.mime_type}, ${r.size}::bigint, ${r.created_at})
        ` };
      }
      case 'assignments': {
        const member = user(r.user_id, tenant);
        must(!r.is_active && r.released_at, 'active_assignment_requires_reconciliation');
        return { ...result, write: () => tx.$executeRaw`
          INSERT INTO saas.conversation_assignments (id, tenant_id, line_id, conversation_id, membership_id, assigned_at, ended_at)
          VALUES (${id}::uuid, ${tenant}::uuid, ${parent.line}::uuid, ${parent.id}::uuid, ${member.id}::uuid, ${r.assigned_at}, ${r.released_at})
        ` };
      }
      case 'campaigns': {
        const line = ref('communication_lines', r.line_id, tenant);
        const template = ref('managed_templates', r.template_id, tenant);
        const member = user(r.created_by, tenant);
        must(template.accountId === line.accountId, 'template_line_account_mismatch');
        return { ...result, line: line.id, write: () => tx.$executeRaw`
          INSERT INTO saas.whatsapp_campaigns (id, tenant_id, line_id, account_id, integration_id, template_id, template_version,
            created_by_member_id, actor_member_id, actor_user_id, request_key, request_hash, name, purpose, state, created_at, updated_at)
          VALUES (${id}::uuid, ${tenant}::uuid, ${line.id}::uuid, ${line.accountId}::uuid, ${line.integrationId}::uuid,
            ${template.id}::uuid, ${template.version}, ${member.id}::uuid, ${member.id}::uuid, ${member.userId}::uuid,
            ${r.idempotency_key}::uuid, ${hash(r)}, ${r.name}, ${r.purpose}, ${r.status === 'completed' ? 'completed' : 'cancelled'},
            ${r.created_at}, ${r.updated_at})
        ` };
      }
      case 'campaign_recipients': {
        const citizen = ref('citizens', r.citizen_id ?? manifest.campaignContacts?.[r.id], tenant);
        must(citizen.phone === r.phone, 'campaign_recipient_phone_mismatch');
        const dispatch = ['accepted', 'rejected', 'unknown', 'retry_exhausted'].includes(r.dispatch_state)
          ? r.dispatch_state : 'cancelled';
        const receipt = ['sent', 'delivered', 'read', 'failed'].includes(r.status) ? r.status : undefined;
        return { ...result, write: () => tx.$executeRaw`
          INSERT INTO saas.whatsapp_campaign_recipients (id, tenant_id, line_id, campaign_id, contact_id, phone,
            rendered_body, cancelled_at, archived_dispatch, archived_receipt)
          VALUES (${id}::uuid, ${tenant}::uuid, ${parent.line}::uuid, ${parent.id}::uuid, ${citizen.id}::uuid, ${r.phone},
            'Historial importado', ${r.created_at}, ${dispatch}, ${receipt ?? null})
        ` };
      }
      default: throw new Error('unsupported_entity');
    }
  };
}

async function transfer(target, manifest, snapshotRows, apply, report) {
  class Rollback extends Error {}
  try {
    await target.$transaction(async (tx) => {
      const [identity] = await tx.$queryRaw`
        SELECT current_database() = ${allowedTarget} AND current_user = 'nexo_migrator'
          AND current_setting('cluster_name') = 'nexo-saas-local'
          AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb)
          AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
          AND EXISTS (SELECT FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
            WHERE e.extname = 'pgcrypto' AND n.nspname = 'saas')
          AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = 'citizens') AS safe
        FROM pg_roles r WHERE r.rolname = current_user
      `;
      must(identity?.safe, 'unsafe_destination_or_pgcrypto');
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'legacy-transfer:' + manifest.source}, 0)) IS NULL AS locked`;
      const links = new Map();
      const plan = transform({ tx, manifest, links });
      for (const [entity, rows] of snapshotRows) {
        const mapped = new Map();
        links.set(entity, mapped);
        for (const row of rows) {
          let destination;
          await tx.$executeRaw`SAVEPOINT transfer_row`;
          try {
            destination = await plan(entity, row);
            const { id, tenant, write, exists, ...mapping } = destination;
            const fingerprint = hash([row, id, tenant, mapping]);
            const records = await tx.$queryRaw`
              SELECT tenant_id, target_id, fingerprint FROM saas.offline_transfer_records
              WHERE (source, entity, source_id) = (${manifest.source}, ${entity}, ${String(row.id)})
            `;
            let outcome = 'omitted';
            if (records.length) {
              must(records.length === 1 && records[0].tenant_id === tenant && records[0].target_id === id &&
                records[0].fingerprint === fingerprint, 'record_changed_since_transfer');
              if (write) {
                if (exists) {
                  must(await exists(), 'transferred_record_missing');
                } else {
                  const table = differentTargets[entity] ?? entity;
                  // Entity names originate in the fixed sourceFields catalogue.
                  const [check] = await tx.$queryRawUnsafe(
                    'SELECT EXISTS (SELECT FROM saas.' + table + ' WHERE (tenant_id, id) = ($1::uuid, $2::uuid)) AS present',
                    tenant, id,
                  );
                  must(check.present, 'transferred_record_missing');
                }
              }
            } else {
              if (write) await write();
              await tx.$executeRaw`
                INSERT INTO saas.offline_transfer_records (source, entity, source_id, tenant_id, target_id, fingerprint)
                VALUES (${manifest.source}, ${entity}, ${String(row.id)}, ${tenant}::uuid, ${id}::uuid, ${fingerprint})
              `;
              outcome = write ? 'transferred' : 'mapped';
            }
            mapped.set(String(row.id), destination);
            report.count(tenant, entity, outcome);
          } catch (error) {
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT transfer_row`;
            const code = error.meta?.code ?? error.message;
            report.rejected.push({ entity, sourceId: row.id, reason: /^[a-z0-9_]{1,80}$/.test(code) ? code : 'invalid_record' });
            report.count(destination?.tenant ?? 'unassigned', entity, 'rejected');
          } finally {
            await tx.$executeRaw`RELEASE SAVEPOINT transfer_row`;
          }
        }
      }
      if (!apply || report.rejected.length) throw new Rollback();
      report.committed = true;
    }, { timeout: 120_000 });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
}

async function main() {
  const [mode, path] = process.argv.slice(2);
  must(['--dry-run', '--apply'].includes(mode) && path && process.argv.length === 4, 'usage_transfer_dry_run_or_apply_manifest');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  validateManifest(manifest);
  const source = client('NEXO_OFFLINE_SOURCE_URL', allowedSource, 'nexo_legacy_reader', 'public');
  const target = client('NEXO_OFFLINE_TARGET_URL', allowedTarget, 'nexo_migrator', 'saas');
  const totals = {};
  const report = {
    mode: mode.slice(2), source: manifest.source, committed: false, rejected: [],
    count(tenant, entity, outcome) {
      const row = (totals[tenant] ??= {})[entity] ??= { transferred: 0, mapped: 0, omitted: 0, rejected: 0 };
      row[outcome]++;
    },
  };
  try {
    const rows = await snapshot(source);
    await transfer(target, manifest, rows, mode === '--apply', report);
    console.log(JSON.stringify({ ...report, totals, sourceCounts: Object.fromEntries(rows.map(([entity, found]) => [entity, found.length])) }, undefined, 2));
    if (report.rejected.length) process.exitCode = 1;
  } finally {
    await Promise.all([source.$disconnect(), target.$disconnect()]);
  }
}

main().catch((error) => {
  const code = error.meta?.code ?? error.message;
  console.error(/^[a-z0-9_]{1,80}$/.test(code) ? code : 'offline_transfer_failed');
  process.exitCode = 1;
});
