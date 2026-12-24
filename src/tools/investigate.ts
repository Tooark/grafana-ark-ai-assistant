/**
 * investigate: segue um problema do alerta até seus logs, dos logs até os
 * traces, e dos traces até os logs do serviço que falhou.
 *
 * Quem segue os links é o código, não o modelo: modelos menores se perdem
 * depois de dois ou três passos. Os links são os configurados no Grafana
 * (campos derivados do Loki, "trace to logs" da fonte de dados de traces) e os
 * labels que alertas e logs compartilham. Cada passo roda com a sessão do
 * próprio usuário atual. Um passo que falha vira uma nota, e os outros ainda
 * contam.
 */
import { DataSourceInstanceSettings } from '@grafana/data';
import { getDataSourceSrv } from '@grafana/runtime';
import { AlertRule, alertUrl, fetchRules } from './alerts';
import { Args, screenRange, str, timeRange, ToolContext, ToolError, truncate } from './args';
import { fold } from './dashboards';
import { summarize } from './frames';
import { describeError, get, LOKI_TYPES } from './http';
import { Period, queryColumns } from './query';
import { readTrace, TRACE_TYPES } from './traces';

const HOUR_MS = 3600 * 1000;
const MAX_HOURS = 24;
const MAX_LINES = 100;
const MAX_PATTERNS = 6;
const MAX_TRACES = 2;
const MAX_LOG_SOURCES = 3;
const MAX_LABELS = 25;
const TRACE_ID = /^[0-9a-fA-F]{16,32}$/;
/** Usado só quando nenhum link de logs para traces está configurado. */
const COMMON_TRACE_ID = /\btrace[_-]?id["']?\s*[=:]\s*["']?([0-9a-fA-F]{16,32})\b/i;
const ERROR_FILTER = '|~ "(?i)(error|exception|fatal|panic|critical|fail|timeout|timed out)"';

/** Labels que descrevem o próprio alerta, não aquilo de que ele trata. */
const ABOUT_ALERT = ['alertname', 'grafana_folder', 'severity', 'level', 'priority', 'team', '__name__'];
/** Labels que costumam nomear um serviço, os melhores primeiro. */
const SERVICE_LABELS = ['service_name', 'service', 'app', 'job', 'application', 'component', 'container', 'pod'];

interface LogLine {
  time: number;
  text: string;
  labels: Record<string, string>;
}

/** Executa um passo; uma falha é contada ao modelo em vez de encerrar tudo. */
type Step = <T>(what: string, run: () => Promise<T>) => Promise<T | undefined>;

// ---- Alerta ----

const words = (text: string) => new Set(fold(text).match(/[\p{L}\p{N}_-]{3,}/gu) ?? []);

const active = (r: AlertRule) => Number(r.state === 'firing') * 2 + Number(r.state === 'pending');

/**
 * A regra que o modelo nomeou, ou então a regra ativa que compartilha mais
 * palavras com a pergunta.
 */
export function chooseRule<T extends AlertRule>(rules: T[], wanted: string, question: string): T | undefined {
  const score = (r: AlertRule, text: string) => {
    const own = words([r.name, ...Object.values(r.labels ?? {}), r.annotations?.summary ?? ''].join(' '));
    return Array.from(words(text)).filter((w) => own.has(w)).length;
  };
  const exact = rules.find((r) => wanted && (fold(r.name) === fold(wanted) || r.uid === wanted));
  if (exact) {
    return exact;
  }
  return rules
    .map((r) => ({ r, named: score(r, wanted), asked: score(r, question) }))
    .filter((x) => (wanted ? x.named > 0 : active(x.r) > 0))
    .sort((a, b) => b.named - a.named || active(b.r) - active(a.r) || b.asked - a.asked)[0]?.r;
}

interface RuleQuery {
  refId?: string;
  datasourceUid?: string;
  model?: Record<string, unknown> & {
    expr?: string;
    type?: string;
    conditions?: Array<{ evaluator?: { type?: string; params?: number[] } }>;
  };
}

/** O limite de uma regra, como "gt 3". */
function condition(queries: RuleQuery[]): string | undefined {
  const evaluator = queries.flatMap((q) => q.model?.conditions ?? []).map((c) => c.evaluator)[0];
  return evaluator?.type ? `${evaluator.type} ${(evaluator.params ?? []).join(' and ')}` : undefined;
}

/** Executa de novo a primeira consulta da regra, para dizer quão grave está e desde quando. */
async function measure(rule: AlertRule, period: Period) {
  const res = await get<{ grafana_alert?: { data?: RuleQuery[] } }>(
    `/api/ruler/grafana/api/v1/rule/${encodeURIComponent(rule.uid ?? '')}`
  );
  const queries = res.grafana_alert?.data ?? [];
  const first = queries.find((q) => q.datasourceUid && q.datasourceUid !== '__expr__');
  if (!first?.datasourceUid) {
    return undefined;
  }
  // Uma consulta escondida no editor da regra também conta para o alerta.
  const result = await queryColumns(first.datasourceUid, { ...first.model, hide: false }, period, 100);
  const { series, tables, note } = summarize(result) as Record<string, unknown>;
  const values = (series as Array<Record<string, unknown>> | undefined)
    ?.slice(0, 5)
    .map(({ labels, last, min, max }) => ({ labels, last, min, max }));
  return { condition: condition(queries), query: first.model?.expr, values: values ?? tables ?? note };
}

function periodFor(args: Args, ctx: ToolContext, since?: number): Period {
  if (!args.from && !args.to && since) {
    const now = Date.now();
    // Uma regra pode disparar por semanas: aí as últimas horas dizem mais que o início.
    const from = Math.max(since - HOUR_MS, now - 6 * HOUR_MS);
    return { from: String(from), to: String(now) };
  }
  if (!args.from && !args.to && screenRange(ctx.screen)) {
    return timeRange(args, MAX_HOURS, Date.now(), ctx.screen);
  }
  return timeRange({ ...args, from: args.from || 'now-6h' }, MAX_HOURS);
}

// ---- Logs ----

const resources = (uid: string) => `/api/datasources/uid/${encodeURIComponent(uid)}/resources`;

async function labelValues(uid: string, period: Period): Promise<Map<string, string[]>> {
  const range = { start: Number(period.from) * 1e6, end: Number(period.to) * 1e6 };
  const all = (await get<{ data?: string[] }>(`${resources(uid)}/labels`, range)).data ?? [];
  const rank = (name: string) => {
    const at = SERVICE_LABELS.indexOf(name);
    return at < 0 ? SERVICE_LABELS.length : at;
  };
  const names = all
    .filter((n) => !n.startsWith('__') && !ABOUT_ALERT.includes(n))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, MAX_LABELS);
  const entries = await Promise.all(
    names.map(async (name): Promise<[string, string[]]> => {
      const res = await get<{ data?: string[] }>(`${resources(uid)}/label/${encodeURIComponent(name)}/values`, range);
      return [name, res.data ?? []];
    })
  );
  return new Map(entries);
}

