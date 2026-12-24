#!/usr/bin/env node
/**
 * Provider de demonstração, SEM modelo de IA: fala a API do Ollama (GET
 * /api/tags, POST /api/show e POST /api/chat) e segue um roteiro. As palavras da pergunta
 * escolhem as ferramentas, e a resposta usa só o que elas retornaram.
 *
 * Com ele, `docker compose up` mostra o plugin funcionando sem chave, sem conta
 * e sem internet. O resto é real: as ferramentas, a sessão do usuário, os dados
 * e as conferências do backend. Para uma conversa livre, use um provider de
 * verdade (veja "Try it" no CONTRIBUTING.md).
 *
 * Ambiente: PORT (padrão 11434).
 */
import { createServer } from 'node:http';
import { isDeepStrictEqual } from 'node:util';

const MODEL = 'scripted-demo';
const PORT = Number(process.env.PORT || 11434);

/** Início da mensagem com que o backend pede a revisão de um rascunho (pkg/chat/chat.go). */
const CHECK = 'Automatic check of your draft';
/** A pasta dos dashboards provisionados, que não podem ser alterados. */
const DEMO_FOLDER = 'Ark AI Assistant demo';

const HELP = `This demo has no AI model: it follows a script, so it only understands questions like these.

- Which dashboards can I access?
- Is any disk almost full?
- What is the error rate of the checkout?
- Which alerts are firing?
- Why is the checkout failing?
- Which data sources are available to me?
- Query Prometheus: how many orders per minute?
- Show me the last error logs.
- Create a dashboard about the checkout.

To ask anything else, add a real AI provider under **My providers**.`;

const FOOTNOTE = '\n\n*Scripted demo answer: no AI model was used.*';

// ---- O que aconteceu desde a última pergunta ----

function readTurn({ messages = [], tools = [] }) {
  const at = messages.findLastIndex((m) => m.role === 'user' && !m.content.startsWith(CHECK));
  const since = messages.slice(at + 1);
  const calls = since.flatMap((m) => m.tool_calls ?? []).map((c) => c.function);
  const results = since
    .filter((m) => m.role === 'tool')
    .map((m) => ({
      tool: m.tool_name,
      failed: m.content.startsWith('ERROR: '),
      text: m.content,
      data: parse(m.content),
    }));
  const system = messages.find((m) => m.role === 'system')?.content ?? '';
  return {
    question: messages[at]?.content ?? '',
    // O dashboard aberto na tela do usuário, que o backend põe no prompt de sistema.
    screen: /looking at (?:panel id \d+ of |the )dashboard (?:with )?uid ([\w.-]+?)[.,]? /.exec(system)?.[1],
    offers: (tool) => tools.some((t) => t.function?.name === tool),
    failure: results.find((r) => r.failed),
    all: (tool) => results.filter((r) => r.tool === tool && r.data).map((r) => r.data),
    last: (tool) => results.findLast((r) => r.tool === tool && r.data)?.data,
    // Uma chamada fica na conversa mesmo quando o backend corta o seu resultado para caber na janela de contexto.
    called: (tool) => calls.findLast((c) => c.name === tool)?.arguments,
    isRepeated: (next) => calls.some((c) => isDeepStrictEqual(c, next)),
  };
}

/** O JSON de um resultado, sem o lembrete "NEXT STEP" que vem depois dele. */
function parse(text) {
  try {
    return JSON.parse(text.split('\nNEXT STEP: ')[0]);
  } catch {
    return undefined;
  }
}

const call = (name, args = {}) => ({ name, arguments: args });
const readPanel = (dashboardUid, panel) => call('get_panel_data', { dashboardUid, panelId: panel.id });

// ---- Frases ----

const list = (lines) => lines.map((l) => `- ${l}`).join('\n');
const code = (lines) => `\`\`\`\n${lines.join('\n')}\n\`\`\``;

/** O limite que o valor passou: "green; orange from 2; red from 5" e 12.4 dão "red from 5". */
function passed(value, thresholds) {
  return (thresholds ?? '')
    .split('; ')
    .filter((t) => t.includes(' from ') && parseFloat(value) >= parseFloat(t.split(' from ')[1]))
    .pop();
}

