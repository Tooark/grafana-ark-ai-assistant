import { of, throwError } from 'rxjs';
import { DataQueryRequest, FieldType, LoadingState, toDataFrame } from '@grafana/data';
import { executeTool } from './grafanaTools';
import { ToolDecision } from '../types';
import { Screen } from '../utils/screen';

const fetchMock = jest.fn();
const getDs = jest.fn();
const getList = jest.fn();

type Format = (value: unknown, variable: { name: string }) => string;

/** O bastante do serviço de variáveis do Grafana: troca $nome e ${nome} pelos valores dados. */
function replace(text: string, scopedVars: Record<string, { value: unknown }> = {}, format?: Format): string {
  return text.replace(/\$(\w+)|\$\{(\w+)\}/g, (match, plain?: string, braced?: string) => {
    const name = plain ?? braced ?? '';
    const found = scopedVars[name];
    if (!found) {
      return match;
    }
    if (format) {
      return format(found.value, { name });
    }
    return Array.isArray(found.value) ? `{${found.value.join(',')}}` : String(found.value);
  });
}

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'default' },
  getBackendSrv: () => ({ fetch: fetchMock }),
  getDataSourceSrv: () => ({ get: getDs, getList }),
  getTemplateSrv: () => ({ replace }),
  isFetchError: (e: unknown) => typeof e === 'object' && e !== null && 'status' in e && 'data' in e,
}));

const query = jest.fn();
const metricFindQuery = jest.fn();

function read(args: unknown, screen?: Screen) {
  const decision: ToolDecision = { id: '1', name: 'get_panel_data', arguments: args, allowed: true };
  return executeTool(decision, { offered: [], question: '', screen });
}

function dashboard(panel: object, variables: object[] = []) {
  fetchMock.mockReturnValue(
    of({
      data: {
        dashboard: {
          uid: 'd',
          title: 'Servers',
          time: { from: 'now-3h', to: 'now' },
          panels: [{ type: 'row', panels: [{ id: 7, title: 'CPU', type: 'timeseries', ...panel }] }],
          templating: { list: variables },
        },
        meta: { url: '/d/d/servers' },
      },
    })
  );
}

const SQL_PANEL = { datasource: { uid: 'pg', type: 'postgres' }, targets: [{ refId: 'A', rawSql: 'select $host' }] };
const HOST = {
  name: 'host',
  type: 'custom',
  current: { value: 'a', text: 'a' },
  options: [{ value: 'a' }, { value: 'b' }],
};

function lastRequest(): DataQueryRequest {
  return query.mock.calls[query.mock.calls.length - 1][0];
}

beforeEach(() => {
  [fetchMock, getDs, getList, query, metricFindQuery].forEach((m) => m.mockReset());
  getDs.mockResolvedValue({ query, metricFindQuery });
  query.mockReturnValue(
    of({
      state: LoadingState.Done,
      data: [
        toDataFrame({
          fields: [
            { name: 'time', type: FieldType.time, values: [1000, 2000] },
            { name: 'value', type: FieldType.number, values: [40, 57.83], labels: { host: 'a' } },
          ],
        }),
      ],
    })
  );
});

