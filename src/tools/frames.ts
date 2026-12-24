/**
 * Transforma resultados de consulta em um resumo curto, fácil de ler como
 * texto. Modelos leem algumas estatísticas muito melhor do que centenas de
 * pontos, e modelos pequenos têm pouco contexto sobrando.
 */
import { DataFrame, formattedValueToString, getValueFormat } from '@grafana/data';
import { truncate } from './args';

const MAX_SERIES = 20;
const MAX_ROWS = 40;
const MAX_LINES = 100;
const SAMPLES = 8;

export interface Column {
  name: string;
  type?: string;
  labels?: Record<string, string>;
  unit?: string;
  values: unknown[];
}

/** Lê frames como a fonte de dados os enviou: nomes originais, valores sem unidade. */
export function rawColumns(frames: DataFrame[]): Column[][] {
  return frames.map((frame) =>
    frame.fields.map((f) => ({
      name: f.name,
      type: f.type,
      labels: f.labels,
      values: Array.from(f.values as ArrayLike<unknown>),
    }))
  );
}

/** Lê frames como um painel os mostra: nomes de exibição e unidades. */
export function columnsFromFrames(frames: DataFrame[], unit?: string): Column[][] {
  return frames.map((frame) =>
    frame.fields.map((f) => ({
      name: f.config?.displayNameFromDS || f.config?.displayName || f.name,
      type: f.type,
      labels: f.labels,
      unit: f.type === 'number' ? f.config?.unit || unit : undefined,
      values: Array.from(f.values as ArrayLike<unknown>),
    }))
  );
}

// ---- Resumo ----

export function labelsText(labels?: Record<string, string>): string {
  return `{${Object.entries(labels ?? {})
    .map(([k, v]) => `${k}="${v}"`)
    .join(', ')}}`;
}

/** "57.8%" ou "8 GiB" quando o painel tem unidade: modelos convertem unidades mal. */
function show(v: number, unit?: string): number | string {
  if (unit && unit !== 'none' && unit !== 'short') {
    return formattedValueToString(getValueFormat(unit)(v, Math.abs(v) < 10 ? 2 : 1));
  }
  return Number(v.toPrecision(6));
}

function isoTime(v: unknown): string {
  return typeof v === 'number' ? new Date(v).toISOString().replace('.000Z', 'Z') : String(v ?? '');
}

function summarizeSeries(col: Column, times: unknown[]) {
  const points: Array<[unknown, number]> = [];
  col.values.forEach((v, i) => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      points.push([times[i], v]);
    }
  });
  const base = { name: col.name, labels: labelsText(col.labels) };
  if (!points.length) {
    return { ...base, points: 0 };
  }
  let min = points[0][1];
  let max = min;
  let sum = 0;
  for (const [, v] of points) {
    min = Math.min(min, v);
    max = Math.max(max, v);
    sum += v;
  }
  const [lastTime, last] = points[points.length - 1];
  const step = Math.max(1, Math.ceil(points.length / SAMPLES));
  return {
    ...base,
    last: show(last, col.unit),
    lastTime: isoTime(lastTime),
    min: show(min, col.unit),
    max: show(max, col.unit),
    avg: show(sum / points.length, col.unit),
    points: points.length,
    samples: points.filter((_, i) => i % step === 0).map(([t, v]) => [isoTime(t), show(v, col.unit)]),
  };
}

function cell(col: Column, i: number): unknown {
  const v = col.values[i];
  if (col.type === 'time') {
    return isoTime(v);
  }
  if (typeof v === 'number') {
    return show(v, col.unit);
  }
  return typeof v === 'string' ? truncate(v, 200) : v && typeof v === 'object' ? truncate(JSON.stringify(v), 200) : v;
}

function summarizeTable(cols: Column[]) {
  const rowCount = Math.max(0, ...cols.map((c) => c.values.length));
  const used = cols.slice(0, 20);
  const rows = Array.from({ length: Math.min(rowCount, MAX_ROWS) }, (_, i) => used.map((c) => cell(c, i)));
  const out: Record<string, unknown> = { columns: used.map((c) => c.name), rows, rowCount };
  if (rowCount > MAX_ROWS) {
    // As linhas visíveis podem não incluir os extremos, então eles são informados.
    out.note = `only the first ${MAX_ROWS} of ${rowCount} rows are shown; totals cover all rows`;
    out.totals = used
      .filter((c) => c.type === 'number')
      .map((c) => {
        const nums = c.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        return nums.length
          ? {
              column: c.name,
              min: show(
                nums.reduce((a, b) => Math.min(a, b)),
                c.unit
              ),
              max: show(
                nums.reduce((a, b) => Math.max(a, b)),
                c.unit
              ),
              sum: show(
                nums.reduce((a, b) => a + b, 0),
                c.unit
              ),
            }
          : { column: c.name };
      });
  }
  return out;
}

const LINE_FIELDS = ['Line', 'line', 'body'];

interface LogLine {
  time: unknown;
  labels?: unknown;
  text: unknown;
}

function describeLine({ time, labels, text }: LogLine): string {
  const stream = labels ? labelsText(labels as Record<string, string>) : '';
  return truncate(`${isoTime(time)} ${stream} ${String(text)}`.replace(/ +/g, ' '), 300);
}

/** Resume frames como séries temporais, linhas de log ou tabelas, conforme o que forem. */
export function summarize(frames: Column[][], maxLines = 30) {
  const series: unknown[] = [];
  const lines: LogLine[] = [];
  const tables: unknown[] = [];
  let seriesCount = 0;
  for (const cols of frames) {
    const time = cols.find((c) => c.type === 'time');
    const line = cols.find((c) => LINE_FIELDS.includes(c.name) && c.type === 'string');
    const numbers = cols.filter((c) => c.type === 'number');
    if (time && line) {
      const labels = cols.find((c) => c.name === 'labels');
      line.values.forEach((text, i) => lines.push({ time: time.values[i], labels: labels?.values[i], text }));
    } else if (time && numbers.length && numbers.length === cols.length - 1) {
      for (const col of numbers) {
        seriesCount++;
        if (series.length < MAX_SERIES) {
          series.push(summarizeSeries(col, time.values));
        }
      }
    } else if (cols.length && tables.length < 5) {
      tables.push(summarizeTable(cols));
    }
  }
  const out: Record<string, unknown> = {};
  if (series.length) {
    out.seriesCount = seriesCount;
    out.series = series;
    if (seriesCount > series.length) {
      out.note = `only ${series.length} of ${seriesCount} series are shown`;
    }
  }
  if (lines.length) {
    // Uma resposta que veio em partes tem as linhas mais antigas primeiro.
    const newest = lines.sort((a, b) => Number(b.time) - Number(a.time)).slice(0, Math.min(maxLines, MAX_LINES));
    out.lineCount = lines.length;
    out.lines = newest.map(describeLine);
    if (lines.length > newest.length) {
      const note = `only the newest ${newest.length} of the ${lines.length} log lines read are shown`;
      out.note = out.note ? `${out.note}; ${note}` : note;
    }
  }
  if (tables.length) {
    out.tables = tables;
  }
  return Object.keys(out).length ? out : { note: 'the query returned no data for this time range' };
}
