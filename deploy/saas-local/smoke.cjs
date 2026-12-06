'use strict';

// Node 20+: use `node deploy/saas-local/smoke.cjs` and supply one JSON object on stdin.
// Required: mode ('simulation' or 'receive-only'), tenantA and tenantB (slugs),
// contactPhone (same normalized fixture phone in both tenants), and owner,
// shared, restricted ({ email, password } each). Owner and restricted belong
// to A only; shared is an admin in both. All three accounts must be preseeded.
// In simulation mode also supply simulation: { lineId, callbackId, wabaId,
// phoneNumberId, signingSecret, senderPhone }. Use a normalized senderPhone and the dedicated local
// fake-provider line, callback secret and a synthetic sender reserved for smoke.
// This creates durable simulated history, with a fresh marker for each run.
const { createHmac, randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout: sleep } = require('node:timers/promises');

const api = 'http://127.0.0.1:18002/api/saas';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const slug = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const phone = /^[1-9]\d{7,14}$/;
const metaId = /^[1-9]\d{0,31}$/;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const nonempty = (value) => typeof value === 'string' && value.length > 0;
const jsonType = { 'Content-Type': 'application/json' };

class SmokeError extends Error {}

function check(condition, label) {
  if (!condition) throw new SmokeError(label);
}

async function input() {
  check(Number(process.versions.node.split('.')[0]) >= 20, 'Node 20 or newer is required');
  check(!process.stdin.isTTY, 'supply the fixture JSON on stdin');
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    raw += chunk;
    check(raw.length <= 16_384, 'fixture JSON exceeds 16 KiB');
  }
  let fixture;
  try {
    fixture = JSON.parse(raw);
  } catch {
    throw new SmokeError('invalid fixture JSON on stdin');
  }
  check(['simulation', 'receive-only'].includes(fixture?.mode), 'invalid fixture mode');
  check(matches(fixture.tenantA, slug) && matches(fixture.tenantB, slug) && fixture.tenantA !== fixture.tenantB,
    'tenantA and tenantB must be distinct fixture slugs');
  check(matches(fixture.contactPhone, phone), 'contactPhone must be normalized digits');
  for (const role of ['owner', 'shared', 'restricted']) {
    check(matches(fixture[role]?.email, /^[^@\s]+@[^@\s]+\.test$/i) && nonempty(fixture[role]?.password),
      `${role} requires a fixture .test email and password`);
  }
  check(new Set(['owner', 'shared', 'restricted'].map((role) => fixture[role].email.toLowerCase())).size === 3,
    'fixture accounts must be distinct');
  if (fixture.mode === 'simulation') {
    const sim = fixture.simulation;
    check(matches(sim?.lineId, uuid) && matches(sim.callbackId, /^[A-Za-z0-9_-]{1,128}$/)
      && matches(sim.wabaId, metaId) && matches(sim.phoneNumberId, metaId)
      && nonempty(sim.signingSecret) && matches(sim.senderPhone, phone), 'invalid simulation fixtures');
  }
  return fixture;
}

async function request(label, path, status, { method = 'GET', headers, body, error } = {}) {
  // No configurable destination or redirects; do not echo network errors, headers or bodies.
  let response;
  let raw;
  try {
    response = await fetch(api + path, { method, headers, body, redirect: 'error', signal: AbortSignal.timeout(8_000) });
    raw = await response.text();
  } catch {
    throw new SmokeError(`${label}: loopback HTTP request failed or timed out`);
  }
  check(response.status === status, `${label}: expected HTTP ${status}, got ${response.status}`);
  if (status === 204) {
    check(raw === '', `${label}: expected empty response`);
    return {};
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new SmokeError(`${label}: expected JSON response`);
  }
  if (error !== undefined) check(data?.error === error, `${label}: expected error ${error}`);
  return { data, cookies: response.headers.getSetCookie() };
}

