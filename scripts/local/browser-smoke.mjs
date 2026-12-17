#!/usr/bin/env node
/**
 * Nexo Comercial — local browser smoke (Phase 7).
 *
 * Drives the real Next.js app with an isolated Playwright install and a local
 * Chromium-based browser. It never contacts an external service: every URL is
 * localhost. Screenshots are written to the OS temp directory, not the repo.
 *
 * Setup (isolated, no product dependency or lockfile change):
 *   mkdir -p /tmp/opencode/e2e && cd /tmp/opencode/e2e
 *   npm init -y && npm install playwright-core
 *
 * Env:
 *   WEB_URL=http://127.0.0.1:3000
 *   BROWSER_BIN=/opt/brave.com/brave/brave
 *   PLAYWRIGHT_CORE_PATH=/tmp/opencode/e2e/node_modules/playwright-core
 *   SAAS_OWNER_EMAIL / SAAS_OWNER_PASSWORD
 *   SAAS_SUPERADMIN_EMAIL / SAAS_SUPERADMIN_PASSWORD
 */
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PLAYWRIGHT_CORE_PATH ?? '/tmp/opencode/e2e/node_modules/playwright-core',
);

const WEB = process.env.WEB_URL ?? 'http://127.0.0.1:3000';
const BROWSER = process.env.BROWSER_BIN ?? '/opt/brave.com/brave/brave';
const SCREENS = join(tmpdir(), 'opencode', 'e2e', 'screens');
const ONLY = process.env.BROWSER_ONLY;

const results = [];
let passed = 0;

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (ok) passed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function inspect(page, label, path, options = {}) {
  const errors = [];
  const failed = [];
  const benign = (text) => /_next\/webpack-hmr/.test(text);
  const onConsole = (message) => {
    if (message.type() === 'error' && !benign(message.text())) errors.push(message.text().slice(0, 300));
  };
  // A 404 on a Next `_rsc` prefetch of a route parent is a framework artifact,
  // not a broken page (the rendered route itself is 200).
  const onPageError = (error) => errors.push(error.message.slice(0, 300));
  const onResponse = (response) => {
    const status = response.status();
    const url = response.url();
    if (status >= 500) failed.push(`${status} ${url}`);
    else if (status === 404 && !url.includes('_rsc=')) failed.push(`404 ${url}`);
    else if (status >= 400 && url.includes('/api/')) failed.push(`${status} ${url}`);
  };
  const onRequestFailed = (request) => {
    const reason = request.failure()?.errorText ?? '';
    // Aborted requests are the normal tail of a client-side navigation.
    if (reason.includes('ERR_ABORTED')) return;
    failed.push(`FAILED ${request.url()} ${reason}`.trim());
  };
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);
  let status = 0;
  try {
    const response = await page.goto(`${WEB}${path}`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    status = response?.status() ?? 0;
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(400);
    const metrics = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      heading: document.querySelector('h1,h2')?.textContent?.trim() ?? '',
      body: document.body.innerText.length,
    }));
    const file = join(SCREENS, `${label}.png`);
    await page.screenshot({ path: file, fullPage: false });
    record(`${label} loads`, status === 200 && metrics.body > 50, `status ${status} heading="${metrics.heading.slice(0, 60)}"`);
    record(`${label} no horizontal overflow`, metrics.overflow <= 1, `overflow ${metrics.overflow}px`);
    record(`${label} no console errors`, errors.length === 0, errors.slice(0, 5).join(' | '));
    record(`${label} no failing requests`, failed.length === 0, failed.slice(0, 2).join(' | '));
  } catch (error) {
    record(`${label} loads`, false, error.message.split('\n')[0]);
  } finally {
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    page.off('response', onResponse);
    page.off('requestfailed', onRequestFailed);
  }
}

