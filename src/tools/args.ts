/** Leitura de argumentos compartilhada pelas ferramentas. Os argumentos vêm do modelo: não são confiáveis. */
import { dateTime, rangeUtil, TimeRange } from '@grafana/data';
import type { ToolLink } from '../types';
import type { Screen } from '../utils/screen';
import type { DashboardChange } from './changes';
import type { DashboardDraft } from './createDashboard';

const UID_PATTERN = /^[A-Za-z0-9_\-.]{1,64}$/;
const TIME_PATTERN = /^now(-[0-9]{1,4}[smhdw])?$/;
const HOUR_MS = 3600 * 1000;
const UNIT_MS: Record<string, number> = { s: 1000, m: 60000, h: HOUR_MS, d: 24 * HOUR_MS, w: 7 * 24 * HOUR_MS };

export type Args = Record<string, unknown>;

export interface ToolContext {
  /** Nomes das ferramentas que o modelo pode chamar nesta conversa. */
  offered: string[];
  /** A pergunta atual do usuário. */
  question: string;
  /** O dashboard que o usuário estava vendo ao perguntar. */
  screen?: Screen;
  /** Oferece ao usuário uma página do Grafana para abrir. */
  addLink?: (link: ToolLink) => void;
  /** Mostra ao usuário um dashboard para confirmar. */
  setDraft?: (draft: DashboardDraft) => void;
  /** Mostra ao usuário uma mudança em um dashboard existente para confirmar. */
  setChange?: (change: DashboardChange) => void;
}

/** Um erro cuja mensagem é escrita para o modelo e pode ser mostrada a ele com segurança. */
export class ToolError extends Error {}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}…`;
}

export function str(args: Args, key: string, opts: { required?: boolean; max?: number } = {}): string {
  const v = args[key];
  if (v === undefined || v === null || v === '') {
    if (opts.required) {
      throw new ToolError(`${key} is required`);
    }
    return '';
  }
  if (typeof v !== 'string') {
    throw new ToolError(`${key} must be a string`);
  }
  if (v.length > (opts.max ?? 2000)) {
    throw new ToolError(`${key} is too long`);
  }
  return v;
}

/** Aceita 3 e "3": modelos menores costumam pôr números entre aspas. */
export function int(args: Args, key: string, def: number, min: number, max: number): number {
  const raw = args[key];
  const v = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
  if (v === undefined || v === null || v === 0 || v === '') {
    return def;
  }
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new ToolError(`${key} must be an integer between ${min} and ${max}`);
  }
  return v;
}

export function uid(args: Args, key: string): string {
  const v = str(args, key, { required: true, max: 64 });
  if (!UID_PATTERN.test(v)) {
    throw new ToolError(`${key} must be a Grafana UID`);
  }
  return v;
}

/** Lê {"host":"a"} ou "host=a;env=b" (o backend aceita as mesmas formas). */
export function variableValues(args: Args, key: string): Record<string, string> {
  const v = args[key];
  if (v === undefined || v === null || v === '') {
    return {};
  }
  let pairs: Array<[string, string]>;
  if (typeof v === 'string') {
    pairs = v
      .split(';')
      .filter((p) => p.trim())
      .map((p) => {
        const at = p.indexOf('=');
        if (at < 0) {
          throw new ToolError(`${key} must look like name=value;name=value`);
        }
        return [p.slice(0, at).trim().replace(/^\$/, ''), p.slice(at + 1).trim()];
      });
  } else if (typeof v === 'object' && !Array.isArray(v)) {
    pairs = Object.entries(v as Record<string, unknown>).map(([k, x]) => [k.replace(/^\$/, ''), String(x)]);
  } else {
    throw new ToolError(`${key} must look like name=value;name=value`);
  }
  for (const [name, value] of pairs) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(name) || value.length > 500) {
      throw new ToolError(`invalid variable "${truncate(name, 64)}"`);
    }
  }
  return Object.fromEntries(pairs.slice(0, 20));
}

/** Aceita apenas "now", "now-<n><s|m|h|d|w>" ou um timestamp RFC3339. */
function parseTime(v: string, now: number): number {
  const rel = TIME_PATTERN.exec(v);
  if (rel) {
    if (!rel[1]) {
      return now;
    }
    const amount = parseInt(rel[1].slice(1, -1), 10);
    return now - amount * UNIT_MS[rel[1].slice(-1)];
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(v)) {
    const ms = Date.parse(v);
    if (!Number.isNaN(ms)) {
      return ms;
    }
  }
  throw new ToolError(`invalid time "${truncate(v, 40)}": use now, now-<n><s|m|h|d|w> or RFC3339`);
}

/** O período na tela. Ao contrário do modelo, o endereço pode usar "now/d" ou epoch em ms. */
export function screenRange(screen: Screen | undefined): TimeRange | undefined {
  if (!screen?.from || !screen.to) {
    return undefined;
  }
  const bound = (v: string) => (/^\d{10,}$/.test(v) ? dateTime(Number(v)) : v);
  const range = rangeUtil.convertRawToRange({ from: bound(screen.from), to: bound(screen.to) });
  return range.from.isValid() && range.to.isValid() && range.from.isBefore(range.to) ? range : undefined;
}

/**
 * Lê e limita um período; retorna strings de epoch em ms.
 * Sem from e to, usa o fim do período na tela.
 */
export function timeRange(
  args: Args,
  maxHours: number,
  now = Date.now(),
  screen?: Screen
): { from: string; to: string } {
  const seen = args.from || args.to ? undefined : screenRange(screen);
  if (seen) {
    const to = seen.to.valueOf();
    return { from: String(Math.max(seen.from.valueOf(), to - maxHours * HOUR_MS)), to: String(to) };
  }
  const fromMs = parseTime(str(args, 'from', { max: 40 }) || 'now-1h', now);
  const toMs = parseTime(str(args, 'to', { max: 40 }) || 'now', now);
  if (fromMs >= toMs) {
    throw new ToolError('"from" must be before "to"');
  }
  if (toMs - fromMs > maxHours * HOUR_MS) {
    throw new ToolError(`time range is limited to ${maxHours} hours`);
  }
  return { from: String(fromMs), to: String(toMs) };
}
