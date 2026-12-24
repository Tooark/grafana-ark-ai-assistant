import { of, throwError } from 'rxjs';
import { FieldType, LoadingState, toDataFrame } from '@grafana/data';
import { executeTool } from './grafanaTools';
import { chooseRule, groupLines, selectorFor, traceLinks } from './investigate';
import { spansFromFrames, summarizeTrace } from './traces';

const fetchMock = jest.fn();
const query = jest.fn();
const queryLoki = jest.fn();
let sources: Array<Record<string, unknown>> = [];
let mockCanExplore = true;

jest.mock('@grafana/runtime', () => ({
  hasPermission: () => mockCanExplore,
  getBackendSrv: () => ({ fetch: fetchMock }),
  getDataSourceSrv: () => ({
    getList: () => sources,
    getInstanceSettings: (uid: string) => sources.find((s) => s.uid === uid),
    get: async (uid: string) => {
      const type = sources.find((s) => s.uid === uid)?.type;
      return { type, query: type === 'loki' ? queryLoki : query, getRef: () => ({ type, uid }) };
    },
  }),
  isFetchError: (e: unknown) => typeof e === 'object' && e !== null && 'status' in e && 'data' in e,
}));

const TRACE = 'e0cdbd85d3d2182fa3fe84a12baea027';
const NOW = Date.now();
const LOKI = {
  uid: 'loki',
  name: 'Loki',
  type: 'loki',
  jsonData: { derivedFields: [{ matcherRegex: 'trace_id=(\\w+)', datasourceUid: 'tempo' }] },
};
const TEMPO = {
  uid: 'tempo',
  name: 'Tempo',
  type: 'tempo',
  jsonData: { tracesToLogsV2: { datasourceUid: 'loki', tags: [{ key: 'service.name', value: 'job' }] } },
};
const RULE = {
  uid: 'r1',
  name: 'Checkout errors',
  state: 'firing',
  labels: { severity: 'critical' },
  alerts: [{ state: 'Alerting', activeAt: new Date(NOW - 600000).toISOString(), labels: { job: 'checkout' } }],
};

const traceFrame = toDataFrame({
  fields: [
    { name: 'traceID', type: FieldType.string, values: [TRACE, TRACE, TRACE] },
    { name: 'spanID', type: FieldType.string, values: ['a', 'b', 'c'] },
    { name: 'parentSpanID', type: FieldType.string, values: ['', 'a', 'b'] },
    { name: 'operationName', type: FieldType.string, values: ['POST /checkout', 'placeOrder', 'acquire connection'] },
    { name: 'serviceName', type: FieldType.string, values: ['web', 'checkout', 'payments'] },
    { name: 'statusCode', type: FieldType.number, values: [2, 2, 2] },
    { name: 'statusMessage', type: FieldType.string, values: ['HTTP 504', 'gateway timeout', 'pool exhausted'] },
    { name: 'startTime', type: FieldType.number, values: [NOW, NOW + 10, NOW + 20] },
    { name: 'duration', type: FieldType.number, values: [30000, 29980, 29950] },
  ],
});

const logFrame = (lines: string[], job: string) =>
  toDataFrame({
    fields: [
      { name: 'labels', type: FieldType.other, values: lines.map(() => ({ job })) },
      { name: 'Time', type: FieldType.time, values: lines.map((_, i) => NOW - i * 1000) },
      { name: 'Line', type: FieldType.string, values: lines },
    ],
  });

/** O Loki responde em partes: a última tem tudo. */
const inParts = (lines: string[], job: string) =>
  of(
    { state: LoadingState.Streaming, data: [logFrame(lines.slice(1), job)] },
    { state: LoadingState.Done, data: [logFrame(lines, job)] }
  );

/** As respostas do Grafana; um teste pode substituir qualquer uma delas pelo caminho. */
function answer(overrides: Record<string, () => unknown> = {}) {
  queryLoki.mockImplementation(({ targets: [{ expr }] }: { targets: Array<{ expr: string }> }) =>
    expr.includes(TRACE)
      ? inParts([`level=error msg="pool exhausted" trace_id=${TRACE}`], 'payments')
      : inParts(
          [`level=error msg="timeout" order=1 trace_id=${TRACE}`, 'level=error msg="timeout" order=2'],
          'checkout'
        )
  );
  fetchMock.mockImplementation(({ url }: { url: string }) => {
    const other = Object.entries(overrides).find(([path]) => url.includes(path));
    if (other) {
      return other[1]();
    }
    if (url.includes('/v1/rules')) {
      return of({ data: { data: { groups: [{ name: 'g', file: 'f', rules: [RULE] }] } } });
    }
    if (url.includes('/v1/rule/')) {
      return of({ data: { grafana_alert: { data: [] } } });
    }
    if (url.endsWith('/labels')) {
      return of({ data: { data: ['level', 'job'] } });
    }
    return of({ data: { data: ['checkout', 'payments'] } });
  });
}

