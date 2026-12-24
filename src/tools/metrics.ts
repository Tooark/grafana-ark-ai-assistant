/** list_datasources, list_metrics, query_prometheus e query_loki. */
import { getDataSourceSrv } from '@grafana/runtime';
import { Args, int, str, timeRange, ToolContext, uid } from './args';
import { summarize } from './frames';
import { get, LOKI_TYPES, PROMETHEUS_TYPES, requireDatasourceType } from './http';
import { Period, queryColumns } from './query';

const MAX_NAMES = 80;
const MAX_LABELS = 12;

export async function listDatasources(args: Args) {
  const type = str(args, 'type', { max: 100 }).trim().toLowerCase();
  // A lista do frontend só contém fontes de dados que este usuário pode consultar.
  const all = getDataSourceSrv()
    .getList({})
    .map((ds) => ({ name: ds.name, uid: ds.uid, type: ds.type, isDefault: ds.isDefault || undefined }));
  const matches = type ? all.filter((ds) => ds.type.toLowerCase().includes(type)) : all;
  if (!matches.length && all.length) {
    return { note: `There is no data source of type "${type}". These exist:`, datasources: all.slice(0, 100) };
  }
  return { datasources: matches.slice(0, 100) };
}

/** Nomes com todas as palavras da busca; na falta deles, com qualquer uma delas. */
function filterNames(names: string[], search: string): string[] {
  const words = search
    .toLowerCase()
    .split(/[\s_,*]+/)
    .filter(Boolean);
  const every = names.filter((n) => words.every((w) => n.toLowerCase().includes(w)));
  return every.length ? every : names.filter((n) => words.some((w) => n.toLowerCase().includes(w)));
}

async function lokiLabels(base: string, search: string) {
  const now = Date.now();
  const range = { start: (now - 6 * 3600 * 1000) * 1e6, end: now * 1e6 };
  const labels = (await get<{ data?: string[] }>(`${base}/labels`, range)).data ?? [];
  const matches = filterNames(labels, search);
  const names = (matches.length ? matches : labels).slice(0, MAX_LABELS);
  const values = await Promise.all(
    names.map(async (name) => {
      const res = await get<{ data?: string[] }>(`${base}/label/${encodeURIComponent(name)}/values`, range);
      return [name, (res.data ?? []).slice(0, 25)] as const;
    })
  );
  return { labelCount: labels.length, labels: Object.fromEntries(values) };
}

async function prometheusMetrics(base: string, search: string) {
  const now = Math.floor(Date.now() / 1000);
  const res = await get<{ data?: string[] }>(`${base}/api/v1/label/__name__/values`, { start: now - 3600, end: now });
  const all = res.data ?? [];
  const matches = filterNames(all, search);
  if (!matches.length) {
    return {
      note: `No metric name contains "${search}". Metric names are usually in English.`,
      metricCount: all.length,
    };
  }
  return {
    matchCount: matches.length,
    note: matches.length > MAX_NAMES ? `only the first ${MAX_NAMES} are shown; use a more specific search` : undefined,
    metrics: matches.slice(0, MAX_NAMES),
  };
}

export async function listMetrics(args: Args) {
  const dsUid = uid(args, 'datasourceUid');
  const search = str(args, 'search', { max: 100 }).trim();
  const type = requireDatasourceType(dsUid, [...PROMETHEUS_TYPES, ...LOKI_TYPES]);
  const base = `/api/datasources/uid/${encodeURIComponent(dsUid)}/resources`;
  return LOKI_TYPES.includes(type) ? lokiLabels(base, search) : prometheusMetrics(base, search);
}

/** Diz qual período foi lido: o modelo pode tê-lo omitido. */
const period = (r: Period) => `${new Date(Number(r.from)).toISOString()} to ${new Date(Number(r.to)).toISOString()}`;

export async function queryPrometheus(args: Args, { screen }: ToolContext) {
  const dsUid = uid(args, 'datasourceUid');
  const expr = str(args, 'expr', { required: true, max: 2000 });
  const range = timeRange(args, 24 * 7, Date.now(), screen);
  requireDatasourceType(dsUid, PROMETHEUS_TYPES);
  const result = await queryColumns(dsUid, { expr, range: true, instant: false }, range, 200);
  return { timeRange: period(range), ...summarize(result) };
}

export async function queryLoki(args: Args, { screen }: ToolContext) {
  const dsUid = uid(args, 'datasourceUid');
  const expr = str(args, 'expr', { required: true, max: 2000 });
  const limit = int(args, 'limit', 50, 1, 100);
  const range = timeRange(args, 24, Date.now(), screen);
  requireDatasourceType(dsUid, LOKI_TYPES);
  const result = await queryColumns(dsUid, { expr, queryType: 'range', maxLines: limit }, range, 200);
  return { timeRange: period(range), ...summarize(result, limit) };
}
