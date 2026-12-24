/**
 * create_dashboard: PREPARA um dashboard e o mostra ao usuário. Nunca escreve
 * no Grafana. Só o botão "Create dashboard" escreve, em services/dashboards.ts.
 *
 * Um painel é uma cópia de um que o usuário já pode ler, ou uma consulta
 * PromQL ou LogQL. O modelo não pode escrever uma consulta em nenhuma outra
 * linguagem: isso o deixaria enviar SQL livre a um banco de dados por meio de
 * um painel salvo.
 *
 * O rascunho guarda essas escolhas, não um dashboard pronto, e tudo é
 * conferido e montado de novo quando o usuário confirma.
 */
import { getValueFormats } from '@grafana/data';
import { t } from '@grafana/i18n';
import { getDataSourceSrv, hasPermission } from '@grafana/runtime';
import { Args, int, str, ToolContext, ToolError, truncate, uid } from './args';
import {
  Dashboard,
  findPanel,
  loadDashboard,
  Panel,
  panelTitle,
  queryText,
  Variable,
  withScreenValues,
} from './dashboards';
import { describeError, LOKI_TYPES, PROMETHEUS_TYPES, requireDatasourceType } from './http';
import { queryLoki, queryPrometheus } from './metrics';
import { refUid, SHARED } from './panelData';

/** O rótulo do botão que cria o dashboard, no idioma do usuário. */
export const createButtonLabel = () => t('dashboard.create', 'Create dashboard');

/** O mesmo rótulo, entre aspas, para um texto que o modelo lê: nomeia o botão como o usuário o vê. */
export const createButtonName = () => `'${createButtonLabel()}'`;

export const MAX_PANELS = 20;
export const ARK_TAG = 'ark-ai-assistant';
const GRID_WIDTH = 24;
const ROW_LIMIT = 100;

export const VISUALIZATIONS = ['timeseries', 'stat', 'gauge', 'bargauge', 'table', 'logs'] as const;
export type Visualization = (typeof VISUALIZATIONS)[number];

/** Um painel, como o modelo o pediu e o usuário o vê na prévia. */
export interface DraftPanel {
  title: string;
  /** Uma cópia deste painel… */
  dashboardUid?: string;
  panelId?: number;
  /** …ou esta consulta. */
  datasourceUid?: string;
  expr?: string;
  visualization?: Visualization;
  unit?: string;
  /** Só aparece na prévia: o título com suas variáveis preenchidas, quando tem alguma. */
  shownTitle?: string;
  source: string;
  query?: string;
  empty?: boolean;
}

export interface DashboardDraft {
  title: string;
  from: string;
  to: string;
  panels: DraftPanel[];
  /** Valores selecionados na tela no dashboard de onde os painéis são copiados. */
  screen?: { dashboardUid: string; variables: Record<string, string[]> };
}

interface GridPos {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type FullPanel = Panel & { gridPos?: GridPos } & Record<string, unknown>;

// ---- Leitura dos argumentos do modelo ----

const UNITS: Record<string, string> = { '%': 'percent', b: 'bytes', 'b/s': 'binBps', seconds: 's', milliseconds: 'ms' };

/** A unidade, se o Grafana a conhece; uma errada só confundiria o eixo. */
export function knownUnit(text: string): string | undefined {
  const id = UNITS[text.toLowerCase()] ?? text;
  return getValueFormats().some((group) => group.submenu?.some((u) => u.value === id)) ? id : undefined;
}

function visualizationOf(asked: string, expr: string, type: string): Visualization {
  const logs = LOKI_TYPES.includes(type) && expr.trim().startsWith('{');
  if (logs) {
    return 'logs';
  }
  const known = VISUALIZATIONS.find((v) => v === asked && v !== 'logs');
  return known ?? 'timeseries';
}

export function panelArgs(args: Args): Args[] {
  let list = args.panels;
  // Modelos menores enviam o array como texto, ou um único painel sem array.
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      throw new ToolError('panels must be an array of objects');
    }
  }
  const all = Array.isArray(list) ? list : [list];
  if (!all.length || !all.every((p) => p && typeof p === 'object' && !Array.isArray(p))) {
    throw new ToolError('panels must be an array with at least one object');
  }
  if (all.length > MAX_PANELS) {
    throw new ToolError(`at most ${MAX_PANELS} panels per dashboard`);
  }
  return all as Args[];
}