/** Uma string LogQL. Os valores vêm do próprio Loki, mas podem ter aspas. */
const quoted = (v: string) => JSON.stringify(v);

/**
 * Os streams de log daquilo de que o alerta ou a pergunta trata: labels com
 * o mesmo nome e valor que os do alerta, senão qualquer label cujo valor o
 * alerta ou a pergunta nomeia.
 */
export function selectorFor(
  labels: Map<string, string[]>,
  alertLabels: Record<string, string>,
  texts: string[]
): string | undefined {
  const same = Object.entries(alertLabels).filter(
    ([name, value]) => !ABOUT_ALERT.includes(name) && labels.get(name)?.includes(value)
  );
  if (same.length) {
    return `{${same.map(([name, value]) => `${name}=${quoted(value)}`).join(', ')}}`;
  }
  const hints = [
    ...Object.entries(alertLabels)
      .filter(([name]) => !ABOUT_ALERT.includes(name))
      .map(([, value]) => fold(value)),
    ...texts.flatMap((t) => [fold(t).trim(), ...words(t)]),
  ].filter(Boolean);
  for (const hint of hints) {
    for (const [name, values] of labels) {
      const value = values.find((v) => fold(v) === hint);
      if (value) {
        return `{${name}=${quoted(value)}}`;
      }
    }
  }
  return undefined;
}

