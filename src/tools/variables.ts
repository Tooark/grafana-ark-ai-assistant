/** Resolve as variáveis do dashboard do jeito que abrir o dashboard resolveria. */
import { MetricFindValue, ScopedVars, stringToJsRegex, TimeRange } from '@grafana/data';
import { getDataSourceSrv, getTemplateSrv } from '@grafana/runtime';
import { ToolError, truncate } from './args';
import { Variable } from './dashboards';

const ALL = '$__all';
/** O texto que o Grafana dá ao valor "todos" de uma variável. É dado do dashboard, não texto da interface. */
const ALL_TEXT = 'All';

/**
 * Os valores que o modelo fornece vão parar dentro da consulta do painel, e
 * algumas fontes de dados os colam no SQL como estão. Por isso um valor
 * precisa ser uma das opções da própria variável ou, quando as opções são
 * desconhecidas, não conter nada que possa mudar o sentido de uma consulta:
 * nenhum espaço (o SQL precisa de um para acrescentar uma cláusula), nenhuma
 * aspa, parêntese ou operador, nenhum comentário (--) e nenhum // de URL.
 */
const PLAIN_VALUE = /^(?!.*\/\/)[\p{L}\p{N}_.:/]*(-[\p{L}\p{N}_.:/]+)*-?$/u;
const PLAIN_MAX = 128;

interface Option {
  text: string;
  value: string;
}

function asList(v: unknown): string[] {
  return (Array.isArray(v) ? v : [v]).filter((x) => x !== undefined && x !== null && x !== '').map(String);
}

function applyRegex(options: Option[], regex?: string): Option[] {
  if (!regex) {
    return options;
  }
  let re: RegExp;
  try {
    re = stringToJsRegex(regex);
  } catch {
    return options;
  }
  const exec = (text: string) => {
    re.lastIndex = 0;
    return re.exec(text);
  };
  return options.flatMap((o) => {
    const m = exec(o.text) ?? exec(o.value);
    if (!m) {
      return [];
    }
    const value = m.groups?.value ?? m.groups?.text ?? m[1];
    return value === undefined ? [o] : [{ text: m.groups?.text ?? value, value }];
  });
}

type Formatter = (value: unknown, variable?: unknown) => string;
const FILL_DEPTH = 4;

/**
 * Como a própria fonte de dados escreve um valor dentro de uma consulta: o
 * Prometheus e o Loki escapam e juntam listas com "|", as fontes SQL põem
 * aspas. Não faz parte da API pública das fontes de dados, por isso é
 * opcional: sem ela, vale o formato padrão do Grafana.
 */
function formatterOf(ds: unknown): Formatter | undefined {
  const own = ds as { interpolateQueryExpr?: unknown; interpolateVariable?: unknown };
  const format = own.interpolateQueryExpr ?? own.interpolateVariable;
  if (typeof format !== 'function') {
    return undefined;
  }
  return (value, variable) => {
    // Aqui só uma variável de múltiplos valores (ou "todos") chega como lista.
    const many = Array.isArray(value);
    return format.call(ds, value, { ...(variable as object | undefined), multi: many, includeAll: many });
  };
}

function fillText(text: string, scopedVars: ScopedVars, format: Formatter | undefined): string {
  const srv = getTemplateSrv();
  if (format) {
    try {
      return srv.replace(text, scopedVars, format);
    } catch {
      // A fonte de dados não aceitou o valor assim: segue com o formato padrão.
    }
  }
  return srv.replace(text, scopedVars);
}

/**
 * Põe os valores das variáveis anteriores na consulta de opções de uma
 * variável, como em `label_values(up{job="$job"}, instance)`.
 *
 * Com o dashboard aberto o Grafana conhece as variáveis dele e a fonte de
 * dados faz a troca sozinha. Fora dele (na página de chat) algumas fontes
 * ignoram os `scopedVars` nessa chamada e enviariam "$job" como está: a
 * variável ficaria sem opções e o painel, sem dados. Os valores usados aqui
 * são os já resolvidos, os mesmos que vão para a consulta do painel.
 */
function fillQuery(query: unknown, scopedVars: ScopedVars, format: Formatter | undefined, depth = 0): unknown {
  if (typeof query === 'string') {
    return fillText(query, scopedVars, format);
  }
  if (!query || typeof query !== 'object' || depth >= FILL_DEPTH) {
    return query;
  }
  if (Array.isArray(query)) {
    return query.map((item) => fillQuery(item, scopedVars, format, depth + 1));
  }
  return Object.fromEntries(
    Object.entries(query).map(([key, value]) => [key, fillQuery(value, scopedVars, format, depth + 1)])
  );
}

