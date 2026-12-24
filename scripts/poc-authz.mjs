#!/usr/bin/env node
/**
 * Prova de conceito de autorização. As regras estão em docs/03-security.md, e
 * os resultados em docs/09-authorization-poc.md.
 *
 * Cria um usuário Viewer, um Admin da organização que não administra o
 * servidor, uma pasta que só Admins podem ver, com um dashboard dentro, e um
 * dashboard que todos podem ver. Depois, autenticado COMO CADA USUÁRIO com um
 * cookie de sessão real (como o navegador), verifica:
 *   - se as APIs do próprio Grafana (as que as ferramentas do navegador
 *     chamam) filtram por usuário;
 *   - qual identidade e quais cabeçalhos chegam ao backend do plugin;
 *   - as verificações do lado do backend: rotas só para admin e identidade
 *     forjada;
 *   - que uma conversa salva só volta a ser legível para quem a salvou, e que
 *     um provider pessoal só funciona para o usuário dele, sem que nenhuma
 *     resposta traga a chave de API. Nenhum serviço de IA é chamado.
 *
 * Uso (Node 18+, sem dependências):
 *   GRAFANA_URL=http://localhost:3000 GRAFANA_ADMIN_USER=admin GRAFANA_ADMIN_PASSWORD=admin node scripts/poc-authz.mjs
 *
 * Execute contra uma instância de TESTE: ele cria dois usuários, uma pasta e
 * dois dashboards (todos com o prefixo "ark-poc"). Use --cleanup para
 * apagá-los.
 */
import { randomBytes } from 'node:crypto';

const GRAFANA = (process.env.GRAFANA_URL || 'http://localhost:3000').replace(/\/$/, '');
const ADMIN_USER = process.env.GRAFANA_ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.GRAFANA_ADMIN_PASSWORD || 'admin';
const PLUGIN = 'tooark-arkaiassistant-app';
const VIEWER = 'ark-poc-viewer';
const ORG_ADMIN = 'ark-poc-org-admin';
const FOLDER_UID = 'ark-poc-restricted';
const RESTRICTED_UID = 'ark-poc-restricted-dash';
const PUBLIC_UID = 'ark-poc-public-dash';

let failures = 0;
const results = [];