async function queryLogs(uid: string, expr: string, period: Period, maxLines = MAX_LINES): Promise<LogLine[]> {
  const result = await queryColumns(uid, { expr, queryType: 'range', maxLines, direction: 'backward' }, period, 100);
  return result.flatMap((cols) => {
    const time = cols.find((c) => c.type === 'time');
    const line = cols.find((c) => ['Line', 'line', 'body'].includes(c.name));
    const labels = cols.find((c) => c.name === 'labels');
    return (line?.values ?? []).map((text, i) => ({
      time: Number(time?.values[i] ?? 0),
      text: String(text),
      labels: (labels?.values[i] as Record<string, string>) ?? {},
    }));
  });
}

/** Centenas de erros iguais são um único achado: números e ids são ignorados. */
export function groupLines(lines: LogLine[]) {
  const groups = new Map<string, { count: number; last: LogLine }>();
  for (const line of lines) {
    const key = line.text.replace(/\b[0-9a-f-]{8,}\b/gi, '#').replace(/\d+/g, '#');
    const group = groups.get(key);
    groups.set(key, {
      count: (group?.count ?? 0) + 1,
      last: group && group.last.time >= line.time ? group.last : line,
    });
  }
  return Array.from(groups.values()).sort((a, b) => b.count - a.count || b.last.time - a.last.time);
}

const describeLine = (l: LogLine) => `${new Date(l.time).toISOString()} ${truncate(l.text, 300)}`;

// ---- Links entre logs e traces ----

interface DerivedField {
  matcherRegex?: string;
  matcherType?: string;
  datasourceUid?: string;
}

/** Os trace IDs de uma linha de log, com a fonte de dados que tem cada trace. */
export function traceLinks(line: LogLine, fields: DerivedField[], fallbackUid?: string) {
  const found: Array<{ traceId: string; dsUid: string }> = [];
  for (const f of fields) {
    if (!f.datasourceUid || !f.matcherRegex) {
      continue; // um link para uma página fora do Grafana
    }
    let id: string | undefined;
    if (f.matcherType === 'label') {
      id = line.labels[f.matcherRegex];
    } else {
      try {
        id = new RegExp(f.matcherRegex).exec(line.text)?.[1];
      } catch {
        continue; // escrito para outro motor de regex
      }
    }
    if (id && TRACE_ID.test(id)) {
      found.push({ traceId: id, dsUid: f.datasourceUid });
    }
  }
  if (!found.length && fallbackUid) {
    const id =
      COMMON_TRACE_ID.exec(line.text)?.[1] ?? line.labels.trace_id ?? line.labels.traceID ?? line.labels.traceId;
    if (id && TRACE_ID.test(id)) {
      found.push({ traceId: id, dsUid: fallbackUid });
    }
  }
  return found;
}

interface TraceToLogs {
  datasourceUid?: string;
  tags?: Array<{ key: string; value?: string }>;
}