function cookie(cookies, name) {
  const prefix = name + '=';
  const values = cookies.filter((value) => value.startsWith(prefix));
  check(values.length === 1 && values[0].split(';', 1)[0].length > prefix.length, `missing ${name} cookie`);
  return values[0].split(';', 1)[0];
}

function bearer(session, tenantId) {
  return { Authorization: 'Bearer ' + session.accessToken, ...(tenantId && { 'X-Tenant-Id': tenantId }) };
}

function updateSession(session, { data, cookies }) {
  // Capture the token first so even a malformed response can be cleaned up.
  if (nonempty(data?.accessToken)) session.accessToken = data.accessToken;
  check(nonempty(data?.accessToken) && matches(data.userId, uuid) && matches(data.sessionId, uuid),
    'invalid authentication response');
  session.userId = data.userId;
  session.sessionId = data.sessionId;
  session.refresh = cookie(cookies, 'nexo_saas_refresh');
  session.receipt = cookie(cookies, 'nexo_saas_logout');
}

async function login(role, { email, password }, sessions) {
  const session = {};
  sessions.push(session);
  updateSession(session, await request(`${role} login`, '/auth/login', 200, {
    method: 'POST', headers: jsonType, body: JSON.stringify({ email, password }),
  }));
  return session;
}

async function memberships(role, session, expected) {
  const { data } = await request(`${role} memberships`, '/tenants', 200, { headers: bearer(session) });
  check(Array.isArray(data) && data.length === expected.length
    && expected.every((key) => data.some((row) => row?.slug === key && matches(row.id, uuid) && nonempty(row.name))),
  `${role}: unexpected tenant memberships`);
  return Object.fromEntries(data.map(({ id, slug: key }) => [key, id]));
}

function items(data, label) {
  check(Array.isArray(data?.items), `${label}: expected an items array`);
  return data.items;
}

async function verifyTenants(fixture, { owner, shared, restricted }) {
  const { tenantA, tenantB, contactPhone } = fixture;
  const { [tenantA]: a, [tenantB]: b } = await memberships('shared', shared, [tenantA, tenantB]);
  check(a !== b && (await memberships('owner', owner, [tenantA]))[tenantA] === a
    && (await memberships('restricted', restricted, [tenantA]))[tenantA] === a, 'inconsistent tenant IDs');
  const ownerHeaders = bearer(owner, a);
  const { data: roster } = await request('owner member roster', '/tenant/members', 200, { headers: ownerHeaders });
  for (const [role, expectedRole] of [['owner', 'owner'], ['shared', 'admin'], ['restricted', 'member']]) {
    check(Array.isArray(roster) && roster.some((row) => row?.email?.toLowerCase() === fixture[role].email.toLowerCase()
      && row.status === 'active' && Array.isArray(row.roles) && row.roles.includes(expectedRole)), `missing active ${role} member`);
  }
  await request('restricted member roster', '/tenant/members', 403, {
    headers: bearer(restricted, a), error: 'permission_or_module_unavailable',
  });
  await request('restricted tenant switch', '/tenant', 403, { headers: bearer(restricted, b), error: 'tenant_access_denied' });

  let contactA;
  for (const [id, key] of [[a, tenantA], [b, tenantB], [a, tenantA]]) {
    const headers = bearer(shared, id);
    const { data: tenant } = await request('shared tenant switch', '/tenant', 200, { headers });
    check(tenant?.id === id && tenant.slug === key, 'shared tenant switch returned the wrong tenant');
    check(Array.isArray(tenant.modules) && ['whatsapp.campaigns', 'ai_agents'].every((module) =>
      tenant.modules.some((entry) => entry?.slug === module && entry.available === false)),
    'campaigns or AI agents are not confirmed disabled');
    const { data } = await request('tenant contact search', '/contacts?q=' + contactPhone, 200, { headers });
    const contacts = items(data, 'contact search').filter((item) => item?.phone === contactPhone);
    check(contacts.length === 1 && matches(contacts[0].id, uuid), 'expected one exact fixture phone per tenant');
    const contact = contacts[0];
    if (id === a) {
      check(contactA === undefined || contactA === contact.id, 'tenant switch back changed the contact');
      contactA = contact.id;
    } else {
      check(contact.id !== contactA, 'same fixture phone resolved to the same contact across tenants');
      await request('cross-tenant contact detail', '/contacts/' + contactA, 404, { headers, error: 'not_found' });
    }
  }
  const { data: visible } = await request('restricted own contact detail', '/contacts/' + contactA, 200, {
    headers: bearer(restricted, a),
  });
  check(visible?.id === contactA && visible.phone === contactPhone, 'restricted own contact did not match fixture');
  return ownerHeaders;
}

