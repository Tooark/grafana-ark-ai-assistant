/**
 * get_panel_data: lê o que um painel de dashboard mostra, para qualquer fonte
 * de dados.
 *
 * Executa a consulta SALVA do painel por meio do plugin da fonte de dados,
 * com a sessão do usuário atual, exatamente como abrir o dashboard. O modelo
 * escolhe o painel, o período e os valores de variáveis entre as opções da
 * própria variável; ele nunca pode fornecer nem alterar uma consulta.
 */
import { lastValueFrom } from 'rxjs';
import {
  CoreApp,
  DataFrame,
  DataQuery,
  DataQueryRequest,
  dateTime,
  rangeUtil,
  ScopedVars,
  TimeRange,
  transformDataFrame,
} from '@grafana/data';
import { getDataSourceSrv } from '@grafana/runtime';
import { Args, int, screenRange, timeRange, ToolContext, ToolError, truncate, uid, variableValues } from './args';
import {
  Dashboard,
  DatasourceRef,
  findPanel,
  loadDashboard,
  Panel,
  panelTitle,
  PanelTarget,
  withScreenValues,
} from './dashboards';
import { columnsFromFrames, summarize } from './frames';
import { get } from './http';
import { nextRequestId, queryFrames } from './query';
import { resolveVariables } from './variables';

const MAX_HOURS = 24 * 31;
const MAX_POINTS = 300;
const MIXED = '-- Mixed --';
export const SHARED = '-- Dashboard --';
const EXPRESSION = '__expr__';

export function refUid(ref: DatasourceRef | undefined): string | undefined {
  return typeof ref === 'string' ? ref : ref?.uid;
}

/** Painéis de biblioteca guardam a consulta em outro lugar; painéis "Dashboard" reusam a de outro painel. */
async function resolvePanel(d: Dashboard, panel: Panel): Promise<Panel> {
  let p = panel;
  if (p.libraryPanel?.uid && !p.targets?.length) {
    const res = await get<{ result?: { model?: Panel } }>(
      `/api/library-elements/${encodeURIComponent(p.libraryPanel.uid)}`
    );
    p = { ...res.result?.model, id: p.id, title: p.title || res.result?.model?.title };
  }
  if (refUid(p.datasource) === SHARED) {
    const source = findPanel(d, Number(p.targets?.[0]?.panelId));
    if (refUid(source.datasource) === SHARED) {
      throw new ToolError('this panel reuses the results of another panel that has no query of its own');
    }
    p = { ...p, datasource: source.datasource, targets: source.targets, interval: source.interval };
  }
  return p;
}

function panelRange(args: Args, d: Dashboard, seen: TimeRange | undefined): TimeRange {
  if (args.from || args.to) {
    const r = timeRange(args, MAX_HOURS);
    const bounds = { from: dateTime(Number(r.from)), to: dateTime(Number(r.to)) };
    return { ...bounds, raw: bounds };
  }
  return seen ?? rangeUtil.convertRawToRange({ from: d.time?.from || 'now-6h', to: d.time?.to || 'now' });
}

interface TargetGroup {
  ref: DatasourceRef;
  targets: PanelTarget[];
}

/** Targets agrupados pela fonte de dados que deve executá-los. */
function groupTargets(panel: Panel): TargetGroup[] {
  const targets = (panel.targets ?? []).filter((t) => !t.hide);
  if (!targets.length) {
    return [];
  }
  if (refUid(panel.datasource) !== MIXED) {
    return [{ ref: panel.datasource ?? targets[0].datasource ?? null, targets }];
  }
  const isExpression = (t: PanelTarget) => refUid(t.datasource) === EXPRESSION;
  const groups = new Map<string, TargetGroup>();
  for (const t of targets.filter((x) => !isExpression(x))) {
    const key = refUid(t.datasource) ?? '';
    const group = groups.get(key) ?? { ref: t.datasource ?? null, targets: [] };
    group.targets.push(t);
    groups.set(key, group);
  }
  const out = Array.from(groups.values());
  // Fontes de dados de backend avaliam expressões junto com suas próprias consultas.
  out[0]?.targets.push(...targets.filter(isExpression));
  return out;
}

interface QueryContext {
  panel: Panel;
  dashboard: Dashboard;
  range: TimeRange;
  scopedVars: ScopedVars;
}

