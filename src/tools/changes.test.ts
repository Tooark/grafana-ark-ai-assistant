import { of, throwError } from 'rxjs';
import { saveChange } from '../services/dashboards';
import { planChangePreview } from '../services/preview';
import { ToolDecision } from '../types';
import { AddChange, ChangedSince, DashboardChange, EditChange } from './changes';
import { elementFromQueryPanel } from './dashboardV2';
import { executeTool } from './grafanaTools';

const fetchMock = jest.fn();
const queryMock = jest.fn();
const DATASOURCES: Record<string, { name: string; type: string }> = {
  prom: { name: 'Prometheus', type: 'prometheus' },
  loki: { name: 'Loki', type: 'loki' },
  pg: { name: 'Sales DB', type: 'grafana-postgresql-datasource' },
};

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'default', bootData: { user: { id: 7, login: 'ana', name: 'Ana' } } },
  getBackendSrv: () => ({ fetch: fetchMock }),
  getDataSourceSrv: () => ({
    getInstanceSettings: (ref: any) => DATASOURCES[typeof ref === 'string' ? ref : ref?.uid],
    getList: () => [],
    get: async (ref: any) => ({ query: queryMock, getRef: () => ref }),
  }),
  hasPermission: () => true,
  isFetchError: (e: unknown) => typeof e === 'object' && e !== null && 'status' in e && 'data' in e,
}));

const V2 = '/apis/dashboard.grafana.app/v2/namespaces/default/dashboards/';
const PROM = { type: 'prometheus', uid: 'prom' };
const LOKI = { type: 'loki', uid: 'loki' };
const GREEN = { mode: 'absolute', steps: [{ color: 'green', value: null }] };
const copyOf = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Um elemento como a API de dashboard do Grafana 13.2 o retorna para um painel clássico. */
function element(p: any) {
  if (p.libraryPanel) {
    return { kind: 'LibraryPanel', spec: { id: p.id, title: p.title, libraryPanel: p.libraryPanel } };
  }
  return {
    kind: 'Panel',
    spec: {
      id: p.id,
      title: p.title,
      description: p.description ?? '',
      links: [],
      data: {
        kind: 'QueryGroup',
        spec: {
          queries: (p.targets ?? []).map(({ refId, hide, datasource, ...spec }: any) => ({
            kind: 'PanelQuery',
            spec: {
              refId,
              hidden: Boolean(hide),
              query: {
                kind: 'DataQuery',
                group: (datasource ?? p.datasource)?.type,
                version: 'v0',
                datasource: { name: (datasource ?? p.datasource)?.uid },
                spec,
              },
            },
          })),
          transformations: [],
          queryOptions: {},
        },
      },
      vizConfig: {
        kind: 'VizConfig',
        group: p.type,
        version: p.pluginVersion ?? '',
        spec: {
          options: p.options ?? {},
          fieldConfig: { defaults: p.fieldConfig?.defaults ?? {}, overrides: p.fieldConfig?.overrides ?? [] },
        },
      },
    },
  };
}

const item = (p: any) => ({
  kind: 'GridLayoutItem',
  spec: {
    x: p.gridPos?.x ?? 0,
    y: p.gridPos?.y ?? 0,
    width: p.gridPos?.w ?? 12,
    height: p.gridPos?.h ?? 8,
    element: { kind: 'ElementReference', name: `panel-${p.id}` },
  },
});

