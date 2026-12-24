import { of } from 'rxjs';
import { DataQueryRequest, FieldType, LoadingState, toDataFrame } from '@grafana/data';
import { DashboardDraft } from '../tools/createDashboard';
import { planPreview, previewError, previewPanel } from './preview';

const fetchMock = jest.fn();
const query = jest.fn();
const DATASOURCES: Record<string, { name: string; type: string }> = {
  prom: { name: 'Prometheus', type: 'prometheus' },
  pg: { name: 'Sales DB', type: 'grafana-postgresql-datasource' },
};

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'default' },
  getBackendSrv: () => ({ fetch: fetchMock }),
  getDataSourceSrv: () => ({
    get: async () => ({ query }),
    getInstanceSettings: (uid: string) => DATASOURCES[uid],
    getList: () => [],
  }),
  hasPermission: () => true,
  isFetchError: (e: unknown) => typeof e === 'object' && e !== null && 'status' in e && 'data' in e,
}));

const SALES = {
  uid: 'sales',
  title: 'Sales',
  panels: [
    {
      id: 1,
      title: 'By region $region',
      type: 'barchart',
      options: { legend: { showLegend: false } },
      fieldConfig: { defaults: { unit: 'currencyBRL' } },
      datasource: { uid: 'pg', type: 'grafana-postgresql-datasource' },
      targets: [{ refId: 'A', rawSql: 'select $region' }],
    },
  ],
  templating: { list: [{ name: 'region', type: 'custom', current: { text: 'South', value: 'south' }, options: [] }] },
};

const DRAFT: DashboardDraft = {
  title: 'Mine',
  from: 'now-3h',
  to: 'now',
  panels: [
    { title: '', dashboardUid: 'sales', panelId: 1, source: 'Sales' },
    { title: 'Up', datasourceUid: 'prom', expr: 'up', visualization: 'stat', source: 'Prometheus' },
  ],
};

const requests = () => query.mock.calls.map(([r]) => r as DataQueryRequest);

beforeEach(() => {
  fetchMock.mockReset();
  query.mockReset();
  fetchMock.mockImplementation(({ url, method }: { url: string; method: string }) => {
    if (method !== 'GET') {
      throw new Error(`the preview must not write: ${method} ${url}`);
    }
    return of({ data: { dashboard: SALES, meta: {} } });
  });
  query.mockReturnValue(
    of({
      state: LoadingState.Done,
      data: [toDataFrame({ fields: [{ name: 'v', type: FieldType.number, values: [1, 2] }] })],
    })
  );
});

describe('preview of a dashboard draft', () => {
  it('draws the panels the Create button would save, with their own queries', async () => {
    const plan = await planPreview(DRAFT);
    expect(plan.panels).toHaveLength(2);
    expect(plan.range.raw).toEqual({ from: 'now-3h', to: 'now' });

    const copy = await previewPanel(plan, plan.panels[0]);
    expect(copy).toMatchObject({
      pluginId: 'barchart',
      options: { legend: { showLegend: false } },
      fieldConfig: { defaults: { unit: 'currencyBRL' }, overrides: [] },
    });
    expect(copy.data.series).toHaveLength(1);
    // A consulta salva roda como está, com o valor da variável dela.
    expect(requests()[0].targets[0]).toMatchObject({ rawSql: 'select $region' });
    expect(requests()[0].scopedVars.region?.value).toBe('south');

    const written = await previewPanel(plan, plan.panels[1]);
    expect(written.pluginId).toBe('stat');
    expect(requests()[1].targets[0]).toMatchObject({ expr: 'up' });
    expect(fetchMock.mock.calls.every(([r]) => r.method === 'GET')).toBe(true);
  });

  it('refuses a draft that Create would refuse', async () => {
    const tampered = { ...DRAFT, panels: [{ title: 'x', datasourceUid: 'pg', expr: 'drop table x', source: 'x' }] };
    await expect(planPreview(tampered)).rejects.toThrow(/not prometheus/);
    expect(query).not.toHaveBeenCalled();
  });

  it('explains a panel the user may not query', async () => {
    query.mockReturnValue(of({ state: LoadingState.Error, data: [], errors: [{ status: 403 }] }));
    const plan = await planPreview(DRAFT);
    const error = await previewPanel(plan, plan.panels[0]).catch(previewError);
    expect(error).toContain('access denied');
  });
});
