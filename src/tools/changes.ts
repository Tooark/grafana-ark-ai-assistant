/**
 * add_to_dashboard e edit_panel: PREPARAM uma mudança em um dashboard que já
 * existe e a mostram ao usuário. Nunca escrevem no Grafana. Só o botão da
 * prévia escreve, em services/dashboards.ts.
 *
 * As regras de create_dashboard valem aqui também. Um painel novo é uma cópia
 * de um que o usuário já pode ler, ou uma consulta PromQL ou LogQL. Um painel
 * existente só pode mudar nos campos de panelEdit.ts, e sua consulta só quando
 * é uma única consulta PromQL ou LogQL.
 *
 * Uma mudança preparada guarda essas escolhas, não um dashboard pronto. Quando
 * o usuário confirma, o dashboard é lido de novo, cada escolha é conferida de
 * novo, e a mudança é recusada se o dashboard não for o da prévia.
 */
import { rangeUtil } from '@grafana/data';
import { t } from '@grafana/i18n';
import { isFetchError } from '@grafana/runtime';
import { Args, int, ToolContext, ToolError, truncate, uid } from './args';
import {
  arrange,
  copyOf,
  DashboardDraft,
  draftPanels,
  draftRange,
  draftSummary,
  DraftPanel,
  FullPanel,
  MAX_PANELS,
  neededVariables,
  panelArgs,
  queryPanel,
  readQueryPanel,
  sourceLoader,
  withOwnQuery,
} from './createDashboard';
import { Dashboard, findPanel, loadDashboard, Panel, panelTitle, Variable, withScreenValues } from './dashboards';
import {
  elementFromQueryPanel,
  elementOf,
  highestId,
  itemOf,
  lastGrid,
  loadV2,
  placeAtEnd,
  Placement,
  V2Dashboard,
  V2Element,
  withOwnQueryV2,
} from './dashboardV2';
import { describeError } from './http';
import { applyEdit, classicParts, describeChanges, FieldChange, PanelEdit, readEdit, v2Parts } from './panelEdit';
import { readPanelFrames } from './panelData';

/** O rótulo do botão que aplica uma mudança, no idioma do usuário. */
export const applyButtonLabel = () => t('change.apply', 'Apply change');

/** O mesmo rótulo, entre aspas, para um texto que o modelo lê. */
export const applyButtonName = () => `'${applyButtonLabel()}'`;

interface ChangeBase {
  dashboard: {
    uid: string;
    title: string;
    /** A versão a partir da qual a prévia foi feita. Uma mudança nunca é aplicada a outra. */
    version: number;
  };
  /** O intervalo de tempo da prévia. */
  from: string;
  to: string;
  /** Valores selecionados na tela, quando o usuário estava olhando para este dashboard. */
  screen?: DashboardDraft['screen'];
}

export interface AddChange extends ChangeBase {
  kind: 'add';
  panels: DraftPanel[];
  /** Só aparece na prévia: variáveis que vêm junto com os painéis copiados. */
  variables?: string[];
  /** Só aparece na prévia: a linha ou aba onde o dashboard termina. */
  inside?: string;
}

export interface EditChange extends ChangeBase {
  kind: 'edit';
  panelId: number;
  edit: PanelEdit;
  /** Só aparece na prévia. */
  panelTitle: string;
  changes: FieldChange[];
}

export type DashboardChange = AddChange | EditChange;

/** O dashboard mudou depois que a prévia foi preparada. */
export class ChangedSince extends Error {}

// ---- O dashboard que muda ----

export interface Target {
  /** A forma clássica, que a prévia desenha. */
  classic: Dashboard;
  /** A forma que é salva. */
  v2: V2Dashboard;
}

const versionOf = (target: Target) => target.v2.metadata.generation ?? 0;

