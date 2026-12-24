#!/usr/bin/env node
/**
 * Conecta um Grafana de TESTE à stack de demonstração opcional (Prometheus,
 * node_exporter, Loki e Tempo reais), para verificar o assistente com dados
 * reais:
 *
 *   docker compose -f dev/docker-compose.yaml --profile demo up -d
 *   node scripts/seed-demo-stack.mjs            # cria ou atualiza
 *   node scripts/seed-demo-stack.mjs --cleanup  # remove o que criou
 *
 * Adiciona as fontes de dados e um incidente para investigar: um alerta, os
 * erros de checkout por trás dele e os traces que levam à causa real em
 * outro serviço. Execute de novo quando o incidente tiver mais de uma hora.
 * Também importa o popular dashboard da comunidade "Node Exporter Full" do
 * grafana.com: mais de 100 painéis, com variáveis sem valor salvo, como os
 * reais costumam ser.
 *
 * Ambiente: GRAFANA_URL, GRAFANA_ADMIN_USER, GRAFANA_ADMIN_PASSWORD,
 * LOKI_PUSH_URL (padrão http://localhost:3100), OTLP_URL (padrão
 * http://localhost:4318).
 */
import { randomBytes } from 'node:crypto';

const GRAFANA = (process.env.GRAFANA_URL || 'http://localhost:3000').replace(/\/$/, '');
const LOKI = (process.env.LOKI_PUSH_URL || 'http://localhost:3100').replace(/\/$/, '');
const OTLP = (process.env.OTLP_URL || 'http://localhost:4318').replace(/\/$/, '');
const DASHBOARD = {
  uid: 'ark-demo-node-full',
  source: 'https://grafana.com/api/dashboards/1860/revisions/latest/download',
};
const FOLDER = { uid: 'ark-demo', title: 'Ark Demo' };
const DATASOURCES = [
  { uid: 'ark-demo-prom', name: 'Prometheus (demo)', type: 'prometheus', url: 'http://prometheus:9090' },
  {
    uid: 'ark-demo-loki',
    name: 'Loki (demo)',
    type: 'loki',
    url: 'http://loki:3100',
    // O link de uma linha de log para o seu trace, como as aplicações reais configuram.
    jsonData: {
      derivedFields: [
        { name: 'Trace', matcherRegex: 'trace_id=(\\w+)', url: '${__value.raw}', datasourceUid: 'ark-demo-tempo' },
      ],
    },
  },
  {
    uid: 'ark-demo-tempo',
    name: 'Tempo (demo)',
    type: 'tempo',
    url: 'http://tempo:3200',
    // O link de volta, de um span para os logs do seu serviço.
    jsonData: {
      tracesToLogsV2: {
        datasourceUid: 'ark-demo-loki',
        tags: [{ key: 'service.name', value: 'job' }],
        spanStartTimeShift: '-5m',
        spanEndTimeShift: '5m',
        filterByTraceID: true,
      },
    },
  },
];
const ALERT_UID = 'ark-demo-checkout-errors';

async function login() {
  const res = await fetch(`${GRAFANA}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user: process.env.GRAFANA_ADMIN_USER || 'admin',
      password: process.env.GRAFANA_ADMIN_PASSWORD || 'admin',
    }),
  });
  if (!res.ok) {
    throw new Error(`login failed: HTTP ${res.status}`);
  }
  const Cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return async (method, path, body, accept = [200]) => {
    const r = await fetch(`${GRAFANA}${path}`, {
      method,
      headers: { Cookie, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const text = await r.text();
    if (!accept.includes(r.status)) {
      throw new Error(`${method} ${path}: HTTP ${r.status} ${text.slice(0, 300)}`);
    }
    return { status: r.status, json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : undefined };
  };
}

/** Há quantos minutos cada pedido falhou. */
const FAILURES = [38, 31, 17, 9, 4].map((minutesAgo, i) => ({
  minutesAgo,
  order: 1000 + minutesAgo,
  traceId: randomBytes(16).toString('hex'),
  attempts: i + 1,
}));

/**
 * web -> checkout -> payments. O erro que os usuários veem é um timeout no
 * checkout, mas o payments está esperando uma conexão com o banco de dados.
 */
async function pushTraces() {
  const now = Date.now();
  const resourceSpans = FAILURES.flatMap(({ minutesAgo, order, traceId }) => {
    const start = now - minutesAgo * 60000;
    const ids = Array.from({ length: 5 }, () => randomBytes(8).toString('hex'));
    const span = (i, parent, name, from, to, error, attributes = {}) => ({
      traceId,
      spanId: ids[i],
      parentSpanId: parent === undefined ? '' : ids[parent],
      name,
      kind: 2,
      startTimeUnixNano: String((start + from) * 1e6),
      endTimeUnixNano: String((start + to) * 1e6),
      status: error ? { code: 2, message: error } : {},
      attributes: Object.entries(attributes).map(([key, v]) => ({ key, value: { stringValue: String(v) } })),
    });
    const service = (name, spans) => ({
      resource: { attributes: [{ key: 'service.name', value: { stringValue: name } }] },
      scopeSpans: [{ spans }],
    });
    return [
      service('web', [span(0, undefined, 'POST /checkout', 0, 30060, 'HTTP 504', { 'http.status_code': 504 })]),
      service('checkout', [
        span(1, 0, 'placeOrder', 20, 30050, 'payment gateway timeout', { order }),
        span(2, 1, 'reserveStock', 25, 60),
      ]),
      service('payments', [
        span(3, 1, 'POST /charge', 70, 30070, 'no database connection available'),
        span(4, 3, 'acquire connection payments-db', 80, 30065, 'connection pool exhausted: 10 of 10 in use', {
          'db.system': 'postgresql',
        }),
      ]),
    ];
  });
  const res = await fetch(`${OTLP}/v1/traces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resourceSpans }),
  });
  if (!res.ok) {
    throw new Error(`push traces: HTTP ${res.status} ${await res.text()}`);
  }
}

