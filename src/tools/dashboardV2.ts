/**
 * Dashboards como a interface do Grafana os lê e salva: a API de dashboard
 * "v2", que serve todo dashboard, seja qual for o formato em que está
 * armazenado.
 *
 * Uma mudança do assistente segue o mesmo caminho. Ela pega o dashboard como
 * esta API o retorna, adiciona ou muda um elemento, e devolve todo o resto
 * como veio. A API clássica não consegue fazer isso: salvar por ela um
 * dashboard com abas ou com grade automática transforma as abas em linhas, e
 * restaurar a versão anterior não as traz de volta.
 *
 * O Grafana não confere o que é salvo aqui, então nada neste módulo recebe um
 * valor do modelo: ele só move o que outros módulos conferiram.
 */
import { config } from '@grafana/runtime';
import { ToolError } from './args';
import type { FullPanel } from './createDashboard';
import { get } from './http';

export interface V2QueryModel {
  kind?: string;
  /** O tipo do plugin da fonte de dados, como "prometheus". */
  group?: string;
  version?: string;
  /** O UID da fonte de dados, ou uma variável. */
  datasource?: { name?: string };
  spec?: Record<string, unknown>;
}

export interface V2Query {
  kind?: string;
  spec: { refId?: string; hidden?: boolean; query?: V2QueryModel };
}

export interface FieldConfig {
  defaults?: Record<string, unknown>;
  overrides?: Array<{ properties?: Array<{ id: string }> } & Record<string, unknown>>;
}

export interface V2Panel {
  kind: 'Panel';
  spec: {
    id: number;
    title?: string;
    description?: string;
    data?: {
      kind?: string;
      spec?: { queries?: V2Query[]; transformations?: unknown[]; queryOptions?: Record<string, unknown> };
    };
    vizConfig?: {
      kind?: string;
      /** O tipo do plugin do painel, como "timeseries". */
      group?: string;
      version?: string;
      spec?: { options?: Record<string, unknown>; fieldConfig?: FieldConfig };
    };
  } & Record<string, unknown>;
}

export interface V2LibraryPanel {
  kind: 'LibraryPanel';
  spec: { id: number; title?: string } & Record<string, unknown>;
}

export type V2Element = V2Panel | V2LibraryPanel;

interface Repeat extends Record<string, unknown> {
  mode?: string;
  value?: string;
}

export interface V2Item {
  kind: string;
  spec: {
    element?: { kind?: string; name?: string };
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    repeat?: Repeat;
  } & Record<string, unknown>;
}

interface V2Group {
  spec?: { title?: string; layout?: V2Layout };
}

export interface V2Layout {
  kind: string;
  spec?: { items?: V2Item[]; rows?: V2Group[]; tabs?: V2Group[] } & Record<string, unknown>;
}

export interface V2Variable {
  kind: string;
  spec: { name: string } & Record<string, unknown>;
}

export interface V2Dashboard {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    resourceVersion?: string;
    /** Conta os salvamentos: a versão do dashboard. */
    generation?: number;
    annotations?: Record<string, string>;
  } & Record<string, unknown>;
  spec: {
    title?: string;
    elements?: Record<string, V2Element>;
    layout?: V2Layout;
    variables?: V2Variable[];
  } & Record<string, unknown>;
  status?: { conversion?: { failed?: boolean } };
  /** O que o usuário atual pode fazer com ele. Não faz parte do dashboard. */
  access?: { canSave?: boolean; canEdit?: boolean };
}

const GRID = 'GridLayout';
const AUTO_GRID = 'AutoGridLayout';
const GRID_WIDTH = 24;
const SHARED = '-- Dashboard --';

/** Dashboards são JSON puro. */
const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export const v2Url = (uid: string) =>
  `/apis/dashboard.grafana.app/v2/namespaces/${encodeURIComponent(config.namespace || 'default')}/dashboards/${encodeURIComponent(uid)}`;

/** Lê um dashboard e o que o usuário atual pode fazer com ele. O Grafana responde 403 ou 404 sem acesso. */
export async function loadV2(uid: string): Promise<V2Dashboard> {
  const d = await get<V2Dashboard>(`${v2Url(uid)}/dto`);
  if (!d?.metadata?.name || !d.metadata.resourceVersion || !d.spec || typeof d.spec !== 'object') {
    throw new ToolError('Grafana did not return this dashboard in the format that a change needs');
  }
  // Salvar um dashboard que o Grafana não conseguiu converter salvaria o que sobrou dele.
  if (d.status?.conversion?.failed) {
    throw new ToolError('Grafana could not convert this dashboard to its current format, so it cannot be changed here');
  }
  return d;
}

/**
 * O dashboard como é enviado de volta: sem o que apenas o descreve, e como um
 * dashboard, que não é o kind com que ele é lido (o Grafana responde 400 ao
 * kind da leitura).
 */
export function savedForm(d: V2Dashboard, message: string): V2Dashboard {
  return {
    apiVersion: 'dashboard.grafana.app/v2',
    kind: 'Dashboard',
    metadata: { ...d.metadata, annotations: { ...d.metadata.annotations, 'grafana.app/message': message } },
    spec: d.spec,
  };
}

export function elementOf(d: V2Dashboard, panelId: number): { name: string; element: V2Element } | undefined {
  for (const [name, element] of Object.entries(d.spec.elements ?? {})) {
    if (element?.spec?.id === panelId) {
      return { name, element };
    }
  }
  return undefined;
}

