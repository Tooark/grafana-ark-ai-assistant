/** list_alert_rules, e as regras de alerta para o investigate. */
import { Args, str, ToolError, truncate } from './args';
import { get } from './http';

export interface AlertRule {
  name: string;
  state?: string;
  health?: string;
  /** A expressão, ou o JSON de todas as consultas quando há várias. */
  query?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  uid?: string;
  alerts?: Array<{ labels?: Record<string, string>; state?: string; activeAt?: string }>;
}

interface RulesResponse {
  data?: { groups?: Array<{ name: string; file?: string; rules?: AlertRule[] }> };
}

/** As regras que este usuário pode ver, com a pasta em que cada uma está. */
export async function fetchRules(): Promise<Array<AlertRule & { folder?: string }>> {
  const resp = await get<RulesResponse>('/api/prometheus/grafana/api/v1/rules');
  return (resp.data?.groups ?? []).flatMap((g) => (g.rules ?? []).map((r) => ({ ...r, folder: g.file })));
}

export const alertUrl = (uid: string) => `/alerting/grafana/${encodeURIComponent(uid)}/view`;

const MAX_RULES = 60;
const ORDER = ['firing', 'pending', 'recovering', 'normal'];

export async function listAlertRules(args: Args) {
  const state = str(args, 'state', { max: 10 }) || 'all';
  if (!['firing', 'pending', 'normal', 'all'].includes(state)) {
    throw new ToolError('state must be firing, pending, normal or all');
  }
  const rules = (await fetchRules()).map((r) => ({
    name: r.name,
    state: r.state === 'inactive' ? 'normal' : (r.state ?? 'unknown'),
    // Só vale mencionar quando a própria regra está quebrada.
    health: r.health && r.health !== 'ok' ? r.health : undefined,
    folder: r.folder,
    labels: r.labels,
    summary: truncate(r.annotations?.summary ?? r.annotations?.description ?? '', 300) || undefined,
    url: r.uid ? alertUrl(r.uid) : undefined,
  }));
  const countByState: Record<string, number> = {};
  for (const r of rules) {
    countByState[r.state] = (countByState[r.state] ?? 0) + 1;
  }
  const shown = rules
    .filter((r) => state === 'all' || r.state === state)
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  return {
    // As contagens cobrem todas as regras, para que "nenhuma disparando" não seja lido como "nenhuma regra".
    totalRules: rules.length,
    countByState,
    note: shown.length > MAX_RULES ? `only ${MAX_RULES} of ${shown.length} rules are shown` : undefined,
    rules: shown.slice(0, MAX_RULES),
  };
}