async function until(label, read) {
  const deadline = performance.now() + 30_000;
  do {
    const found = await read();
    if (found !== undefined) return found;
    await sleep(350);
  } while (performance.now() < deadline);
  throw new SmokeError(`${label}: expected public history state did not appear within 30 seconds`);
}

async function verifyWhatsApp(fixture, headers) {
  const linesPath = '/communications/lines';
  const { data: lines } = await request('WhatsApp history profile', linesPath, 200, { headers });
  const visibleLines = items(lines, 'WhatsApp lines');
  check(lines.mode === fixture.mode && lines.operational === false, 'unexpected WhatsApp profile');
  if (fixture.mode === 'receive-only') {
    await request('receive-only dispatch route absent', `${linesPath}/${randomUUID()}/conversations/${randomUUID()}/simulation/messages`,
      404, { method: 'POST', headers, error: 'not_found' });
    console.log('OK receive-only: no dispatch route; no synthetic webhook sent');
    return;
  }

  const sim = fixture.simulation;
  check(visibleLines.some((line) => line?.id === sim.lineId.toLowerCase()), 'fixture simulator line is not visible to owner');
  const marker = 'saas-local-smoke-' + randomUUID();
  const start = Math.floor(Date.now() / 1000).toString();
  const signed = (label, events) => {
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ id: sim.wabaId, changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp', metadata: { phone_number_id: sim.phoneNumberId }, ...events,
      } }] }],
    });
    const signature = 'sha256=' + createHmac('sha256', sim.signingSecret).update(body).digest('hex');
    return request(label, '/simulation/webhooks/whatsapp/' + sim.callbackId, 204, {
      method: 'POST', headers: { ...jsonType, 'X-Hub-Signature-256': signature }, body,
    });
  };
  console.log('Simulation fixture marker: ' + marker);
  await signed('signed synthetic inbound', { messages: [{ id: 'wamid.' + marker, from: sim.senderPhone,
    timestamp: start, type: 'text', text: { body: marker } }] });
  const threadList = `${linesPath}/${sim.lineId}/conversations`;
  const thread = await until('synthetic inbound conversation', async () => {
    const { data } = await request('search fixture conversation', `${threadList}?q=${marker}`, 200, { headers });
    const rows = items(data, 'conversation search');
    if (rows.length === 0) return undefined;
    check(rows.length === 1 && matches(rows[0]?.id, uuid) && rows[0].contact?.phone === sim.senderPhone,
      'unexpected conversation for the synthetic marker');
    return `${threadList}/${rows[0].id}`;
  });
  async function message(label, direction, body) {
    const { data } = await request(label, `${thread}/messages?limit=100`, 200, { headers });
    const matchesBody = items(data, label).filter((row) => row?.direction === direction && row.body === body);
    check(matchesBody.length <= 1, `${label}: duplicate marker in history`);
    return matchesBody[0];
  }
  const inbound = await message('synthetic inbound history', 'inbound', marker);
  check(matches(inbound?.id, uuid) && inbound.type === 'text', 'missing synthetic text in history');
  const { data: caps } = await request('simulated conversation capabilities', thread + '/simulation', 200, { headers });
  check(caps?.mode === 'simulation' && caps.send === true, 'simulated dispatch is not enabled on the fixture line');

  const reply = marker + '-reply';
  const { data: queued } = await request('queue simulated reply', thread + '/simulation/messages', 202, {
    method: 'POST', headers: { ...headers, ...jsonType, 'Idempotency-Key': marker }, body: JSON.stringify({ body: reply }),
  });
  check(queued?.mode === 'simulation' && queued.state === 'queued_or_existing' && matches(queued.id, uuid),
    'invalid simulated dispatch response');
  const outbound = await until('fake-provider dispatch', async () => {
    const row = await message('simulated outbound history', 'outbound', reply);
    return row?.dispatchState === 'accepted' && row.statuses?.some(({ status }) => status === 'sent') ? row : undefined;
  });

  // The stack's built-in provider has no I/O and returns exactly sim-<job id>.
  await signed('signed synthetic read receipt', { statuses: [{ id: 'sim-' + queued.id, recipient_id: sim.senderPhone,
    timestamp: Math.floor(Date.now() / 1000).toString(), status: 'read', event_id: marker + '-read' }] });
  await until('synthetic receipt applied', async () => {
    const row = await message('simulated receipt history', 'outbound', reply);
    return row?.id === outbound.id && row.statuses?.some(({ status }) => status === 'read') ? row : undefined;
  });
  console.log('OK simulation: signed inbound, fake-provider dispatch, signed receipt applied');
}

