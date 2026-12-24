/**
 * O que edit_panel pode mudar em um painel: uma lista fechada de campos, e
 * nada mais. Não há como enviar JSON de painel, uma fonte de dados ou outro
 * tipo de consulta por aqui.
 *
 * Um painel existe em duas formas: a clássica, que a prévia desenha, e a da
 * API de dashboard, que é salva. Uma função só muda as duas, pelas mesmas
 * poucas partes, então o que o usuário vê é o que é salvo.
 */
import { getDataSourceSrv } from '@grafana/runtime';
import { Args, str, ToolError } from './args';
import { FullPanel, knownUnit, Visualization, VISUALIZATIONS } from './createDashboard';
import { DatasourceRef, Variable } from './dashboards';
import { FieldConfig, V2Panel } from './dashboardV2';
import { LOKI_TYPES, PROMETHEUS_TYPES } from './http';

// Manter em sincronia com thresholdColors e maxThresholds em pkg/tools/tools.go.
export const THRESHOLD_COLORS = ['green', 'yellow', 'orange', 'red', 'blue', 'purple'];
const MAX_THRESHOLDS = 5;

export interface Threshold {
  value: number;
  color: string;
}

export interface PanelEdit {
  title?: string;
  description?: string;
  visualization?: Visualization;
  unit?: string;
  thresholds?: Threshold[];
  /** PromQL ou LogQL, para um painel com exatamente uma consulta desse tipo. */
  expr?: string;
}

/** Uma linha da prévia: o que um campo era e o que passa a ser. */
export interface FieldChange {
  field: 'title' | 'description' | 'visualization' | 'unit' | 'thresholds' | 'query';
  from: string;
  to: string;
}

// ---- Leitura da mudança ----

function readThresholds(raw: unknown): Threshold[] | undefined {
  let list = raw;
  // Modelos menores enviam o array como texto.
  if (typeof list === 'string' && list.trim()) {
    try {
      list = JSON.parse(list);
    } catch {
      throw new ToolError('thresholds must be an array of objects with value and color');
    }
  }
  if (list === undefined || list === null || list === '') {
    return undefined;
  }
  if (!Array.isArray(list) || !list.length || list.length > MAX_THRESHOLDS) {
    throw new ToolError(`thresholds must be an array with 1 to ${MAX_THRESHOLDS} objects with value and color`);
  }
  const steps = list.map((step) => {
    const { value, color } = (step && typeof step === 'object' ? step : {}) as Record<string, unknown>;
    const number = typeof value === 'string' && value.trim() ? Number(value) : value;
    if (typeof number !== 'number' || !Number.isFinite(number)) {
      throw new ToolError('each threshold needs a number as value');
    }
    if (typeof color !== 'string' || !THRESHOLD_COLORS.includes(color)) {
      throw new ToolError(`the color of a threshold must be one of ${THRESHOLD_COLORS.join(', ')}`);
    }
    return { value: number, color };
  });
  steps.sort((a, b) => a.value - b.value);
  if (steps.some((s, i) => i > 0 && s.value === steps[i - 1].value)) {
    throw new ToolError('two thresholds have the same value');
  }
  return steps;
}

/**
 * Confere uma mudança. É chamada para o que o modelo envia, e de novo para o
 * que uma conversa guardou, antes de qualquer coisa ser desenhada ou salva.
 */
export function readEdit(args: Args): PanelEdit {
  const edit: PanelEdit = {};
  const title = str(args, 'title', { max: 150 }).trim();
  if (title) {
    edit.title = title;
  }
  const description = str(args, 'description', { max: 500 }).trim();
  if (description) {
    edit.description = description;
  }
  const asked = str(args, 'visualization', { max: 40 }).trim();
  if (asked) {
    const visualization = VISUALIZATIONS.find((v) => v === asked);
    if (!visualization) {
      throw new ToolError(`visualization must be one of ${VISUALIZATIONS.join(', ')}`);
    }
    edit.visualization = visualization;
  }
  const unit = str(args, 'unit', { max: 40 }).trim();
  if (unit) {
    edit.unit = knownUnit(unit);
    if (!edit.unit) {
      throw new ToolError(`"${unit}" is not a unit of Grafana; use one such as percent, bytes, s, ms or short`);
    }
  }
  const thresholds = readThresholds(args.thresholds);
  if (thresholds) {
    edit.thresholds = thresholds;
  }
  const expr = str(args, 'expr', { max: 2000 }).trim();
  if (expr) {
    edit.expr = expr;
  }
  if (!Object.keys(edit).length) {
    throw new ToolError('say what changes: title, description, visualization, unit, thresholds or expr');
  }
  return edit;
}