/** Um dashboard nas duas formas, como o Grafana o serve. */
function stored(classic: any, change: (v2: any, meta: any) => void = () => undefined) {
  const panels = (classic.panels ?? []).flatMap((p: any) => (p.type === 'row' ? (p.panels ?? []) : [p]));
  const v2 = {
    kind: 'DashboardWithAccessInfo',
    apiVersion: 'dashboard.grafana.app/v2',
    metadata: {
      name: classic.uid,
      namespace: 'default',
      resourceVersion: 'rv-1',
      generation: 1,
      labels: { 'grafana.app/deprecatedInternalID': '42' },
      annotations: { 'grafana.app/folder': 'private-folder', 'grafana.app/createdBy': 'user:x' },
    },
    spec: {
      title: classic.title,
      cursorSync: 'Crosshair',
      preferences: { layout: { kind: 'GridLayout', spec: { items: [] } } },
      elements: Object.fromEntries(panels.map((p: any) => [`panel-${p.id}`, element(p)])),
      layout: { kind: 'GridLayout', spec: { items: panels.map(item) } },
      variables: (classic.templating?.list ?? []).map((v: any) => ({ kind: 'CustomVariable', spec: copyOf(v) })),
    },
    status: {},
    access: { canSave: true, canEdit: true },
  };
  const meta = { canSave: true, provisioned: false, folderUid: 'private-folder', url: `/d/${classic.uid}/x` };
  change(v2, meta);
  return { dashboard: classic, meta, v2 };
}

let store: Record<string, ReturnType<typeof stored>>;
/** Toda requisição que mudaria algo no Grafana. */
let writes: Array<{ method: string; url: string; data?: any }>;
let putFails: number | undefined;

const failure = (status: number) => throwError(() => ({ status, data: { message: 'no' } }));

const lab = () => ({
  uid: 'lab',
  title: 'Homelab',
  time: { from: 'now-24h', to: 'now' },
  templating: {
    list: [
      { name: 'job', type: 'custom', query: 'a,b', current: { text: 'a', value: 'a' }, options: [] },
      { name: 'ds', type: 'datasource', query: 'prometheus', current: { text: 'Prometheus', value: 'prom' } },
    ],
  },
  panels: [
    {
      id: 1,
      title: 'CPU',
      description: 'load',
      type: 'timeseries',
      pluginVersion: '13.2.4',
      gridPos: { x: 0, y: 0, w: 12, h: 8 },
      datasource: PROM,
      targets: [
        { refId: 'A', datasource: PROM, expr: 'up{job="$job"}', range: true, instant: false, format: 'time_series' },
      ],
      fieldConfig: {
        defaults: { unit: 'percent', custom: { fillOpacity: 20 }, thresholds: copyOf(GREEN) },
        overrides: [
          {
            matcher: { id: 'byName', options: 'x' },
            properties: [
              { id: 'custom.lineWidth', value: 3 },
              { id: 'color', value: { mode: 'fixed' } },
            ],
          },
          { matcher: { id: 'byName', options: 'y' }, properties: [{ id: 'custom.fillOpacity', value: 1 }] },
        ],
      },
      options: { legend: { displayMode: 'table' } },
    },
    {
      id: 2,
      title: 'Sales',
      type: 'barchart',
      gridPos: { x: 12, y: 0, w: 12, h: 8 },
      datasource: { type: 'grafana-postgresql-datasource', uid: 'pg' },
      targets: [{ refId: 'A', rawSql: 'select 1', format: 'table' }],
    },
    {
      id: 3,
      title: 'Two',
      type: 'timeseries',
      gridPos: { x: 0, y: 8, w: 12, h: 8 },
      datasource: PROM,
      targets: [
        { refId: 'A', datasource: PROM, expr: 'a' },
        { refId: 'B', datasource: PROM, expr: 'b' },
      ],
    },
    {
      id: 4,
      title: 'Log lines',
      type: 'logs',
      gridPos: { x: 0, y: 16, w: 24, h: 8 },
      datasource: LOKI,
      targets: [{ refId: 'A', datasource: LOKI, expr: '{job="x"}', queryType: 'range' }],
    },
    {
      id: 5,
      title: 'Again',
      type: 'stat',
      gridPos: { x: 12, y: 8, w: 6, h: 5 },
      datasource: { type: 'datasource', uid: '-- Dashboard --' },
      targets: [{ refId: 'A', panelId: 1 }],
    },
    {
      id: 6,
      title: 'Shared',
      type: 'stat',
      gridPos: { x: 18, y: 8, w: 6, h: 5 },
      libraryPanel: { uid: 'lib1', name: 'L' },
    },
    {
      id: 7,
      title: 'By variable',
      type: 'stat',
      gridPos: { x: 0, y: 24, w: 6, h: 5 },
      datasource: { type: 'prometheus', uid: '${ds}' },
      targets: [{ refId: 'A', datasource: { type: 'prometheus', uid: '${ds}' }, expr: 'sum(up)' }],
      fieldConfig: { defaults: { thresholds: { mode: 'absolute', steps: [{ color: 'blue', value: null }] } } },
    },
  ],
});