async function main() {
  const fixture = await input();
  const { data: health } = await request('SaaS health', '/health', 200);
  check(health?.status === 'ok' && health.profile === 'saas', 'unexpected SaaS health response');
  await request('public registration disabled', '/auth/invitations/register', 403, {
    method: 'POST', error: 'invitation_registration_unavailable',
  });
  const sessions = [];
  try {
    const owner = await login('owner', fixture.owner, sessions);
    const shared = await login('shared', fixture.shared, sessions);
    const restricted = await login('restricted', fixture.restricted, sessions);
    const previous = { ...shared };
    updateSession(shared, await request('shared refresh', '/auth/refresh', 200, {
      method: 'POST', headers: { ...bearer(shared), Cookie: previous.refresh },
    }));
    check(shared.userId === previous.userId && shared.sessionId === previous.sessionId && shared.refresh !== previous.refresh,
      'refresh did not rotate the cookie for the same session');
    await request('old refresh cookie rejected', '/auth/refresh', 401, {
      method: 'POST', headers: { Cookie: previous.refresh }, error: 'session_required',
    });
    const ownerHeaders = await verifyTenants(fixture, { owner, shared, restricted });
    console.log('OK registration disabled; owner/shared/restricted sessions, membership, tenant switch and CRM isolation');
    await verifyWhatsApp(fixture, ownerHeaders);
    for (const session of sessions) {
      await request('session-specific logout', '/auth/logout/' + session.sessionId, 204, {
        method: 'POST', headers: { Cookie: session.receipt },
      });
      await request('logged-out bearer rejected', '/tenants', 401, { headers: bearer(session), error: 'invalid_session' });
      await request('logged-out refresh rejected', '/auth/refresh', 401, {
        method: 'POST', headers: { Cookie: session.refresh }, error: 'session_required',
      });
      session.closed = true;
    }
    console.log('OK refresh rotation and logout revocation');
  } finally {
    for (const session of sessions) {
      if (session.closed || !session.accessToken) continue;
      try {
        await request('session cleanup', '/auth/logout', 204, { method: 'POST', headers: bearer(session) });
      } catch {
        console.error('WARN: could not revoke one fixture session during cleanup');
      }
    }
  }
}

main().catch((error) => {
  console.error('FAIL SaaS local smoke: ' + (error instanceof SmokeError ? error.message : 'unexpected fixture or response shape'));
  process.exitCode = 1;
});