// ---- As partes de um painel que podem mudar ----

interface QueryPart {
  hidden: boolean;
  /** O tipo do plugin da fonte de dados, quando é possível saber. */
  type?: string;
  /** A consulta em si: `expr` e suas opções ficam aqui. */
  spec: Record<string, unknown>;
}

export interface PanelParts {
  text(field: 'title' | 'description'): string;
  setText(field: 'title' | 'description', value: string): void;
  type(): string;
  /** Outro tipo de gráfico parte dos seus próprios padrões. */
  setType(type: string): void;
  fieldConfig: FieldConfig;
  queries: QueryPart[];
}

const MIXED = '-- Mixed --';
const SHARED = '-- Dashboard --';
const EXPRESSION = '__expr__';

/** O tipo de plugin por trás de uma referência de fonte de dados de um painel clássico. */
function typeOfRef(ref: DatasourceRef | undefined, variables: Variable[]): string | undefined {
  const id = typeof ref === 'string' ? ref : ref?.uid;
  if (id === MIXED || id === SHARED || id === EXPRESSION || (typeof ref === 'object' && ref?.type === EXPRESSION)) {
    return undefined;
  }
  const name = /^\$\{?(\w+)\}?$/.exec(id ?? '')?.[1];
  if (name) {
    // Uma variável de fonte de dados diz qual tipo de fonte de dados ela lista.
    const v = variables.find((x) => x.name === name && x.type === 'datasource');
    return typeof v?.query === 'string' ? v.query : undefined;
  }
  return getDataSourceSrv().getInstanceSettings(ref ?? null)?.type;
}

export function classicParts(panel: FullPanel, variables: Variable[]): PanelParts {
  const fieldConfig = (panel.fieldConfig ??= {}) as FieldConfig;
  return {
    text: (field) => panel[field] ?? '',
    setText: (field, value) => {
      panel[field] = value;
    },
    type: () => panel.type ?? '',
    setType: (type) => {
      panel.type = type;
      panel.options = {};
      delete panel.pluginVersion;
    },
    fieldConfig,
    queries: (panel.targets ?? []).map((target) => ({
      hidden: Boolean(target.hide),
      type: typeOfRef(target.datasource ?? panel.datasource, variables),
      spec: target,
    })),
  };
}

export function v2Parts(element: V2Panel): PanelParts {
  const viz = (element.spec.vizConfig ??= {});
  const vizSpec = (viz.spec ??= {});
  const fieldConfig = (vizSpec.fieldConfig ??= {});
  return {
    text: (field) => element.spec[field] ?? '',
    setText: (field, value) => {
      element.spec[field] = value;
    },
    type: () => viz.group ?? '',
    setType: (type) => {
      viz.group = type;
      viz.version = '';
      vizSpec.options = {};
    },
    fieldConfig,
    queries: (element.spec.data?.spec?.queries ?? []).map((q) => {
      const query = (q.spec.query ??= {});
      return { hidden: Boolean(q.spec.hidden), type: query.group, spec: (query.spec ??= {}) };
    }),
  };
}

// ---- Alteração dessas partes ----

const QUERY_TYPES = [...PROMETHEUS_TYPES, ...LOKI_TYPES];

const isLogQuery = (q: QueryPart) =>
  LOKI_TYPES.includes(q.type ?? '') && typeof q.spec.expr === 'string' && q.spec.expr.trim().startsWith('{');

