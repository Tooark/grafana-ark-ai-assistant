/** O que o usuário tem aberto no Grafana, lido do endereço da página. */

/** O dashboard na tela, como o usuário o está vendo. */
export interface Screen {
  dashboardUid: string;
  /** O painel sobre o qual é a pergunta, quando há um. */
  panelId?: number;
  /** Intervalo de tempo exatamente como no endereço: "now-6h", "now/d" ou epoch em ms. */
  from?: string;
  to?: string;
  /** Valores das variáveis na tela. O Grafana repete var-x para múltiplos valores. */
  variables: Record<string, string[]>;
}

const DASHBOARD_PATH = /^\/d\/([A-Za-z0-9_\-.]{1,64})(?:\/|$)/;
/** "4" em endereços antigos, "panel-4" (mais um sufixo de repetição) nos mais novos. */
const PANEL_VALUE = /^(?:panel-)?(\d+)(?!\d)/;

export function screenFromLocation({ pathname, search }: { pathname: string; search: string }): Screen | undefined {
  const uid = DASHBOARD_PATH.exec(pathname)?.[1];
  if (!uid) {
    return undefined;
  }
  const params = new URLSearchParams(search);
  const variables: Record<string, string[]> = {};
  for (const [key, value] of params) {
    if (key.startsWith('var-')) {
      (variables[key.slice(4)] ??= []).push(value);
    }
  }
  const panel = PANEL_VALUE.exec(params.get('viewPanel') ?? params.get('editPanel') ?? '')?.[1];
  return {
    dashboardUid: uid,
    panelId: panel ? Number(panel) : undefined,
    from: params.get('from') || undefined,
    to: params.get('to') || undefined,
    variables,
  };
}
