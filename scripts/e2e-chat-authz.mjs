#!/usr/bin/env node
/**
 * Verificação de ponta a ponta, no navegador, da principal afirmação de
 * segurança: as ferramentas do Grafana rodam no navegador com a sessão do
 * usuário autenticado, então a mesma pergunta traz dados diferentes para um
 * Admin e para um Viewer.
 *
 * Pré-requisitos (somente instância de teste):
 *   1. node scripts/poc-authz.mjs                 (cria usuários/dashboards)
 *   2. scripts/mock-ollama.mjs rodando onde o Grafana consiga alcançá-lo
 *   3. pnpm exec playwright install chromium
 *
 * O próprio script configura o provider global "e2e-mock" e desativa os
 * outros providers globais (SOMENTE INSTÂNCIAS DE TESTE).
 *
 * Uso: [MOCK_LLM_URL=http://ark-mock-llm:11434] [SCREENSHOT_DIR=...] node scripts/e2e-chat-authz.mjs
 */
import { randomBytes } from 'node:crypto';
import { chromium } from '@playwright/test';

const GRAFANA = (process.env.GRAFANA_URL || 'http://localhost:3000').replace(/\/$/, '');
const ADMIN_USER = process.env.GRAFANA_ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.GRAFANA_ADMIN_PASSWORD || 'admin';
const VIEWER = 'ark-poc-viewer';
const PLUGIN = 'tooark-arkaiassistant-app';
const RESTRICTED = 'Ark PoC Restricted Dashboard';
const PUBLIC = 'Ark PoC Public Dashboard';
const SHOTS = process.env.SCREENSHOT_DIR;
// URL do scripts/mock-ollama.mjs vista A PARTIR DO servidor do Grafana.
const MOCK_LLM_URL = process.env.MOCK_LLM_URL || 'http://ark-mock-llm:11434';

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) {
    failures++;
  }
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

async function adminHeaders() {
  const login = await fetch(`${GRAFANA}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: ADMIN_USER, password: ADMIN_PASSWORD }),
  });
  const cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { Cookie: cookie, 'Content-Type': 'application/json' };
}

/**
 * Adiciona (ou substitui) o provider global "e2e-mock" apontando para o mock
 * do Ollama, mantendo o restante das configurações do plugin. Os segredos não
 * são enviados, então as chaves armazenadas são mantidas.
 */
async function configureMockProvider(headers) {
  const current = await (await fetch(`${GRAFANA}/api/plugins/${PLUGIN}/settings`, { headers })).json();
  const jsonData = current.jsonData ?? {};
  const others = (jsonData.providers ?? []).filter((p) => p.id !== 'e2e-mock').map((p) => ({ ...p, enabled: false }));
  jsonData.providers = [
    { id: 'e2e-mock', name: 'E2E mock', kind: 'ollama', baseUrl: MOCK_LLM_URL, defaultModel: 'mock', enabled: true },
    ...others,
  ];
  jsonData.enabledTools = Array.from(new Set([...(jsonData.enabledTools ?? []), 'list_dashboards']));
  const r = await fetch(`${GRAFANA}/api/plugins/${PLUGIN}/settings`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ enabled: true, pinned: true, jsonData }),
  });
  if (!r.ok) {
    throw new Error(`configure mock provider: ${r.status} ${await r.text()}`);
  }
}

async function resetViewerPassword(headers) {
  const user = await (await fetch(`${GRAFANA}/api/users/lookup?loginOrEmail=${VIEWER}`, { headers })).json();
  if (!user.id) {
    throw new Error(`user ${VIEWER} not found: run scripts/poc-authz.mjs first`);
  }
  const password = randomBytes(18).toString('base64url');
  const r = await fetch(`${GRAFANA}/api/admin/users/${user.id}/password`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ password }),
  });
  if (!r.ok) {
    throw new Error(`reset password: ${r.status}`);
  }
  return password;
}

async function askAs(browser, user, password) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${GRAFANA}/login`);
  await page.locator('input[name="user"]').fill(user);
  await page.locator('input[name="password"]').fill(password);
  await page.getByRole('button', { name: /log in|entrar|iniciar sesi/i }).click();
  const skip = page.getByRole('button', { name: /skip|pular|omitir/i });
  await Promise.race([
    page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15000 }),
    skip.waitFor({ timeout: 15000 }).then(() => skip.click()),
  ]).catch(() => undefined);

  await page.goto(`${GRAFANA}/a/${PLUGIN}/chat`);
  const input = page.getByTestId('data-testid chat-input');
  await input.waitFor({ timeout: 20000 });
  await input.fill('Which Ark PoC dashboards can I see?');
  await page.getByTestId('data-testid chat-send').click();
  const answer = page.getByText(/TOOL RESULT:/).first();
  await answer.waitFor({ timeout: 30000 });
  const text = await answer.innerText();
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/chat-${user}.png`, fullPage: true });
  }
  await context.close();
  return text;
}

async function main() {
  const headers = await adminHeaders();
  await configureMockProvider(headers);
  const viewerPassword = await resetViewerPassword(headers);
  const browser = await chromium.launch();
  try {
    const adminText = await askAs(browser, ADMIN_USER, ADMIN_PASSWORD);
    check('Admin chat answer includes the restricted dashboard', adminText.includes(RESTRICTED));
    check('Admin chat answer includes the public dashboard', adminText.includes(PUBLIC));

    const viewerText = await askAs(browser, VIEWER, viewerPassword);
    check('Viewer chat answer includes the public dashboard', viewerText.includes(PUBLIC));
    check('Viewer chat answer does NOT include the restricted dashboard', !viewerText.includes(RESTRICTED));
  } finally {
    await browser.close();
  }
  console.log(failures ? `\n${failures} check(s) failed.` : '\nAll browser checks passed.');
  process.exitCode = failures ? 1 : 0;
}

main().catch((err) => {
  console.error(`ERROR: ${err.message}`);
  process.exitCode = 2;
});