/** As leituras de um painel, cada uma com o limite que passou. */
function readings({ series = [], tables = [], thresholds }) {
  return [
    ...series.map((s) => ({
      // O Prometheus chama de "Value" toda série sem legenda.
      name: s.name === 'Value' && s.labels ? s.labels : s.name,
      value: s.last,
      range: `from ${s.min} to ${s.max} in this period`,
    })),
    ...tables.flatMap((t) => t.rows.map(([name, value]) => ({ name, value }))),
  ].map((r) => ({ ...r, limit: passed(r.value, thresholds) }));
}

function describePanel(data) {
  const title = `**[${data.panel}](${data.url})**`;
  if (data.lines) {
    return `${title}: ${data.lineCount} lines. The last ones:\n${code(data.lines.slice(0, 5))}`;
  }
  const found = readings(data).slice(0, 8);
  if (!found.length) {
    return `${title}: no data in this period.`;
  }
  const lines = found.map(({ name, value, range, limit }) =>
    [`${name}: **${value}**`, range && `, ${range}`, limit && `. Limit passed: ${limit}`].filter(Boolean).join('')
  );
  return `${title}\n${list(lines)}`;
}

function describePanels(panels) {
  const alarming = panels.flatMap((p) =>
    readings(p)
      .filter((r) => r.limit || /fail/i.test(r.value))
      .map((r) => `${p.panel}, ${r.name}: ${r.value}`)
  );
  const first = alarming.length
    ? `Needs attention: ${alarming.join('; ')}.`
    : panels.some((p) => p.thresholds) && 'No value is past the limits of its panel.';
  return [first, ...panels.map(describePanel)].filter(Boolean).join('\n\n');
}

// ---- Roteiros: cada um devolve as próximas chamadas ou a resposta final ----

/** Os painéis que o usuário vê, ou os do dashboard principal. */
function summary(turn) {
  const read = turn.all('get_panel_data');
  if (read.length) {
    return describePanels(read);
  }
  const dashboard = turn.last('get_dashboard');
  if (dashboard) {
    const { uid } = turn.called('get_dashboard');
    const panels = dashboard.panels.filter((p) => p.type !== 'text' && p.type !== 'logs').slice(0, 4);
    return panels.length ? panels.map((p) => readPanel(uid, p)) : `**${dashboard.title}** has no panel with values.`;
  }
  const uid = turn.screen ?? turn.last('list_dashboards')?.dashboards[0]?.uid;
  if (uid) {
    return call('get_dashboard', { uid });
  }
  return turn.last('list_dashboards') ? 'You have no access to any dashboard.' : call('list_dashboards');
}

/** Um valor: acha o painel pelo título e o lê. */
const value = (query, title) => (turn) => {
  // O plugin já leu o painel aberto na tela, que pode ser outro.
  const read = turn.all('get_panel_data').filter(({ panel }) => title.test(panel));
  if (read.length) {
    return describePanels(read);
  }
  const found = turn.last('list_dashboards')?.dashboards;
  if (!found) {
    return call('list_dashboards', { query });
  }
  const opened = turn.all('get_dashboard');
  for (const dashboard of [...found, ...opened]) {
    const panel = dashboard.panels?.find((p) => title.test(p.title));
    if (panel) {
      return readPanel(dashboard.uid, panel);
    }
  }
  // A busca nem sempre mostra os painéis: aí abre os dashboards.
  return found.length && !opened.length
    ? found.slice(0, 5).map((d) => call('get_dashboard', { uid: d.uid }))
    : `No dashboard you can see has a panel about ${query}.`;
};

function dashboards(turn) {
  const found = turn.last('list_dashboards')?.dashboards;
  if (!found) {
    return call('list_dashboards');
  }
  const lines = found.map(
    (d) => `**[${d.title}](${d.url})** (${d.folder})${d.description ? `: ${d.description}` : ''}`
  );
  return lines.length ? `You can open these dashboards:\n${list(lines)}` : 'You have no access to any dashboard.';
}

function dataSources(turn) {
  const found = turn.last('list_datasources');
  return found
    ? `You can query these data sources:\n${list(found.datasources.map((d) => `**${d.name}** (${d.type})`))}`
    : call('list_datasources');
}

function alerts(turn) {
  const found = turn.last('list_alert_rules');
  if (!found) {
    return call('list_alert_rules');
  }
  const count = Object.entries(found.countByState).map(([state, n]) => `${n} ${state}`);
  const lines = found.rules
    .slice(0, 10)
    .map((r) => `**[${r.name}](${r.url})** is ${r.state}${r.summary ? `: ${r.summary}` : ''}`);
  return `${count.join(', ') || 'No alert rules'}.\n${list(lines)}`;
}

