#!/usr/bin/env node
/**
 * Dados de demonstração: uma loja cujo checkout falha porque acabaram as
 * conexões com o banco de dados do serviço payments. As métricas (Prometheus),
 * os logs (Loki) e os traces (Tempo) contam a mesma história: cada pedido com
 * erro soma na métrica, tem uma linha de log em cada serviço e um trace.
 *
 * Na partida envia a última hora, com o problema começando há 35 minutos.
 * Depois continua a cada 15 segundos, para que os dados nunca fiquem velhos.
 * Também prepara no Grafana o que ele não lê de arquivos: um usuário Viewer e
 * o acesso à pasta de custos.
 */
import { randomBytes } from 'node:crypto';

const GRAFANA = process.env.GRAFANA_URL || 'http://grafana:3000';
const PROMETHEUS = process.env.PROMETHEUS_URL || 'http://prometheus:9090';
const LOKI = process.env.LOKI_URL || 'http://loki:3100';
const TEMPO = process.env.TEMPO_URL || 'http://tempo:3200';
const TEMPO_OTLP = process.env.TEMPO_OTLP_URL || 'http://tempo:4318';

const STEP_MS = 15_000;
const MINUTE_MS = 60_000;
const HISTORY_MS = 60 * MINUTE_MS;
const PROBLEM_AGE_MS = 35 * MINUTE_MS;
const POOL_SIZE = 10;
const BUCKETS = [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 25, 30];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const nanos = (ms) => `${Math.round(ms)}000000`;
const hex = (bytes) => randomBytes(bytes).toString('hex');

// ---- A loja ----

const totals = { ok: 0, error: 0, seconds: 0, buckets: Array(BUCKETS.length + 1).fill(0) };
let lastOrder = 1000;

/** Os pedidos de um intervalo de 15 segundos que termina em `time`. */
function simulate(time, broken) {
  const orders = Array.from({ length: 3 + Math.floor(Math.random() * 5) }, () => {
    const failed = Math.random() < (broken ? 0.15 : 0.005);
    return {
      id: ++lastOrder,
      failed,
      time: time - Math.random() * STEP_MS,
      seconds: failed ? 30 - Math.random() / 10 : 0.12 + Math.random() * (broken ? 1.5 : 0.3),
      traceId: hex(16),
    };
  });
  for (const o of orders) {
    totals[o.failed ? 'error' : 'ok']++;
    totals.seconds += o.seconds;
    const at = BUCKETS.findIndex((limit) => o.seconds <= limit);
    totals.buckets[at < 0 ? BUCKETS.length : at]++;
  }
  return {
    time,
    orders,
    totals: structuredClone(totals),
    inUse: broken ? POOL_SIZE : 3 + Math.floor(Math.random() * 3),
    waiting: broken ? 5 + Math.floor(Math.random() * 12) : 0,
  };
}

// ---- Envio ----