async function queryOptions(v: Variable, scopedVars: ScopedVars, range: TimeRange): Promise<Option[]> {
  const ds = await getDataSourceSrv().get(v.datasource ?? null, scopedVars);
  if (!ds.metricFindQuery) {
    return [];
  }
  const known = Object.keys(scopedVars).length > 0;
  const format = formatterOf(ds);
  const run = (query: unknown): Promise<MetricFindValue[]> =>
    ds.metricFindQuery!(known ? fillQuery(query, scopedVars, format) : query, {
      scopedVars,
      range,
      variable: { name: v.name },
    });
  const text = (v.query as { query?: unknown } | undefined)?.query;
  let found: MetricFindValue[];
  try {
    found = await run(v.query);
  } catch (err) {
    // Algumas fontes de dados esperam só o texto da consulta.
    if (typeof text !== 'string') {
      throw err;
    }
    found = await run(text);
  }
  return (found ?? []).map((o) => ({ text: String(o.text), value: String(o.value ?? o.text) }));
}

async function optionsOf(v: Variable, scopedVars: ScopedVars, range: TimeRange): Promise<Option[]> {
  const saved = (v.options ?? [])
    .map((o) => ({ text: String(o.text ?? o.value ?? ''), value: String(o.value ?? '') }))
    .filter((o) => o.value && o.value !== ALL);
  if (v.type === 'query') {
    try {
      const live = applyRegex(await queryOptions(v, scopedVars, range), v.regex);
      return live.length ? live : saved;
    } catch {
      return saved;
    }
  }
  if (v.type === 'datasource') {
    const list = getDataSourceSrv()
      .getList({})
      .filter((d) => d.type === v.query)
      // A fonte de dados padrão primeiro: é a que o Grafana selecionaria.
      .sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)))
      .map((d) => ({ text: d.name, value: d.uid }));
    return applyRegex(list, v.regex);
  }
  if (v.type === 'custom' && !saved.length && typeof v.query === 'string') {
    return v.query.split(',').map((item) => {
      const [text, value] = item.split(' : ').map((x) => x.trim());
      return { text, value: value ?? text };
    });
  }
  return saved;
}

/** Mapeia o que o modelo pediu para valores reais de opção. */
function pick(v: Variable, wanted: string, options: Option[]): string[] {
  const parts = v.multi ? wanted.split(',').map((x) => x.trim()) : [wanted];
  return parts.map((part) => {
    const lower = part.toLowerCase();
    const option = options.find((o) => o.value.toLowerCase() === lower || o.text.toLowerCase() === lower);
    if (option) {
      return option.value;
    }
    if (options.length) {
      const known = options.slice(0, 30).map((o) => o.text);
      throw new ToolError(
        `"${truncate(part, 60)}" is not a value of variable ${v.name}; use one of: ${known.join(', ')}`
      );
    }
    if (part.length > PLAIN_MAX || !PLAIN_VALUE.test(part)) {
      throw new ToolError(`the value for variable ${v.name} has characters that are not allowed`);
    }
    return part;
  });
}

export interface ResolvedVariables {
  scopedVars: ScopedVars;
  /** O que foi usado, para dizer ao modelo (e ao usuário) qual host, job, … */
  used: Record<string, string>;
}

/**
 * Variáveis podem depender das anteriores, então são resolvidas em ordem. As
 * opções só são consultadas quando o valor salvo não basta.
 */
export async function resolveVariables(
  variables: Variable[],
  overrides: Record<string, string>,
  range: TimeRange
): Promise<ResolvedVariables> {
  const names = variables.map((v) => v.name);
  const unknown = Object.keys(overrides).filter((name) => !names.includes(name));
  if (unknown.length) {
    throw new ToolError(
      `the dashboard has no variable ${unknown.join(', ')}; ` +
        (names.length ? `its variables are: ${names.join(', ')}` : 'it has no variables at all')
    );
  }
  const scopedVars: ScopedVars = {};
  const used: Record<string, string> = {};
  for (const v of variables) {
    if (['adhoc', 'groupby', 'switch'].includes(v.type)) {
      continue;
    }
    const wanted = overrides[v.name];
    const saved = asList(v.current?.value);
    const isAll = wanted ? Boolean(v.includeAll) && /^(all|\$__all)$/i.test(wanted) : saved.includes(ALL);
    let values: string[];
    if (v.type === 'constant') {
      if (wanted) {
        throw new ToolError(`variable ${v.name} is fixed and cannot be changed`);
      }
      values = saved.length ? saved : asList(v.query);
    } else if (isAll && v.allValue) {
      scopedVars[v.name] = { text: ALL_TEXT, value: v.allValue };
      used[v.name] = ALL_TEXT;
      continue;
    } else if (wanted && !isAll) {
      values = pick(v, wanted, await optionsOf(v, scopedVars, range));
    } else if (isAll || !saved.length || (v.type === 'datasource' && saved[0] === 'default')) {
      const options = (await optionsOf(v, scopedVars, range)).map((o) => o.value);
      values = isAll ? options : options.slice(0, 1);
    } else {
      values = saved;
    }
    if (v.type === 'interval' && values[0]?.startsWith('$__auto')) {
      values = ['5m'];
    }
    // As fontes de dados põem aspas nas listas ou as juntam por conta própria,
    // então uma variável de múltiplos valores precisa continuar sendo uma lista
    // mesmo quando tem um só valor.
    scopedVars[v.name] = { text: values.join(', '), value: v.multi || isAll ? values : (values[0] ?? '') };
    used[v.name] = isAll ? `All (${values.length})` : truncate(values.join(', '), 200);
  }
  return { scopedVars, used };
}
