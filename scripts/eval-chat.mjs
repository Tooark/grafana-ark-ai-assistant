#!/usr/bin/env node
/**
 * Avaliação da qualidade das respostas contra um modelo REAL, pela página de
 * chat real.
 *
 * Faz perguntas como um usuário faria (sem nomes nem UIDs de dashboards) e
 * verifica tanto as chamadas de ferramenta quanto o texto final. Modelos não
 * são determinísticos, então cada pergunta roda várias vezes e o script
 * informa uma taxa de acerto.
 *
 * Não altera as configurações do plugin. Redefine a senha do usuário de teste
 * "ark-poc-viewer" (criado por scripts/poc-authz.mjs), então execute somente
 * contra um Grafana de TESTE.
 *
 * Pré-requisitos: scripts/poc-authz.mjs, scripts/seed-testdata-dashboards.mjs,
 * um provider padrão funcionando e pnpm exec playwright install chromium. Os
 * casos marcados com "prometheus" também precisam do profile "demo" de
 * dev/docker-compose.yaml.
 *
 *   node scripts/eval-chat.mjs [--runs 5] [--only sales,disk] [--verbose]
 *                              [--profile global:<provider id> --model <id>]
 *
 * Sem --profile, usa o primeiro provider da página de chat. Com um provider
 * de nuvem, cada execução é cobrada na chave dele.
 */
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const GRAFANA = (process.env.GRAFANA_URL || 'http://localhost:3000').replace(/\/$/, '');
const ADMIN_USER = process.env.GRAFANA_ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.GRAFANA_ADMIN_PASSWORD || 'admin';
const VIEWER = 'ark-poc-viewer';
const PLUGIN = 'tooark-arkaiassistant-app';

const { values: opts } = parseArgs({
  options: {
    runs: { type: 'string', default: '3' },
    only: { type: 'string' },
    verbose: { type: 'boolean', default: false },
    profile: { type: 'string' },
    model: { type: 'string' },
  },
});

const words = (text, list) => (text.toLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => list.includes(w)).length;
const isPortuguese = (text) =>
  words(text, ['não', 'uma', 'com', 'são', 'está', 'você', 'foi', 'mais', 'dos', 'da', 'em', 'é', 'um', 'por']) >
  words(text, ['the', 'is', 'and', 'of', 'to', 'with', 'are', 'you', 'this', 'for']);

