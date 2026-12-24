import { of, throwError } from 'rxjs';
import { FieldType, LoadingState, toDataFrame } from '@grafana/data';
import { timeRange } from './args';
import { executeTool, MAX_RESULT_CHARS } from './grafanaTools';
import { ToolDecision } from '../types';

const fetchMock = jest.fn();
const getInstanceSettings = jest.fn();
const getList = jest.fn();
const getDs = jest.fn();

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'default' },
  getBackendSrv: () => ({ fetch: fetchMock }),
  getDataSourceSrv: () => ({ getInstanceSettings, getList, get: getDs }),
  isFetchError: (e: unknown) => typeof e === 'object' && e !== null && 'status' in e && 'data' in e,
}));

function decision(name: string, args: unknown, allowed = true, reason?: string): ToolDecision {
  return { id: 'c1', name, arguments: args, allowed, reason };
}

function reply(data: unknown) {
  fetchMock.mockReturnValueOnce(of({ data }));
}

beforeEach(() => {
  fetchMock.mockReset();
  getInstanceSettings.mockReset();
  getList.mockReset();
  getDs.mockReset();
});

describe('executeTool', () => {
  it('never runs a call the backend denied', async () => {
    const res = await executeTool(decision('list_dashboards', {}, false, 'tool "x" is not available'));
    expect(res.isError).toBe(true);
    expect(res.content).toContain('denied');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses unknown tools even if marked allowed', async () => {
    for (const name of ['delete_dashboard', 'constructor', '__proto__', 'toString']) {
      const res = await executeTool(decision(name, {}));
      expect(res.isError).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists dashboards with the user session via /api/search', async () => {
    reply([{ uid: 'a', title: 'Node', url: '/d/a', folderTitle: 'Infra', tags: ['x'] }]);
    reply({ hits: [] });
    reply({ dashboard: { panels: [{ id: 4, title: 'CPU' }] }, meta: {} });
    const res = await executeTool(decision('list_dashboards', { query: 'node', limit: 5 }));
    expect(res.isError).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: '/api/search',
        method: 'GET',
        params: expect.objectContaining({ query: 'node', limit: 5 }),
      })
    );
    expect(JSON.parse(res.content)).toEqual({
      dashboards: [
        {
          title: 'Node',
          uid: 'a',
          folder: 'Infra',
          tags: ['x'],
          url: '/d/a',
          panelCount: 1,
          panels: [{ id: 4, title: 'CPU' }],
        },
      ],
    });
  });

  // Responde por URL, como o Grafana faria, para buscas que rodam em paralelo.
  function searchServer(opts: {
    titles: Record<string, string>;
    panels?: Record<string, string[]>;
    panelError?: number;
  }) {
    fetchMock.mockImplementation(({ url, params }: { url: string; params: Record<string, unknown> }) => {
      if (url.startsWith('/api/dashboards/')) {
        const panels = [
          { id: 1, title: 'Vendas por Região' },
          { id: 2, title: 'Orders per channel' },
        ];
        return of({ data: { dashboard: { panels }, meta: {} } });
      }
      if (url !== '/api/search') {
        if (opts.panelError) {
          return throwError(() => ({ status: opts.panelError, data: {}, statusText: 'x' }));
        }
        return of({ data: { hits: (opts.panels?.[String(params.query)] ?? []).map((name) => ({ name })) } });
      }
      const uids = params.dashboardUIDs as string[] | undefined;
      const hits = Object.entries(opts.titles)
        .filter(([id, title]) =>
          uids
            ? uids.includes(id)
            : !params.tag && title.toLowerCase().includes(String(params.query ?? '').toLowerCase())
        )
        .map(([id, title]) => ({ uid: id, title, url: `/d/${id}` }));
      return of({ data: hits });
    });
  }
  const list = async (args: unknown) => JSON.parse((await executeTool(decision('list_dashboards', args))).content);

  it('also finds dashboards by panel title', async () => {
    searchServer({ titles: { s: 'Sales', n: 'Node' }, panels: { channel: ['s'] } });
    expect((await list({ query: 'channel' })).dashboards).toEqual([expect.objectContaining({ uid: 's' })]);
  });

  it('still answers when the panel search API is missing, but not when access is denied', async () => {
    searchServer({ titles: { s: 'Sales' }, panelError: 404 });
    expect((await list({ query: 'sales' })).dashboards).toHaveLength(1);
    searchServer({ titles: { s: 'Sales' }, panelError: 403 });
    expect((await executeTool(decision('list_dashboards', { query: 'sales' }))).isError).toBe(true);
  });

  it('shows the matching panels, ignoring accents', async () => {
    searchServer({ titles: { s: 'Sales' }, panels: { regiao: ['s'] } });
    expect((await list({ query: 'regiao' })).dashboards[0].panels[0]).toEqual({
      id: 1,
      title: 'Vendas por Região',
    });
  });

  it('also ranks panels by the words of the question', async () => {
    searchServer({ titles: { s: 'Sales' } });
    const res = await executeTool(decision('list_dashboards', { query: 'sales' }), {
      offered: [],
      question: 'Which channel has the most orders?',
    });
    expect(JSON.parse(res.content).dashboards[0].panels[0].id).toBe(2);
  });

  it('reminds the model to read values only when it can', async () => {
    searchServer({ titles: { s: 'Sales' } });
    const ask = (offered: string[]) =>
      executeTool(decision('list_dashboards', { query: 'sales' }), { offered, question: 'Which region sold most?' });
    expect((await ask(['get_dashboard', 'get_panel_data'])).content).toMatch(
      /NEXT STEP: .*get_panel_data.*Which region sold most\?/
    );
    expect((await ask(['get_dashboard'])).content).not.toContain('get_panel_data');
    expect((await ask([])).content).not.toContain('NEXT STEP');
  });

  it('widens a search without matches instead of returning nothing', async () => {
    searchServer({ titles: { s: 'Sales by region', n: 'Node' } });
    const partial = await list({ query: 'region orders' });
    expect(partial.dashboards.map((d: { uid: string }) => d.uid)).toEqual(['s']);
    const all = await list({ tag: 'guessed-tag' });
    expect(all.dashboards).toHaveLength(2);
    expect(all.note).toContain('Nothing matches tag "guessed-tag"');
  });

  it('re-validates arguments before calling Grafana', async () => {
    const bad = [
      decision('get_dashboard', { uid: '../../api/admin/users' }),
      decision('get_dashboard', {}),
      decision('list_dashboards', { limit: 1000 }),
      decision('query_prometheus', { datasourceUid: 'p', expr: 'up', from: 'now-30d' }),
      decision('query_loki', { datasourceUid: 'l', expr: '{a="b"}', from: 'now-2d' }),
      decision('list_alert_rules', { state: 'deleted' }),
    ];
    for (const d of bad) {
      const res = await executeTool(d);
      expect(res.isError).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getDs).not.toHaveBeenCalled();
  });

  it('reports a 403 as access denied without retrying', async () => {
    fetchMock.mockReturnValueOnce(
      throwError(() => ({ status: 403, data: { message: 'Access denied' }, statusText: 'Forbidden' }))
    );
    const res = await executeTool(decision('get_dashboard', { uid: 'secret' }));
    expect(res).toEqual({ isError: true, content: expect.stringContaining('access denied') });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends the model to the search when a dashboard UID does not exist', async () => {
    fetchMock.mockReturnValue(throwError(() => ({ status: 404, data: {} })));
    const res = await executeTool({ id: '1', name: 'get_dashboard', arguments: { uid: 'made-up' }, allowed: true });
    expect(res.isError).toBe(true);
    expect(res.content).toContain('search with list_dashboards');
  });

  it('summarizes a dashboard without data points', async () => {
    reply({
      dashboard: {
        title: 'Node',
        uid: 'n',
        panels: [
          { id: 1, title: 'CPU', type: 'timeseries', targets: [{ expr: 'rate(cpu[5m])' }] },
          { type: 'row', panels: [{ id: 2, title: 'Mem', type: 'stat', targets: [{ expr: 'mem' }] }] },
        ],
      },
      meta: { url: '/d/n/node', folderTitle: 'Infra' },
    });
    const res = JSON.parse((await executeTool(decision('get_dashboard', { uid: 'n' }))).content);
    expect(res.panelCount).toBe(2);
    expect(res.panels.map((p: { title: string }) => p.title)).toEqual(['CPU', 'Mem']);
    expect(res.panels[0].queries).toEqual(['rate(cpu[5m])']);
  });

  it('keeps very large dashboards within budget and says what is missing', async () => {
    const panels = Array.from({ length: 300 }, (_, i) => ({
      id: i,
      title: `Panel number ${i}`,
      type: 'timeseries',
      targets: [{ expr: 'x'.repeat(300) }],
    }));
    reply({ dashboard: { title: 'Big', uid: 'b', panels }, meta: {} });
    const res = await executeTool(decision('get_dashboard', { uid: 'b' }));
    expect(res.content.length).toBeLessThan(7500);
    expect(JSON.parse(res.content).note).toMatch(/Only \d+ of 300 panels/);
    reply({ dashboard: { title: 'Big', uid: 'b', panels }, meta: {} });
    const some = JSON.parse((await executeTool(decision('get_dashboard', { uid: 'b', panelSearch: '29' }))).content);
    expect(some.panelCount).toBe(300);
  });

  it('describes TestData targets, which have no query string', async () => {
    reply({
      dashboard: {
        title: 'Sales',
        uid: 's',
        panels: [
          {
            id: 1,
            title: 'By region',
            type: 'barchart',
            targets: [
              { refId: 'A', scenarioId: 'csv_content', csvContent: 'region,sales\nSul,248' },
              { refId: 'B', scenarioId: 'random_walk', alias: 'cpu', labels: 'host=pve1', seriesCount: 2 },
              { refId: 'C' },
            ],
          },
        ],
      },
      meta: {},
    });
    const res = JSON.parse((await executeTool(decision('get_dashboard', { uid: 's' }))).content);
    expect(res.panels[0].queries).toEqual([
      'scenario: csv_content; csvContent: region,sales\nSul,248',
      'scenario: random_walk; alias: cpu; labels: host=pve1',
    ]);
  });

  it('checks the data source type before querying', async () => {
    getInstanceSettings.mockReturnValue({ uid: 'l', type: 'loki' });
    const res = await executeTool(decision('query_prometheus', { datasourceUid: 'l', expr: 'up' }));
    expect(res.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getDs).not.toHaveBeenCalled();
  });

  it('summarizes Prometheus series', async () => {
    getInstanceSettings.mockReturnValue({ uid: 'p', type: 'prometheus' });
    const frame = toDataFrame({
      fields: [
        { name: 'Time', type: FieldType.time, values: [1000, 2000, 3000] },
        { name: 'Value', type: FieldType.number, labels: { job: 'node' }, values: [1, 5, 3] },
      ],
    });
    const query = jest.fn(() => of({ state: LoadingState.Done, data: [frame] }));
    getDs.mockResolvedValue({ type: 'prometheus', query, getRef: () => ({ uid: 'p' }) });
    const res = JSON.parse(
      (await executeTool(decision('query_prometheus', { datasourceUid: 'p', expr: 'up' }))).content
    );
    expect(res.series[0]).toMatchObject({ name: 'Value', labels: '{job="node"}', points: 3, min: 1, max: 5, last: 3 });
    expect(getDs).toHaveBeenCalledWith('p');
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({ targets: [expect.objectContaining({ expr: 'up', range: true, instant: false })] })
    );
  });

  it('finds Prometheus metric names', async () => {
    getInstanceSettings.mockReturnValue({ uid: 'p', type: 'prometheus' });
    reply({ data: ['node_memory_MemFree_bytes', 'node_cpu_seconds_total', 'up'] });
    const res = JSON.parse(
      (await executeTool(decision('list_metrics', { datasourceUid: 'p', search: 'memory free' }))).content
    );
    expect(res.metrics).toEqual(['node_memory_MemFree_bytes']);
  });

  it('tells "none firing" apart from "no rules"', async () => {
    reply({ data: { groups: [{ name: 'g', file: 'f', rules: [{ name: 'r', state: 'inactive', health: 'ok' }] }] } });
    const res = JSON.parse((await executeTool(decision('list_alert_rules', { state: 'firing' }))).content);
    expect(res).toEqual({ totalRules: 1, countByState: { normal: 1 }, rules: [] });
  });

  it('truncates large results', async () => {
    getList.mockReturnValue(
      Array.from({ length: 100 }, (_, i) => ({ name: 'x'.repeat(400) + i, uid: `u${i}`, type: 'prometheus' }))
    );
    const res = await executeTool(decision('list_datasources', {}));
    expect(res.content.length).toBeLessThanOrEqual(MAX_RESULT_CHARS + 1);
  });
});

describe('timeRange', () => {
  it('accepts relative ranges within the limit', () => {
    const r = timeRange({ from: 'now-6h', to: 'now' }, 24);
    expect(Number(r.to) - Number(r.from)).toBeCloseTo(6 * 3600 * 1000, -4);
  });
  it('rejects inverted and oversized ranges', () => {
    expect(() => timeRange({ from: 'now', to: 'now-1h' }, 24)).toThrow();
    expect(() => timeRange({ from: 'now-2d' }, 24)).toThrow();
    expect(() => timeRange({ from: 'yesterday' }, 24)).toThrow();
  });
});
