/** list_dashboards e get_dashboard. */
import { config, isFetchError } from '@grafana/runtime';
import { Args, int, str, ToolContext, ToolError, truncate, uid } from './args';
import { get } from './http';
import type { Screen } from '../utils/screen';

/** Mantém um dashboard bem dentro da janela de contexto de um modelo pequeno. */
const MAX_DASHBOARD_CHARS = 7000;
const FALLBACK_LIMIT = 30;
/** Quantos resultados da busca mostram seus painéis, e quantos painéis cada um. */
const PREVIEWED = 3;
const SMALL_DASHBOARD = 12;

// ---- Busca ----

interface SearchHit {
  uid: string;
  title: string;
  url: string;
  tags?: string[];
  folderTitle?: string;
  description?: string;
}

function classicSearch(params: { query?: string; tag?: string; limit: number; dashboardUIDs?: string[] }) {
  return get<SearchHit[]>('/api/search', { type: 'dash-db', ...params });
}

/**
 * Dashboards com título de PAINEL correspondente, o que /api/search não cobre.
 * Esta API ainda não é estável, então qualquer falha, exceto erro de acesso,
 * significa "nenhum painel corresponde" e a busca clássica ainda responde.
 */
async function panelTitleSearch(query: string, tag: string | undefined, limit: number): Promise<SearchHit[]> {
  let uids: string[];
  try {
    const namespace = encodeURIComponent(config.namespace || 'default');
    const res = await get<{ hits?: Array<{ name: string }> }>(
      `/apis/dashboard.grafana.app/v0alpha1/namespaces/${namespace}/search`,
      { type: 'dashboard', panelTitleSearch: true, query, tag, limit }
    );
    uids = (res.hits ?? []).map((h) => h.name);
  } catch (err) {
    if (isFetchError(err) && (err.status === 401 || err.status === 403)) {
      throw err;
    }
    return [];
  }
  if (!uids.length) {
    return [];
  }
  // A API clássica acrescenta títulos de pasta e URLs, e confere o acesso de novo.
  const hits = await classicSearch({ dashboardUIDs: uids, limit });
  return hits.sort((a, b) => uids.indexOf(a.uid) - uids.indexOf(b.uid));
}

async function search(query: string, tag: string, limit: number): Promise<SearchHit[]> {
  const [byTitle, byPanel] = await Promise.all([
    classicSearch({ query: query || undefined, tag: tag || undefined, limit }),
    query ? panelTitleSearch(query, tag || undefined, limit) : [],
  ]);
  const seen = new Set(byTitle.map((h) => h.uid));
  return [...byTitle, ...byPanel.filter((h) => !seen.has(h.uid))].slice(0, limit);
}

/** Busca cada palavra sozinha; dashboards que correspondem a mais palavras vêm primeiro. */
async function searchWords(words: string[], limit: number): Promise<SearchHit[]> {
  const found = new Map<string, { hit: SearchHit; matches: number }>();
  for (const hits of await Promise.all(words.map((w) => search(w, '', limit)))) {
    for (const hit of hits) {
      const entry = found.get(hit.uid) ?? { hit, matches: 0 };
      entry.matches++;
      found.set(hit.uid, entry);
    }
  }
  return Array.from(found.values())
    .sort((a, b) => b.matches - a.matches)
    .slice(0, limit)
    .map((e) => e.hit);
}

/** Minúsculas sem acentos, para que "regiao" encontre "Região". */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function searchWordsOf(text: string): string[] {
  return Array.from(
    new Set(
      fold(text)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length > 2)
    )
  ).slice(0, 25);
}

