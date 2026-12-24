import { of, throwError } from 'rxjs';
import { FieldType, toDataFrame } from '@grafana/data';
import { saveDraft, deleteDashboard, readDashboardState } from '../services/dashboards';
import { ToolDecision } from '../types';
import { Screen } from '../utils/screen';
import { buildDashboard } from './createDashboard';
import { executeTool, KNOWN_TOOLS } from './grafanaTools';

const fetchMock = jest.fn();
const queryMock = jest.fn();
const hasPermission = jest.fn();
const DATASOURCES: Record<string, { name: string; type: string }> = {
  prom: { name: 'Prometheus', type: 'prometheus' },
  loki: { name: 'Loki', type: 'loki' },
  pg: { name: 'Sales DB', type: 'grafana-postgresql-datasource' },
};

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'default', bootData: { user: { id: 7, login: 'ana', name: 'Ana' } } },
  getBackendSrv: () => ({ fetch: fetchMock }),
  getDataSourceSrv: () => ({
    getInstanceSettings: (uid: string) => DATASOURCES[uid],
    getList: () => [],
    get: async (uid: string) => ({ type: DATASOURCES[uid].type, query: queryMock, getRef: () => ({ uid }) }),
  }),
  hasPermission: (action: string) => hasPermission(action),
  isFetchError: (e: unknown) => typeof e === 'object' && e !== null && 'status' in e && 'data' in e,
}));

const SQL = {
  datasource: { uid: 'pg', type: 'postgres' },
  targets: [{ refId: 'A', rawSql: 'select $region from $db' }],
};
const variable = (name: string, extra: object = {}) => ({
  name,
  type: 'custom',
  current: { text: 'a', value: 'a' },
  options: [{ text: 'a', value: 'a' }],
  ...extra,
});

/** Os dashboards que este usuário pode ler. */
let dashboards: Record<string, { dashboard: object; meta: object }>;
/** Toda requisição que mudaria algo no Grafana. */
let writes: Array<{ method: string; url: string; data?: any }>;
let folder: 'missing' | 'there';

const failure = (status: number) => throwError(() => ({ status, data: { message: 'no' } }));

beforeEach(() => {
  hasPermission.mockReset().mockReturnValue(true);
  writes = [];
  folder = 'missing';
  const fields = [
    { name: 't', type: FieldType.time, values: [1] },
    { name: 'v', type: FieldType.number, values: [2] },
  ];
  queryMock.mockReset().mockImplementation(() => of({ state: 'Done', data: [toDataFrame({ fields })] }));
  dashboards = {
    sales: {
      dashboard: {
        uid: 'sales',
        title: 'Sales',
        panels: [
          {
            id: 1,
            title: 'By region $region',
            type: 'barchart',
            gridPos: { x: 12, y: 40, w: 16, h: 9 },
            alert: {},
            ...SQL,
          },
          { id: 2, title: 'Again', type: 'stat', datasource: { uid: '-- Dashboard --' }, targets: [{ panelId: 1 }] },
          { id: 3, title: 'Plain', type: 'text' },
        ],
        templating: {
          list: [variable('region', { query: 'select 1 from $db' }), variable('db'), variable('unused')],
        },
      },
      meta: { url: '/d/sales/sales' },
    },
    other: {
      dashboard: {
        uid: 'other',
        title: 'Other',
        panels: [{ id: 5, title: 'X', ...SQL }],
        templating: { list: [variable('region')] },
      },
      meta: {},
    },
  };
  fetchMock.mockReset().mockImplementation(({ url, method, data }) => {
    const d = /^\/api\/dashboards\/uid\/(.+)$/.exec(url);
    if (method === 'GET' && d) {
      return dashboards[d[1]] ? of({ data: dashboards[d[1]] }) : failure(404);
    }
    // A pasta do usuário: services/dashboards.test.ts cobre as permissões dela.
    if (method === 'GET' && url === '/api/user') {
      return of({ data: { id: 7, login: 'ana', name: 'Ana' } });
    }
    if (method === 'GET' && url === '/api/folders/ark-ai-assistant-u7') {
      return folder === 'there' ? of({ data: {} }) : failure(404);
    }
    if (method === 'GET' && url === '/api/folders/ark-ai-assistant-u7/permissions') {
      return of({ data: [{ userId: 7, permission: 4 }] });
    }
    writes.push({ method, url, data });
    return of({ data: { uid: 'new', version: 1 } });
  });
});