async function login(page, email, password) {
  console.log(`login debug env: email=${email} passwordLength=${password.length}`);
  page.on('requestfailed', (request) => console.log(`login requestfailed ${request.url()} ${request.failure()?.errorText ?? ''}`));
  page.on('console', (message) => { if (message.type() === 'error') console.log(`login console ${message.text().slice(0, 200)}`); });
  await page.goto(`${WEB}/login`, { waitUntil: 'networkidle', timeout: 90_000 });
  // Wait for React hydration, not just the HTML: a native submit would send
  // the credentials as a GET query string.
  await page.waitForFunction(
    () => {
      const form = document.querySelector('form');
      return Boolean(form && Object.keys(form).some((key) => key.startsWith('__reactProps')));
    },
    undefined,
    { timeout: 60_000 },
  );
  // A fill that lands mid-hydration is discarded by the controlled input.
  // Retry until both values survive a render.
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await page.fill('input[type=email]', email);
    await page.fill('input[type=password]', password);
    await page.waitForTimeout(300);
    const stable =
      (await page.inputValue('input[type=email]')) === email &&
      (await page.inputValue('input[type=password]')) === password;
    if (stable) break;
    await page.waitForTimeout(500);
  }
  await page.click('button[type=submit]');
  try {
    await page.waitForURL(/\/(admin|onboarding|platform)/, { timeout: 60_000 });
  } catch (error) {
    const text = (await page.locator('body').innerText().catch(() => '')).slice(0, 300);
    console.log(`LOGIN DEBUG url=${page.url()} text=${text.replace(/\n+/g, ' | ')}`);
    throw error;
  }
}

async function main() {
  await mkdir(SCREENS, { recursive: true });
  const browser = await chromium.launch({
    executablePath: BROWSER,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    // ── Public, desktop + mobile ───────────────────────────────────────────
    if (!ONLY || ONLY === 'public') for (const [label, viewport] of [
      ['desktop', { width: 1440, height: 900 }],
      ['mobile', { width: 390, height: 844 }],
    ]) {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      await inspect(page, `public-landing-${label}`, '/');
      await inspect(page, `public-login-${label}`, '/login');
      await inspect(page, `public-catalog-${label}`, `/catalogo/${process.env.SAAS_ALFA_SLUG ?? 'nexo-demo-alfa'}`);
      await inspect(page, `public-register-${label}`, '/registro');
      await inspect(page, `public-activate-${label}`, '/activate-account');
      await context.close();
    }

    // ── Owner workspace ───────────────────────────────────────────────────
    if (!ONLY || ONLY === 'owner') {
    const ownerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const owner = await ownerContext.newPage();
    await login(owner, process.env.SAAS_OWNER_EMAIL ?? 'owner.alfa@demo.example.test', process.env.SAAS_OWNER_PASSWORD ?? '');
    await inspect(owner, 'owner-onboarding', '/onboarding/welcome');
    const cta = owner.getByRole('link', { name: /Ir a mi espacio de trabajo/i });
    record('owner welcome offers workspace entry', (await cta.count()) > 0);
    if ((await cta.count()) > 0) {
      await cta.first().click();
      await owner.waitForURL(/\/admin/, { timeout: 60_000 });
      await owner.waitForTimeout(1500);
    }
    for (const path of ['/admin', '/admin/inventario', '/admin/catalogo', '/admin/suscripcion', '/admin/tickets', '/admin/ciudadanos', '/admin/conversaciones', '/admin/campanas', '/admin/notificaciones']) {
      await inspect(owner, `owner-${path.replaceAll('/', '-').replace(/^-/, '')}`, path);
    }
    await ownerContext.close();
    }

    // ── Platform administration ───────────────────────────────────────────
    if (!ONLY || ONLY === 'platform') {
    const platformContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const platform = await platformContext.newPage();
    await login(platform, process.env.SAAS_SUPERADMIN_EMAIL ?? 'platform@demo.example.test', process.env.SAAS_SUPERADMIN_PASSWORD ?? '');
    for (const path of ['/platform', '/platform/tenants', '/platform/planes', '/platform/suscripciones', '/platform/usuarios', '/platform/cuotas']) {
      await inspect(platform, `platform-${path.replaceAll('/', '-').replace(/^-/, '')}`, path);
    }

    }
    // ── Owner workspace on a phone viewport ───────────────────────────────
    if (!ONLY || ONLY === 'mobile') {
    const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mobile = await mobileContext.newPage();
    await login(mobile, process.env.SAAS_OWNER_EMAIL ?? 'owner.alfa@demo.example.test', process.env.SAAS_OWNER_PASSWORD ?? '');
    await inspect(mobile, 'owner-workspace-mobile', '/admin');
    await inspect(mobile, 'owner-catalog-mobile', '/admin/catalogo');
    await mobileContext.close();
    }
  } finally {
    await browser.close();
  }

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${passed} passed, ${failed.length} failed (screenshots: ${SCREENS})`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`browser smoke aborted: ${error.message}`);
  process.exitCode = 1;
});