const shop = () => ({
  uid: 'shop',
  title: 'Shop',
  templating: {
    list: [
      { name: 'region', type: 'custom', query: 'n,s', current: { text: 'n', value: 'n' }, options: [] },
      { name: 'filters', type: 'adhoc', datasource: { uid: 'pg' } },
      { name: 'job', type: 'custom', query: 'x,y', current: { text: 'x', value: 'x' }, options: [] },
    ],
  },
  panels: [
    {
      id: 1,
      title: 'Orders in $region',
      type: 'barchart',
      gridPos: { x: 0, y: 0, w: 16, h: 9 },
      datasource: { type: 'grafana-postgresql-datasource', uid: 'pg' },
      targets: [{ refId: 'A', rawSql: 'select * from orders where region = $region' }],
      options: { stacking: 'normal' },
    },
    {
      id: 2,
      title: 'Orders again',
      type: 'stat',
      datasource: { type: 'datasource', uid: '-- Dashboard --' },
      targets: [{ refId: 'A', panelId: 1 }],
    },
  ],
});

beforeEach(() => {
  writes = [];
  putFails = undefined;
  store = { lab: stored(lab()), shop: stored(shop()) };
  queryMock.mockReset().mockImplementation(() => of({ data: [], state: 'Done' }));
  fetchMock.mockReset().mockImplementation(({ url, method, data }) => {
    const classic = /^\/api\/dashboards\/uid\/(.+)$/.exec(url);
    if (method === 'GET' && classic) {
      const d = store[classic[1]];
      return d ? of({ data: { dashboard: d.dashboard, meta: d.meta } }) : failure(404);
    }
    if (method === 'GET' && url.startsWith(V2) && url.endsWith('/dto')) {
      const d = store[url.slice(V2.length, -'/dto'.length)];
      return d?.v2 ? of({ data: d.v2 }) : failure(404);
    }
    if (method === 'GET') {
      return failure(404);
    }
    writes.push({ method, url, data });
    if (putFails) {
      return failure(putFails);
    }
    return of({ data: { metadata: { generation: 2 } } });
  });
});

const call = (name: string, args: object, screen?: any) =>
  executeTool({ id: '1', name, arguments: args, allowed: true } as ToolDecision, {
    offered: [name, 'get_dashboard'],
    question: 'please change it',
    screen,
  });

async function prepared<T extends DashboardChange>(name: string, args: object): Promise<T> {
  const result = await call(name, args);
  expect(result.content).toContain('NOT CHANGED YET');
  expect(result.isError).toBe(false);
  expect(result.change).toBeDefined();
  expect(writes).toEqual([]);
  return result.change as T;
}

const refused = async (name: string, args: object) => {
  const result = await call(name, args);
  expect(result.isError).toBe(true);
  expect(result.change).toBeUndefined();
  expect(writes).toEqual([]);
  return result.content;
};

