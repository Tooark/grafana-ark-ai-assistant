#!/usr/bin/env node
/**
 * Cria dashboards e regras de alerta de demonstração na fonte de dados
 * TestData, para que o assistente tenha algo realista para listar, descrever
 * e analisar em um Grafana de desenvolvimento. Pode ser executado de novo com
 * segurança: só cria ou sobrescreve recursos cujo uid começa com "ark-demo".
 *
 *   node scripts/seed-testdata-dashboards.mjs            # cria ou atualiza
 *   node scripts/seed-testdata-dashboards.mjs --cleanup  # remove tudo o que criou
 *
 * Ambiente: GRAFANA_URL (padrão http://localhost:3000),
 * GRAFANA_ADMIN_USER / GRAFANA_ADMIN_PASSWORD (padrão admin / admin).
 *
 * O que ele cria:
 * - Pasta "Ark Demo" (permissões padrão, Viewers podem vê-la) com três
 *   dashboards: infraestrutura de homelab, SLO de aplicação web, vendas.
 * - Pasta "Ark Demo Restrito" (somente Admins) com um dashboard de custos de
 *   nuvem, para verificar que o assistente não o revela a um Viewer.
 * - Duas regras de alerta em "Ark Demo", para que list_alert_rules tenha dados.
 */

const GRAFANA = (process.env.GRAFANA_URL || 'http://localhost:3000').replace(/\/$/, '');
const ADMIN_USER = process.env.GRAFANA_ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.GRAFANA_ADMIN_PASSWORD || 'admin';

const TAG = 'ark-demo';
const FOLDER = { uid: 'ark-demo', title: 'Ark Demo' };
const RESTRICTED = { uid: 'ark-demo-restricted', title: 'Ark Demo Restrito' };
const RULE_GROUP = 'ark-demo';