async function post(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`${url}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  }
  return res;
}

const attributes = (values) =>
  Object.entries(values).map(([key, value]) => ({ key, value: { stringValue: String(value) } }));
const resource = (service) => ({ attributes: attributes({ 'service.name': service }) });

function sendMetrics(steps) {
  const points = (labels, read) =>
    steps.map((s) => ({ attributes: attributes(labels), timeUnixNano: nanos(s.time), ...read(s) }));
  const count = (result) => points({ result }, (s) => ({ asInt: String(s.totals[result]) }));
  const gauge = (name, read) => ({
    name,
    gauge: { dataPoints: points({ db: 'payments-db' }, (s) => ({ asInt: String(read(s)) })) },
  });
  const duration = points({}, (s) => ({
    count: String(s.totals.ok + s.totals.error),
    sum: s.totals.seconds,
    explicitBounds: BUCKETS,
    bucketCounts: s.totals.buckets.map(String),
  }));
  const ofService = (service, metrics) => ({ resource: resource(service), scopeMetrics: [{ metrics }] });
  const cumulative = 2;
  return post(`${PROMETHEUS}/api/v1/otlp/v1/metrics`, {
    resourceMetrics: [
      ofService('checkout', [
        {
          name: 'shop_orders',
          sum: {
            aggregationTemporality: cumulative,
            isMonotonic: true,
            dataPoints: [...count('ok'), ...count('error')],
          },
        },
        {
          name: 'shop_order_duration',
          unit: 's',
          histogram: { aggregationTemporality: cumulative, dataPoints: duration },
        },
      ]),
      ofService('payments', [
        gauge('shop_db_connections_in_use', (s) => s.inUse),
        gauge('shop_db_connections_max', () => POOL_SIZE),
        gauge('shop_db_connections_waiting', (s) => s.waiting),
      ]),
    ],
  });
}

function sendLogs(steps) {
  const orders = steps.flatMap((s) => s.orders.map((o) => ({ ...o, waiting: s.waiting })));
  orders.sort((a, b) => a.time - b.time);
  const stream = (job, level, host, from, message) => ({
    stream: { job, level, host },
    values: from.map((o) => [nanos(o.time), `level=${level} ${message(o)} trace_id=${o.traceId}`]),
  });
  const failed = orders.filter((o) => o.failed);
  const placed = orders.filter((o) => !o.failed);
  const pool = `db=payments-db pool_size=${POOL_SIZE} in_use=${POOL_SIZE}`;
  const streams = [
    stream(
      'checkout',
      'info',
      'web1',
      placed,
      (o) => `msg="order placed" order=${o.id} duration=${o.seconds.toFixed(2)}s`
    ),
    stream('checkout', 'error', 'web1', failed, (o) => `msg="payment gateway timeout" order=${o.id} duration=30s`),
    stream('payments', 'error', 'web2', failed, (o) => `msg="connection pool exhausted" ${pool} waiting=${o.waiting}`),
  ];
  return post(`${LOKI}/loki/api/v1/push`, { streams: streams.filter((s) => s.values.length) });
}

/**
 * web -> checkout -> payments. O erro que a pessoa vê é um timeout no checkout,
 * mas o payments está esperando uma conexão com o banco de dados.
 */
function spansOf(order) {
  const ids = Array.from({ length: 5 }, () => hex(8));
  const total = order.seconds * 1000;
  const start = order.time - total;
  const span = (i, parent, name, from, to, error) => ({
    traceId: order.traceId,
    spanId: ids[i],
    parentSpanId: parent === undefined ? '' : ids[parent],
    name,
    kind: 2,
    startTimeUnixNano: nanos(start + from),
    endTimeUnixNano: nanos(start + to),
    status: order.failed && error ? { code: 2, message: error } : {},
    attributes: attributes({ order: order.id }),
  });
  const ofService = (service, spans) => ({ resource: resource(service), scopeSpans: [{ spans }] });
  const exhausted = `connection pool exhausted: ${POOL_SIZE} of ${POOL_SIZE} in use`;
  return [
    ofService('web', [span(0, undefined, 'POST /checkout', 0, total, 'HTTP 504')]),
    ofService('checkout', [
      span(1, 0, 'placeOrder', 5, total - 5, 'payment gateway timeout'),
      span(2, 1, 'reserveStock', 8, 40),
    ]),
    ofService('payments', [
      span(3, 1, 'POST /charge', 45, total - 10, 'no database connection available'),
      span(4, 3, 'acquire connection payments-db', 50, total - 15, exhausted),
    ]),
  ];
}

const sendTraces = (steps) =>
  post(`${TEMPO_OTLP}/v1/traces`, { resourceSpans: steps.flatMap((s) => s.orders.flatMap(spansOf)) });

// ---- Execução ----

const isReady = (url) =>
  fetch(url).then(
    (res) => res.ok,
    () => false
  );

/** Cada destino, com os intervalos que ele ainda não recebeu. */
const targets = [
  // Os traces vão antes, para que um log já encontre o seu trace.
  { name: 'Tempo', ready: `${TEMPO}/ready`, send: sendTraces, pending: [] },
  { name: 'Prometheus', ready: `${PROMETHEUS}/-/ready`, send: sendMetrics, pending: [] },
  { name: 'Loki', ready: `${LOKI}/ready`, send: sendLogs, pending: [] },
];

/** Um destino que demora, ou que não está no ar, não atrasa os outros. */
async function sendPending() {
  for (const { name, ready, send, pending } of targets) {
    if (!pending.length || !(await isReady(ready))) {
      continue;
    }
    const steps = pending.splice(0);
    try {
      await send(steps);
      if (steps.length > 1) {
        console.log(`${name}: sent ${steps.length} intervals`);
      }
    } catch (err) {
      console.error(`${name}: ${err.message}`);
    }
  }
}

/** Os usuários do ambiente de teste. A senha de cada um é igual ao nome. */
const ADMIN = 'admin';
const VIEWER = 'viewer';

/** Um usuário Viewer, e a pasta de custos só para os Admins. */
async function prepareGrafana() {
  while (!(await isReady(`${GRAFANA}/api/health`))) {
    await sleep(1000);
  }
  const login = await post(`${GRAFANA}/login`, { user: ADMIN, password: ADMIN });
  const cookies = login.headers.getSetCookie().map((c) => c.split(';')[0]);
  const session = { Cookie: cookies.join('; ') };
  // Depois da primeira vez o usuário já existe (HTTP 412).
  await post(`${GRAFANA}/api/admin/users`, { name: 'Viewer', login: VIEWER, password: VIEWER }, session).catch(
    () => {}
  );
  // A pasta só existe quando o Grafana termina de ler os dashboards.
  const permissions = `${GRAFANA}/api/folders/ark-ai-demo-costs/permissions`;
  while (!(await post(permissions, { items: [] }, session).catch(() => false))) {
    await sleep(1000);
  }
  console.log('Grafana: the user viewer is ready');
}

const now = () => Math.floor(Date.now() / STEP_MS) * STEP_MS;

let time = now();
const problemStart = time - PROBLEM_AGE_MS;
const add = (at) => {
  const step = simulate(at, at >= problemStart);
  targets.forEach((t) => t.pending.push(step));
};
for (let at = time - HISTORY_MS; at <= time; at += STEP_MS) {
  add(at);
}
prepareGrafana().catch((err) => console.error(`Grafana: ${err.message}`));
for (;;) {
  await sendPending();
  await sleep(1000);
  if (now() > time) {
    time = now();
    add(time);
  }
}
