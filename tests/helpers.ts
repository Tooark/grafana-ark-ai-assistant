import type { BrowserContext, Page, Request } from '@playwright/test';
import { expect } from './fixtures';
import { testIds } from '../src/components/testIds';
import { PLUGIN_ID, RESOURCES_URL } from '../src/constants';

// Só o provider de IA é de mentira. O armazenamento é o do Grafana que está no
// ar, e é o backend do plugin que sela e abre: uma versão do Grafana que mude
// essa API aparece aqui.

export const answerTo = (question: string) => `Answer to ${question}`;

/** Diz se uma URL é a de uma rota do backend do plugin. */
export const isRoute = (path: string) => (url: URL) => url.pathname.endsWith(`${RESOURCES_URL}/${path}`);

const SCRIPTED = { ref: 'global:e2e', scope: 'global', name: 'Scripted', kind: 'ollama', defaultModel: 'scripted' };

/** Responde no lugar do provider de IA, em todas as janelas. globals são os providers globais que o usuário vê. */
export async function scriptProvider(context: BrowserContext, globals = [SCRIPTED]) {
  await context.route(isRoute('providers'), (route) => route.fulfill({ json: { providers: globals } }));
  for (const path of ['models', 'me/models/preview']) {
    await context.route(isRoute(path), (route) => route.fulfill({ json: { models: [{ id: 'scripted' }] } }));
  }
  await context.route(isRoute('chat'), (route) => {
    const { messages } = route.request().postDataJSON();
    return route.fulfill({
      json: {
        message: { role: 'assistant', content: answerTo(messages[messages.length - 1].content) },
        toolCalls: [],
        toolsOffered: [],
        usage: { inputTokens: 1, outputTokens: 1 },
      },
    });
  });
}

/**
 * Um pedido ao armazenamento por usuário, sobre os objetos do plugin cujo nome
 * começa com prefix. O próprio Grafana também usa o armazenamento, para o
 * histórico de páginas.
 */
export const isStorage = (request: Request, prefix: string) =>
  request.url().includes('/apis/userstorage.grafana.app/') &&
  `${decodeURIComponent(request.url())} ${request.postData()}`.includes(`${PLUGIN_ID}.${prefix}`);

export async function ask(page: Page, question: string) {
  // A primeira visita carrega chunks lazy: dê mais que os 5 s padrão.
  await page.getByTestId(testIds.chat.input).fill(question, { timeout: 15000 });
  await page.getByTestId(testIds.chat.send).click();
  await expect(page.getByText(answerTo(question))).toBeVisible();
}