/** Painéis cujo título ou descrição contém uma palavra, melhores correspondências primeiro. */
function matchPanels(panels: Panel[], words: string[]): Panel[] {
  return panels
    .map((panel) => {
      const text = fold(`${panel.title ?? ''} ${panel.description ?? ''}`);
      return { panel, score: words.filter((w) => text.includes(w)).length };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.panel);
}

/**
 * Acrescenta ids de painéis aos melhores resultados, para que o modelo possa
 * ler um valor logo após a busca em vez de precisar de mais um passo, que
 * modelos pequenos costumam pular.
 */
async function withPanels(hits: SearchHit[], text: string) {
  const words = searchWordsOf(text);
  const details = await Promise.all(
    hits.slice(0, PREVIEWED).map(async (hit, i) => {
      try {
        const { dashboard } = await loadDashboard(hit.uid);
        const all = flattenPanels(dashboard.panels).filter((p) => p.title);
        const matches = matchPanels(all, words);
        const others = all.filter((p) => !matches.includes(p));
        // Dashboards pequenos são mostrados inteiros; os grandes, só onde correspondem.
        const shown = all.length <= SMALL_DASHBOARD || (i === 0 && !matches.length) ? [...matches, ...others] : matches;
        const variables = (dashboard.templating?.list ?? []).slice(0, 8).map(describeVariable);
        return {
          panelCount: all.length,
          panels: shown.slice(0, SMALL_DASHBOARD).map((p) => ({ id: p.id, title: panelTitle(p, dashboard) })),
          variables: variables.length ? variables : undefined,
        };
      } catch {
        return undefined; // o resultado da busca sozinho ainda é útil
      }
    })
  );
  return describeHits(hits).map((h, i) => ({ ...h, ...details[i] }));
}

function describeHits(hits: SearchHit[]) {
  return hits.map((h) => ({
    title: h.title,
    uid: h.uid,
    folder: h.folderTitle ?? 'General',
    tags: h.tags?.length ? h.tags : undefined,
    description: h.description ? truncate(h.description, 160) : undefined,
    url: h.url,
  }));
}

/**
 * Uma lista vazia faz modelos menores concluírem que os dados não existem,
 * muitas vezes depois de terem chutado uma tag. Por isso uma busca sem
 * resultados se amplia passo a passo e diz o que fez.
 */
export async function listDashboards(args: Args, ctx: ToolContext) {
  const query = str(args, 'query', { max: 200 }).trim();
  const tag = str(args, 'tag', { max: 100 }).trim();
  const limit = int(args, 'limit', 20, 1, 50);

  const exact = await search(query, tag, limit);
  if (exact.length || (!query && !tag)) {
    return { dashboards: query ? await withPanels(exact, `${query} ${ctx.question}`) : describeHits(exact) };
  }
  const asked = [query && `"${query}"`, tag && `tag "${tag}"`].filter(Boolean).join(' with ');
  const words = Array.from(new Set(`${query} ${tag}`.split(/[\s,;/]+/).filter((w) => w.length > 2))).slice(0, 5);
  const loose = await searchWords(words, limit);
  if (loose.length) {
    return {
      note: `Nothing matches ${asked} exactly. These match part of it.`,
      dashboards: await withPanels(loose, `${query} ${tag} ${ctx.question}`),
    };
  }
  const all = await classicSearch({ limit: FALLBACK_LIMIT });
  return {
    note:
      `Nothing matches ${asked}. ` +
      (all.length === FALLBACK_LIMIT
        ? `These are the first ${FALLBACK_LIMIT} dashboards; titles may use other words or another language.`
        : 'These are all the dashboards the user can see. Open the one whose title fits the question best.'),
    dashboards: describeHits(all),
  };
}

// ---- Modelo do dashboard ----

export type DatasourceRef = { uid?: string; type?: string } | string | null;

export interface PanelTarget extends Record<string, unknown> {
  refId?: string;
  hide?: boolean;
  datasource?: DatasourceRef;
}

export interface Panel {
  id?: number;
  title?: string;
  type?: string;
  description?: string;
  datasource?: DatasourceRef;
  targets?: PanelTarget[];
  panels?: Panel[];
  interval?: string | null;
  maxDataPoints?: number | null;
  transformations?: Array<{ id: string; options: unknown; disabled?: boolean }>;
  fieldConfig?: {
    defaults?: {
      unit?: string;
      custom?: { thresholdsStyle?: { mode?: string } };
      thresholds?: { mode?: string; steps?: Array<{ color?: string; value?: number | null }> };
    };
  };
  options?: { content?: string };
  libraryPanel?: { uid?: string };
}

export interface Variable {
  name: string;
  label?: string | null;
  type: string;
  query?: unknown;
  regex?: string;
  multi?: boolean;
  includeAll?: boolean;
  allValue?: string | null;
  datasource?: DatasourceRef;
  current?: { text?: unknown; value?: unknown };
  options?: Array<{ text?: unknown; value?: unknown }>;
}

export interface Dashboard {
  title?: string;
  uid?: string;
  description?: string;
  tags?: string[];
  time?: { from?: string; to?: string };
  panels?: Panel[];
  templating?: { list?: Variable[] };
}

export interface LoadedDashboard {
  dashboard: Dashboard;
  meta: { url?: string; folderTitle?: string };
}

/**
 * O Grafana converte schemas de dashboard mais novos para este modelo clássico
 * na leitura, e responde 403 ou 404 quando o usuário não pode ver o dashboard.
 */
export function loadDashboard(id: string): Promise<LoadedDashboard> {
  return get<LoadedDashboard>(`/api/dashboards/uid/${encodeURIComponent(id)}`);
}

/**
 * O dashboard com os valores de variáveis que o usuário selecionou na tela.
 * Eles vêm do endereço da página, nunca do modelo, e o Grafana já executou os
 * painéis com eles, então não precisam de mais nenhuma conferência.
 */
export function withScreenValues(d: Dashboard, screen: Screen | undefined): Dashboard {
  const list = d.templating?.list;
  if (!list || !screen || screen.dashboardUid !== d.uid) {
    return d;
  }
  const variables = list.map((v) => {
    const values = screen.variables[v.name]?.map((x) => (x === 'All' && v.includeAll ? '$__all' : x));
    if (!values || v.type === 'constant') {
      return v;
    }
    const texts = values.map((x) =>
      x === '$__all' ? 'All' : String(v.options?.find((o) => String(o.value) === x)?.text ?? x)
    );
    return { ...v, current: { text: texts.join(', '), value: v.multi || values.length > 1 ? values : values[0] } };
  });
  return { ...d, templating: { ...d.templating, list: variables } };
}

/** Painéis na ordem de exibição, incluindo os que estão dentro de linhas. */
export function flattenPanels(panels: Panel[] = []): Panel[] {
  return panels.flatMap((p) => (p.type === 'row' ? flattenPanels(p.panels) : [p]));
}

export function queryText(target: PanelTarget): string {
  for (const key of ['expr', 'query', 'rawSql', 'rawQuery', 'queryText']) {
    const v = target[key];
    if (typeof v === 'string' && v) {
      return v.replace(/\s+/g, ' ');
    }
  }
  // Targets do TestData não têm string de consulta: descreve o cenário no lugar.
  if (typeof target.scenarioId === 'string' && target.scenarioId) {
    const parts = [`scenario: ${target.scenarioId}`];
    for (const key of ['alias', 'labels', 'stringInput', 'csvContent']) {
      const v = target[key];
      if (typeof v === 'string' && v) {
        parts.push(`${key}: ${v}`);
      }
    }
    return parts.join('; ');
  }
  return '';
}

/** O título como o Grafana o mostra: "CPU - $host" vira "CPU - web1". */
export function panelTitle(p: Panel, d: Dashboard, values?: Record<string, string>): string | undefined {
  const title = p.title?.replace(/\$(\w+)|\$\{(\w+)(?::\w+)?\}/g, (all, a, b) => {
    const name = a ?? b;
    const text = values?.[name] ?? d.templating?.list?.find((v) => v.name === name)?.current?.text;
    return text ? String(text) : all;
  });
  return title || undefined;
}

function describePanel(p: Panel, d: Dashboard, queryChars: number) {
  const queries = (queryChars ? (p.targets ?? []) : [])
    .slice(0, 3)
    .map((t) => truncate(queryText(t), queryChars))
    .filter(Boolean);
  return {
    id: p.id,
    title: panelTitle(p, d),
    type: p.type,
    description: p.description ? truncate(p.description, 120) : undefined,
    queries: queries.length ? queries : undefined,
  };
}

function describeVariable(v: Variable) {
  const text = v.current?.text;
  const options = (v.options ?? []).map((o) => String(o.value ?? '')).filter((x) => x && x !== '$__all');
  return {
    name: v.name,
    label: v.label || undefined,
    current: Array.isArray(text) ? text.join(',') : text ? String(text) : undefined,
    options: options.length ? options.slice(0, 20) : undefined,
  };
}

export async function getDashboard(args: Args, { screen }: ToolContext) {
  const id = uid(args, 'uid');
  const filter = str(args, 'panelSearch', { max: 100 }).trim();
  const { dashboard, meta } = await loadDashboard(id);
  const d = withScreenValues(dashboard, screen);
  const seen = screen?.dashboardUid === id && screen.from ? `${screen.from} to ${screen.to}` : undefined;
  const all = flattenPanels(d.panels);
  let panels = all;
  let note: string | undefined;
  if (filter) {
    const matches = matchPanels(all, searchWordsOf(filter));
    if (matches.length) {
      panels = matches;
    } else {
      note = `No panel title contains "${filter}"; showing every panel. Titles may be in another language.`;
    }
  }
  const build = (count: number, queryChars: number) => ({
    title: d.title,
    uid: d.uid,
    url: meta?.url,
    folder: meta?.folderTitle,
    description: d.description ? truncate(d.description, 500) : undefined,
    timeRange: seen ?? (d.time?.from ? `${d.time.from} to ${d.time.to}` : undefined),
    variables: (d.templating?.list ?? []).slice(0, 20).map(describeVariable),
    panelCount: all.length,
    note:
      count < panels.length
        ? `Only ${count} of ${panels.length} panels are shown. Call again with panelSearch to find others.`
        : note,
    panels: panels.slice(0, count).map((p) => describePanel(p, d, queryChars)),
  });
  // Dashboards grandes: encurta as consultas, depois as descarta, depois lista menos painéis.
  for (const queryChars of [400, 150, 0]) {
    const out = build(panels.length, queryChars);
    if (JSON.stringify(out).length <= MAX_DASHBOARD_CHARS) {
      return out;
    }
  }
  let count = panels.length;
  while (count > 5 && JSON.stringify(build(count, 0)).length > MAX_DASHBOARD_CHARS) {
    count = Math.floor(count * 0.8);
  }
  return build(count, 0);
}

export function findPanel(d: Dashboard, panelId: number): Panel {
  const panels = flattenPanels(d.panels);
  const panel = panels.find((p) => p.id === panelId);
  if (!panel) {
    const known = panels.slice(0, 40).map((p) => `${p.id} (${truncate(p.title || p.type || '', 40)})`);
    throw new ToolError(`panel ${panelId} does not exist in this dashboard; the panels are: ${known.join(', ')}`);
  }
  return panel;
}