/** Lê o dashboard, e recusa um que o usuário não pode salvar ou que o Grafana não deixa mudar. */
export async function loadTarget(id: string): Promise<Target> {
  const { dashboard, meta } = await loadDashboard(id);
  let v2: V2Dashboard;
  try {
    v2 = await loadV2(id);
  } catch (err) {
    if (isFetchError(err) && err.status === 404) {
      throw new ToolError('this Grafana does not offer the dashboard API that a change needs (Grafana 13.2 or later)');
    }
    throw err;
  }
  const state = meta as { canSave?: boolean; provisioned?: boolean };
  if (state.canSave !== true || v2.access?.canSave !== true) {
    throw new ToolError('access denied: the current user may not save changes to this dashboard');
  }
  if (state.provisioned || v2.metadata.annotations?.['grafana.app/managedBy']) {
    throw new ToolError(
      'this dashboard is managed outside Grafana (provisioned from files, a repository or a plugin), so it cannot be changed here'
    );
  }
  return { classic: dashboard, v2 };
}

/** O intervalo na tela quando o usuário está olhando para este dashboard, senão o que está salvo com ele. */
function changeRange(target: Target, screen: ToolContext['screen']) {
  if (screen && screen.dashboardUid === target.classic.uid && screen.from && screen.to) {
    return draftRange({}, screen);
  }
  const { from, to } = target.classic.time ?? {};
  return { from: from || 'now-6h', to: to || 'now' };
}

function base(target: Target, id: string, ctx: ToolContext): ChangeBase {
  const screen = ctx.screen && { dashboardUid: ctx.screen.dashboardUid, variables: ctx.screen.variables };
  return {
    dashboard: { uid: id, title: target.classic.title ?? id, version: versionOf(target) },
    ...changeRange(target, ctx.screen),
    screen,
  };
}

const variableNames = (list: Array<{ name?: string } | undefined> = []) =>
  list.flatMap((v) => (v?.name ? [v.name] : []));

// ---- Adicionar painéis ----

export interface AddPlan {
  /** O dashboard só com os painéis novos, e todas as variáveis que eles usam: o que a prévia desenha. */
  dashboard: Dashboard;
  /** Os painéis novos na forma clássica, com seus ids e posições. */
  panels: FullPanel[];
  /** Variáveis de que os painéis copiados precisam e que o dashboard não tem, e de onde vem cada uma. */
  variables: Array<{ variable: Variable; from: string }>;
}

const everyPanel = (panels: Panel[] = []): Panel[] => panels.flatMap((p) => [p, ...everyPanel(p.panels)]);

/** Monta os painéis novos de uma mudança, conferindo cada escolha de novo. */
export async function planAdd(change: AddChange, target: Target): Promise<AddPlan> {
  // As cópias vêm como seus dashboards estão salvos, então a prévia mostra o que está salvo.
  const load = sourceLoader(undefined);
  const shown = withScreenValues(target.classic, change.screen);
  const have = shown.templating?.list ?? [];
  const added: AddPlan['variables'] = [];
  const panels: FullPanel[] = [];
  for (const p of change.panels) {
    if (p.dashboardUid === undefined) {
      panels.push(queryPanel(readQueryPanel(p as unknown as Args), p.title));
      continue;
    }
    const source = uid(p as unknown as Args, 'dashboardUid');
    const d = await load(source);
    const original = findPanel(d, Number(p.panelId));
    const copy = { ...copyOf(withOwnQuery(d, original)), title: p.title } as FullPanel;
    // A regra de um alerta no estilo antigo pertence ao painel original.
    delete copy.alert;
    for (const v of neededVariables(d, original)) {
      // Um filtro ad hoc também filtraria os painéis que o dashboard já tem.
      if (v.type === 'adhoc') {
        continue;
      }
      const same = [...have, ...added.map((a) => a.variable)].find((x) => x.name === v.name);
      if (same && same.type !== v.type) {
        throw new ToolError(
          `the dashboard already has a variable "${v.name}" of another kind than the one this panel uses`
        );
      }
      if (!same) {
        added.push({ variable: copyOf(v), from: source });
      }
    }
    panels.push(copy);
  }
  const firstId = Math.max(highestId(target.v2), ...everyPanel(target.classic.panels).map((p) => p.id ?? 0)) + 1;
  const placed = arrange(panels, firstId);
  return {
    dashboard: {
      ...shown,
      templating: { ...shown.templating, list: [...have, ...added.map((a) => a.variable)] },
      panels: placed,
    },
    panels: placed,
    variables: added,
  };
}

