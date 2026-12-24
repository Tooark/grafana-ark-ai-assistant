/** Lê traces por meio do plugin da fonte de dados (Tempo, Jaeger ou Zipkin). */
import { CoreApp, DataFrame, DataQueryRequest, dateTime } from '@grafana/data';
import { getDataSourceSrv } from '@grafana/runtime';
import { ToolError, truncate } from './args';
import { queryFrames } from './query';

export const TRACE_TYPES = ['tempo', 'jaeger', 'zipkin'];

export interface Span {
  id: string;
  parentId: string;
  service: string;
  operation: string;
  /** Epoch e duração em ms. */
  start: number;
  duration: number;
  error?: string;
}

type Tags = Array<{ key: string; value: unknown }> | undefined;

/** Toda fonte de dados de traces retorna os mesmos campos, para que o Grafana possa desenhá-los. */
export function spansFromFrames(frames: DataFrame[]): Span[] {
  const frame = frames.find((f) => f.fields.some((x) => x.name === 'spanID'));
  if (!frame) {
    return [];
  }
  const column = (name: string) => frame.fields.find((f) => f.name === name)?.values;
  const tags = column('tags');
  const text = (name: string, i: number) => String(column(name)?.[i] ?? '');
  return Array.from({ length: frame.length }, (_, i) => {
    const own = (tags?.[i] as Tags) ?? [];
    const tag = (key: string) => own.find((x) => x.key === key)?.value;
    const failed = Number(column('statusCode')?.[i]) === 2 || String(tag('error')) === 'true';
    const reason = text('statusMessage', i) || String(tag('exception.message') ?? tag('error.message') ?? 'error');
    return {
      id: text('spanID', i),
      parentId: text('parentSpanID', i),
      service: text('serviceName', i),
      operation: text('operationName', i),
      start: Number(column('startTime')?.[i] ?? 0),
      duration: Number(column('duration')?.[i] ?? 0),
      error: failed ? truncate(reason, 200) : undefined,
    };
  });
}

const length = (ms: number) => (ms >= 1000 ? `${Number((ms / 1000).toFixed(2))} s` : `${Number(ms.toFixed(1))} ms`);

function describe(s: Span): string {
  return `${s.service}: ${truncate(s.operation, 80)} (${length(s.duration)})${s.error ? ` ERROR: ${s.error}` : ''}`;
}

/** Tempo gasto no próprio span, sem contar a espera pelos spans que ele iniciou. */
function ownTime(s: Span, children: Span[]): number {
  let busy = 0;
  let until = s.start;
  for (const c of [...children].sort((a, b) => a.start - b.start)) {
    const from = Math.max(c.start, until);
    const to = Math.min(c.start + c.duration, s.start + s.duration);
    busy += Math.max(0, to - from);
    until = Math.max(until, to);
  }
  return Math.max(0, s.duration - busy);
}

/**
 * Um trace pode ter milhares de spans. O que explica um problema é a cadeia
 * de chamadas com falha até a mais profunda, e para onde o tempo foi.
 */
export function summarizeTrace(traceId: string, spans: Span[]) {
  const byId = new Map(spans.map((s) => [s.id, s]));
  const children = new Map<string, Span[]>();
  for (const s of spans) {
    children.set(s.parentId, [...(children.get(s.parentId) ?? []), s]);
  }
  const pathTo = (s: Span): Span[] => {
    const path: Span[] = [];
    const seen = new Set<string>();
    for (let at: Span | undefined = s; at && !seen.has(at.id); at = byId.get(at.parentId)) {
      seen.add(at.id);
      path.unshift(at);
    }
    return path;
  };
  const root = spans.find((s) => !byId.has(s.parentId)) ?? spans[0];
  const failed = spans.filter((s) => s.error).map(pathTo);
  const errorPath = failed.sort((a, b) => b.length - a.length)[0] ?? [];
  const slowest = spans
    .map((s) => ({ s, own: ownTime(s, children.get(s.id) ?? []) }))
    .sort((a, b) => b.own - a.own)
    .slice(0, 3)
    .filter((x) => x.own > 0);
  return {
    summary: {
      traceId,
      start: new Date(root.start).toISOString(),
      request: describe(root),
      services: Array.from(new Set(spans.map((s) => s.service))).slice(0, 20),
      spanCount: spans.length,
      errorPath: errorPath.length ? errorPath.slice(-8).map(describe) : undefined,
      slowest: slowest.map((x) => `${x.s.service}: ${truncate(x.s.operation, 80)} spent ${length(x.own)} itself`),
    },
    /** O mais profundo primeiro: o serviço que falhou primeiro é o último do caminho. */
    services: Array.from(new Set((errorPath.length ? [...errorPath].reverse() : [root]).map((s) => s.service))),
    start: root.start,
    end: root.start + root.duration,
  };
}

export async function readTrace(dsUid: string, traceId: string) {
  const ds = await getDataSourceSrv().get(dsUid);
  const now = dateTime();
  const range = { from: dateTime(0), to: now, raw: { from: dateTime(0), to: now } };
  const frames = await queryFrames(ds, {
    requestId: `ark-ai-trace-${traceId}`,
    app: CoreApp.Explore,
    timezone: 'browser',
    range,
    interval: '1s',
    intervalMs: 1000,
    scopedVars: {},
    // O Tempo distingue sozinho um ID de trace de uma consulta TraceQL.
    targets: [{ refId: 'A', query: traceId, ...(ds.type === 'tempo' ? { queryType: 'traceql' } : {}) }],
    startTime: Date.now(),
  } as unknown as DataQueryRequest);
  const spans = spansFromFrames(frames);
  if (!spans.length) {
    throw new ToolError('the trace was not found; it may have expired or was not sampled');
  }
  return summarizeTrace(traceId, spans);
}