/** Uma variável na consulta nova precisa existir no dashboard; as do próprio Grafana ($__interval) sempre existem. */
function checkVariables(expr: string, known: string[]): void {
  for (const [, name] of expr.matchAll(/\$\{?(\w+)/g)) {
    if (!name.startsWith('__') && !/^\d+$/.test(name) && !known.includes(name)) {
      throw new ToolError(`the query uses the variable $${name}, which this dashboard does not have`);
    }
  }
}

interface Steps {
  steps?: Array<{ color?: string; value?: number | null }>;
}

/**
 * Aplica uma mudança conferida a uma das formas de um painel. `variables` são
 * os nomes das variáveis do dashboard dele.
 */
export function applyEdit(parts: PanelParts, edit: PanelEdit, variables: string[]): void {
  if (edit.title) {
    parts.setText('title', edit.title);
  }
  if (edit.description) {
    parts.setText('description', edit.description);
  }
  const visible = parts.queries.filter((q) => !q.hidden);
  const only = visible.length === 1 ? visible[0] : undefined;
  if (edit.expr) {
    if (!only) {
      throw new ToolError(
        visible.length
          ? `this panel has ${visible.length} queries; the query can only be changed in a panel with exactly one`
          : 'this panel has no query to change'
      );
    }
    // O tipo vem do painel como o Grafana o tem, nunca do modelo.
    if (!QUERY_TYPES.includes(only.type ?? '') || typeof only.spec.expr !== 'string') {
      throw new ToolError('the query of this panel is not PromQL or LogQL, so it cannot be changed here');
    }
    checkVariables(edit.expr, variables);
    only.spec.expr = edit.expr;
  }
  const defaults = (parts.fieldConfig.defaults ??= {});
  if (edit.visualization && edit.visualization !== parts.type()) {
    const logs = only ? isLogQuery(only) : false;
    if (edit.visualization === 'logs' && !logs) {
      throw new ToolError('only a panel with one Loki query of log lines can become a logs panel');
    }
    if (logs && !['logs', 'table'].includes(edit.visualization)) {
      throw new ToolError('this panel reads log lines, which only a logs panel or a table can show');
    }
    parts.setType(edit.visualization);
    // O que pertence ao tipo de gráfico antigo ficaria errado ou seria ignorado no novo.
    delete defaults.custom;
    parts.fieldConfig.overrides = (parts.fieldConfig.overrides ?? [])
      .map((o) => ({ ...o, properties: (o.properties ?? []).filter((p) => !String(p.id).startsWith('custom.')) }))
      .filter((o) => o.properties.length);
    if (only && PROMETHEUS_TYPES.includes(only.type ?? '')) {
      // Como em um painel novo: um valor único precisa de um ponto, uma tabela precisa de linhas.
      only.spec.instant = ['gauge', 'bargauge', 'table'].includes(edit.visualization);
      only.spec.range = ['timeseries', 'stat'].includes(edit.visualization);
      only.spec.format = edit.visualization === 'table' ? 'table' : 'time_series';
    }
  }
  if (edit.unit) {
    defaults.unit = edit.unit;
  }
  if (edit.thresholds) {
    const base = (defaults.thresholds as Steps | undefined)?.steps?.find((s) => typeof s.value !== 'number')?.color;
    defaults.thresholds = {
      mode: 'absolute',
      steps: [
        { color: base ?? 'green', value: null },
        ...edit.thresholds.map((s) => ({ color: s.color, value: s.value })),
      ],
    };
    if (parts.type() === 'timeseries') {
      // Um gráfico só desenha seus limites (thresholds) quando isso é pedido.
      const custom = (defaults.custom ??= {}) as { thresholdsStyle?: { mode?: string } };
      if ((custom.thresholdsStyle?.mode ?? 'off') === 'off') {
        custom.thresholdsStyle = { mode: 'line' };
      }
    }
  }
}

function thresholdsText(parts: PanelParts): string {
  const steps = (parts.fieldConfig.defaults?.thresholds as Steps | undefined)?.steps ?? [];
  return steps.map((s) => (typeof s.value === 'number' ? `${s.color} ≥ ${s.value}` : s.color)).join(', ');
}

const queryOf = (parts: PanelParts) =>
  parts.queries
    .filter((q) => !q.hidden && typeof q.spec.expr === 'string')
    .map((q) => String(q.spec.expr))
    .join('\n');

/** O que difere entre um painel e sua cópia alterada, para a prévia. */
export function describeChanges(before: PanelParts, after: PanelParts): FieldChange[] {
  const fields: Array<[FieldChange['field'], (p: PanelParts) => string]> = [
    ['title', (p) => p.text('title')],
    ['description', (p) => p.text('description')],
    ['visualization', (p) => p.type()],
    ['unit', (p) => String(p.fieldConfig.defaults?.unit ?? '')],
    ['thresholds', thresholdsText],
    ['query', queryOf],
  ];
  return fields.map(([field, read]) => ({ field, from: read(before), to: read(after) })).filter((c) => c.from !== c.to);
}
