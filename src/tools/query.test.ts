import { concat, interval, NEVER, of } from 'rxjs';
import { map } from 'rxjs/operators';
import { DataQueryRequest, DataSourceApi, FieldType, LoadingState, toDataFrame } from '@grafana/data';
import { queryColumns, queryFrames } from './query';

const query = jest.fn();
let type = 'loki';

jest.mock('@grafana/runtime', () => ({
  getDataSourceSrv: () => ({ get: async (uid: string) => ({ type, query, getRef: () => ({ type, uid }) }) }),
}));

const REQUEST = { targets: [] } as unknown as DataQueryRequest;
const source = (of: string) => ({ type: of, query }) as unknown as DataSourceApi;
const lines = (...values: string[]) => [
  toDataFrame({ name: 'logs', fields: [{ name: 'Line', type: FieldType.string, values }] }),
];
const answer = (state: LoadingState | undefined, ...values: string[]) => ({ state, data: lines(...values) });

beforeEach(() => {
  type = 'loki';
  query.mockReset();
});

afterEach(() => jest.useRealTimers());

describe('queryFrames', () => {
  it.each(['loki', 'tempo'])('waits for the last part of an answer of %s', async (kind) => {
    query.mockReturnValue(
      of(
        { state: LoadingState.NotStarted, data: [] },
        answer(LoadingState.Streaming, 'today'),
        answer(LoadingState.Streaming, 'today', 'yesterday'),
        answer(LoadingState.Done, 'today', 'yesterday', 'the day before')
      )
    );
    const [frame] = await queryFrames(source(kind), REQUEST);
    expect(frame.fields[0].values).toEqual(['today', 'yesterday', 'the day before']);
  });

  it('takes what a live stream has now, because it never ends', async () => {
    query.mockReturnValue(concat(of(answer(LoadingState.Loading)), of(answer(LoadingState.Streaming, 'first')), NEVER));
    const [frame] = await queryFrames(source('grafana-mqtt-datasource'), REQUEST);
    expect(frame.fields[0].values).toEqual(['first']);
  });

  it('accepts a promise, an answer without a state and no answer at all', async () => {
    query.mockReturnValue(Promise.resolve(answer(undefined, 'a')));
    expect(await queryFrames(source('loki'), REQUEST)).toHaveLength(1);
    query.mockReturnValue(of());
    expect(await queryFrames(source('loki'), REQUEST)).toEqual([]);
  });

  it('reports the error of a later part instead of the parts before it', async () => {
    query.mockReturnValue(
      of(answer(LoadingState.Streaming, 'today'), {
        ...answer(LoadingState.Error, 'today'),
        errors: [{ message: 'too many outstanding requests' }],
      })
    );
    await expect(queryFrames(source('loki'), REQUEST)).rejects.toThrow('query failed: too many outstanding requests');
  });

  it('never gives a part for the whole when the rest does not come', async () => {
    jest.useFakeTimers();
    query.mockReturnValue(concat(of(answer(LoadingState.Streaming, 'today')), NEVER));
    const silent = expect(queryFrames(source('loki'), REQUEST)).rejects.toThrow('took too long');
    await jest.advanceTimersByTimeAsync(60000);
    await silent;
  });

  it('gives up on parts that keep coming', async () => {
    jest.useFakeTimers();
    query.mockReturnValue(interval(10000).pipe(map(() => answer(LoadingState.Streaming, 'more'))));
    const endless = expect(queryFrames(source('loki'), REQUEST)).rejects.toThrow('took too long');
    await jest.advanceTimersByTimeAsync(120000);
    await endless;
  });
});

describe('queryColumns', () => {
  const HOUR = 3600 * 1000;
  const period = { from: String(HOUR), to: String(3 * HOUR) };

  it('asks for the period in epoch, for the data source, with a step that fits it', async () => {
    query.mockReturnValue(of(answer(LoadingState.Done, 'a')));
    await queryColumns('l1', { expr: '{job="x"}' }, period, 100);
    const [request] = query.mock.calls[0];
    expect(request).toMatchObject({ maxDataPoints: 100, intervalMs: 72000, interval: '72000ms' });
    expect([request.range.from.valueOf(), request.range.to.valueOf()]).toEqual([HOUR, 3 * HOUR]);
    expect(request.targets).toEqual([{ refId: 'A', expr: '{job="x"}', datasource: { type: 'loki', uid: 'l1' } }]);
    await queryColumns('l1', {}, { from: '0', to: '60000' }, 100);
    expect(query.mock.calls[1][0].intervalMs).toBe(15000);
  });

  it('never repeats a request ID, which would cancel the query before it', async () => {
    query.mockReturnValue(of(answer(LoadingState.Done, 'a')));
    await Promise.all([1, 2, 3].map(() => queryColumns('l1', {}, period, 100)));
    expect(new Set(query.mock.calls.map(([r]) => r.requestId)).size).toBe(3);
  });

  it('keeps the names and values of the data source, without what is only for display', async () => {
    type = 'prometheus';
    const value = { name: 'Value', type: FieldType.number, labels: { job: 'a' }, values: [5e9] };
    query.mockReturnValue(
      of({
        state: LoadingState.Done,
        data: [toDataFrame({ fields: [{ ...value, config: { displayNameFromDS: 'up{job="a"}', unit: 'bytes' } }] })],
      })
    );
    expect(await queryColumns('p', {}, period, 100)).toEqual([[value]]);
  });
});
