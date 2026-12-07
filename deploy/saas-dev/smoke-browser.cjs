const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(35000);
    const url = new URL(process.env.NEXO_DEV_SMOKE_ORIGIN ?? 'http://127.0.0.1:3000');
    assert.equal(url.protocol, 'http:');
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.pathname, '/');
    assert.equal(url.href, url.origin + '/');
    const origin = url.origin;
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    assert.equal(new URL(page.url()).pathname, '/saas');
    await page.getByLabel(/correo/i).fill('shared@example.test');
    await page.getByLabel('Contraseña', { exact: true }).fill(process.env.NEXO_LOCAL_FIXTURE_SHARED_PASSWORD);
    await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    const company = page.getByLabel('Empresa activa');
    await company.selectOption({ label: 'Company B' });
    const panel = page.getByRole('region', { name: 'Campañas de WhatsApp' });
    await panel.waitFor();
    await panel.getByRole('button', { name: 'Bienvenida de ejemplo', exact: true }).click();
    await panel.getByText(/Entregado · 1/).waitFor();
    const marker = 'Ensayo navegador ' + Date.now();
    await panel.getByLabel('Nombre de campaña').fill(marker);
    await panel.getByLabel('Propósito').fill('Verificar campaña y cambio de empresa');
    await panel.getByLabel('Plantilla aprobada').selectOption({ label: 'Bienvenida local' });
    const recipient = panel.locator('select[name=recipients]');
    const selected = await recipient.locator('option').first().getAttribute('value');
    await recipient.selectOption([selected]);
    await panel.getByLabel('Valor o nombre del campo').fill('SaaS');
    await panel.getByRole('checkbox', { name: /consentimiento/ }).check();
    await panel.getByRole('button', { name: 'Guardar borrador' }).click();
    await panel.getByRole('heading', { name: marker + ' · Borrador' }).waitFor();
    await company.selectOption({ label: 'Company A' });
    await page.getByRole('heading', { name: 'Company A', exact: true }).waitFor();
    await panel.waitFor({ state: 'detached' });
    assert.equal(await page.getByText(marker, { exact: true }).count(), 0);
    await company.selectOption({ label: 'Company B' });
    await panel.getByRole('button', { name: marker, exact: true }).waitFor();
    await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).waitFor();
    console.log('PASS browser: root redirect, sign-in, draft campaign, tenant switch without stale data, logout');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(String(error)); process.exitCode = 1; });