/** O que foi salvo, e a prova de que o resto do dashboard voltou como veio. */
function saved(uid: string, changed: string[]) {
  expect(writes).toHaveLength(1);
  const [{ method, url, data }] = writes;
  expect(method).toBe('PUT');
  expect(url).toBe(V2 + uid);
  const before = store[uid].v2;
  expect(data.access).toBeUndefined();
  // O Grafana recusa o kind com que o dashboard é lido.
  expect(data.kind).toBe('Dashboard');
  expect(data.apiVersion).toBe('dashboard.grafana.app/v2');
  expect(data.metadata.resourceVersion).toBe('rv-1');
  expect(data.metadata.annotations['grafana.app/folder']).toBe('private-folder');
  expect(data.metadata.annotations['grafana.app/message']).toContain('Ark AI Assistant');
  expect(data.metadata.labels).toEqual(before.metadata.labels);
  for (const [name, el] of Object.entries(before.spec.elements)) {
    if (!changed.includes(name)) {
      expect(data.spec.elements[name]).toEqual(el);
    }
  }
  const { elements, layout, variables, ...rest } = data.spec;
  const { elements: _e, layout: _l, variables: _v, ...restBefore } = before.spec as any;
  expect(rest).toEqual(restBefore);
  return data.spec;
}

describe('edit_panel', () => {
  it('prepares a change and saves nothing', async () => {
    const change = await prepared<EditChange>('edit_panel', { dashboardUid: 'lab', panelId: 1, title: 'Processor' });
    expect(change).toMatchObject({
      kind: 'edit',
      dashboard: { uid: 'lab', title: 'Homelab', version: 1 },
      from: 'now-24h',
      panelId: 1,
      panelTitle: 'CPU',
      edit: { title: 'Processor' },
      changes: [{ field: 'title', from: 'CPU', to: 'Processor' }],
    });
  });

  it('saves only the changed panel, with the version that was read', async () => {
    const change = await prepared<EditChange>('edit_panel', { dashboardUid: 'lab', panelId: 1, title: 'Processor' });
    const applied = await saveChange(change);
    expect(applied).toEqual({ uid: 'lab', title: 'Homelab', version: 2 });
    const spec = saved('lab', ['panel-1']);
    const before = store.lab.v2.spec;
    expect(spec.elements['panel-1']).toEqual({
      ...before.elements['panel-1'],
      spec: { ...before.elements['panel-1'].spec, title: 'Processor' },
    });
    expect(spec.layout).toEqual(before.layout);
    expect(spec.variables).toEqual(before.variables);
  });

  it('changes a single PromQL query, which may use the variables of the dashboard', async () => {
    const expr = 'sum by (instance) (rate(cpu{job="$job"}[$__rate_interval]))';
    const change = await prepared<EditChange>('edit_panel', { dashboardUid: 'lab', panelId: 1, expr });
    expect(change.changes).toEqual([{ field: 'query', from: 'up{job="$job"}', to: expr }]);
    // A nova consulta rodou uma vez, com a sessão do usuário.
    expect(queryMock).toHaveBeenCalledTimes(1);
    expect(queryMock.mock.calls[0][0].targets[0].expr).toBe(expr);
    await saveChange(change);
    const query = saved('lab', ['panel-1']).elements['panel-1'].spec.data.spec.queries[0].spec.query;
    expect(query).toEqual({
      kind: 'DataQuery',
      group: 'prometheus',
      version: 'v0',
      datasource: { name: 'prom' },
      spec: { expr, range: true, instant: false, format: 'time_series' },
    });
  });

  it('accepts a data source that comes from a variable of the right type', async () => {
    const change = await prepared<EditChange>('edit_panel', { dashboardUid: 'lab', panelId: 7, expr: 'count(up)' });
    expect(change.changes).toEqual([{ field: 'query', from: 'sum(up)', to: 'count(up)' }]);
  });

  it('refuses a query the model could not have written safely', async () => {
    const edit = (panelId: number, expr = 'up') => refused('edit_panel', { dashboardUid: 'lab', panelId, expr });
    expect(await edit(2)).toContain('not PromQL or LogQL');
    expect(await edit(3)).toContain('has 2 queries');
    expect(await edit(5)).toContain('not PromQL or LogQL');
    expect(await edit(6)).toContain('library panel');
    expect(await edit(1, 'up{job="$nothing"}')).toContain('$nothing');
    queryMock.mockImplementation(() => of({ data: [], state: 'Error', errors: [{ message: 'parse error' }] }));
    expect(await edit(1, 'up{')).toContain('the new query does not work');
  });

  it('never takes more than the listed fields', async () => {
    const change = await prepared<EditChange>('edit_panel', {
      dashboardUid: 'lab',
      panelId: 2,
      title: 'Revenue',
      rawSql: 'drop table orders',
      targets: [{ rawSql: 'drop table orders' }],
      datasource: { uid: 'prom' },
      options: { evil: true },
    });
    expect(change.edit).toEqual({ title: 'Revenue' });
    await saveChange(change);
    const el = saved('lab', ['panel-2']).elements['panel-2'];
    const before = store.lab.v2.spec.elements['panel-2'];
    expect(el).toEqual({ ...before, spec: { ...before.spec, title: 'Revenue' } });
    expect(JSON.stringify(writes)).not.toContain('drop table');
  });

  it('changes the kind of chart, the unit and the thresholds the same way in the preview and in what is saved', async () => {
    const change = await prepared<EditChange>('edit_panel', {
      dashboardUid: 'lab',
      panelId: 1,
      visualization: 'gauge',
      unit: 'bytes',
      thresholds: JSON.stringify([
        { value: '90', color: 'red' },
        { value: 70, color: 'orange' },
      ]),
    });
    expect(change.changes).toEqual([
      { field: 'visualization', from: 'timeseries', to: 'gauge' },
      { field: 'unit', from: 'percent', to: 'bytes' },
      { field: 'thresholds', from: 'green', to: 'green, orange ≥ 70, red ≥ 90' },
    ]);
    const preview = await planChangePreview(change);
    const [after] = preview.panels as any[];
    expect(preview.before).toMatchObject({ type: 'timeseries', options: { legend: { displayMode: 'table' } } });
    expect(after).toMatchObject({
      id: 1,
      type: 'gauge',
      options: {},
      targets: [{ expr: 'up{job="$job"}', instant: true, range: false, format: 'time_series' }],
    });
    expect(after.pluginVersion).toBeUndefined();
    // O que pertencia ao gráfico sumiu; o resto das configurações de campo permanece.
    expect(after.fieldConfig).toEqual({
      defaults: {
        unit: 'bytes',
        thresholds: {
          mode: 'absolute',
          steps: [
            { color: 'green', value: null },
            { color: 'orange', value: 70 },
            { color: 'red', value: 90 },
          ],
        },
      },
      overrides: [{ matcher: { id: 'byName', options: 'x' }, properties: [{ id: 'color', value: { mode: 'fixed' } }] }],
    });
    await saveChange(change);
    // O elemento salvo é o que o Grafana faria do painel da prévia.
    expect(saved('lab', ['panel-1']).elements['panel-1']).toEqual(element(after));
  });

  it('draws thresholds on a graph, and keeps the color below the first one', async () => {
    const steps = [{ value: 80, color: 'red' }];
    const graph = await prepared<EditChange>('edit_panel', { dashboardUid: 'lab', panelId: 1, thresholds: steps });
    const [after] = (await planChangePreview(graph)).panels as any[];
    expect(after.fieldConfig.defaults.custom).toEqual({ fillOpacity: 20, thresholdsStyle: { mode: 'line' } });
    const stat = await prepared<EditChange>('edit_panel', { dashboardUid: 'lab', panelId: 7, thresholds: steps });
    expect(stat.changes).toEqual([{ field: 'thresholds', from: 'blue', to: 'blue, red ≥ 80' }]);
  });

  it('keeps log lines in a panel that can show them', async () => {
    const to = (panelId: number, visualization: string) =>
      refused('edit_panel', { dashboardUid: 'lab', panelId, visualization });
    expect(await to(4, 'stat')).toContain('log lines');
    expect(await to(1, 'logs')).toContain('logs panel');
    expect(await to(1, 'piechart')).toContain('visualization must be one of');
    await prepared<EditChange>('edit_panel', { dashboardUid: 'lab', panelId: 4, visualization: 'table' });
  });

  it('refuses values that are not known', async () => {
    const edit = (more: object) => refused('edit_panel', { dashboardUid: 'lab', panelId: 1, ...more });
    expect(await edit({ unit: 'bananas' })).toContain('not a unit');
    expect(await edit({ thresholds: [{ value: 1, color: '#ff0000' }] })).toContain('color');
    expect(await edit({ thresholds: [{ value: 'x', color: 'red' }] })).toContain('number');
    expect(await edit({})).toContain('say what changes');
    expect(await edit({ title: 'CPU', unit: 'percent' })).toContain('nothing would change');
    expect(await refused('edit_panel', { dashboardUid: 'lab', title: 'x' })).toContain('panelId is required');
    expect(await refused('edit_panel', { dashboardUid: 'lab', panelId: 99, title: 'x' })).toContain('does not exist');
  });
});