function ask(args: unknown, screen?: Screen) {
  const decision: ToolDecision = { id: '1', name: 'create_dashboard', arguments: args, allowed: true };
  return executeTool(decision, { offered: ['create_dashboard', 'query_prometheus'], question: 'create it', screen });
}

const COPY = { title: 'Mine', panels: [{ dashboardUid: 'sales', panelId: 1 }] };

describe('create_dashboard', () => {
  it('only prepares a draft and tells the model so', async () => {
    const res = await ask(COPY);
    expect(res.isError).toBe(false);
    expect(res.content).toContain('NOT CREATED YET');
    // O botão é nomeado como o usuário o vê, também no passo seguinte.
    expect(res.content.split("the button 'Create dashboard'")).toHaveLength(3);
    expect(res.draft?.panels[0]).toMatchObject({
      title: 'By region $region',
      shownTitle: 'By region a',
      source: 'Sales',
      query: 'select $region from $db',
    });
    expect(writes).toEqual([]);
  });

  it('never sends a query of the model to a data source that is not Prometheus or Loki', async () => {
    const panel = { title: 'x', datasourceUid: 'pg', expr: 'drop table orders' };
    const res = await ask({ title: 'Mine', panels: [panel] });
    expect(res.isError).toBe(true);
    expect(res.draft).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(queryMock).not.toHaveBeenCalled();
    // Nem quando um rascunho armazenado foi adulterado.
    const draft = { title: 'Mine', from: 'now-6h', to: 'now', panels: [{ ...panel, source: 'Prometheus' }] };
    await expect(saveDraft(draft)).rejects.toThrow(/not prometheus/);
    expect(writes).toEqual([]);
  });

  it('copies the panel as it is, with the variables it needs', async () => {
    const { draft } = await ask(COPY);
    const built = await buildDashboard(draft!);
    expect(built.panels[0]).toMatchObject({ ...SQL, id: 1, gridPos: { x: 0, y: 0, w: 16, h: 9 } });
    expect(built.panels[0]).not.toHaveProperty('alert');
    expect(built.templating.list.map((v) => v.name)).toEqual(['region', 'db']);
  });

  it('keeps the values and the time range on screen', async () => {
    const screen = { dashboardUid: 'sales', variables: { region: ['b'] }, from: '1700000000000', to: '1700003600000' };
    const { draft } = await ask(COPY, screen);
    const built = await buildDashboard(draft!);
    expect(built.templating.list[0].current?.value).toBe('b');
    expect(built.time).toEqual({ from: '2023-11-14T22:13:20.000Z', to: '2023-11-14T23:13:20.000Z' });
  });

  it('gives a panel that reuses results the query of the other panel', async () => {
    const { draft } = await ask({ title: 'Mine', panels: [{ dashboardUid: 'sales', panelId: 2 }] });
    expect((await buildDashboard(draft!)).panels[0]).toMatchObject({ type: 'stat', ...SQL });
  });

  it('refuses panels whose variables mean different things', async () => {
    const res = await ask({ title: 'Mine', panels: [...COPY.panels, { dashboardUid: 'other', panelId: 5 }] });
    expect(res.isError).toBe(true);
    expect(res.draft).toBeUndefined();
    expect(res.content).toContain('"region"');
  });

  it('builds query panels and lays them out without overlap', async () => {
    const { draft } = await ask({
      title: 'Mine',
      panels: [
        { title: 'Up', datasourceUid: 'prom', expr: 'up', visualization: 'stat', unit: '%' },
        {
          title: 'Rate',
          datasourceUid: 'prom',
          expr: 'rate(x[$__rate_interval])',
          visualization: 'pie',
          unit: 'bananas',
        },
        { title: 'Errors', datasourceUid: 'loki', expr: '{app="web"} |= "error"', visualization: 'timeseries' },
      ],
    });
    const { panels } = await buildDashboard(draft!);
    expect(panels.map((p) => p.type)).toEqual(['stat', 'timeseries', 'logs']);
    expect(panels.map((p) => p.fieldConfig?.defaults?.unit)).toEqual(['percent', undefined, undefined]);
    expect(panels.map((p) => p.gridPos)).toEqual([
      { x: 0, y: 0, w: 6, h: 5 },
      { x: 6, y: 0, w: 12, h: 8 },
      { x: 0, y: 8, w: 24, h: 8 },
    ]);
  });

  it('reports every problem at once, so that one more call can fix them', async () => {
    queryMock.mockReturnValue(of({ state: 'Error', data: [], errors: [{ message: 'parse error' }] }));
    const res = await ask({
      title: 'Mine',
      panels: [
        { title: 'a', datasourceUid: 'prom', expr: 'up{' },
        { title: 'b', dashboardUid: 'sales', panelId: 99 },
        { title: 'c', dashboardUid: 'hidden', panelId: 1 },
        { title: 'd', datasourceUid: 'prom', expr: 'up{host="$host"}' },
      ],
    });
    expect(res.isError).toBe(true);
    for (const text of ['parse error', 'panel 99 does not exist', 'not found', '$host']) {
      expect(res.content).toContain(text);
    }
  });

  it('tells about empty queries only to models that may read data', async () => {
    queryMock.mockReturnValue(of({ state: 'Done', data: [] }));
    const args = { title: 'Mine', panels: [{ title: 'Nothing', datasourceUid: 'prom', expr: 'up' }] };
    expect((await ask(args)).content).toContain('panelsWithoutData');
    const decision: ToolDecision = { id: '1', name: 'create_dashboard', arguments: args, allowed: true };
    const res = await executeTool(decision, { offered: ['create_dashboard'], question: 'create it' });
    expect(res.content).not.toContain('panelsWithoutData');
    expect(res.draft?.panels[0].empty).toBe(true);
  });

  it('says at once when the user may not create dashboards', async () => {
    hasPermission.mockReturnValue(false);
    expect((await ask(COPY)).content).toContain('may not create dashboards');
  });
});