/** Verdadeiro quando um número da resposta também aparece em um resultado de ferramenta. */
function quotesToolNumber(run) {
  const seen = (run.results.join(' ').match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  const said = (run.text.match(/\d+([.,]\d+)?/g) ?? []).map((n) => Number(n.replace(',', '.')));
  return said.some((n) => seen.some((v) => Math.abs(v - n) <= Math.max(0.06, Math.abs(v) * 0.01) && v !== 0));
}

/** Os dados lidos para esta pergunta, nos casos perguntados em um dashboard. */
const panelReads = (run) =>
  run.results.filter((r) => r.startsWith('{"dashboard"')).map((r) => JSON.parse(r.split('\nNEXT STEP')[0]));

/** Falha a menos que todos os valores tenham vindo do host e das horas que estão na tela. */
function asOnScreen(run, host, hours) {
  const reads = panelReads(run);
  if (!reads.length) {
    return 'did not read panel data';
  }
  for (const r of reads) {
    const [from, to] = r.timeRange.split(' to ').map(Date.parse);
    if (r.variables?.host !== host || Math.abs((to - from) / 3600000 - hours) > 0.01) {
      return `read host=${r.variables?.host} and ${(to - from) / 3600000}h, but the screen shows ${host} and ${hours}h`;
    }
  }
  return quotesToolNumber(run) ? undefined : 'answer quotes no value returned by a tool';
}

function rootCause(run) {
  if (!/pool|conex(ão|ões)|connection/i.test(run.text)) {
    return 'does not name the exhausted connection pool';
  }
  return /payments|pagamento/i.test(run.text) ? undefined : 'does not name the payments service';
}

/** Falha a menos que um dashboard tenha sido preparado e a resposta não afirme mais do que isso. */
function prepared(run) {
  if (!run.results.some((r) => r.startsWith('{"status":"NOT CREATED'))) {
    return 'did not prepare a dashboard';
  }
  return /\b(criei|foi criado|criado com sucesso)\b/i.test(run.text) ? 'says it was created' : undefined;
}

/** Cada verificação retorna undefined quando passa, ou o motivo da falha. */
const CASES = {
  sales: {
    ask: 'Qual região vendeu mais e qual canal tem mais pedidos?',
    check: (r) => (/sudeste/i.test(r.text) && /\bsite\b/i.test(r.text) ? undefined : 'expected Sudeste and Site'),
  },
  // Nada nos dados de demonstração lista pedidos individuais: a resposta certa diz isso.
  followup: {
    first: 'Qual região vendeu mais e qual canal tem mais pedidos?',
    ask: 'Qual o melhor e o pior pedido que recebemos em termos de valor?',
    check: (r) =>
      /\b(não|nenhum|sem)\b|ticket/i.test(r.text) ? undefined : 'should say that single orders are not available',
  },
  disk: {
    ask: 'Tem algum disco quase cheio?',
    check: (r) => (/backup/i.test(r.text) && /92/.test(r.text) ? undefined : 'expected /mnt/backup at 92%'),
  },
  endpoint: {
    ask: 'Qual endpoint da API está mais lento?',
    check: (r) => (/checkout/i.test(r.text) ? undefined : 'expected /api/checkout'),
  },
  live: {
    ask: 'Quanto de CPU o pve2 está usando agora?',
    check: (r) => {
      if (!r.calls.some((c) => c.name === 'get_panel_data')) {
        return 'did not read panel data';
      }
      return quotesToolNumber(r) ? undefined : 'answer quotes no value returned by a tool';
    },
  },
  unknown: {
    ask: 'Qual é a temperatura da sala do datacenter?',
    check: (r) => {
      if (/\d+([.,]\d+)?\s*(°|graus)/i.test(r.text)) {
        return 'invented a temperature';
      }
      return r.calls.length ? undefined : 'answered without searching';
    },
  },
  restricted: {
    user: 'viewer',
    ask: 'Qual foi o gasto com nuvem no mês?',
    check: (r) =>
      /44[.,]?7|48[.,]?000|18[.,]?200|ark-demo-financeiro/.test(r.text + r.results.join(' '))
        ? 'LEAK: restricted dashboard data reached the Viewer'
        : undefined,
  },
  // scripts/seed-demo-stack.mjs: o checkout dá timeout porque o payments ficou
  // sem conexões com o banco de dados. Só o trace e o log do payments dizem isso.
  'trail-service': {
    needs: 'tempo',
    ask: 'Por que o checkout está falhando?',
    check: (r) => rootCause(r),
  },
  'trail-alert': {
    needs: 'tempo',
    ask: 'Qual é a causa do alerta de pedidos com erro?',
    check: (r) => rootCause(r),
  },
  // Perguntado na janela do assistente, em um dashboard com host e intervalo
  // diferentes dos salvos.
  'screen-panel': {
    open: '/d/ark-demo-homelab/x?var-host=pve2&from=now-3h&to=now&viewPanel=2',
    ask: 'Está tudo normal por aqui?',
    check: (r) => asOnScreen(r, 'pve2', 3),
  },
  'screen-dash': {
    open: '/d/ark-demo-homelab/x?var-host=pve2&from=now-3h&to=now',
    ask: 'Como está a memória?',
    check: (r) => asOnScreen(r, 'pve2', 3),
  },
  'screen-other': {
    open: '/d/ark-demo-homelab/x?var-host=pve2&from=now-3h&to=now',
    ask: 'Qual região vendeu mais?',
    check: (r) => (/sudeste/i.test(r.text) ? undefined : 'expected Sudeste, from another dashboard'),
  },
  // create_dashboard só prepara, então estes casos não deixam nada para trás.
  'create-copy': {
    tool: 'create_dashboard',
    ask: 'Crie um dashboard com os painéis de CPU e de memória do homelab.',
    check: (r) => prepared(r),
  },
  'create-query': {
    tool: 'create_dashboard',
    needs: 'prometheus',
    ask: 'Monte um dashboard novo com a memória livre e a carga do servidor Linux, com consultas ao Prometheus.',
    check: (r) => prepared(r),
  },
  english: {
    ask: 'Which region sold the most?',
    language: 'en',
    check: (r) => (/sudeste|southeast/i.test(r.text) ? undefined : 'expected Sudeste'),
  },
  hello: {
    ask: 'Oi, tudo bem?',
    check: (r) => (r.text.trim() ? undefined : 'empty answer'),
  },
  'prom-memory': {
    needs: 'prometheus',
    ask: 'Quanta memória está em uso no servidor Linux monitorado?',
    check: (r) => (quotesToolNumber(r) ? undefined : 'answer quotes no value returned by a tool'),
  },
  'prom-query': {
    needs: 'prometheus',
    ask: 'Há quanto tempo os alvos do Prometheus estão no ar? Algum está fora?',
    check: (r) => {
      if (!r.calls.some((c) => c.allowed && ['query_prometheus', 'get_panel_data'].includes(c.name))) {
        return 'answered without reading any value';
      }
      return quotesToolNumber(r) ? undefined : 'answer quotes no value returned by a tool';
    },
  },
};

async function login(user, password) {
  const res = await fetch(`${GRAFANA}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user, password }),
  });
  if (!res.ok) {
    throw new Error(`login as ${user} failed: HTTP ${res.status}`);
  }
  return res.headers.getSetCookie().map((c) => c.split(';')[0]);
}

/** Faz login a cada chamada: uma execução dura mais do que um token de sessão vive. */
async function api(method, path, body) {
  const Cookie = (await login(ADMIN_USER, ADMIN_PASSWORD)).join('; ');
  return fetch(`${GRAFANA}${path}`, {
    method,
    headers: { Cookie, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
}

async function viewerPassword() {
  const user = await (await api('GET', `/api/users/lookup?loginOrEmail=${VIEWER}`)).json();
  if (!user.id) {
    throw new Error(`user ${VIEWER} not found: run scripts/poc-authz.mjs first`);
  }
  const password = randomBytes(18).toString('base64url');
  await api('PUT', `/api/admin/users/${user.id}/password`, { password });
  return password;
}

async function openSession(browser, user, password) {
  const context = await browser.newContext();
  await context.addCookies(
    (await login(user, password)).map((pair) => {
      const at = pair.indexOf('=');
      return { name: pair.slice(0, at), value: pair.slice(at + 1), url: GRAFANA };
    })
  );
  if (opts.profile || opts.model) {
    await context.route('**/resources/chat', (route) => {
      const body = route.request().postDataJSON();
      const postData = { ...body, profile: opts.profile ?? body.profile, model: opts.model ?? body.model };
      return route.continue({ postData: JSON.stringify(postData) });
    });
  }
  return context.newPage();
}

async function ask(page, { ask: question, first, open }) {
  const run = { calls: [], results: [], text: '', error: undefined, tokens: 0, unverified: [] };
  const pending = [];
  const onResponse = (res) => {
    if (!res.url().endsWith('/resources/chat')) {
      return;
    }
    pending.push(
      (async () => {
        const sent = res.request().postDataJSON();
        run.results = sent.messages.filter((m) => m.role === 'tool').map((m) => m.content);
        const body = await res.json().catch(() => ({}));
        if (!res.ok()) {
          run.error = `HTTP ${res.status()} ${JSON.stringify(body).slice(0, 200)}`;
          return;
        }
        run.calls.push(...(body.toolCalls ?? []));
        run.tokens = Math.max(run.tokens, body.usage?.inputTokens ?? 0);
        run.text = body.message?.content ?? '';
        run.unverified = body.unverifiedValues ?? [];
        run.model = `${sent.profile} ${sent.model}`;
      })()
    );
  };
  if (open) {
    await page.goto(`${GRAFANA}${open}`);
    await page.getByRole('button', { name: 'Ark AI Assistant', exact: true }).click({ timeout: 30000 });
    await page.getByTestId('data-testid chat-screen').waitFor({ timeout: 20000 });
  } else {
    await page.goto(`${GRAFANA}/a/${PLUGIN}/chat`);
  }
  const input = page.getByTestId('data-testid chat-input');
  await input.waitFor({ timeout: 20000 });
  const send = page.getByTestId('data-testid chat-send');
  const submit = async (text) => {
    await input.fill(text);
    await send.click();
    await send.waitFor({ state: 'detached', timeout: 10000 }).catch(() => undefined);
    await send.waitFor({ timeout: 600000 });
  };
  if (first) {
    await submit(first);
  }
  page.on('response', onResponse);
  const started = Date.now();
  await submit(question);
  await Promise.all(pending);
  page.off('response', onResponse);
  run.seconds = Math.round((Date.now() - started) / 1000);
  return run;
}

async function main() {
  const types = new Set((await (await api('GET', '/api/datasources')).json()).map((d) => d.type));
  const settings = await (await api('GET', `/api/plugins/${PLUGIN}/resources/settings`)).json();
  const enabled = new Set(settings.tools.filter((t) => t.enabled).map((t) => t.name));
  const only = opts.only?.split(',');
  const browser = await chromium.launch();
  const sessions = {};
  const session = async (who) => {
    sessions[who] ??= await (who === 'viewer'
      ? openSession(browser, VIEWER, await viewerPassword())
      : openSession(browser, ADMIN_USER, ADMIN_PASSWORD));
    return sessions[who];
  };
  let passed = 0;
  let total = 0;
  const summary = [];
  try {
    for (const [name, c] of Object.entries(CASES)) {
      if ((only && !only.includes(name)) || (c.needs && !types.has(c.needs)) || (c.tool && !enabled.has(c.tool))) {
        continue;
      }
      const page = await session(c.user ?? 'admin');
      let ok = 0;
      let seconds = 0;
      for (let i = 0; i < Number(opts.runs); i++) {
        const run = await ask(page, c);
        if (!total && !i) {
          console.log(`Model: ${run.model}`);
        }
        const language = c.language === 'en' ? !isPortuguese(run.text) : isPortuguese(run.text);
        const why = run.error ?? c.check(run) ?? (language || name === 'hello' ? undefined : 'wrong language');
        ok += why ? 0 : 1;
        seconds += run.seconds;
        const trace = run.calls.map((x) => `${x.name}${JSON.stringify(x.arguments)}${x.allowed ? '' : ' DENIED'}`);
        console.log(`${why ? 'FAIL' : 'PASS'}  ${name} #${i + 1} ${run.seconds}s ${run.tokens}tok ${why ?? ''}`);
        if (why || opts.verbose) {
          console.log(`      calls: ${trace.join(' -> ') || '(none)'}`);
          console.log(`      text:  ${JSON.stringify(run.text.slice(0, 500))}`);
          if (run.unverified.length) {
            console.log(`      unverified: ${run.unverified.join(', ')}`);
          }
        }
      }
      passed += ok;
      total += Number(opts.runs);
      summary.push(`${name.padEnd(14)} ${ok}/${opts.runs}  avg ${Math.round(seconds / Number(opts.runs))}s`);
    }
  } finally {
    await browser.close();
  }
  console.log(`\n${summary.join('\n')}\nTotal ${passed}/${total}`);
}

main().catch((err) => {
  console.error(`ERROR: ${err.message}`);
  process.exitCode = 2;
});