describe('add_to_dashboard', () => {
  const copyAndQuery = {
    dashboardUid: 'lab',
    panels: [
      { dashboardUid: 'shop', panelId: 1 },
      { title: 'Up', datasourceUid: 'prom', expr: 'sum(up)', visualization: 'stat', unit: 'short' },
    ],
  };

  it('prepares the new panels and saves nothing', async () => {
    const change = await prepared<AddChange>('add_to_dashboard', copyAndQuery);
    expect(change).toMatchObject({
      kind: 'add',
      dashboard: { uid: 'lab', title: 'Homelab', version: 1 },
      variables: ['region'],
      panels: [
        { title: 'Orders in $region', dashboardUid: 'shop', panelId: 1 },
        { title: 'Up', datasourceUid: 'prom', expr: 'sum(up)', visualization: 'stat' },
      ],
    });
    expect(change.inside).toBeUndefined();
  });

  it('puts them at the end, as Grafana has them, and leaves the rest alone', async () => {
    const change = await prepared<AddChange>('add_to_dashboard', copyAndQuery);
    const preview = await planChangePreview(change);
    await saveChange(change);
    const spec = saved('lab', []);
    const before = store.lab.v2.spec;
    // A cópia é o elemento que o Grafana retornou para o original, com um novo id.
    const original = store.shop.v2.spec.elements['panel-1'];
    expect(spec.elements['panel-8']).toEqual({ ...original, spec: { ...original.spec, id: 8 } });
    // A nova consulta é o que o Grafana faria do painel da prévia.
    expect(spec.elements['panel-9']).toEqual(element(preview.panels[1]));
    expect(spec.elements['panel-9'].spec.data.spec.queries[0].spec.query).toMatchObject({
      group: 'prometheus',
      datasource: { name: 'prom' },
      spec: { expr: 'sum(up)', instant: false, range: true },
    });
    expect(Object.keys(spec.elements)).toHaveLength(Object.keys(before.elements).length + 2);
    // Abaixo do painel mais baixo que havia: y 24 + altura 5.
    expect(spec.layout.spec.items.slice(0, before.layout.spec.items.length)).toEqual(before.layout.spec.items);
    expect(spec.layout.spec.items.slice(before.layout.spec.items.length)).toEqual([
      {
        kind: 'GridLayoutItem',
        spec: { x: 0, y: 29, width: 16, height: 9, element: { kind: 'ElementReference', name: 'panel-8' } },
      },
      {
        kind: 'GridLayoutItem',
        spec: { x: 16, y: 29, width: 6, height: 5, element: { kind: 'ElementReference', name: 'panel-9' } },
      },
    ]);
    // A variável de que a cópia precisa vem junto. O filtro ad hoc não, e "job" fica como estava.
    expect(spec.variables).toEqual([...before.variables, store.shop.v2.spec.variables[0]]);
    expect(writes[0].data.metadata.annotations['grafana.app/message']).toContain('Orders in $region, Up');
  });

  it('gives a panel that reuses results its own query', async () => {
    const change = await prepared<AddChange>('add_to_dashboard', {
      dashboardUid: 'lab',
      panels: [{ dashboardUid: 'shop', panelId: 2, title: 'Total' }],
    });
    await saveChange(change);
    const el = saved('lab', []).elements['panel-8'];
    expect(el.spec).toMatchObject({ id: 8, title: 'Total' });
    expect(el.spec.data.spec.queries).toEqual(store.shop.v2.spec.elements['panel-1'].spec.data.spec.queries);
    expect(el.spec.vizConfig.group).toBe('stat');
  });

  it('goes into the last tab of a dashboard with tabs, and keeps the tabs', async () => {
    store.lab = stored(lab(), (v2) => {
      const refs = v2.spec.layout.spec.items.map((i: any) => ({
        kind: 'AutoGridLayoutItem',
        spec: { element: i.spec.element },
      }));
      const tab = (title: string, items: any[]) => ({
        kind: 'TabsLayoutTab',
        spec: { title, layout: { kind: 'AutoGridLayout', spec: { maxColumnCount: 3, items } } },
      });
      v2.spec.layout = {
        kind: 'TabsLayout',
        spec: { tabs: [tab('Overview', refs.slice(0, 4)), tab('Details', refs.slice(4))] },
      };
    });
    const change = await prepared<AddChange>('add_to_dashboard', copyAndQuery);
    expect(change.inside).toBe('Details');
    await saveChange(change);
    const { layout } = saved('lab', []);
    const before = store.lab.v2.spec.layout as any;
    expect(layout.kind).toBe('TabsLayout');
    expect(layout.spec.tabs[0]).toEqual(before.spec.tabs[0]);
    expect(layout.spec.tabs[1].spec.layout.spec.items).toEqual([
      ...before.spec.tabs[1].spec.layout.spec.items,
      { kind: 'AutoGridLayoutItem', spec: { element: { kind: 'ElementReference', name: 'panel-8' } } },
      { kind: 'AutoGridLayoutItem', spec: { element: { kind: 'ElementReference', name: 'panel-9' } } },
    ]);
  });

  it('does not reuse the id of a row', async () => {
    const d = lab();
    d.panels.push({ id: 40, title: 'Row', type: 'row', gridPos: { x: 0, y: 30, w: 24, h: 1 }, panels: [] } as any);
    store.lab = stored(d);
    const change = await prepared<AddChange>('add_to_dashboard', copyAndQuery);
    await saveChange(change);
    expect(Object.keys(saved('lab', []).elements)).toEqual(expect.arrayContaining(['panel-41', 'panel-42']));
  });

  it('refuses what the model may not put in a dashboard', async () => {
    const add = (panel: object) => refused('add_to_dashboard', { dashboardUid: 'lab', panels: [panel] });
    expect(await add({ datasourceUid: 'pg', expr: 'select 1' })).toContain('not prometheus');
    expect(await add({ datasourceUid: 'prom', expr: 'up{job="$job"}' })).toContain('cannot use dashboard variables');
    expect(await add({ dashboardUid: 'gone', panelId: 1 })).toContain('not found');
    expect(await add({ title: 'x' })).toContain('it needs dashboardUid and panelId');
    // "job" é uma lista de valores aqui e uma fonte de dados lá.
    store.shop.dashboard.templating.list[2].type = 'datasource';
    store.shop.dashboard.panels[0].targets[0].rawSql = 'select $job';
    expect(await add({ dashboardUid: 'shop', panelId: 1 })).toContain('variable "job" of another kind');
  });
});