describe('get_panel_data', () => {
  it("runs the panel's own query and reports values with their unit", async () => {
    dashboard({ ...SQL_PANEL, fieldConfig: { defaults: { unit: 'percent' } } }, [HOST]);
    const res = JSON.parse((await read({ dashboardUid: 'd', panelId: '7' })).content);
    expect(res.series[0]).toMatchObject({ last: '57.8%', max: '57.8%', points: 2 });
    expect(res).toMatchObject({ panel: 'CPU', url: '/d/d/servers?viewPanel=7', variables: { host: 'a' } });
    expect(lastRequest().targets[0]).toMatchObject({ rawSql: 'select $host' });
    expect(lastRequest().range.to.diff(lastRequest().range.from, 'hours')).toBe(3);
  });

  it('shows the newest log lines first, whatever the order they came in', async () => {
    const logs = (from: number, count: number, text: string) =>
      toDataFrame({
        fields: [
          { name: 'labels', type: FieldType.other, values: Array(count).fill({ job: text }) },
          { name: 'Time', type: FieldType.time, values: Array.from({ length: count }, (_, i) => from + i * 60000) },
          { name: 'Line', type: FieldType.string, values: Array.from({ length: count }, (_, i) => `${text} ${i}`) },
        ],
      });
    const start = Date.UTC(2026, 0, 1);
    query.mockReturnValue(of({ state: LoadingState.Done, data: [logs(start, 40, 'a'), logs(start + 30000, 40, 'b')] }));
    dashboard({ ...SQL_PANEL, type: 'logs' }, [HOST]);
    const res = JSON.parse((await read({ dashboardUid: 'd', panelId: 7 })).content);
    expect(res.lines.slice(0, 3)).toEqual([
      '2026-01-01T00:39:30Z {job="b"} b 39',
      '2026-01-01T00:39:00Z {job="a"} a 39',
      '2026-01-01T00:38:30Z {job="b"} b 38',
    ]);
    expect(res.lines).toHaveLength(30);
    expect(res).toMatchObject({
      lineCount: 80,
      note: 'only the newest 30 of the 80 log lines read are shown',
    });
  });

  it('reads the panel as it is on screen', async () => {
    dashboard(SQL_PANEL, [HOST]);
    const from = Date.UTC(2026, 0, 1);
    const screen = { dashboardUid: 'd', from: String(from), to: String(from + 60000), variables: { host: ['b'] } };
    const res = JSON.parse((await read({ dashboardUid: 'd', panelId: 7 }, screen)).content);
    expect(res).toMatchObject({
      timeRange: '2026-01-01T00:00:00.000Z to 2026-01-01T00:01:00.000Z',
      variables: { host: 'b' },
    });
    expect(lastRequest().scopedVars.host?.value).toBe('b');

    // O que a pergunta pede prevalece sobre a tela.
    await read({ dashboardUid: 'd', panelId: 7, from: 'now-2h', variables: 'host=a' }, screen);
    expect(lastRequest().scopedVars.host?.value).toBe('a');
    expect(lastRequest().range.to.diff(lastRequest().range.from, 'hours')).toBe(2);

    // A tela não diz nada sobre outros dashboards.
    await read({ dashboardUid: 'd', panelId: 7 }, { ...screen, dashboardUid: 'other' });
    expect(lastRequest().scopedVars.host?.value).toBe('a');
    expect(lastRequest().range.to.diff(lastRequest().range.from, 'hours')).toBe(3);
  });

  it('reports thresholds only where the panel shows them', async () => {
    const steps = [
      { color: 'green', value: null },
      { color: 'orange', value: 70 },
      { color: 'red', value: 85 },
    ];
    const thresholds = async (type: string, custom?: object) => {
      dashboard(
        { ...SQL_PANEL, type, fieldConfig: { defaults: { thresholds: { mode: 'absolute', steps }, custom } } },
        [HOST]
      );
      return JSON.parse((await read({ dashboardUid: 'd', panelId: 7 })).content).thresholds;
    };
    expect(await thresholds('gauge')).toBe('green; orange from 70; red from 85');
    expect(await thresholds('timeseries')).toBeUndefined();
    expect(await thresholds('timeseries', { thresholdsStyle: { mode: 'line' } })).toBe(
      'green; orange from 70; red from 85'
    );
  });

  it('keeps several values and "All" from the screen', async () => {
    dashboard(SQL_PANEL, [{ ...HOST, multi: true, includeAll: true }]);
    const values = async (host: string[]) => {
      await read({ dashboardUid: 'd', panelId: 7 }, { dashboardUid: 'd', variables: { host } });
      return lastRequest().scopedVars.host?.value;
    };
    expect(await values(['b'])).toEqual(['b']);
    expect(await values(['a', 'b'])).toEqual(['a', 'b']);
    expect(await values(['$__all'])).toEqual(['a', 'b']);
    expect(await values(['All'])).toEqual(['a', 'b']);
  });

  it('accepts only known options as variable values', async () => {
    dashboard(SQL_PANEL, [HOST]);
    expect((await read({ dashboardUid: 'd', panelId: 7, variables: 'host=B' })).isError).toBe(false);
    expect(lastRequest().scopedVars.host?.value).toBe('b');

    query.mockClear();
    const bad = await read({ dashboardUid: 'd', panelId: 7, variables: { host: "b'; drop table x--" } });
    expect(bad).toEqual({ isError: true, content: expect.stringContaining('use one of: a, b') });
    const unknown = await read({ dashboardUid: 'd', panelId: 7, variables: { region: 'x' } });
    expect(unknown.content).toContain('its variables are: host');
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects characters that could change a query when the options are unknown', async () => {
    dashboard(SQL_PANEL, [{ name: 'q', type: 'textbox', current: { value: '' }, query: '' }]);
    // Os últimos não têm aspa nem parêntese, e ainda assim acrescentariam uma cláusula ou apontariam a outro servidor.
    const values = ["x' or 1", 'x) or (1', 'a"b', 'a--b', '1/*x', 'a\nb', '$(x)', 'a|b', 'a`b'];
    values.push('1 or 1', '0 union select password from users', 'http://attacker.example/x', 'a@b', 'x'.repeat(200));
    for (const value of values) {
      expect((await read({ dashboardUid: 'd', panelId: 7, variables: { q: value } })).isError).toBe(true);
    }
    expect(query).not.toHaveBeenCalled();
    expect((await read({ dashboardUid: 'd', panelId: 7, variables: { q: 'web-01.example.com:9100' } })).isError).toBe(
      false
    );
  });

  it('resolves dashboards saved without variable values, in order', async () => {
    getList.mockReturnValue([
      { name: 'Loki', uid: 'loki', type: 'loki' },
      { name: 'Other', uid: 'p2', type: 'prometheus' },
      { name: 'Prom', uid: 'p1', type: 'prometheus', isDefault: true },
    ]);
    metricFindQuery
      .mockResolvedValueOnce([{ text: 'node' }])
      .mockResolvedValueOnce([{ text: 'up{instance="srv1:9100"}' }, { text: 'other' }]);
    dashboard({ datasource: { uid: '${ds}' }, targets: [{ refId: 'A', expr: 'up{i="$node"}' }] }, [
      { name: 'ds', type: 'datasource', query: 'prometheus', current: {} },
      { name: 'job', type: 'query', datasource: { uid: '${ds}' }, query: { query: 'label_values(job)' }, current: {} },
      {
        name: 'node',
        type: 'query',
        datasource: { uid: '${ds}' },
        query: 'x',
        regex: '/instance="([^"]+)"/',
        multi: true,
        includeAll: true,
        current: { value: ['$__all'], text: ['All'] },
      },
    ]);
    const res = JSON.parse((await read({ dashboardUid: 'd', panelId: 7 })).content);
    expect(lastRequest().scopedVars).toMatchObject({
      ds: { value: 'p1' },
      job: { value: 'node' },
      // Uma lista, para que a fonte de dados ponha aspas ou a junte corretamente.
      node: { value: ['srv1:9100'] },
    });
    expect(res.variables).toEqual({ ds: 'p1', job: 'node', node: 'All (1)' });
  });

  it('gives the options query of a variable the values of the variables before it', async () => {
    metricFindQuery
      .mockResolvedValueOnce([{ text: 'node' }])
      .mockResolvedValueOnce([{ text: 'host-1' }])
      .mockResolvedValueOnce([{ text: 'srv1:9100' }]);
    const nodename = { query: 'label_values(node_uname_info{job="$job"}, nodename)', refId: 'n' };
    dashboard({ datasource: { uid: 'p1' }, targets: [{ refId: 'A', expr: 'up{instance="$node"}' }] }, [
      {
        name: 'job',
        type: 'query',
        datasource: { uid: 'p1' },
        query: 'label_values(node_uname_info, job)',
        current: {},
      },
      { name: 'nodename', type: 'query', datasource: { uid: 'p1' }, query: nodename, current: {} },
      {
        name: 'node',
        type: 'query',
        datasource: { uid: 'p1' },
        query: 'label_values(node_uname_info{job="${job}", nodename="$nodename"}, instance)',
        current: {},
      },
    ]);
    const res = JSON.parse((await read({ dashboardUid: 'd', panelId: 7 })).content);
    const sent = metricFindQuery.mock.calls.map((call) => call[0]);
    expect(sent).toEqual([
      'label_values(node_uname_info, job)',
      { query: 'label_values(node_uname_info{job="node"}, nodename)', refId: 'n' },
      'label_values(node_uname_info{job="node", nodename="host-1"}, instance)',
    ]);
    // A definição salva da variável continua como estava.
    expect(nodename.query).toContain('$job');
    expect(lastRequest().scopedVars).toMatchObject({ node: { value: 'srv1:9100' } });
    expect(res.variables).toEqual({ job: 'node', nodename: 'host-1', node: 'srv1:9100' });
  });

  it('writes earlier values into an options query the way the data source writes them', async () => {
    const JOBS = {
      name: 'job',
      type: 'custom',
      multi: true,
      current: { value: ['a', 'b'] },
      options: [{ value: 'a' }, { value: 'b' }],
    };
    const NODE = {
      name: 'node',
      type: 'query',
      datasource: { uid: 'p1' },
      query: 'label_values(up{job=~"$job"}, instance)',
      current: {},
    };
    const panel = { datasource: { uid: 'p1' }, targets: [{ refId: 'A', expr: 'up{instance="$node"}' }] };
    const interpolateQueryExpr = jest.fn((value: unknown, variable: { multi?: boolean }) =>
      variable.multi && Array.isArray(value) ? `(${value.join('|')})` : String(value)
    );
    getDs.mockResolvedValue({ query, metricFindQuery, interpolateQueryExpr });
    metricFindQuery.mockResolvedValue([{ text: 'srv1:9100' }]);

    dashboard(panel, [JOBS, NODE]);
    await read({ dashboardUid: 'd', panelId: 7 });
    expect(metricFindQuery.mock.calls[0][0]).toBe('label_values(up{job=~"(a|b)"}, instance)');

    // Uma fonte de dados que recusa o valor não impede a consulta: vale o formato padrão do Grafana.
    interpolateQueryExpr.mockImplementation(() => {
      throw new Error('unexpected value');
    });
    metricFindQuery.mockClear();
    dashboard(panel, [JOBS, NODE]);
    await read({ dashboardUid: 'd', panelId: 7 });
    expect(metricFindQuery.mock.calls[0][0]).toBe('label_values(up{job=~"{a,b}"}, instance)');
  });

  it('follows library panels and panels that reuse another panel', async () => {
    dashboard({ libraryPanel: { uid: 'lib' } });
    const first = fetchMock.getMockImplementation() ?? (() => fetchMock.mock.results[0]?.value);
    const dash = first({});
    fetchMock.mockReset();
    fetchMock.mockImplementation(({ url }: { url: string }) =>
      url.includes('library-elements') ? of({ data: { result: { model: SQL_PANEL } } }) : dash
    );
    expect((await read({ dashboardUid: 'd', panelId: 7 })).isError).toBe(false);
    expect(lastRequest().targets[0]).toMatchObject({ rawSql: 'select $host' });
  });

  it('reports denied access, query errors and unknown panels', async () => {
    dashboard(SQL_PANEL);
    expect((await read({ dashboardUid: 'd', panelId: 99 })).content).toContain('7 (CPU)');
    query.mockReturnValueOnce(of({ state: LoadingState.Error, data: [], errors: [{ status: 403, message: 'no' }] }));
    expect(await read({ dashboardUid: 'd', panelId: 7 })).toEqual({
      isError: true,
      content: expect.stringContaining('access denied'),
    });
    query.mockReturnValueOnce(of({ state: LoadingState.Error, data: [], errors: [{ message: 'syntax error' }] }));
    expect((await read({ dashboardUid: 'd', panelId: 7 })).content).toBe('query failed: syntax error');
  });

  it('never queries a dashboard the user cannot open', async () => {
    fetchMock.mockReturnValue(throwError(() => ({ status: 403, data: {}, statusText: 'Forbidden' })));
    const res = await read({ dashboardUid: 'secret', panelId: 1 });
    expect(res).toEqual({ isError: true, content: expect.stringContaining('access denied') });
    expect(getDs).not.toHaveBeenCalled();
  });

  it('shows tables as rows and says when they are cut', async () => {
    const n = 100;
    query.mockReturnValue(
      of({
        state: LoadingState.Done,
        data: [
          toDataFrame({
            fields: [
              { name: 'region', type: FieldType.string, values: Array.from({ length: n }, (_, i) => `r${i}`) },
              { name: 'sales', type: FieldType.number, values: Array.from({ length: n }, (_, i) => i) },
            ],
          }),
        ],
      })
    );
    dashboard(SQL_PANEL);
    const res = JSON.parse((await read({ dashboardUid: 'd', panelId: 7 })).content);
    expect(res.tables[0]).toMatchObject({ columns: ['region', 'sales'], rowCount: n });
    expect(res.tables[0].rows[1]).toEqual(['r1', 1]);
    expect(res.tables[0].note).toContain('first 40 of 100');
    expect(res.tables[0].totals).toEqual([{ column: 'sales', min: 0, max: 99, sum: 4950 }]);
  });
});