/** Dispara quando o checkout registra erros nos logs. O label dele é o mesmo que os logs têm. */
function alertRule() {
  const expr = 'sum by (job) (count_over_time({job="checkout", level="error"}[1h]))';
  return {
    uid: ALERT_UID,
    title: 'Checkout: pedidos com erro',
    ruleGroup: 'ark-demo-stack',
    folderUID: FOLDER.uid,
    orgID: 1,
    noDataState: 'OK',
    execErrState: 'Error',
    for: '0s',
    condition: 'C',
    annotations: { summary: 'Mais de 3 pedidos falharam no checkout na última hora.' },
    labels: { severity: 'critical' },
    data: [
      {
        refId: 'A',
        queryType: 'instant',
        relativeTimeRange: { from: 3600, to: 0 },
        datasourceUid: 'ark-demo-loki',
        model: { refId: 'A', expr, queryType: 'instant' },
      },
      {
        refId: 'C',
        relativeTimeRange: { from: 0, to: 0 },
        datasourceUid: '__expr__',
        model: {
          refId: 'C',
          type: 'threshold',
          expression: 'A',
          conditions: [{ evaluator: { type: 'gt', params: [3] } }],
        },
      },
    ],
  };
}

async function pushLogs() {
  const now = Date.now();
  const line = (minutesAgo, text) => [String((now - minutesAgo * 60000) * 1e6), text];
  const streams = [
    {
      stream: { job: 'checkout', level: 'error', host: 'web1' },
      values: FAILURES.map(({ minutesAgo, order, traceId }) =>
        line(minutesAgo, `level=error msg="payment gateway timeout" order=${order} duration=30s trace_id=${traceId}`)
      ),
    },
    {
      stream: { job: 'payments', level: 'error', host: 'web2' },
      values: FAILURES.map(({ minutesAgo, attempts, traceId }) =>
        line(
          minutesAgo,
          `level=error msg="connection pool exhausted" db=payments-db pool_size=10 in_use=10 waiting=${attempts * 7} trace_id=${traceId}`
        )
      ),
    },
    {
      stream: { job: 'checkout', level: 'info', host: 'web1' },
      values: Array.from({ length: 40 }, (_, i) => line(40 - i, `level=info msg="order placed" order=${2000 + i}`)),
    },
  ];
  const res = await fetch(`${LOKI}/loki/api/v1/push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ streams }),
  });
  if (!res.ok) {
    throw new Error(`push logs: HTTP ${res.status} ${await res.text()}`);
  }
}

async function seed(call) {
  for (const ds of DATASOURCES) {
    const body = { ...ds, access: 'proxy', isDefault: false };
    const exists = (await call('GET', `/api/datasources/uid/${ds.uid}`, undefined, [200, 404])).status === 200;
    await call(exists ? 'PUT' : 'POST', exists ? `/api/datasources/uid/${ds.uid}` : '/api/datasources', body);
    console.log(`data source ${ds.name}`);
  }
  await pushLogs();
  await pushTraces();
  console.log('sample logs and traces pushed');

  const res = await fetch(DASHBOARD.source);
  if (!res.ok) {
    throw new Error(`download dashboard: HTTP ${res.status}`);
  }
  const dashboard = { ...(await res.json()), id: null, uid: DASHBOARD.uid };
  await call('POST', '/api/folders', FOLDER, [200, 409, 412]);
  const rule = alertRule();
  const found =
    (await call('GET', `/api/v1/provisioning/alert-rules/${rule.uid}`, undefined, [200, 404])).status === 200;
  await call(
    found ? 'PUT' : 'POST',
    `/api/v1/provisioning/alert-rules${found ? `/${rule.uid}` : ''}`,
    rule,
    [200, 201]
  );
  console.log(`alert rule ${rule.title}`);
  const saved = await call('POST', '/api/dashboards/db', { dashboard, folderUid: FOLDER.uid, overwrite: true });
  console.log(`dashboard ${GRAFANA}${saved.json.url}`);
}

async function cleanup(call) {
  await call('DELETE', `/api/dashboards/uid/${DASHBOARD.uid}`, undefined, [200, 404]);
  await call('DELETE', `/api/v1/provisioning/alert-rules/${ALERT_UID}`, undefined, [204, 404]);
  for (const ds of DATASOURCES) {
    await call('DELETE', `/api/datasources/uid/${ds.uid}`, undefined, [200, 404]);
  }
  console.log('Removed the demo stack from Grafana.');
}

const call = await login();
await (process.argv.includes('--cleanup') ? cleanup(call) : seed(call));