/** O dashboard como seria salvo com os painéis novos no fim. */
export async function buildAdd(change: AddChange, target: Target, plan: AddPlan): Promise<V2Dashboard> {
  const next = copyOf(target.v2);
  const elements = (next.spec.elements ??= {});
  const { grid } = lastGrid(next.spec.layout);
  const loading = new Map<string, Promise<V2Dashboard>>();
  const source = (id: string) => {
    const found = id === change.dashboard.uid ? Promise.resolve(target.v2) : (loading.get(id) ?? loadV2(id));
    loading.set(id, found);
    return found;
  };
  const entries: Placement[] = [];
  for (const [i, p] of change.panels.entries()) {
    const classic = plan.panels[i];
    const id = Number(classic.id);
    const name = `panel-${id}`;
    let element: V2Element;
    let repeat: Placement['repeat'];
    if (p.dashboardUid === undefined) {
      element = elementFromQueryPanel(classic);
    } else {
      const d = await source(p.dashboardUid);
      const found = elementOf(d, Number(p.panelId));
      if (!found) {
        throw new ToolError(`panel ${p.panelId} was not found in its dashboard`);
      }
      // O elemento como o Grafana o retorna: nada dele é escrito aqui.
      element = copyOf(withOwnQueryV2(d, found.element));
      element.spec.title = p.title;
      repeat = itemOf(d.spec.layout, found.name)?.spec.repeat;
    }
    if (!id || elements[name] || !classic.gridPos) {
      throw new ToolError('the new panel could not be given a place in the dashboard');
    }
    element.spec.id = id;
    elements[name] = element;
    const { x, y, w, h } = classic.gridPos;
    entries.push({ name, x, y, w, h, repeat });
  }
  placeAtEnd(grid, entries);
  const variables = (next.spec.variables ??= []);
  for (const { variable, from } of plan.variables) {
    const found = (await source(from)).spec.variables?.find((v) => v?.spec?.name === variable.name);
    if (!found || variables.some((v) => v?.spec?.name === variable.name)) {
      throw new ToolError(`the variable "${variable.name}" could not be copied to the dashboard`);
    }
    variables.push(copyOf(found));
  }
  return next;
}

export async function addToDashboard(args: Args, ctx: ToolContext) {
  const id = uid(args, 'dashboardUid');
  const list = panelArgs(args);
  const target = await loadTarget(id);
  const { inside } = lastGrid(target.v2.spec.layout);
  const start = base(target, id, ctx);
  const panels = await draftPanels(list, sourceLoader(start.screen), 'add_to_dashboard');
  const change: AddChange = { kind: 'add', ...start, panels, inside };
  // Encontra o que não pode ser salvo enquanto o modelo ainda pode resolver.
  const plan = await planAdd(change, target);
  await buildAdd(change, target, plan);
  if (plan.variables.length) {
    change.variables = plan.variables.map((v) => v.variable.name);
  }
  ctx.setChange?.(change);
  return {
    status: `NOT CHANGED YET: the user sees a preview with the button ${applyButtonName()}, and only that button adds the panels`,
    dashboard: change.dashboard.title,
    ...draftSummary(panels, ctx.offered),
    variablesAddedWithThem: change.variables,
  };
}

// ---- Mudar um painel ----

const LIBRARY = 'this is a library panel, which other dashboards share; it can only be changed in Grafana';

export interface EditPlan {
  /** O dashboard como o usuário o vê, para desenhar os dois painéis. */
  dashboard: Dashboard;
  before: FullPanel;
  after: FullPanel;
  changes: FieldChange[];
}

