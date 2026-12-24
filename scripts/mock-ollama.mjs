#!/usr/bin/env node
/**
 * Servidor Ollama falso e determinístico para desenvolvimento e testes de
 * ponta a ponta. Sem modelo real, sem acesso à rede.
 *
 *  - GET  /api/tags -> um modelo, "mock"
 *  - POST /api/show -> nada sobre outro servidor: o modelo roda neste
 *  - POST /api/chat -> se a última mensagem for um resultado de ferramenta,
 *                      responde "TOOL RESULT: <result>"; senão, pede a
 *                      ferramenta list_dashboards (quando ferramentas foram
 *                      oferecidas) ou ecoa a pergunta.
 *
 * Uso: PORT=11434 node scripts/mock-ollama.mjs
 */
import { createServer } from 'node:http';

const port = Number(process.env.PORT || 11434);

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/api/tags') {
    return send(res, 200, { models: [{ name: 'mock', model: 'mock' }] });
  }
  if (req.method === 'POST' && req.url === '/api/show') {
    req.resume();
    return send(res, 200, { details: { family: 'mock' }, capabilities: ['tools'] });
  }
  if (req.method === 'POST' && req.url === '/api/chat') {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return send(res, 400, { error: 'invalid JSON' });
      }
      const last = body.messages?.[body.messages.length - 1] ?? {};
      const toolNames = (body.tools ?? []).map((t) => t.function?.name);
      let message;
      if (last.role === 'tool') {
        message = { role: 'assistant', content: `TOOL RESULT: ${String(last.content).slice(0, 2000)}` };
      } else if (toolNames.includes('list_dashboards')) {
        message = {
          role: 'assistant',
          content: '',
          tool_calls: [{ function: { name: 'list_dashboards', arguments: { query: 'Ark PoC' } } }],
        };
      } else {
        message = { role: 'assistant', content: `ECHO: ${last.content ?? ''}` };
      }
      console.log(
        `chat: last=${last.role} tools=${toolNames.join(',') || '-'} -> ${message.tool_calls ? 'tool call' : 'text'}`
      );
      send(res, 200, {
        model: body.model,
        message,
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 1,
        eval_count: 1,
      });
    });
    return;
  }
  send(res, 404, { error: 'not found' });
}).listen(port, () => console.log(`mock ollama listening on :${port}`));