async function login() {
  const res = await fetch(`${GRAFANA}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: ADMIN_USER, password: ADMIN_PASSWORD }),
    redirect: 'manual',
  });
  if (res.status !== 200) {
    throw new Error(`login failed: HTTP ${res.status} ${await res.text()}`);
  }
  const cookies = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return async (method, path, body, extraHeaders = {}) => {
    const r = await fetch(`${GRAFANA}${path}`, {
      method,
      headers: { Cookie: cookies, 'Content-Type': 'application/json', Accept: 'application/json', ...extraHeaders },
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
  };
}

// ---------------------------------------------------------------------------
// Helpers de painel
// ---------------------------------------------------------------------------

let ds; // { type, uid } da fonte de dados TestData, resolvido em tempo de execução.
let nextId = 1;

function target(refId, scenarioId, extra = {}) {
  return { refId, datasource: ds, scenarioId, ...extra };
}

function panel(type, title, gridPos, targets, extra = {}) {
  const p = { id: nextId++, type, title, gridPos, datasource: ds, targets, ...extra };
  // Sem limites (thresholds) explícitos, o Grafana pinta de vermelho todo valor acima de 80.
  const defaults = p.fieldConfig?.defaults ?? {};
  if (!defaults.thresholds) {
    p.fieldConfig = {
      overrides: [],
      ...p.fieldConfig,
      defaults: { ...defaults, thresholds: { mode: 'absolute', steps: [{ value: null, color: 'green' }] } },
    };
  }
  return p;
}

function row(title, y, panels) {
  return { id: nextId++, type: 'row', title, collapsed: true, gridPos: { h: 1, w: 24, x: 0, y }, panels };
}

function percent(min = 0, max = 100) {
  return { defaults: { unit: 'percent', min, max }, overrides: [] };
}

function thresholds(unit, steps, extra = {}) {
  return {
    defaults: {
      unit,
      ...extra,
      thresholds: { mode: 'absolute', steps: steps.map(([value, color]) => ({ value, color })) },
    },
    overrides: [],
  };
}

function custom(name, values, label) {
  const options = values.map((v, i) => ({ text: v, value: v, selected: i === 0 }));
  return {
    name,
    label,
    type: 'custom',
    query: values.join(','),
    current: { text: values[0], value: values[0] },
    options,
  };
}

function dashboard({ uid, title, description, tags, variables = [], panels }) {
  return {
    uid,
    title,
    description,
    tags: [TAG, ...tags],
    timezone: 'browser',
    refresh: '30s',
    time: { from: 'now-6h', to: 'now' },
    templating: { list: variables },
    panels,
    schemaVersion: 41,
  };
}

// ---------------------------------------------------------------------------
// Dashboards
// ---------------------------------------------------------------------------

function homelab() {
  nextId = 1;
  return dashboard({
    uid: 'ark-demo-homelab',
    title: 'Homelab - Infraestrutura',
    description:
      'Saúde dos hosts do homelab (Proxmox pve1 e pve2, NAS nas01). Mostra CPU, memória, disco, rede e ' +
      'os containers de cada host. A variável $host escolhe o servidor. Alerta: CPU acima de 85% por 5 minutos.',
    tags: ['infra', 'homelab', 'proxmox'],
    variables: [custom('host', ['pve1', 'pve2', 'nas01'], 'Host')],
    panels: [
      panel(
        'stat',
        'Uptime (dias) - $host',
        { h: 5, w: 6, x: 0, y: 0 },
        [target('A', 'csv_metric_values', { stringInput: '41,41,42,42,42,43', alias: 'uptime' })],
        { fieldConfig: thresholds('d', [[null, 'green']]) }
      ),
      panel(
        'gauge',
        'CPU (%) - $host',
        { h: 5, w: 6, x: 6, y: 0 },
        [
          target('A', 'random_walk', {
            min: 5,
            max: 100,
            startValue: 40,
            spread: 8,
            alias: 'cpu',
            labels: 'host=$host',
          }),
        ],
        {
          fieldConfig: thresholds(
            'percent',
            [
              [null, 'green'],
              [70, 'orange'],
              [85, 'red'],
            ],
            { min: 0, max: 100 }
          ),
        }
      ),
      panel(
        'gauge',
        'Memória (%) - $host',
        { h: 5, w: 6, x: 12, y: 0 },
        [
          target('A', 'random_walk', {
            min: 30,
            max: 95,
            startValue: 62,
            spread: 2,
            alias: 'mem',
            labels: 'host=$host',
          }),
        ],
        { fieldConfig: percent() }
      ),
      panel(
        'bargauge',
        'Disco usado (%) por ponto de montagem',
        { h: 5, w: 6, x: 18, y: 0 },
        [
          target('A', 'csv_content', {
            csvContent: 'mount,used\n/,38\n/var/lib/vz,71\n/mnt/backup,92\n/mnt/media,55',
          }),
        ],
        {
          fieldConfig: thresholds('percent', [
            [null, 'green'],
            [75, 'orange'],
            [90, 'red'],
          ]),
          options: {
            displayMode: 'gradient',
            orientation: 'horizontal',
            reduceOptions: { values: true, calcs: [], fields: '' },
          },
        }
      ),
      panel(
        'timeseries',
        'CPU por núcleo (%) - $host',
        { h: 8, w: 12, x: 0, y: 5 },
        ['A', 'B', 'C', 'D'].map((refId, i) =>
          target(refId, 'random_walk', {
            min: 0,
            max: 100,
            startValue: 20 + i * 15,
            spread: 6,
            alias: `core${i}`,
            labels: `host=$host,core=${i}`,
          })
        ),
        { fieldConfig: percent() }
      ),
      panel(
        'timeseries',
        'Tráfego de rede (Mbps) - $host',
        { h: 8, w: 12, x: 12, y: 5 },
        [
          target('A', 'random_walk', {
            min: 0,
            max: 900,
            startValue: 120,
            spread: 40,
            alias: 'rx',
            labels: 'host=$host,dir=rx',
          }),
          target('B', 'random_walk', {
            min: 0,
            max: 900,
            startValue: 60,
            spread: 25,
            alias: 'tx',
            labels: 'host=$host,dir=tx',
          }),
        ],
        { fieldConfig: { defaults: { unit: 'Mbits' }, overrides: [] } }
      ),
      row('Containers e VMs', 13, [
        panel('table', 'Containers em execução - $host', { h: 8, w: 16, x: 0, y: 14 }, [
          target('A', 'csv_content', {
            csvContent:
              'container,status,cpu_pct,mem_mb\ngrafana,running,3.1,310\nprometheus,running,12.4,1850\n' +
              'loki,running,6.8,920\nollama,running,48.2,6200\nhome-assistant,running,2.0,450\nnextcloud,stopped,0,0',
          }),
        ]),
        panel('stat', 'VMs ligadas', { h: 8, w: 8, x: 16, y: 14 }, [
          target('A', 'csv_metric_values', { stringInput: '7,7,8,8,7,7', alias: 'vms' }),
        ]),
      ]),
    ],
  });
}

function webapp() {
  nextId = 1;
  return dashboard({
    uid: 'ark-demo-webapp',
    title: 'Aplicação Web - SLO',
    description:
      'SLO da API pública (loja online). Meta: disponibilidade 99,9%, latência p95 abaixo de 300 ms, taxa de ' +
      'erro abaixo de 1%. A variável $env escolhe prod ou staging. O painel de logs mostra os últimos eventos. ' +
      'Alerta: taxa de erro acima de 5%.',
    tags: ['app', 'slo', 'api'],
    variables: [custom('env', ['prod', 'staging'], 'Ambiente')],
    panels: [
      panel(
        'stat',
        'Disponibilidade 30d (%)',
        { h: 5, w: 6, x: 0, y: 0 },
        [target('A', 'csv_metric_values', { stringInput: '99.95,99.94,99.93,99.91,99.92', alias: 'availability' })],
        {
          fieldConfig: thresholds('percent', [
            [null, 'red'],
            [99.5, 'orange'],
            [99.9, 'green'],
          ]),
        }
      ),
      panel(
        'stat',
        'Taxa de erro (%) - $env',
        { h: 5, w: 6, x: 6, y: 0 },
        [
          target('A', 'random_walk', {
            min: 0,
            max: 4,
            startValue: 0.8,
            spread: 0.4,
            alias: 'error_rate',
            labels: 'env=$env',
          }),
        ],
        {
          fieldConfig: thresholds('percent', [
            [null, 'green'],
            [1, 'orange'],
            [5, 'red'],
          ]),
        }
      ),
      panel(
        'stat',
        'Latência p95 (ms) - $env',
        { h: 5, w: 6, x: 12, y: 0 },
        [
          target('A', 'random_walk', {
            min: 80,
            max: 900,
            startValue: 210,
            spread: 25,
            alias: 'p95',
            labels: 'env=$env',
          }),
        ],
        {
          fieldConfig: thresholds('ms', [
            [null, 'green'],
            [300, 'orange'],
            [500, 'red'],
          ]),
        }
      ),
      panel('stat', 'Usuários ativos', { h: 5, w: 6, x: 18, y: 0 }, [
        target('A', 'csv_metric_values', { stringInput: '820,910,1040,1210,1185,1302', alias: 'users' }),
      ]),
      panel(
        'timeseries',
        'Requisições por segundo por status - $env',
        { h: 8, w: 12, x: 0, y: 5 },
        [
          target('A', 'random_walk', {
            min: 50,
            max: 600,
            startValue: 240,
            spread: 30,
            alias: '2xx',
            labels: 'env=$env,status=2xx',
          }),
          target('B', 'random_walk', {
            min: 0,
            max: 60,
            startValue: 8,
            spread: 3,
            alias: '4xx',
            labels: 'env=$env,status=4xx',
          }),
          target('C', 'random_walk', {
            min: 0,
            max: 40,
            startValue: 2,
            spread: 2,
            alias: '5xx',
            labels: 'env=$env,status=5xx',
          }),
        ],
        { fieldConfig: { defaults: { unit: 'reqps' }, overrides: [] } }
      ),
      panel(
        'timeseries',
        'Latência p50 / p95 / p99 (ms) - $env',
        { h: 8, w: 12, x: 12, y: 5 },
        [
          target('A', 'random_walk', { min: 20, max: 200, startValue: 90, spread: 8, alias: 'p50' }),
          target('B', 'random_walk', { min: 80, max: 900, startValue: 210, spread: 25, alias: 'p95' }),
          target('C', 'random_walk', { min: 150, max: 2000, startValue: 420, spread: 60, alias: 'p99' }),
        ],
        { fieldConfig: { defaults: { unit: 'ms' }, overrides: [] } }
      ),
      panel('table', 'Endpoints mais lentos (p95 ms) - $env', { h: 7, w: 24, x: 0, y: 13 }, [
        target('A', 'csv_content', {
          csvContent:
            'endpoint,method,rps,p95_ms,error_pct\n/api/checkout,POST,42,780,2.4\n/api/search,GET,310,410,0.3\n' +
            '/api/cart,PUT,95,260,0.9\n/api/products,GET,520,120,0.1\n/api/login,POST,60,95,1.7',
        }),
      ]),
      panel('logs', 'Logs da API - $env', { h: 9, w: 24, x: 0, y: 20 }, [target('A', 'logs', { lines: 30 })]),
    ],
  });
}

function sales() {
  nextId = 1;
  return dashboard({
    uid: 'ark-demo-vendas',
    title: 'Vendas - Visão de negócio',
    description:
      'Indicadores comerciais da loja online: receita do dia, pedidos por hora, vendas por região do Brasil e ' +
      'participação por canal. Valores em reais (BRL). Meta diária de receita: R$ 120.000.',
    tags: ['negocio', 'vendas'],
    panels: [
      panel(
        'stat',
        'Receita hoje (R$)',
        { h: 5, w: 8, x: 0, y: 0 },
        [target('A', 'csv_metric_values', { stringInput: '61000,78000,92000,104500,113200', alias: 'receita' })],
        {
          fieldConfig: thresholds('currencyBRL', [
            [null, 'orange'],
            [120000, 'green'],
          ]),
        }
      ),
      panel(
        'stat',
        'Ticket médio (R$)',
        { h: 5, w: 8, x: 8, y: 0 },
        [target('A', 'csv_metric_values', { stringInput: '182,187,179,191,188', alias: 'ticket' })],
        { fieldConfig: { defaults: { unit: 'currencyBRL' }, overrides: [] } }
      ),
      panel(
        'stat',
        'Taxa de conversão (%)',
        { h: 5, w: 8, x: 16, y: 0 },
        [target('A', 'csv_metric_values', { stringInput: '2.1,2.3,2.4,2.2,2.6', alias: 'conversao' })],
        { fieldConfig: { defaults: { unit: 'percent' }, overrides: [] } }
      ),
      panel('timeseries', 'Pedidos por hora', { h: 8, w: 24, x: 0, y: 5 }, [
        target('A', 'predictable_csv_wave', {
          csvWave: [{ timeStep: 600, valuesCSV: '40,55,80,120,160,140,110,90,70,50', name: 'pedidos' }],
        }),
      ]),
      panel(
        'barchart',
        'Vendas por região (R$ mil)',
        { h: 9, w: 12, x: 0, y: 13 },
        [
          target('A', 'csv_content', {
            csvContent: 'regiao,vendas\nSudeste,612\nSul,248\nNordeste,197\nCentro-Oeste,121\nNorte,64',
          }),
        ],
        { fieldConfig: { defaults: { unit: 'short' }, overrides: [] } }
      ),
      panel(
        'piechart',
        'Pedidos por canal',
        { h: 9, w: 12, x: 12, y: 13 },
        [
          target('A', 'csv_content', {
            csvContent: 'canal,pedidos\nSite,5400\nApp,3900\nMarketplace,1700\nTelefone,300',
          }),
        ],
        {
          options: {
            reduceOptions: { values: true, calcs: ['lastNotNull'], fields: '' },
            legend: { displayMode: 'table', placement: 'right', values: ['percent'] },
          },
        }
      ),
    ],
  });
}

function finance() {
  nextId = 1;
  return dashboard({
    uid: 'ark-demo-financeiro',
    title: 'Financeiro - Custos de nuvem (restrito)',
    description:
      'Custos mensais de nuvem e licenças por centro de custo. Restrito a Admins: um Viewer não deve ver este ' +
      'dashboard nem saber que ele existe. Orçamento mensal: R$ 48.000.',
    tags: ['financeiro', 'restrito'],
    panels: [
      panel(
        'stat',
        'Gasto no mês (R$)',
        { h: 5, w: 8, x: 0, y: 0 },
        [target('A', 'csv_metric_values', { stringInput: '12000,23500,31800,39900,44700', alias: 'gasto' })],
        {
          fieldConfig: thresholds('currencyBRL', [
            [null, 'green'],
            [40000, 'orange'],
            [48000, 'red'],
          ]),
        }
      ),
      panel('table', 'Custo por centro de custo (R$)', { h: 8, w: 16, x: 8, y: 0 }, [
        target('A', 'csv_content', {
          csvContent:
            'centro_de_custo,fornecedor,mes_atual,mes_anterior\nPlataforma,AWS,18200,16900\nDados,GCP,9400,9800\n' +
            'IA,OpenAI,7300,4100\nObservabilidade,Grafana Cloud,3100,3100\nEscritorio,Microsoft 365,6700,6700',
        }),
      ]),
      panel(
        'timeseries',
        'Custo diário (R$)',
        { h: 8, w: 24, x: 0, y: 8 },
        [target('A', 'random_walk', { min: 900, max: 2400, startValue: 1450, spread: 80, alias: 'custo_diario' })],
        { fieldConfig: { defaults: { unit: 'currencyBRL' }, overrides: [] } }
      ),
    ],
  });
}

// ---------------------------------------------------------------------------
// Regras de alerta
// ---------------------------------------------------------------------------

function alertRule({ uid, title, summary, query, threshold, labels }) {
  return {
    uid,
    title,
    folderUID: FOLDER.uid,
    ruleGroup: RULE_GROUP,
    condition: 'C',
    for: '5m',
    noDataState: 'OK',
    execErrState: 'Error',
    labels: { source: TAG, ...labels },
    annotations: { summary },
    data: [
      { refId: 'A', relativeTimeRange: { from: 600, to: 0 }, datasourceUid: ds.uid, model: { refId: 'A', ...query } },
      {
        refId: 'B',
        relativeTimeRange: { from: 0, to: 0 },
        datasourceUid: '__expr__',
        model: { refId: 'B', type: 'reduce', expression: 'A', reducer: 'last' },
      },
      {
        refId: 'C',
        relativeTimeRange: { from: 0, to: 0 },
        datasourceUid: '__expr__',
        model: {
          refId: 'C',
          type: 'threshold',
          expression: 'B',
          conditions: [{ evaluator: { type: 'gt', params: [threshold] } }],
        },
      },
    ],
  };
}

function rules() {
  return [
    alertRule({
      uid: 'ark-demo-cpu-high',
      title: 'Homelab: CPU acima de 85%',
      summary: 'CPU do pve1 acima de 85% por mais de 5 minutos.',
      query: {
        scenarioId: 'random_walk',
        min: 60,
        max: 100,
        startValue: 88,
        spread: 3,
        alias: 'cpu',
        labels: 'host=pve1',
      },
      threshold: 85,
      labels: { severity: 'warning', team: 'homelab' },
    }),
    alertRule({
      uid: 'ark-demo-error-rate',
      title: 'API: taxa de erro acima de 5%',
      summary: 'Taxa de erro da API em prod acima de 5%.',
      query: {
        scenarioId: 'random_walk',
        min: 0,
        max: 4,
        startValue: 0.8,
        spread: 0.3,
        alias: 'error_rate',
        labels: 'env=prod',
      },
      threshold: 5,
      labels: { severity: 'critical', team: 'app' },
    }),
  ];
}

// ---------------------------------------------------------------------------

async function ensureFolder(call, { uid, title }) {
  let r = await call('GET', `/api/folders/${uid}`);
  if (r.status === 200) {
    return;
  }
  r = await call('POST', '/api/folders', { uid, title });
  if (r.status !== 200) {
    throw new Error(`create folder ${uid}: ${r.status} ${r.text}`);
  }
}

async function seed(call) {
  const list = await call('GET', '/api/datasources');
  const testdata = (list.json ?? []).find((d) => d.type === 'grafana-testdata-datasource');
  if (!testdata) {
    throw new Error('No TestData data source (type grafana-testdata-datasource) found. Add one first.');
  }
  ds = { type: testdata.type, uid: testdata.uid };
  console.log(`TestData data source: ${testdata.name} (${testdata.uid})`);

  await ensureFolder(call, FOLDER);
  await ensureFolder(call, RESTRICTED);
  // Lista vazia = só Admins (e o admin do servidor) mantêm o acesso.
  let r = await call('POST', `/api/folders/${RESTRICTED.uid}/permissions`, { items: [] });
  if (r.status !== 200) {
    throw new Error(`restrict folder: ${r.status} ${r.text}`);
  }

  for (const [dash, folderUid] of [
    [homelab(), FOLDER.uid],
    [webapp(), FOLDER.uid],
    [sales(), FOLDER.uid],
    [finance(), RESTRICTED.uid],
  ]) {
    r = await call('POST', '/api/dashboards/db', {
      dashboard: dash,
      folderUid,
      overwrite: true,
      message: 'ark-demo seed',
    });
    if (r.status !== 200) {
      throw new Error(`save dashboard ${dash.uid}: ${r.status} ${r.text}`);
    }
    console.log(`dashboard  ${GRAFANA}${r.json.url}`);
  }

  // X-Disable-Provenance mantém as regras editáveis pela interface.
  const headers = { 'X-Disable-Provenance': 'true' };
  for (const rule of rules()) {
    const exists = (await call('GET', `/api/v1/provisioning/alert-rules/${rule.uid}`)).status === 200;
    r = exists
      ? await call('PUT', `/api/v1/provisioning/alert-rules/${rule.uid}`, rule, headers)
      : await call('POST', '/api/v1/provisioning/alert-rules', rule, headers);
    if (r.status !== 200 && r.status !== 201) {
      throw new Error(`save alert rule ${rule.uid}: ${r.status} ${r.text}`);
    }
    console.log(`alert rule ${rule.title}`);
  }
}

async function cleanup(call) {
  for (const ruleUid of ['ark-demo-cpu-high', 'ark-demo-error-rate']) {
    await call('DELETE', `/api/v1/provisioning/alert-rules/${ruleUid}`);
  }
  for (const uid of ['ark-demo-homelab', 'ark-demo-webapp', 'ark-demo-vendas', 'ark-demo-financeiro']) {
    await call('DELETE', `/api/dashboards/uid/${uid}`);
  }
  for (const { uid } of [FOLDER, RESTRICTED]) {
    await call('DELETE', `/api/folders/${uid}?forceDeleteRules=true`);
  }
  console.log('Removed ark-demo resources.');
}

const call = await login();
if (process.argv.includes('--cleanup')) {
  await cleanup(call);
} else {
  await seed(call);
}