describe('a dashboard that may not change', () => {
  const edit = () => refused('edit_panel', { dashboardUid: 'lab', panelId: 1, title: 'x' });
  const add = () =>
    refused('add_to_dashboard', { dashboardUid: 'lab', panels: [{ datasourceUid: 'prom', expr: 'up' }] });

  it.each([
    ['the user may not save it', (v2: any, meta: any) => (meta.canSave = false), 'access denied'],
    ['the dashboard API says so', (v2: any) => (v2.access.canSave = false), 'access denied'],
    ['it is provisioned', (v2: any, meta: any) => (meta.provisioned = true), 'managed outside Grafana'],
    [
      'a repository or a plugin manages it',
      (v2: any) => (v2.metadata.annotations['grafana.app/managedBy'] = 'repo'),
      'managed outside Grafana',
    ],
    ['Grafana could not convert it', (v2: any) => (v2.status = { conversion: { failed: true } }), 'could not convert'],
    ['it came without a version', (v2: any) => delete v2.metadata.resourceVersion, 'format that a change needs'],
  ])('is refused when %s', async (_, change, message) => {
    store.lab = stored(lab(), change);
    expect(await edit()).toContain(message);
    expect(await add()).toContain(message);
  });

  it('is refused where Grafana has no dashboard API, or the user cannot see it', async () => {
    store.lab = { ...stored(lab()), v2: undefined as any };
    expect(await edit()).toContain('Grafana 13.2 or later');
    expect(await refused('edit_panel', { dashboardUid: 'nowhere', panelId: 1, title: 'x' })).toContain('not found');
  });

  it('is refused when its layout has no grid to add to', async () => {
    store.lab = stored(lab(), (v2) => (v2.spec.layout = { kind: 'SomethingNew', spec: {} }));
    expect(await add()).toContain('layout');
    store.lab = stored(lab(), (v2) => (v2.spec.layout = { kind: 'RowsLayout', spec: { rows: [] } }));
    expect(await add()).toContain('layout');
  });
});

