/** Executa consultas por meio do plugin da fonte de dados, com a sessão do usuário atual. */
import { from, lastValueFrom, Observable } from 'rxjs';
import { last, takeWhile, timeout } from 'rxjs/operators';
import {
  CoreApp,
  DataFrame,
  DataQueryRequest,
  DataQueryResponse,
  DataSourceApi,
  dateTime,
  LoadingState,
} from '@grafana/data';
import { getDataSourceSrv } from '@grafana/runtime';
import { ToolError, truncate } from './args';
import { Column, rawColumns } from './frames';
import { LOKI_TYPES } from './http';

/** A maior espera entre duas respostas, e a consulta inteira. */
const ANSWER_TIMEOUT_MS = 60000;
const QUERY_TIMEOUT_MS = 120000;
const MIN_INTERVAL_MS = 15000;

/**
 * Estas fontes de dados respondem a uma consulta longa em partes: cada parte
 * chega como Streaming, e só a última resposta está completa. Nas outras,
 * Streaming é um fluxo ao vivo, que nunca termina: a primeira resposta basta.
 */
const ANSWERS_IN_PARTS = [...LOKI_TYPES, 'tempo'];

let requestCounter = 0;

/** O Grafana cancela uma consulta em andamento quando outra chega com o mesmo ID. */
export const nextRequestId = () => `ark-ai-${++requestCounter}`;

const tooLong = () => {
  throw new ToolError('the data source took too long to answer; try a shorter time range');
};

export async function queryFrames(ds: DataSourceApi, request: DataQueryRequest): Promise<DataFrame[]> {
  const unfinished: Array<LoadingState | undefined> = ANSWERS_IN_PARTS.includes(ds.type)
    ? [LoadingState.NotStarted, LoadingState.Loading, LoadingState.Streaming]
    : [LoadingState.Loading];
  // Fontes de dados mais antigas retornam uma promise.
  const result = ds.query(request) as Observable<DataQueryResponse> | Promise<DataQueryResponse>;
  const response = await lastValueFrom(
    from(result).pipe(
      takeWhile((r) => unfinished.includes(r.state), true),
      timeout({ each: ANSWER_TIMEOUT_MS, with: tooLong }),
      last(null, { data: [] } as DataQueryResponse),
      timeout({ each: QUERY_TIMEOUT_MS, with: tooLong })
    )
  );
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- fontes de dados mais antigas só preenchem `error`
  const error = response.errors?.[0] ?? response.error;
  if (error) {
    if (error.status === 401 || error.status === 403) {
      throw new ToolError('access denied: the current user may not query this data source');
    }
    throw new ToolError(`query failed: ${truncate(error.data?.message || error.message || 'unknown error', 400)}`);
  }
  return response.data as DataFrame[];
}

/** Um período, em epoch em ms. */
export interface Period {
  from: string;
  to: string;
}

/**
 * Executa uma consulta que não é de um painel, em cerca de `points` pontos por
 * série. Os campos vêm como a fonte de dados os enviou.
 */
export async function queryColumns(dsUid: string, query: object, period: Period, points: number): Promise<Column[][]> {
  const ds = await getDataSourceSrv().get(dsUid);
  const range = { from: dateTime(Number(period.from)), to: dateTime(Number(period.to)) };
  const intervalMs = Math.max(MIN_INTERVAL_MS, Math.ceil((Number(period.to) - Number(period.from)) / points));
  const interval = `${intervalMs}ms`;
  const frames = await queryFrames(ds, {
    requestId: nextRequestId(),
    app: CoreApp.Unknown,
    timezone: 'browser',
    range: { ...range, raw: range },
    rangeRaw: range,
    interval,
    intervalMs,
    maxDataPoints: points,
    scopedVars: {
      __interval: { text: interval, value: interval },
      __interval_ms: { text: String(intervalMs), value: intervalMs },
    },
    targets: [{ ...query, refId: 'A', datasource: ds.getRef() }],
    startTime: Date.now(),
  });
  return rawColumns(frames);
}