const exprs = () => queryLoki.mock.calls.map(([r]) => r.targets[0].expr);

async function run(args: object = {}) {
  const res = await executeTool(
    { id: '1', name: 'investigate', arguments: args, allowed: true },
    { offered: ['investigate'], question: 'why does checkout fail?' }
  );
  return { ...res, data: JSON.parse(res.content.split('\nNEXT STEP')[0]) };
}

beforeEach(() => {
  fetchMock.mockReset();
  query.mockReset();
  queryLoki.mockReset();
  query.mockReturnValue(of({ state: LoadingState.Done, data: [traceFrame] }));
  sources = [LOKI, TEMPO];
  mockCanExplore = true;
  answer();
});

describe('investigate', () => {
  it('follows the alert to its logs, the trace, and the logs of the service that failed', async () => {
    const { data, links } = await run();
    expect(data.alert).toMatchObject({ name: 'Checkout errors', state: 'firing', labels: { job: 'checkout' } });
    expect(data.logs).toMatchObject({
      selector: '{job="checkout"}',
      errorLines: 2,
      patterns: [{ count: 1 }, { count: 1 }],
    });
    expect(data.traces[0].errorPath[2]).toBe('payments: acquire connection (29.95 s) ERROR: pool exhausted');
    expect(data.relatedLogs[0]).toContain('payments: ');
    expect(data.notes).toBeUndefined();
    expect(exprs()[1]).toBe(`{job=~"payments|checkout"} |= "${TRACE}"`);
    expect(links?.map((l) => l.kind)).toEqual(['alert', 'logs', 'trace']);
  });

  it('measures the alert again with its own query', async () => {
    sources = [LOKI, TEMPO, { uid: 'pg', name: 'Shop DB', type: 'grafana-postgresql-datasource' }];
    const data = [
      { datasourceUid: 'pg', model: { refId: 'Q', hide: true, rawSql: 'select errors' } },
      { datasourceUid: '__expr__', model: { conditions: [{ evaluator: { type: 'gt', params: [3] } }] } },
    ];
    answer({ '/v1/rule/': () => of({ data: { grafana_alert: { data } } }) });
    const measured = toDataFrame({
      fields: [
        { name: 'Time', type: FieldType.time, values: [NOW - 1000, NOW] },
        { name: 'errors', type: FieldType.number, values: [2, 9] },
      ],
    });
    query.mockImplementation(({ targets: [{ rawSql }] }) =>
      of({ state: LoadingState.Done, data: [rawSql ? measured : traceFrame] })
    );
    const { data: result } = await run();
    expect(result.alert).toMatchObject({ condition: 'gt 3', values: [{ last: 9, min: 2, max: 9 }] });
    const { targets, range } = query.mock.calls[0][0];
    expect(targets[0]).toMatchObject({ rawSql: 'select errors', hide: false, refId: 'A' });
    // Desde uma hora antes de o alerta disparar.
    expect(range.from.valueOf()).toBe(NOW - 600000 - 3600000);
  });

  it('offers no link to Explore to a user who cannot open it', async () => {
    mockCanExplore = false;
    const { links } = await run();
    expect(links?.map((l) => l.kind)).toEqual(['alert']);
  });

  it('reports what the user may not see and keeps the rest', async () => {
    query.mockReturnValue(throwError(() => ({ status: 403, data: {} })));
    const { data, isError } = await run();
    expect(isError).toBe(false);
    expect(data.logs.errorLines).toBe(2);
    expect(data.traces).toBeUndefined();
    expect(data.notes).toEqual([expect.stringMatching(/^trace .*access denied/)]);

    answer({ '/v1/rules': () => throwError(() => ({ status: 403, data: {} })) });
    const second = await run({ service: 'checkout' });
    expect(second.data.notes[0]).toMatch(/^alert rules: access denied/);
    expect(second.data.logs.selector).toBe('{job="checkout"}');
  });

  it('finds the alert when its name is given as a service', async () => {
    const { data } = await run({ service: 'errors' });
    expect(data.alert.name).toBe('Checkout errors');
    expect(data.logs.selector).toBe('{job="checkout"}');
    // Um serviço real vence os labels de um alerta que o menciona.
    expect((await run({ service: 'payments' })).data.logs.selector).toBe('{job="payments"}');
  });

  it('says which data sources are missing', async () => {
    sources = [];
    expect((await run()).data.notes).toEqual([expect.stringContaining('no Loki data source')]);
    sources = [{ ...LOKI, jsonData: {} }];
    expect((await run()).data.notes).toEqual([expect.stringContaining('no trace data source')]);
  });

  it('reads one trace when the user gives its id', async () => {
    const { data } = await run({ traceId: TRACE });
    expect(data.alert).toBeUndefined();
    expect(data.traces[0].services).toEqual(['web', 'checkout', 'payments']);
    const bad = { id: '1', name: 'investigate', arguments: { traceId: 'x y' }, allowed: true };
    expect(await executeTool(bad)).toEqual({ isError: true, content: expect.stringContaining('hexadecimal') });
  });
});

