/**
 * Os gráficos de um rascunho de dashboard, para o usuário olhar antes de
 * criá-lo.
 *
 * O dashboard é montado exatamente como o botão Create o montaria, então a
 * prévia mostra o que seria salvo. Depois cada painel executa a própria
 * consulta com a sessão do usuário. Nada aqui é salvo, e nada vai para um
 * modelo.
 */
import { FieldConfigSource, LoadingState, PanelData, rangeUtil, TimeRange } from '@grafana/data';
import { t } from '@grafana/i18n';
import { ChangedSince, DashboardChange, loadTarget, planAdd, planEdit } from '../tools/changes';
import { buildDashboard, DashboardDraft } from '../tools/createDashboard';
import { Dashboard, Panel } from '../tools/dashboards';
import { describeError } from '../tools/http';
import { draftErrorText } from './errorText';
import { readPanelFrames } from '../tools/panelData';

export interface PreviewPlan {
  dashboard: Dashboard;
  range: TimeRange;
  /** Na ordem dos painéis do rascunho. */
  panels: Panel[];
}

export interface PanelPreview {
  pluginId: string;
  options: Record<string, unknown>;
  fieldConfig: FieldConfigSource;
  data: PanelData;
}

/** Monta o dashboard de um rascunho sem salvá-lo. */
export async function planPreview(draft: DashboardDraft): Promise<PreviewPlan> {
  const dashboard = (await buildDashboard(draft)) as unknown as Dashboard & { panels: Panel[] };
  return {
    dashboard,
    range: rangeUtil.convertRawToRange({ from: draft.from, to: draft.to }),
    panels: dashboard.panels,
  };
}

export interface ChangePreview extends PreviewPlan {
  /** Para um painel alterado: o painel como está agora. */
  before?: Panel;
}

/**
 * Monta os painéis de uma mudança preparada sem salvar nada: os painéis
 * novos, ou um painel como está e como ficaria.
 */
export async function planChangePreview(change: DashboardChange): Promise<ChangePreview> {
  const target = await loadTarget(change.dashboard.uid);
  // A prévia de outra versão não seria o que o botão salva.
  if ((target.v2.metadata.generation ?? 0) !== change.dashboard.version) {
    throw new ChangedSince();
  }
  const range = rangeUtil.convertRawToRange({ from: change.from, to: change.to });
  if (change.kind === 'add') {
    const plan = await planAdd(change, target);
    return { dashboard: plan.dashboard, range, panels: plan.panels };
  }
  const plan = planEdit(change, target);
  return { dashboard: plan.dashboard, range, panels: [plan.after], before: plan.before };
}

/** Lê o que um painel do plano mostraria. */
export async function previewPanel(plan: PreviewPlan, panel: Panel): Promise<PanelPreview> {
  const read = await readPanelFrames(plan.dashboard, panel, plan.range);
  const full = read.panel as Panel & { options?: Record<string, unknown>; fieldConfig?: Partial<FieldConfigSource> };
  return {
    pluginId: full.type ?? 'timeseries',
    options: full.options ?? {},
    fieldConfig: { defaults: full.fieldConfig?.defaults ?? {}, overrides: full.fieldConfig?.overrides ?? [] },
    data: { state: LoadingState.Done, series: read.frames, timeRange: plan.range },
  };
}

/** Por que uma prévia falhou, para o usuário. */
export const previewError = (err: unknown) =>
  err instanceof ChangedSince
    ? t('change.preview.changed', 'The dashboard was changed after this preview was prepared.')
    : draftErrorText(err, describeError);
