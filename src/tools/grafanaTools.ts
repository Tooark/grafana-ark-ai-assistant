/**
 * Ferramentas do Grafana, executadas no navegador com a sessão do Grafana do
 * USUÁRIO ATUAL. O próprio Grafana aplica as permissões efetivas do usuário
 * em cada chamada (permissões de pasta/dashboard, permissão de consulta à
 * fonte de dados, acesso a regras de alerta). Não há service account nem
 * fallback: um 403 ou 404 é repassado ao modelo como veio. Veja
 * docs/09-authorization-poc.md.
 *
 * Todas elas só leem. Três preparam algo para o usuário confirmar (um
 * dashboard novo, painéis novos, uma mudança em um painel): o que retornam é
 * mostrado como prévia, e só o botão dela salva, em services/dashboards.ts.
 *
 * Cada chamada é conferida duas vezes: o backend a valida contra a política
 * de ferramentas e retorna `allowed`, e este módulo valida de novo o nome e
 * os argumentos antes de tocar em qualquer API do Grafana.
 *
 * Para adicionar uma ferramenta, declare-a em pkg/tools/tools.go e
 * implemente-a aqui.
 */
import { hasPermission, isFetchError } from '@grafana/runtime';
import { ToolDecision, ToolLink } from '../types';
import { listAlertRules } from './alerts';
import { Args, ToolContext, truncate } from './args';
import { addToDashboard, applyButtonName, DashboardChange, editPanel } from './changes';
import { createButtonName, createDashboard, DashboardDraft } from './createDashboard';
import { getDashboard, listDashboards } from './dashboards';
import { describeError } from './http';
import { investigate } from './investigate';
import { listDatasources, listMetrics, queryLoki, queryPrometheus } from './metrics';
import { getPanelData } from './panelData';

export const MAX_RESULT_CHARS = 15000;

export interface ToolResult {
  content: string;
  isError: boolean;
  /** Para o usuário, que pode abri-los; o modelo nunca os vê. */
  links?: ToolLink[];
  /** Um dashboard para o usuário confirmar. Nenhuma ferramenta pode salvá-lo. */
  draft?: DashboardDraft;
  /** Uma mudança em um dashboard existente para o usuário confirmar. Nenhuma ferramenta pode salvá-la. */
  change?: DashboardChange;
}

const TOOLS: Record<string, (args: Args, ctx: ToolContext) => Promise<unknown>> = {
  list_dashboards: listDashboards,
  get_dashboard: getDashboard,
  get_panel_data: getPanelData,
  list_datasources: listDatasources,
  list_metrics: listMetrics,
  query_prometheus: queryPrometheus,
  query_loki: queryLoki,
  list_alert_rules: listAlertRules,
  investigate,
  create_dashboard: createDashboard,
  add_to_dashboard: addToDashboard,
  edit_panel: editPanel,
};

export const KNOWN_TOOLS = Object.keys(TOOLS);

const READS_VALUES = ['get_panel_data', 'query_prometheus', 'query_loki', 'list_alert_rules'];

/**
 * O que fazer com um resultado. Modelos menores tendem a responder cedo
 * demais ou a esquecer metade da pergunta, e um lembrete ao lado dos dados
 * funciona melhor do que um no prompt de sistema.
 */
function nextStep(tool: string, { offered, question }: ToolContext): string {
  if (!question) {
    return '';
  }
  const canRead = offered.includes('get_panel_data');
  const steps: string[] = [];
  if (tool === 'investigate') {
    steps.push(
      'Explain the cause from this result. The last step of errorPath and relatedLogs are closer to the cause than the first error. Say what the notes could not read.'
    );
  } else if (tool === 'list_dashboards' && canRead) {
    steps.push(
      'These are titles, not values. If the question asks for a value, call get_panel_data with the dashboard uid and a panel id, or get_dashboard to see every panel.'
    );
  } else if (tool === 'list_dashboards' && offered.includes('get_dashboard')) {
    steps.push('Call get_dashboard with the uid of the best match to see its panels.');
  } else if (tool === 'get_dashboard' && canRead) {
    steps.push(
      'These are panel definitions, not current values. Call get_panel_data with dashboardUid and panelId to read the values.'
    );
  } else if (READS_VALUES.includes(tool)) {
    steps.push('If part of the question is still open, call another tool now. Otherwise answer every part of it.');
  }
  if (offered.includes('create_dashboard') && ['list_dashboards', 'get_dashboard'].includes(tool)) {
    steps.push(
      'But if the question asks to create a dashboard, do not read values: call create_dashboard with the dashboardUid and panelId of every panel to copy.'
    );
  } else if (tool === 'create_dashboard') {
    steps.push(
      `Say in one or two sentences what the dashboard will show, and that the button ${createButtonName()} under your answer creates it. It does not exist yet, so do not say it was created and do not link to it.`
    );
  }
  if (tool === 'add_to_dashboard' || tool === 'edit_panel') {
    steps.push(
      `Say in one or two sentences what will change, and that the button ${applyButtonName()} under your answer applies it. Nothing was changed yet, so do not say that it was. Only this last preview is shown: a second change needs a new request after this one.`
    );
  }
  if (steps.length) {
    steps.push(`The question is: ${JSON.stringify(truncate(question, 500))}`);
  }
  return steps.join(' ');
}

/** Executa uma chamada de ferramenta decidida pelo backend. Nunca lança exceção. */
export async function executeTool(
  decision: ToolDecision,
  ctx: ToolContext = { offered: [], question: '' }
): Promise<ToolResult> {
  if (!decision.allowed) {
    // Ao ouvir "denied", modelos abandonam a ferramenta certa por causa de um erro de digitação nos argumentos.
    const offered = ctx.offered.includes(decision.name);
    return {
      content: offered
        ? `The call was not made: ${decision.reason}. Correct the arguments and call ${decision.name} again.`
        : `Tool call denied by policy: ${decision.reason ?? 'not allowed'}`,
      isError: true,
    };
  }
  const impl = Object.prototype.hasOwnProperty.call(TOOLS, decision.name) ? TOOLS[decision.name] : undefined;
  if (!impl) {
    return { content: `Unknown tool ${decision.name}`, isError: true };
  }
  const args =
    decision.arguments && typeof decision.arguments === 'object' && !Array.isArray(decision.arguments)
      ? (decision.arguments as Args)
      : {};
  try {
    const links: ToolLink[] = [];
    let draft: DashboardDraft | undefined;
    let change: DashboardChange | undefined;
    const result = await impl(args, {
      ...ctx,
      // Logs e traces abrem no Explore, que Viewers não têm por padrão.
      addLink: (link) => {
        if (link.kind === 'alert' || hasPermission('datasources:explore')) {
          links.push(link);
        }
      },
      setDraft: (d) => (draft = d),
      setChange: (c) => (change = c),
    });
    const next = nextStep(decision.name, ctx);
    // O lembrete fica no fim, depois de qualquer dado truncado.
    const content = truncate(JSON.stringify(result), MAX_RESULT_CHARS);
    return { content: next ? `${content}\nNEXT STEP: ${next}` : content, isError: false, links, draft, change };
  } catch (err) {
    // Modelos às vezes inventam um UID, e depois informam que nada existe.
    const search =
      isFetchError(err) && err.status === 404 && (args.uid || args.dashboardUid)
        ? ' If no tool returned this UID, search with list_dashboards before you answer.'
        : '';
    return { content: describeError(err) + search, isError: true };
  }
}