/** O painel antes e depois de uma mudança, na forma clássica. Confere a mudança de novo. */
export function planEdit(change: EditChange, target: Target): EditPlan {
  const edit = readEdit(change.edit as unknown as Args);
  const dashboard = withScreenValues(target.classic, change.screen);
  const variables = dashboard.templating?.list ?? [];
  const before = findPanel(dashboard, change.panelId) as FullPanel;
  if (before.libraryPanel) {
    throw new ToolError(LIBRARY);
  }
  const after = copyOf(before);
  applyEdit(classicParts(after, variables), edit, variableNames(variables));
  const changes = describeChanges(classicParts(copyOf(before), variables), classicParts(after, variables));
  return { dashboard, before, after, changes };
}

/** O dashboard como seria salvo com o painel mudado. */
export function buildEdit(change: EditChange, target: Target): V2Dashboard {
  const edit = readEdit(change.edit as unknown as Args);
  const next = copyOf(target.v2);
  const found = elementOf(next, change.panelId);
  if (!found) {
    throw new ToolError(`panel ${change.panelId} does not exist in this dashboard`);
  }
  if (found.element.kind !== 'Panel') {
    throw new ToolError(LIBRARY);
  }
  applyEdit(v2Parts(found.element), edit, variableNames((next.spec.variables ?? []).map((v) => v?.spec)));
  return next;
}

export async function editPanel(args: Args, ctx: ToolContext) {
  const id = uid(args, 'dashboardUid');
  if (args.panelId === undefined || args.panelId === null || args.panelId === '') {
    throw new ToolError('panelId is required: use a panel id from get_dashboard');
  }
  const panelId = int(args, 'panelId', 0, 0, Number.MAX_SAFE_INTEGER);
  const edit = readEdit(args);
  const target = await loadTarget(id);
  const change: EditChange = { kind: 'edit', ...base(target, id, ctx), panelId, edit, panelTitle: '', changes: [] };
  const { dashboard, before, after, changes } = planEdit(change, target);
  buildEdit(change, target);
  if (!changes.length) {
    throw new ToolError('nothing would change: the panel already has these values');
  }
  if (edit.expr) {
    // Executar agora devolve um erro ao modelo, não ao usuário.
    try {
      await readPanelFrames(dashboard, after, rangeUtil.convertRawToRange({ from: 'now-1h', to: 'now' }));
    } catch (err) {
      throw new ToolError(`the new query does not work: ${describeError(err)}`);
    }
  }
  change.panelTitle = panelTitle(before, dashboard) ?? before.type ?? String(panelId);
  change.changes = changes;
  ctx.setChange?.(change);
  return {
    status: `NOT CHANGED YET: the user sees a preview with the button ${applyButtonName()}, and only that button changes the panel`,
    dashboard: change.dashboard.title,
    panel: truncate(change.panelTitle, 100),
    changes: changes.map((c) => `${c.field}: ${truncate(c.from, 300) || '(none)'} -> ${truncate(c.to, 300)}`),
  };
}

// ---- Quando o usuário confirma ----

/**
 * Lê o dashboard de novo e monta o que é salvo. Tudo o que uma conversa
 * guardou é conferido aqui como se o modelo tivesse acabado de enviar.
 */
export async function buildChange(change: DashboardChange): Promise<V2Dashboard> {
  const target = await loadTarget(uid(change.dashboard as unknown as Args, 'uid'));
  if (versionOf(target) !== change.dashboard.version) {
    throw new ChangedSince();
  }
  if (change.kind === 'add') {
    if (!Array.isArray(change.panels) || !change.panels.length || change.panels.length > MAX_PANELS) {
      throw new ToolError(`a change adds 1 to ${MAX_PANELS} panels`);
    }
    return buildAdd(change, target, await planAdd(change, target));
  }
  if (change.kind === 'edit') {
    planEdit(change, target);
    return buildEdit(change, target);
  }
  throw new ToolError('unknown kind of change');
}