function check(name, ok, detail = '') {
  results.push({ name, ok });
  if (!ok) {
    failures++;
  }
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

function info(name, value) {
  console.log(`INFO  ${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
}

async function login(user, password) {
  const res = await fetch(`${GRAFANA}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user, password }),
    redirect: 'manual',
  });
  if (res.status !== 200) {
    throw new Error(`login as ${user} failed: HTTP ${res.status} ${await res.text()}`);
  }
  const cookies = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return {
    async call(method, path, body, contentType = 'application/json') {
      const r = await fetch(`${GRAFANA}${path}`, {
        method,
        headers: { Cookie: cookies, 'Content-Type': contentType, Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await r.text();
      let json;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        json = undefined;
      }
      return { status: r.status, json, text };
    },
  };
}

function dashboard(uid, title) {
  return { uid, title, tags: ['ark-poc'], panels: [], schemaVersion: 39 };
}

/** Cria um usuário, ou troca a senha do que já existe, e devolve a senha. */
async function createUser(admin, login, name, role) {
  const password = randomBytes(18).toString('base64url');
  let r = await admin.call('POST', '/api/admin/users', { name, login, password });
  let userId = r.json?.id;
  if (!userId) {
    r = await admin.call('GET', `/api/users/lookup?loginOrEmail=${login}`);
    userId = r.json?.id;
    if (!userId) {
      throw new Error(`cannot create or find user ${login}: ${r.text}`);
    }
    await admin.call('PUT', `/api/admin/users/${userId}/password`, { password });
  }
  await admin.call('PATCH', `/api/org/users/${userId}`, { role });
  return password;
}

async function setup(admin) {
  const passwords = {
    viewer: await createUser(admin, VIEWER, 'Ark PoC Viewer', 'Viewer'),
    orgAdmin: await createUser(admin, ORG_ADMIN, 'Ark PoC Org Admin', 'Admin'),
  };

  let r = await admin.call('POST', '/api/folders', { uid: FOLDER_UID, title: 'Ark PoC Restricted' });
  if (r.status !== 200 && r.status !== 409 && r.status !== 412) {
    throw new Error(`create folder: ${r.status} ${r.text}`);
  }
  // Lista vazia = só Admins (e o admin do servidor) mantêm o acesso.
  r = await admin.call('POST', `/api/folders/${FOLDER_UID}/permissions`, { items: [] });
  if (r.status !== 200) {
    throw new Error(`set folder permissions: ${r.status} ${r.text}`);
  }
  for (const [uid, title, folderUid] of [
    [RESTRICTED_UID, 'Ark PoC Restricted Dashboard', FOLDER_UID],
    [PUBLIC_UID, 'Ark PoC Public Dashboard', ''],
  ]) {
    r = await admin.call('POST', '/api/dashboards/db', {
      dashboard: dashboard(uid, title),
      folderUid,
      overwrite: true,
    });
    if (r.status !== 200) {
      throw new Error(`create dashboard ${uid}: ${r.status} ${r.text}`);
    }
  }
  return passwords;
}

async function cleanup(admin) {
  await admin.call('DELETE', `/api/dashboards/uid/${PUBLIC_UID}`);
  await admin.call('DELETE', `/api/folders/${FOLDER_UID}?forceDeleteRules=true`);
  for (const login of [VIEWER, ORG_ADMIN]) {
    const r = await admin.call('GET', `/api/users/lookup?loginOrEmail=${login}`);
    if (r.json?.id) {
      await admin.call('DELETE', `/api/admin/users/${r.json.id}`);
    }
  }
  console.log('Cleaned up ark-poc resources.');
}

/**
 * Guarda, como o Viewer, o que o backend selou para ele, do jeito que o
 * navegador faz: no armazenamento por usuário do Grafana. Depois, os
 * administradores tentam chegar até lá. Devolve a URL do objeto.
 */
async function storeAsViewer({ admin, orgAdmin, viewer }, object, data, { sealed, secret }) {
  const { uid } = (await viewer.call('GET', '/api/user')).json;
  const { namespace } = (await viewer.call('GET', '/api/frontend/settings')).json;
  const collection = `/apis/userstorage.grafana.app/v0alpha1/namespaces/${namespace}/user-storage`;
  const name = `${PLUGIN}.${object}:${uid}`;
  const url = `${collection}/${encodeURIComponent(name)}`;
  await viewer.call('DELETE', url);
  let r = await viewer.call('POST', collection, {
    metadata: { name, labels: { user: uid, service: PLUGIN } },
    spec: { data },
  });
  check('The user stores it in Grafana', r.status === 201, `HTTP ${r.status}`);

  const patch = { spec: { data: Object.fromEntries(Object.keys(data).map((key) => [key, 'changed'])) } };
  for (const [method, body, type] of [['GET'], ['PATCH', patch, 'application/merge-patch+json'], ['DELETE']]) {
    r = await orgAdmin.call(method, url, body, type);
    check(`Organization admin is refused: ${method}`, r.status === 403 && !r.text.includes(sealed), `HTTP ${r.status}`);
  }
  r = await orgAdmin.call('GET', collection);
  check('Organization admin cannot list what users stored', r.status === 403, `HTTP ${r.status}`);

  // O administrador do servidor alcança o objeto.
  r = await admin.call('GET', url);
  info('Server admin reads the stored object', `HTTP ${r.status}`);
  check('What Grafana stores has no readable secret', r.text.includes(sealed) && !r.text.includes(secret));
  return url;
}

/** Salva uma conversa como o Viewer. Depois, cada um tenta abri-la no backend. */
async function savedConversations(users, res) {
  const { admin, orgAdmin, viewer } = users;
  const secret = `ark-poc-secret-${randomBytes(8).toString('hex')}`;
  const id = `1-${randomBytes(8).toString('hex')}`;
  const messages = [{ role: 'user', content: secret }];
  const open = async (as, from) => as.call('POST', `${res}/me/conversations/open-messages`, from);

  let r = await viewer.call('POST', `${res}/me/conversations/seal`, { id, title: secret, dashboards: 0, messages });
  check('Backend seals a conversation for its user', r.status === 200 && r.json.login === VIEWER, `HTTP ${r.status}`);
  if (r.status !== 200) {
    throw new Error(`cannot seal a conversation: ${r.text}`);
  }
  const { sealedHeader, sealedMessages } = r.json;
  check('What it returns to store has no readable text', !(sealedHeader + sealedMessages).includes(secret));
  r = await viewer.call('POST', `${res}/me/conversations/seal`, { id, title: 'x', messages, login: ADMIN_USER });
  check('Nobody can seal for another user', r.status === 400, `HTTP ${r.status}`);

  const url = await storeAsViewer(
    users,
    'conversation-1',
    { id, messages: sealedMessages },
    { sealed: sealedMessages, secret }
  );
  for (const [who, as] of [
    ['server admin', admin],
    ['organization admin', orgAdmin],
  ]) {
    r = await open(as, { id, messages: sealedMessages });
    check(`Backend does not open it for the ${who}`, r.status === 422 && !r.text.includes(secret), `HTTP ${r.status}`);
    r = await as.call('POST', `${res}/me/conversations/open-headers`, { headers: { [id]: sealedHeader } });
    check(`Backend does not show its title to the ${who}`, r.status === 200 && !r.text.includes(secret));
  }

  r = await viewer.call('GET', url);
  r = await open(viewer, { id, messages: r.json?.spec?.data?.messages });
  check('Its user reads it back', r.status === 200 && r.json.messages[0].content === secret, `HTTP ${r.status}`);
  r = await open(viewer, { id: id.replace('1-', '2-'), messages: sealedMessages });
  check('It does not open as another conversation', r.status === 422, `HTTP ${r.status}`);
  r = await viewer.call('DELETE', url);
  check('Its user deletes it', r.status === 200, `HTTP ${r.status}`);
}

/** Cria um provider pessoal como o Viewer. Depois, cada um tenta usá-lo. */
async function personalProviders(users, res) {
  const { admin, orgAdmin, viewer } = users;
  const key = `ark-poc-key-${randomBytes(12).toString('hex')}`;
  const id = 'provider-1';
  const input = { id, name: 'Ark PoC', kind: 'anthropic' };
  const seal = async (body) => viewer.call('POST', `${res}/me/providers/seal`, { ...input, ...body });

  let r = await seal({ apiKey: key });
  if (r.status === 403) {
    throw new Error('personal providers are off: set jsonData.personalProvidersEnabled to true (test instances only)');
  }
  check('Backend seals a provider for its user', r.status === 200 && r.json.login === VIEWER, `HTTP ${r.status}`);
  if (r.status !== 200) {
    throw new Error(`cannot seal a provider: ${r.text}`);
  }
  check('The answer does not repeat the API key', !r.text.includes(key));
  const { provider } = r.json;
  const { sealed } = provider;
  r = await seal({ apiKey: key, login: ADMIN_USER });
  check('Nobody can seal for another user', r.status === 400, `HTTP ${r.status}`);

  const url = await storeAsViewer(users, 'providers', { [id]: JSON.stringify(provider) }, { sealed, secret: key });
  for (const [who, as] of [
    ['server admin', admin],
    ['organization admin', orgAdmin],
  ]) {
    const messages = [{ role: 'user', content: 'hi' }];
    for (const [path, body] of [
      ['me/providers/test', { id, sealed }],
      ['models', { profile: `personal:${id}`, sealed }],
      ['chat', { profile: `personal:${id}`, sealed, model: 'any', messages }],
      ['me/providers/seal', { ...input, sealed }],
    ]) {
      r = await as.call('POST', `${res}/${path}`, body);
      check(`The ${who} cannot use it: /${path}`, r.status === 422 && !r.text.includes(key), `HTTP ${r.status}`);
    }
  }

  // Sem uma chave digitada, o backend precisa abrir a que está guardada.
  r = await viewer.call('GET', url);
  const stored = JSON.parse(r.json.spec.data[id]).sealed;
  r = await seal({ name: 'Ark PoC renamed', sealed: stored });
  check(
    'Its user changes it without typing the key',
    r.status === 200 && r.json.provider.hasSecret && !r.text.includes(key)
  );
  r = await seal({ kind: 'openai', sealed: stored });
  check('Its key does not go to another AI service', r.status === 400 && !r.text.includes(key), `HTTP ${r.status}`);
  r = await seal({ id: 'provider-2', sealed: stored });
  check('It does not open as another provider', r.status === 422, `HTTP ${r.status}`);
  r = await viewer.call('DELETE', url);
  check('Its user deletes it', r.status === 200, `HTTP ${r.status}`);
}

async function main() {
  const admin = await login(ADMIN_USER, ADMIN_PASSWORD);
  if (process.argv.includes('--cleanup')) {
    await cleanup(admin);
    return;
  }
  const health = await admin.call('GET', '/api/health');
  info('Grafana version', health.json?.version ?? 'unknown');

  const passwords = await setup(admin);
  const viewer = await login(VIEWER, passwords.viewer);
  const orgAdmin = await login(ORG_ADMIN, passwords.orgAdmin);
  const res = `/api/plugins/${PLUGIN}/resources`;

  console.log('\n== 1. Grafana APIs used by the browser tools (user session) ==');
  let r = await viewer.call('GET', '/api/search?type=dash-db&tag=ark-poc');
  const viewerUids = (r.json ?? []).map((d) => d.uid);
  check('Viewer search lists the public dashboard', viewerUids.includes(PUBLIC_UID), viewerUids.join(','));
  check('Viewer search does NOT list the restricted dashboard', !viewerUids.includes(RESTRICTED_UID));
  r = await viewer.call('GET', `/api/dashboards/uid/${RESTRICTED_UID}`);
  check('Viewer cannot read the restricted dashboard', r.status === 403 || r.status === 404, `HTTP ${r.status}`);
  check('Viewer response has no restricted content', !r.text.includes('Ark PoC Restricted Dashboard'));
  r = await admin.call('GET', '/api/search?type=dash-db&tag=ark-poc');
  const adminUids = (r.json ?? []).map((d) => d.uid);
  check('Admin search lists both dashboards', adminUids.includes(PUBLIC_UID) && adminUids.includes(RESTRICTED_UID));
  r = await admin.call('GET', `/api/dashboards/uid/${RESTRICTED_UID}`);
  check('Admin can read the restricted dashboard', r.status === 200, `HTTP ${r.status}`);

  console.log('\n== 2. What reaches the plugin backend ==');
  r = await viewer.call('GET', `${res}/whoami`);
  if (r.status === 404) {
    throw new Error(
      'diagnostics are off: set jsonData.diagnostics to true in dev/plugins/apps.yaml (test instances only)'
    );
  }
  if (r.status !== 200) {
    throw new Error(`plugin backend not reachable (is the app enabled?): ${r.status} ${r.text}`);
  }
  check(
    'Backend sees the Viewer identity',
    r.json.login === VIEWER && r.json.role === 'Viewer',
    `${r.json.login}/${r.json.role}`
  );
  info('Header names received by the backend', r.json.headerNames);
  info('Cookie forwarded to backend', r.json.hasCookie);
  info('Authorization forwarded to backend', r.json.hasAuthz);
  info('X-Grafana-Id forwarded to backend', r.json.hasIdToken);
  check(
    'No reusable user credential reaches the backend (cookie/Authorization)',
    !r.json.hasCookie && !r.json.hasAuthz,
    'tools must therefore run in the browser'
  );
  r = await admin.call('GET', `${res}/whoami`);
  check('Backend sees the Admin identity', r.json?.role === 'Admin', `${r.json?.login}/${r.json?.role}`);

  console.log('\n== 3. Backend authorization checks ==');
  r = await viewer.call('POST', `${res}/admin/providers/anything/test`);
  check('Viewer is refused on admin route', r.status === 403, `HTTP ${r.status}`);
  r = await viewer.call('POST', `${res}/chat`, {
    profile: 'global:x',
    messages: [{ role: 'user', content: 'hi' }],
    userId: 1,
    login: ADMIN_USER,
  });
  check('Forged identity fields are rejected', r.status === 400, `HTTP ${r.status}`);

  console.log('\n== 4. Saved conversations ==');
  await savedConversations({ admin, orgAdmin, viewer }, res);

  console.log('\n== 5. Personal providers ==');
  await personalProviders({ admin, orgAdmin, viewer }, res);

  console.log(`\n${results.length - failures}/${results.length} checks passed.`);
  process.exitCode = failures ? 1 : 0;
}

main().catch((err) => {
  console.error(`ERROR: ${err.message}`);
  process.exitCode = 2;
});