describe('when the user confirms', () => {
  const title = () => prepared<EditChange>('edit_panel', { dashboardUid: 'lab', panelId: 1, title: 'Processor' });

  it('does not apply a preview of another version', async () => {
    const change = await title();
    store.lab = stored(lab(), (v2) => (v2.metadata.generation = 2));
    await expect(saveChange(change)).rejects.toThrow('was changed after this preview');
    await expect(planChangePreview(change)).rejects.toBeInstanceOf(ChangedSince);
    expect(writes).toEqual([]);
  });

  it('tells the user when somebody saved in between', async () => {
    const change = await title();
    putFails = 409;
    await expect(saveChange(change)).rejects.toThrow('was changed after this preview');
    putFails = 403;
    await expect(saveChange(change)).rejects.toThrow('You may not save changes to "Homelab"');
  });

  it('checks again what a conversation kept', async () => {
    const change = await title();
    const tampered = (more: object) => saveChange({ ...change, ...more } as DashboardChange);
    await expect(tampered({ edit: { visualization: 'piechart' } })).rejects.toThrow('visualization must be one of');
    await expect(tampered({ edit: { thresholds: [{ value: 1, color: 'url(x)' }] } })).rejects.toThrow('color');
    await expect(tampered({ edit: { expr: 'up' }, panelId: 2 })).rejects.toThrow('not PromQL or LogQL');
    await expect(tampered({ edit: {} })).rejects.toThrow('say what changes');
    await expect(tampered({ dashboard: { ...change.dashboard, uid: '../../admin' } })).rejects.toThrow('Grafana UID');
    await expect(tampered({ kind: 'replace' })).rejects.toThrow('unknown kind');
    const added = await prepared<AddChange>('add_to_dashboard', {
      dashboardUid: 'lab',
      panels: [{ datasourceUid: 'prom', expr: 'up' }],
    });
    const sql = { ...added.panels[0], datasourceUid: 'pg', expr: 'select 1' };
    await expect(saveChange({ ...added, panels: [sql] })).rejects.toThrow('not prometheus');
    await expect(saveChange({ ...added, panels: [] })).rejects.toThrow('1 to 20 panels');
    // As permissões também são lidas de novo.
    store.lab = stored(lab(), (v2, meta) => (meta.canSave = false));
    await expect(saveChange(change)).rejects.toThrow('access denied');
    expect(writes).toEqual([]);
  });
});

describe('elementFromQueryPanel', () => {
  it('only builds from a panel with one query of its own', () => {
    expect(() => elementFromQueryPanel({ id: 1, targets: [] })).toThrow('one query');
    expect(() => elementFromQueryPanel({ id: 1, targets: [{ refId: 'A', datasource: 'Prometheus' }] })).toThrow();
  });
});