async function runTargets({ ref, targets }: TargetGroup, ctx: QueryContext): Promise<DataFrame[]> {
  const ds = await getDataSourceSrv().get(ref, ctx.scopedVars);
  const maxDataPoints = Math.min(ctx.panel.maxDataPoints || MAX_POINTS, MAX_POINTS);
  const interval = rangeUtil.calculateInterval(ctx.range, maxDataPoints, ctx.panel.interval || ds.interval);
  const queries = targets
    .map((t, i) => ({ ...t, refId: t.refId || String.fromCharCode(65 + i) }))
    .filter((q) => !ds.filterQuery || refUid(q.datasource) === EXPRESSION || ds.filterQuery(q as DataQuery));
  if (!queries.length) {
    return [];
  }
  const request = {
    requestId: nextRequestId(),
    app: CoreApp.Dashboard,
    timezone: 'browser',
    range: ctx.range,
    rangeRaw: ctx.range.raw,
    interval: interval.interval,
    intervalMs: interval.intervalMs,
    maxDataPoints,
    scopedVars: {
      ...ctx.scopedVars,
      __interval: { text: interval.interval, value: interval.interval },
      __interval_ms: { text: String(interval.intervalMs), value: interval.intervalMs },
    },
    targets: queries,
    dashboardUID: ctx.dashboard.uid,
    panelId: ctx.panel.id,
    startTime: Date.now(),
  } as DataQueryRequest;

  return queryFrames(ds, request);
}

async function applyTransformations(
  panel: Panel,
  frames: DataFrame[]
): Promise<{ frames: DataFrame[]; note?: string }> {
  const active = (panel.transformations ?? []).filter((t) => !t.disabled);
  if (!active.length) {
    return { frames };
  }
  try {
    return { frames: await lastValueFrom(transformDataFrame(active, frames)) };
  } catch {
    return { frames, note: 'the panel transformations could not be applied; these are the raw query results' };
  }
}

/** O que o autor do painel considera normal, como "green; orange from 70; red from 85". */
function describeThresholds(panel: Panel): string | undefined {
  const { mode, steps } = panel.fieldConfig?.defaults?.thresholds ?? {};
  const limits = (steps ?? []).filter((s) => typeof s.value === 'number');
  // O Grafana adiciona "red from 80" a todo painel novo, então em um gráfico
  // que não desenha seus limites (thresholds) eles não significam nada.
  const drawn =
    panel.type !== 'timeseries' || (panel.fieldConfig?.defaults?.custom?.thresholdsStyle?.mode ?? 'off') !== 'off';
  if (!limits.length || !drawn) {
    return undefined;
  }
  const base = steps?.find((s) => typeof s.value !== 'number')?.color;
  const unit = mode === 'percentage' ? '% of the panel range' : '';
  return [base, ...limits.map((s) => `${s.color} from ${s.value}${unit}`)].filter(Boolean).join('; ');
}

export interface PanelFrames {
  /** O painel com sua própria consulta: painéis de biblioteca e resultados compartilhados resolvidos. */
  panel: Panel;
  frames: DataFrame[];
  /** O valor usado para cada variável. */
  used: Record<string, string>;
  hasQuery: boolean;
  note?: string;
}

/** Executa a consulta salva de um painel de um dashboard que o usuário pode ler. */
export async function readPanelFrames(
  dashboard: Dashboard,
  found: Panel,
  range: TimeRange,
  overrides: Record<string, string> = {}
): Promise<PanelFrames> {
  const panel = await resolvePanel(dashboard, found);
  const groups = groupTargets(panel);
  if (!groups.length) {
    return { panel, frames: [], used: {}, hasQuery: false };
  }
  const { scopedVars, used } = await resolveVariables(dashboard.templating?.list ?? [], overrides, range);
  const query = { panel, dashboard, range, scopedVars };
  const raw = (await Promise.all(groups.map((g) => runTargets(g, query)))).flat();
  return { panel, used, hasQuery: true, ...(await applyTransformations(panel, raw)) };
}

export async function getPanelData(args: Args, ctx: ToolContext) {
  const dashboardUid = uid(args, 'dashboardUid');
  if (args.panelId === undefined || args.panelId === null || args.panelId === '') {
    throw new ToolError('panelId is required: use a panel id from get_dashboard');
  }
  const panelId = int(args, 'panelId', 0, 0, Number.MAX_SAFE_INTEGER);
  const overrides = variableValues(args, 'variables');

  const loaded = await loadDashboard(dashboardUid);
  const { meta } = loaded;
  // O que o modelo omitir fica como o usuário vê na tela.
  const screen = ctx.screen?.dashboardUid === dashboardUid ? ctx.screen : undefined;
  const dashboard = withScreenValues(loaded.dashboard, screen);
  const range = panelRange(args, dashboard, screenRange(screen));
  const { panel, frames, used, hasQuery, note } = await readPanelFrames(
    dashboard,
    findPanel(dashboard, panelId),
    range,
    overrides
  );
  const base = {
    dashboard: dashboard.title,
    panel: panel.title,
    url: meta?.url && `${meta.url}?viewPanel=${panelId}`,
  };
  if (!hasQuery) {
    const text = panel.options?.content;
    return { ...base, note: 'this panel has no query', text: text ? truncate(text, 1000) : undefined };
  }
  return {
    ...base,
    panel: panelTitle(panel, dashboard, used),
    timeRange: `${range.from.toISOString()} to ${range.to.toISOString()}`,
    variables: Object.keys(used).length ? used : undefined,
    thresholds: describeThresholds(panel),
    transformationNote: note,
    ...summarize(columnsFromFrames(frames, panel.fieldConfig?.defaults?.unit)),
  };
}