export const highestId = (d: V2Dashboard) =>
  Math.max(0, ...Object.values(d.spec.elements ?? {}).map((e) => Number(e?.spec?.id) || 0));

/**
 * A grade onde o dashboard termina: a dele mesmo, ou a da sua última linha ou
 * aba. `inside` é o título dessa linha ou aba.
 */
export function lastGrid(layout: V2Layout | undefined, inside?: string): { grid: V2Layout; inside?: string } {
  if (layout?.kind === GRID || layout?.kind === AUTO_GRID) {
    return { grid: layout, inside };
  }
  const groups = layout?.spec?.rows ?? layout?.spec?.tabs;
  const last = Array.isArray(groups) ? groups[groups.length - 1] : undefined;
  if (!last) {
    throw new ToolError('this dashboard has a layout that the assistant cannot add panels to');
  }
  return lastGrid(last.spec?.layout, last.spec?.title || inside);
}

/** O lugar de um elemento no layout, onde quer que esteja. */
export function itemOf(layout: V2Layout | undefined, name: string): V2Item | undefined {
  for (const item of layout?.spec?.items ?? []) {
    if (item.spec?.element?.name === name) {
      return item;
    }
  }
  for (const group of [...(layout?.spec?.rows ?? []), ...(layout?.spec?.tabs ?? [])]) {
    const found = itemOf(group.spec?.layout, name);
    if (found) {
      return found;
    }
  }
  return undefined;
}

export interface Placement {
  /** A chave do elemento. */
  name: string;
  /** Para onde ele vai, contado a partir do fim da grade. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** A variável para a qual o painel é repetido. */
  repeat?: Repeat;
}

/** Coloca elementos abaixo de tudo o que a grade já tem. */
export function placeAtEnd(grid: V2Layout, entries: Placement[]): void {
  const spec = (grid.spec ??= {});
  const items = (spec.items ??= []);
  const element = (name: string) => ({ kind: 'ElementReference', name });
  if (grid.kind === AUTO_GRID) {
    for (const e of entries) {
      const repeat = e.repeat?.value ? { repeat: { mode: 'variable', value: e.repeat.value } } : {};
      items.push({ kind: 'AutoGridLayoutItem', spec: { element: element(e.name), ...repeat } });
    }
    return;
  }
  const bottom = Math.max(0, ...items.map((i) => (Number(i.spec?.y) || 0) + (Number(i.spec?.height) || 0)));
  for (const e of entries) {
    items.push({
      kind: 'GridLayoutItem',
      spec: {
        x: e.x,
        y: bottom + e.y,
        width: Math.min(e.w, GRID_WIDTH),
        height: e.h,
        element: element(e.name),
        ...(e.repeat?.value ? { repeat: e.repeat } : {}),
      },
    });
  }
}

/**
 * O elemento de um painel que createDashboard montou a partir de uma consulta
 * PromQL ou LogQL. Ele é feito a partir desse painel, então a prévia e o
 * painel salvo não podem diferir. Não serve para nenhum outro painel: esses
 * são copiados como o Grafana os retorna.
 */
export function elementFromQueryPanel(panel: FullPanel): V2Panel {
  const [target, ...others] = panel.targets ?? [];
  const datasource = target?.datasource;
  if (
    !target ||
    others.length ||
    !datasource ||
    typeof datasource !== 'object' ||
    !datasource.type ||
    !datasource.uid
  ) {
    throw new ToolError('only a panel with one query of its own can be built here');
  }
  const { refId, datasource: _, ...query } = target;
  return {
    kind: 'Panel',
    spec: {
      id: panel.id ?? 0,
      title: panel.title ?? '',
      description: '',
      links: [],
      data: {
        kind: 'QueryGroup',
        spec: {
          queries: [
            {
              kind: 'PanelQuery',
              spec: {
                refId: refId ?? 'A',
                hidden: false,
                query: {
                  kind: 'DataQuery',
                  group: datasource.type,
                  version: 'v0',
                  datasource: { name: datasource.uid },
                  spec: copyOf(query),
                },
              },
            },
          ],
          transformations: [],
          queryOptions: {},
        },
      },
      vizConfig: {
        kind: 'VizConfig',
        group: panel.type ?? 'timeseries',
        version: '',
        spec: {
          options: {},
          fieldConfig: { defaults: copyOf(panel.fieldConfig?.defaults ?? {}), overrides: [] },
        },
      },
    },
  };
}

const firstQuery = (e: V2Element) => (e.kind === 'Panel' ? e.spec.data?.spec?.queries?.[0]?.spec.query : undefined);

/** Um painel que mostra os resultados de outro painel recebe a consulta própria desse painel. */
export function withOwnQueryV2(d: V2Dashboard, element: V2Element): V2Element {
  const query = firstQuery(element);
  if (element.kind !== 'Panel' || query?.datasource?.name !== SHARED) {
    return element;
  }
  const source = elementOf(d, Number(query.spec?.panelId))?.element;
  if (!source || source.kind !== 'Panel' || firstQuery(source)?.datasource?.name === SHARED) {
    throw new ToolError('it reuses the results of another panel that has no query of its own');
  }
  const copy = copyOf(element);
  const from = source.spec.data?.spec;
  copy.spec.data = {
    ...copy.spec.data,
    spec: {
      ...copy.spec.data?.spec,
      queries: copyOf(from?.queries ?? []),
      queryOptions: { ...copy.spec.data?.spec?.queryOptions, interval: from?.queryOptions?.interval },
    },
  };
  return copy;
}