describe('chooseRule', () => {
  const rules = [
    { name: 'CPU high', state: 'inactive' },
    { name: 'Disk full', state: 'firing' },
    { name: 'Checkout: pedidos com erro', state: 'firing' },
  ];
  it('finds the rule by part of its name, without accents', () => {
    expect(chooseRule(rules, 'cpu', '')?.name).toBe('CPU high');
    expect(chooseRule(rules, 'Pédidos com erro', '')?.name).toBe('Checkout: pedidos com erro');
    expect(chooseRule(rules, 'network', '')).toBeUndefined();
  });
  it('prefers the firing rule that the question is about', () => {
    expect(chooseRule(rules, '', 'por que o checkout falha?')?.name).toBe('Checkout: pedidos com erro');
    expect(chooseRule(rules.slice(0, 1), '', 'cpu?')).toBeUndefined();
  });
});

describe('selectorFor', () => {
  const labels = new Map([
    ['job', ['checkout', 'node "a"']],
    ['host', ['web1']],
  ]);
  it('prefers the labels that alert and logs share', () => {
    expect(selectorFor(labels, { job: 'checkout', host: 'web1', severity: 'x' }, [])).toBe(
      '{job="checkout", host="web1"}'
    );
  });
  it('finds the stream by value when the label has another name', () => {
    expect(selectorFor(labels, { service: 'checkout' }, [])).toBe('{job="checkout"}');
    expect(selectorFor(labels, {}, ['', 'Por que o Checkout caiu?'])).toBe('{job="checkout"}');
    expect(selectorFor(labels, {}, ['node "a"'])).toBe('{job="node \\"a\\""}');
    expect(selectorFor(labels, {}, ['database'])).toBeUndefined();
  });
});

describe('traceLinks', () => {
  const line = (text: string, labels = {}) => ({ time: 0, text, labels });
  it('uses the configured link, by text or by label', () => {
    const id = { traceId: TRACE, dsUid: 't' };
    expect(traceLinks(line(`tid=${TRACE}`), [{ matcherRegex: 'tid=(\\w+)', datasourceUid: 't' }])).toEqual([id]);
    expect(
      traceLinks(line('x', { trace: TRACE }), [{ matcherType: 'label', matcherRegex: 'trace', datasourceUid: 't' }])
    ).toEqual([id]);
  });
  it('falls back to common names only when there is a trace data source', () => {
    expect(traceLinks(line(`{"traceId":"${TRACE}"}`), [], 't')).toEqual([{ traceId: TRACE, dsUid: 't' }]);
    expect(traceLinks(line(`traceId=${TRACE}`), [])).toEqual([]);
    expect(traceLinks(line('trace_id=not-an-id'), [], 't')).toEqual([]);
  });
});

describe('summaries', () => {
  it('counts equal errors once', () => {
    const at = (time: number, text: string) => ({ time, text, labels: {} });
    const groups = groupLines([at(3, 'timeout order=12'), at(2, 'disk full'), at(1, 'timeout order=7')]);
    expect(groups.map((g) => [g.count, g.last.text])).toEqual([
      [2, 'timeout order=12'],
      [1, 'disk full'],
    ]);
  });
  it('finds the deepest error and survives broken parents', () => {
    const { summary, services } = summarizeTrace(TRACE, spansFromFrames([traceFrame]));
    expect(services).toEqual(['payments', 'checkout', 'web']);
    expect(summary.slowest[0]).toBe('payments: acquire connection spent 29.95 s itself');
    const loop = { service: 's', operation: 'o', start: 0, duration: 1, error: 'e' };
    expect(() =>
      summarizeTrace('x', [
        { ...loop, id: '1', parentId: '2' },
        { ...loop, id: '2', parentId: '1' },
      ])
    ).not.toThrow();
  });
});