/** O label do Loki que guarda o nome do serviço, como configurado no Grafana. */
function serviceLabel(link: TraceToLogs | undefined, labels: Map<string, string[]>, services: string[]) {
  const tag = link?.tags?.find((x) => x.key === 'service.name' || x.key === 'service');
  const names = [tag && (tag.value || tag.key.replace(/\./g, '_')), ...SERVICE_LABELS];
  return names.find((name) => name && labels.get(name)?.some((v) => services.includes(v)));
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- Links para o usuário ----

function exploreUrl(ds: DataSourceInstanceSettings, query: object, period: Period): string {
  const pane = {
    datasource: ds.uid,
    queries: [{ refId: 'A', datasource: { type: ds.type, uid: ds.uid }, ...query }],
    range: period,
  };
  return `/explore?schemaVersion=1&panes=${encodeURIComponent(JSON.stringify({ a: pane }))}`;
}

const linksOf = (ds: DataSourceInstanceSettings) =>
  ds.jsonData as { derivedFields?: DerivedField[]; tracesToLogsV2?: TraceToLogs; tracesToLogs?: TraceToLogs };

// ---- A ferramenta ----

export async function investigate(args: Args, ctx: ToolContext) {
  const traceId = str(args, 'traceId', { max: 32 }).trim();
  const wanted = str(args, 'alert', { max: 200 }).trim();
  const service = str(args, 'service', { max: 200 }).trim();
  if (traceId && !TRACE_ID.test(traceId)) {
    throw new ToolError('traceId must have 16 to 32 hexadecimal digits');
  }
  const notes: string[] = [];
  const step: Step = async (what, run) => {
    try {
      return await run();
    } catch (err) {
      notes.push(`${what}: ${describeError(err)}`);
      return undefined;
    }
  };
  const list = getDataSourceSrv().getList({});
  const logSources = list.filter((ds) => LOKI_TYPES.includes(ds.type));
  const traceSources = list.filter((ds) => TRACE_TYPES.includes(ds.type));

  // 1. O alerta. Modelos costumam pôr palavras do nome dele em "service".
  const rules = traceId ? [] : ((await step('alert rules', fetchRules)) ?? []);
  const rule =
    wanted || !service ? chooseRule(rules, wanted, ctx.question) : chooseRule(rules.filter(active), service, '');
  if (wanted && !rule && !traceId) {
    const known = rules.slice(0, 20).map((r) => r.name);
    notes.push(`no alert rule matches "${truncate(wanted, 80)}"; the rules are: ${known.join(', ') || 'none'}`);
  }
  const instance = rule?.alerts?.find((a) => /alerting|firing/i.test(a.state ?? '')) ?? rule?.alerts?.[0];
  const since = rule && active(rule) && instance?.activeAt ? Date.parse(instance.activeAt) : undefined;
  const period = periodFor(args, ctx, since || undefined);
  const measured = rule?.uid ? await step('value of the alert', () => measure(rule, period)) : undefined;
  if (rule?.uid) {
    ctx.addLink?.({ kind: 'alert', url: alertUrl(rule.uid) });
  }

  // 2. Seus logs, e 3. os traces para os quais esses logs apontam.
  const traces: Array<{ traceId: string; dsUid: string }> = [];
  let logs: Record<string, unknown> | undefined;
  let found: { ds: DataSourceInstanceSettings; labels: Map<string, string[]> } | undefined;
  if (traceId) {
    traces.push(...traceSources.slice(0, 1).map((ds) => ({ traceId, dsUid: ds.uid })));
  }
  const alertLabels = { ...rule?.labels, ...instance?.labels };
  const texts = [service, wanted, rule?.name ?? '', ctx.question];
  for (const item of logSources.slice(0, MAX_LOG_SOURCES)) {
    const ds = getDataSourceSrv().getInstanceSettings(item.uid);
    const labels = ds && (await step(`labels of ${item.name}`, () => labelValues(item.uid, period)));
    if (!ds || !labels) {
      continue;
    }
    found ??= { ds, labels };
    const selector = traceId
      ? undefined
      : ((service ? selectorFor(labels, {}, [service]) : undefined) ?? selectorFor(labels, alertLabels, texts));
    if (!selector) {
      continue;
    }
    const errors = await step(`logs in ${ds.name}`, () => queryLogs(ds.uid, `${selector} ${ERROR_FILTER}`, period));
    if (!errors) {
      continue;
    }
    const lines = errors.length
      ? errors
      : ((await step(`logs in ${ds.name}`, () => queryLogs(ds.uid, selector, period, 10))) ?? []);
    const groups = groupLines(lines).slice(0, MAX_PATTERNS);
    logs = {
      datasource: ds.name,
      selector,
      [errors.length ? 'errorLines' : 'lines']: lines.length,
      note: errors.length ? undefined : 'no error lines in this period; these are the last lines',
      patterns: groups.map((g) => ({ count: g.count, last: describeLine(g.last) })),
    };
    ctx.addLink?.({
      kind: 'logs',
      url: exploreUrl(ds, { expr: errors.length ? `${selector} ${ERROR_FILTER}` : selector }, period),
    });
    const fields = linksOf(ds).derivedFields ?? [];
    for (const g of errors.length ? groups : []) {
      traces.push(...traceLinks(g.last, fields, traceSources[0]?.uid).slice(0, 1));
    }
    found = { ds, labels };
    break;
  }
  if (!logs && !traceId) {
    const names = found && Array.from(found.labels, ([k, v]) => `${k}: ${v.slice(0, 8).join(', ')}`).slice(0, 8);
    notes.push(
      !logSources.length
        ? 'there is no Loki data source this user can query, so logs were not read'
        : `no log stream matches this alert or service${names?.length ? `; the log labels are ${names.join('; ')}` : ''}`
    );
  }

  // 4. Onde cada trace falhou.
  const summaries = [];
  const unique = traces.filter((x, i) => traces.findIndex((y) => y.traceId === x.traceId) === i).slice(0, MAX_TRACES);
  for (const { traceId: id, dsUid } of unique) {
    const ds = getDataSourceSrv().getInstanceSettings(dsUid);
    if (!ds) {
      notes.push('the logs link to a trace data source that this user cannot query');
      continue;
    }
    const trace = await step(`trace ${id}`, () => readTrace(dsUid, id));
    if (trace) {
      summaries.push({ ...trace, id, ds });
      const query = { query: id, ...(ds.type === 'tempo' ? { queryType: 'traceql' } : {}) };
      ctx.addLink?.({
        kind: 'trace',
        url: exploreUrl(ds, query, { from: String(trace.start - HOUR_MS), to: String(trace.end + HOUR_MS) }),
      });
    }
  }
  if (!unique.length && logs) {
    notes.push(
      traceSources.length
        ? 'the error lines have no trace ID, so no trace was read'
        : 'there is no trace data source (Tempo, Jaeger or Zipkin) this user can query'
    );
  }
  if (traceId && !traceSources.length) {
    notes.push('there is no trace data source (Tempo, Jaeger or Zipkin) this user can query');
  }

  // 5. O que os serviços da cadeia que falhou registraram em log para a mesma requisição.
  let relatedLogs: string[] | undefined;
  const last = summaries[0];
  if (last) {
    const link = linksOf(last.ds).tracesToLogsV2 ?? linksOf(last.ds).tracesToLogs;
    const uid = link?.datasourceUid ?? found?.ds.uid;
    const around = {
      from: String(Math.floor(last.start - HOUR_MS / 12)),
      to: String(Math.ceil(last.end + HOUR_MS / 12)),
    };
    relatedLogs = uid
      ? await step('logs of the trace', async () => {
          const labels = uid === found?.ds.uid ? found.labels : await labelValues(uid, around);
          const name = serviceLabel(link, labels, last.services);
          if (!name) {
            return undefined;
          }
          const values = last.services.filter((v) => labels.get(name)?.includes(v)).map(escapeRegex);
          const lines = await queryLogs(
            uid,
            `{${name}=~${quoted(values.join('|'))}} |= ${quoted(last.id)}`,
            around,
            20
          );
          return lines.slice(0, 8).map((l) => `${l.labels[name] ?? ''}: ${describeLine(l)}`);
        })
      : undefined;
  }

  const others = rules.filter((r) => r !== rule && r.state === 'firing').map((r) => r.name);
  return {
    alert: rule && {
      name: rule.name,
      state: rule.state === 'inactive' ? 'normal' : rule.state,
      since: since ? new Date(since).toISOString() : undefined,
      labels: instance?.labels ?? rule.labels,
      summary: truncate(rule.annotations?.summary ?? rule.annotations?.description ?? '', 300) || undefined,
      ...measured,
      dashboardUid: rule.annotations?.__dashboardUid__,
      panelId: rule.annotations?.__panelId__,
      url: rule.uid ? alertUrl(rule.uid) : undefined,
    },
    otherFiringAlerts: others.length ? others.slice(0, 10) : undefined,
    period: `${new Date(Number(period.from)).toISOString()} to ${new Date(Number(period.to)).toISOString()}`,
    logs,
    traces: summaries.length ? summaries.map((x) => x.summary) : undefined,
    relatedLogs: relatedLogs?.length ? relatedLogs : undefined,
    notes: notes.length ? notes : undefined,
  };
}