function cause(turn) {
  const found = turn.last('investigate');
  if (!found) {
    return call('investigate');
  }
  const { alert, logs, traces, relatedLogs, notes } = found;
  const trace = traces?.[0];
  const root = trace?.errorPath?.at(-1);
  const seen = [
    alert && `Alert: [${alert.name}](${alert.url}) is ${alert.state}. ${alert.summary ?? ''}`,
    logs && `Logs: ${logs.errorLines ?? 0} error lines in \`${logs.selector}\`. ${logs.patterns?.[0]?.last ?? ''}`,
    trace && `Trace ${trace.traceId}: ${trace.errorPath?.join(' → ') ?? trace.request}`,
    relatedLogs && `Same request in the other logs: ${relatedLogs.at(-1)}`,
    notes && `Not read: ${notes.join('; ')}`,
  ];
  const first = root ? `The deepest failure is **${root}**.` : 'The logs and traces do not show a failing call.';
  return `${first}\n\n${list(seen.filter(Boolean))}`;
}

/** Descobre os nomes reais antes de consultar, como o prompt de sistema pede. */
const query = (type, tool, search, args) => (turn) => {
  const result = turn.last(tool);
  if (result) {
    const lines = readings(result).map((r) => `${r.name}: **${r.value}**, ${r.range}`);
    const text = result.lines ? code(result.lines.slice(0, 5)) : list(lines);
    return `Result of \`${args.expr}\`:\n${text || 'no data in this period.'}`;
  }
  const looked = turn.called('list_metrics');
  if (looked) {
    return call(tool, { datasourceUid: looked.datasourceUid, from: 'now-1h', ...args });
  }
  const sources = turn.last('list_datasources')?.datasources;
  const source = sources?.find((d) => d.type === type);
  if (!source) {
    return sources ? `There is no ${type} data source you can query.` : call('list_datasources', { type });
  }
  return call('list_metrics', { datasourceUid: source.uid, ...search });
};

/** Prepara um dashboard com cópias de painéis; quem cria é o usuário, no botão. */
function create(turn) {
  if (turn.called('create_dashboard')) {
    return 'The dashboard **Checkout at a glance** will show the error rate, the orders and the database connections of the checkout. Nothing is saved yet: press the button under this answer to create it in your private folder.';
  }
  const found = turn.last('list_dashboards');
  if (!found) {
    return call('list_dashboards', { query: 'checkout' });
  }
  const source = found.dashboards.find((d) => d.folder === DEMO_FOLDER && d.panels);
  return source
    ? call('create_dashboard', {
        title: 'Checkout at a glance',
        from: 'now-1h',
        panels: source.panels.slice(0, 4).map((p) => ({ dashboardUid: source.uid, panelId: p.id })),
      })
    : 'The checkout dashboard of the demo is not there.';
}

/** Os dashboards provisionados são somente leitura, então altera um que o usuário criou. */
const change = (prepare, done) => (turn) => {
  if (turn.called('add_to_dashboard') ?? turn.called('edit_panel')) {
    return `${done} Nothing changed yet: press the button under this answer to apply it.`;
  }
  const found = turn.last('list_dashboards');
  if (!found) {
    return call('list_dashboards', { query: 'checkout' });
  }
  const own = found.dashboards.find((d) => d.folder !== DEMO_FOLDER && d.panels);
  const source = found.dashboards.find((d) => d.folder === DEMO_FOLDER && d.panels);
  return own && source
    ? prepare(own, source)
    : 'The dashboards of the demo are read-only. Ask me first to create a dashboard about the checkout, and press the button.';
};

const panelLike = (dashboard, title) => dashboard.panels.find((p) => title.test(p.title)) ?? dashboard.panels[0];

const addLogs = change(
  (own, source) =>
    call('add_to_dashboard', {
      dashboardUid: own.uid,
      panels: [{ dashboardUid: source.uid, panelId: panelLike(source, /log/i).id }],
    }),
  'The error logs go to the end of your dashboard.'
);

const editPanel = change(
  (own) => call('edit_panel', { dashboardUid: own.uid, panelId: panelLike(own, /error/i).id, visualization: 'gauge' }),
  'The error rate becomes a gauge.'
);

const orders = query(
  'prometheus',
  'query_prometheus',
  { search: 'shop' },
  { expr: '60 * sum by (result) (rate(shop_orders_total[5m]))' }
);
const errorLogs = query('loki', 'query_loki', {}, { expr: '{level="error"}', limit: 10 });