/** Confere um painel de consulta. O tipo da fonte de dados decide a linguagem. */
export function readQueryPanel(p: Args) {
  const datasourceUid = uid(p, 'datasourceUid');
  const expr = str(p, 'expr', { required: true, max: 2000 });
  const type = requireDatasourceType(datasourceUid, [...PROMETHEUS_TYPES, ...LOKI_TYPES]);
  const variable = /\$(?!__)\{?\w+/.exec(expr);
  if (variable) {
    throw new ToolError(
      `the query uses the variable ${variable[0]}; a new query cannot use dashboard variables, so write the value itself`
    );
  }
  return {
    datasourceUid,
    expr,
    type,
    visualization: visualizationOf(str(p, 'visualization', { max: 40 }), expr, type),
    unit: knownUnit(str(p, 'unit', { max: 40 }).trim()),
  };
}

/** Carrega cada dashboard de origem uma vez, com os valores que o usuário vê na tela. */
export function sourceLoader(screen: DashboardDraft['screen']) {
  const loading = new Map<string, Promise<Dashboard>>();
  return (id: string) => {
    let d = loading.get(id);
    if (!d) {
      d = loadDashboard(id).then((res) => withScreenValues(res.dashboard, screen));
      loading.set(id, d);
    }
    return d;
  };
}

// ---- Montagem do dashboard ----

/** Dashboards são JSON puro. */
export const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Um painel que mostra os resultados de outro painel recebe a consulta própria desse painel. */
export function withOwnQuery(d: Dashboard, panel: Panel): Panel {
  if (refUid(panel.datasource) !== SHARED) {
    return panel;
  }
  const source = findPanel(d, Number(panel.targets?.[0]?.panelId));
  if (refUid(source.datasource) === SHARED) {
    throw new ToolError('it reuses the results of another panel that has no query of its own');
  }
  return { ...panel, datasource: source.datasource, targets: source.targets, interval: source.interval };
}

function uses(json: string, name: string): boolean {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\$${n}\\b|\\$\\{${n}[}:.]|\\[\\[${n}[\\]:]`).test(json);
}

/** As variáveis de que um painel precisa, e aquelas de que essas variáveis, por sua vez, precisam. */
export function neededVariables(d: Dashboard, panel: Panel): Variable[] {
  const all = d.templating?.list ?? [];
  const needed = new Set<Variable>();
  // Filtros ad hoc valem para toda consulta da sua fonte de dados sem serem nomeados.
  const pending = all.filter(
    (v) => v.type === 'adhoc' || (panel as FullPanel).repeat === v.name || uses(JSON.stringify(panel), v.name)
  );
  for (let v = pending.pop(); v; v = pending.pop()) {
    if (!needed.has(v)) {
      needed.add(v);
      const text = JSON.stringify({ ...v, current: undefined, options: undefined });
      pending.push(...all.filter((other) => other !== v && uses(text, other.name)));
    }
  }
  return all.filter((v) => needed.has(v));
}

const definition = (v: Variable) => JSON.stringify({ ...v, current: undefined, options: undefined });

export function queryPanel(p: ReturnType<typeof readQueryPanel>, title: string): FullPanel {
  const { visualization, expr, unit } = p;
  const datasource = { type: p.type, uid: p.datasourceUid };
  const target = LOKI_TYPES.includes(p.type)
    ? { refId: 'A', datasource, expr, queryType: 'range', maxLines: visualization === 'logs' ? ROW_LIMIT : undefined }
    : {
        refId: 'A',
        datasource,
        expr,
        // Um valor único precisa de um ponto; "stat" mantém o intervalo para o seu sparkline.
        instant: ['gauge', 'bargauge', 'table'].includes(visualization),
        range: ['timeseries', 'stat'].includes(visualization),
        format: visualization === 'table' ? 'table' : 'time_series',
      };
  return {
    title,
    type: visualization,
    datasource,
    targets: [target],
    // Sem steps o Grafana desenha seu padrão "red from 80", que não significa nada aqui.
    fieldConfig: { defaults: { unit, thresholds: { mode: 'absolute', steps: [{ color: 'green', value: null }] } } },
    options: {},
  } as FullPanel;
}

function sizeOf(p: FullPanel): { w: number; h: number } {
  if (p.gridPos?.w && p.gridPos.h) {
    return { w: Math.min(p.gridPos.w, GRID_WIDTH), h: p.gridPos.h };
  }
  if (['stat', 'gauge'].includes(p.type ?? '')) {
    return { w: 6, h: 5 };
  }
  return { w: ['logs', 'table'].includes(p.type ?? '') ? GRID_WIDTH : GRID_WIDTH / 2, h: 8 };
}

/**
 * Preenche cada linha da esquerda para a direita, na ordem em que os painéis
 * foram dados. Em um dashboard que já tem painéis, eles começam abaixo do
 * último e seus ids seguem o mais alto.
 */
export function arrange(panels: FullPanel[], firstId = 1, top = 0): FullPanel[] {
  let x = 0;
  let y = top;
  let height = 0;
  return panels.map((p, i) => {
    const { w, h } = sizeOf(p);
    if (x + w > GRID_WIDTH) {
      x = 0;
      y += height;
      height = 0;
    }
    const placed = { ...p, id: firstId + i, gridPos: { x, y, w, h } };
    x += w;
    height = Math.max(height, h);
    return placed;
  });
}

/** Monta o dashboard a partir de um rascunho, conferindo cada escolha de novo. */
export async function buildDashboard(draft: DashboardDraft) {
  const load = sourceLoader(draft.screen);
  const variables: Variable[] = [];
  const panels: FullPanel[] = [];
  for (const p of draft.panels) {
    if (p.dashboardUid === undefined) {
      panels.push(queryPanel(readQueryPanel(p as unknown as Args), p.title));
      continue;
    }
    const d = await load(uid(p as unknown as Args, 'dashboardUid'));
    const original = findPanel(d, Number(p.panelId));
    const copy = { ...copyOf(withOwnQuery(d, original)), title: p.title } as FullPanel;
    // A regra de um alerta no estilo antigo pertence ao painel original.
    delete copy.alert;
    for (const v of neededVariables(d, original)) {
      const same = variables.find((have) => have.name === v.name);
      if (same && definition(same) !== definition(v)) {
        throw new ToolError(
          `the panels come from dashboards that define the variable "${v.name}" in different ways; use panels from one of them`
        );
      }
      if (!same) {
        variables.push(copyOf(v));
      }
    }
    panels.push(copy);
  }
  return {
    title: draft.title,
    tags: [ARK_TAG],
    schemaVersion: 39,
    editable: true,
    time: { from: draft.from, to: draft.to },
    templating: { list: variables },
    panels: arrange(panels),
  };
}

// ---- A ferramenta ----

export async function draftCopy(p: Args, title: string, load: ReturnType<typeof sourceLoader>): Promise<DraftPanel> {
  const dashboardUid = uid(p, 'dashboardUid');
  const panelId = int(p, 'panelId', 0, 0, Number.MAX_SAFE_INTEGER);
  const d = await load(dashboardUid);
  const panel = findPanel(d, panelId);
  const own = withOwnQuery(d, panel);
  const original = panelTitle(panel, d);
  return {
    // O título original mantém "$host", que a variável copiada preenche.
    title: title || panel.title || panel.type || '',
    dashboardUid,
    panelId,
    shownTitle: title ? undefined : original,
    source: title && original ? `${d.title} › ${original}` : (d.title ?? dashboardUid),
    query: (own.targets ?? []).map(queryText).filter(Boolean).join('\n') || undefined,
  };
}

export async function draftQuery(p: Args, title: string, range: { from: string; to: string }): Promise<DraftPanel> {
  const { type, ...panel } = readQueryPanel(p);
  // Executar agora encontra erros antes de o usuário ver a prévia.
  const run = LOKI_TYPES.includes(type) ? queryLoki : queryPrometheus;
  const result = await run(
    { datasourceUid: panel.datasourceUid, expr: panel.expr, ...range },
    { offered: [], question: '' }
  );
  const name = getDataSourceSrv().getInstanceSettings(panel.datasourceUid)?.name ?? panel.datasourceUid;
  return {
    title: title || panel.expr.slice(0, 60),
    ...panel,
    source: name,
    query: panel.expr,
    empty: !('series' in result || 'lines' in result || 'tables' in result),
  };
}

/**
 * Confere cada painel que o modelo pediu. Um erro interrompe todos, e o
 * modelo é avisado de cada um, para poder enviar a lista inteira de novo.
 */
export async function draftPanels(
  list: Args[],
  load: ReturnType<typeof sourceLoader>,
  tool: string
): Promise<DraftPanel[]> {
  const results = await Promise.allSettled(
    list.map(async (p) => {
      const name = str(p, 'title', { max: 150 }).trim();
      if (p.dashboardUid) {
        return draftCopy(p, name, load);
      }
      if (p.expr || p.datasourceUid) {
        // Um intervalo curto basta para saber se a consulta funciona.
        return draftQuery(p, name, { from: 'now-1h', to: 'now' });
      }
      throw new ToolError('it needs dashboardUid and panelId to copy a panel, or datasourceUid and expr for a query');
    })
  );
  const problems = results.flatMap((r, i) =>
    r.status === 'rejected'
      ? [`panel ${i + 1} (${str(list[i], 'title') || 'no title'}): ${describeError(r.reason)}`]
      : []
  );
  if (problems.length) {
    throw new ToolError(
      `Nothing was prepared. Correct this and call ${tool} again with all panels. ${problems.join('; ')}`
    );
  }
  return results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
}

/** Os títulos que o modelo lê de volta, e os painéis cuja consulta não encontrou nada. */
export function draftSummary(panels: DraftPanel[], offered: string[]) {
  // Uma consulta ter ou não dados também é dado: só para modelos que podem ler dados.
  const mayKnow = offered.includes('query_prometheus') || offered.includes('query_loki');
  const empty = mayKnow ? panels.filter((p) => p.empty).map((p) => p.title) : [];
  return {
    panels: panels.map((p) => `${truncate(p.shownTitle ?? p.title, 100)} (from ${truncate(p.source, 100)})`),
    panelsWithoutDataInTheLastHour: empty.length ? empty : undefined,
  };
}

const MAX_DRAFT_DAYS = 90;
const DAYS: Record<string, number> = { m: 1 / 1440, h: 1 / 24, d: 1, w: 7 };

/** O intervalo que o usuário pediu, senão o da tela. */
export function draftRange(args: Args, screen: ToolContext['screen']) {
  const asked = str(args, 'from', { max: 20 }).trim();
  const parts = /^now-([0-9]{1,4})([mhdw])$/.exec(asked);
  if (asked && !parts) {
    throw new ToolError('from must look like now-6h or now-7d');
  }
  // A prévia executa todas as consultas do rascunho antes de qualquer clique.
  if (parts && Number(parts[1]) * DAYS[parts[2]] > MAX_DRAFT_DAYS) {
    throw new ToolError(`from can go back ${MAX_DRAFT_DAYS} days at most`);
  }
  // O endereço pode trazer milissegundos de epoch, o que um dashboard salvo não pode.
  const bound = (v: string) => (/^\d{10,}$/.test(v) ? new Date(Number(v)).toISOString() : v);
  const seen = screen?.from && screen.to ? { from: bound(screen.from), to: bound(screen.to) } : undefined;
  return asked ? { from: asked, to: 'now' } : (seen ?? { from: 'now-6h', to: 'now' });
}

export async function createDashboard(args: Args, ctx: ToolContext) {
  if (!hasPermission('dashboards:create')) {
    throw new ToolError('access denied: the current user may not create dashboards in this Grafana');
  }
  const title = str(args, 'title', { required: true, max: 150 }).trim();
  const list = panelArgs(args);
  const range = draftRange(args, ctx.screen);
  const screen = ctx.screen && { dashboardUid: ctx.screen.dashboardUid, variables: ctx.screen.variables };
  const panels = await draftPanels(list, sourceLoader(screen), 'create_dashboard');
  const draft: DashboardDraft = { title, ...range, panels, screen };
  // Encontra conflitos entre os painéis copiados enquanto o modelo ainda pode resolvê-los.
  await buildDashboard(draft);
  ctx.setDraft?.(draft);
  return {
    status: `NOT CREATED YET: the user sees a preview with the button ${createButtonName()}, and only that button creates it`,
    title,
    ...draftSummary(panels, ctx.offered),
  };
}