describe('saving and deleting', () => {
  it('creates the folder when it is missing, and the dashboard in it', async () => {
    const { draft } = await ask(COPY);
    expect(await saveDraft(draft!)).toEqual({ uid: 'new', title: 'Mine', version: 1 });
    expect(writes.map((w) => w.url)).toEqual(['/api/folders', '/api/dashboards/db']);
    expect(writes[0].data).toEqual({ uid: 'ark-ai-assistant-u7', title: 'Ark AI Assistant - Ana' });
    expect(writes[1].data).toMatchObject({ folderUid: 'ark-ai-assistant-u7', overwrite: false });
    folder = 'there';
    writes = [];
    await saveDraft(draft!);
    expect(writes.map((w) => w.url)).toEqual(['/api/dashboards/db']);
  });

  it('deletes only dashboards that are still in the folder of the assistant', async () => {
    const at = (folderUid: string, version = 1) => ({ dashboard: { title: 'Mine' }, meta: { folderUid, version } });
    dashboards.mine = at('ark-ai-assistant-u7', 3);
    // Criado antes de cada usuário ter uma pasta: ainda é do assistente.
    dashboards.shared = at('ark-ai-assistant');
    dashboards.adopted = at('team');
    const link = (uid: string) => ({ uid, title: 'Mine', version: 1 });
    expect(await readDashboardState(link('mine'))).toMatchObject({ state: 'ok', edited: true });
    expect(await readDashboardState(link('shared'))).toMatchObject({ state: 'ok' });
    await expect(deleteDashboard(link('adopted'))).rejects.toThrow(/moved/);
    await deleteDashboard(link('gone'));
    expect(writes).toEqual([]);
    await deleteDashboard(link('mine'));
    expect(writes).toEqual([{ method: 'DELETE', url: '/api/dashboards/uid/mine', data: undefined }]);
  });

  it('does not take "no access" for "deleted"', async () => {
    fetchMock.mockReturnValue(failure(403));
    expect(await readDashboardState({ uid: 'x', title: 'X' })).toMatchObject({ state: 'unknown' });
  });

  it('is out of reach of the model', () => {
    expect(KNOWN_TOOLS.filter((name) => /delete|remove|save|update/.test(name))).toEqual([]);
  });
});