/** A primeira linha que combina com a pergunta vence: as palavras, a ferramenta que o roteiro usa, e o roteiro. */
const SCRIPTS = [
  [/\badd\b.*\b(panel|logs?|dashboard)\b/i, 'add_to_dashboard', addLogs],
  [/\b(change|turn|set|edit|make)\b.*\b(panel|gauge|title|unit)\b/i, 'edit_panel', editPanel],
  [/\b(create|build|make|new)\b.*\bdashboard\b/i, 'create_dashboard', create],
  [/\b(why|cause|investigate|what happened)\b/i, 'investigate', cause],
  [/\balerts?\b|\bfiring\b/i, 'list_alert_rules', alerts],
  [/\bdata ?sources?\b/i, 'list_datasources', dataSources],
  [/\b(prometheus|promql|metrics?)\b/i, 'query_prometheus', orders],
  [/\b(loki|logql|logs?)\b/i, 'query_loki', errorLogs],
  [/\b(which|what|list|show)\b.*\bdashboards\b/i, 'list_dashboards', dashboards],
  [/\b(this|main) (panel|dashboard)\b|\bsummar/i, 'get_panel_data', summary],
  [/\bdisks?\b|\bvolumes?\b|\bspace\b/i, 'get_panel_data', value('disk', /disk/i)],
  [/\bcpu\b/i, 'get_panel_data', value('CPU', /cpu/i)],
  [/\bmemory\b/i, 'get_panel_data', value('memory', /memory/i)],
  [/\bbackups?\b/i, 'get_panel_data', value('backups', /backup/i)],
  [/\bcosts?\b|\bcloud\b/i, 'get_panel_data', value('cost', /cost/i)],
  [/\berrors?\b|\bfail/i, 'get_panel_data', value('error rate', /error rate/i)],
  [/\blatency\b|\bslow\b|\bduration\b/i, 'get_panel_data', value('duration', /duration/i)],
  [/\bconnections?\b|\bdatabase\b/i, 'get_panel_data', value('connections', /connections/i)],
  [/\borders?\b|\brequests?\b|\btraffic\b/i, 'get_panel_data', value('orders', /orders/i)],
];

function reply(request) {
  const turn = readTurn(request);
  if (turn.failure) {
    return `${turn.failure.tool} answered: ${turn.failure.text.slice('ERROR: '.length)}`;
  }
  const [, tool, script] = SCRIPTS.find(([words]) => words.test(turn.question)) ?? [];
  const next = script ? script(turn) : HELP;
  if (typeof next === 'string') {
    return next;
  }
  // Nenhuma: o limite de rodadas foi atingido, ou as ferramentas estão desligadas no chat.
  if (!request.tools?.length) {
    return 'No Grafana tool is available for the next step of this answer.';
  }
  if (!turn.offers(tool)) {
    return `The tool \`${tool}\` is not available to you. An administrator chooses the tools, and the lowest role that gets each one.`;
  }
  // Pedir a mesma coisa de novo não traz de volta um resultado que foi cortado.
  return [next].flat().some(turn.isRepeated)
    ? 'A result did not fit in the context window of this demo. Press **New conversation** and ask again.'
    : next;
}

/** Uma resposta de /api/chat sem streaming, a única forma que o plugin pede. */
function chat(request) {
  const next = reply(request);
  const message =
    typeof next === 'string'
      ? { role: 'assistant', content: next + FOOTNOTE }
      : { role: 'assistant', content: '', tool_calls: [next].flat().map((fn) => ({ function: fn })) };
  return { model: MODEL, message, done: true, done_reason: 'stop', prompt_eval_count: 0, eval_count: 0 };
}

createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  try {
    if (req.url === '/api/tags') {
      return send(200, { models: [{ name: MODEL, model: MODEL }] });
    }
    if (req.method === 'POST' && req.url === '/api/show') {
      // Nada sobre outro servidor: o "modelo" roda aqui, e pode receber os dados.
      req.resume();
      return send(200, { details: { family: 'demo' }, capabilities: ['tools'] });
    }
    if (req.method !== 'POST' || req.url !== '/api/chat') {
      return send(404, { error: 'not found' });
    }
    let body = '';
    for await (const chunk of req) {
      body += chunk;
    }
    send(200, chat(JSON.parse(body)));
  } catch (err) {
    send(500, { error: `scripted demo provider: ${err.message}` });
  }
}).listen(PORT, () => console.log(`scripted demo provider (no AI model) on port ${PORT}`));
