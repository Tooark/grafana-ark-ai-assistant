import { randomUUID } from 'node:crypto';
import type { Page, Request } from '@playwright/test';
import { test, expect } from './fixtures';
import { answerTo, ask, isStorage, scriptProvider } from './helpers';
import { testIds } from '../src/components/testIds';
import { ROUTES } from '../src/constants';

/** O Grafana confirmou que guardou as mensagens de uma conversa. */
const messagesSaved = (page: Page) =>
  page.waitForResponse(
    (res) =>
      isStorage(res.request(), 'conversation-') && res.ok() && Boolean(res.request().postData()?.includes('"messages"'))
  );

/** Pergunta e liga "Salvar conversa". */
async function startSaved(page: Page, question: string) {
  await ask(page, question);
  const saved = messagesSaved(page);
  await page.getByTestId(testIds.chat.save).check({ force: true });
  await saved;
}

/** Abre o histórico e devolve as conversas que começam com uma pergunta. */
async function inHistory(page: Page, question: string) {
  await page.getByTestId(testIds.chat.showHistory).click({ timeout: 15000 });
  return page.getByTestId(testIds.chat.conversation).filter({ hasText: question });
}

async function deleteConversation(page: Page, question: string) {
  const found = page.getByTestId(testIds.chat.conversation).filter({ hasText: question });
  const left = (await found.count()) - 1;
  await found.first().getByTestId(testIds.chat.deleteConversation).click();
  await page.getByTestId(testIds.chat.confirmDelete).click();
  await expect(found).toHaveCount(left);
}

test.describe('saved conversations', () => {
  // Cada teste abre a página várias vezes.
  test.describe.configure({ timeout: 120_000 });

  test('a conversation is kept, sealed, until its user deletes it', async ({ context, gotoPage, page }) => {
    const question = `e2e ${randomUUID()}`;
    const requests: Request[] = [];
    page.on('request', (request) => isStorage(request, 'conversation') && requests.push(request));
    await scriptProvider(context);

    await gotoPage(`/${ROUTES.Chat}`);
    await ask(page, `${question} not saved yet`);
    expect(requests).toHaveLength(0);
    await gotoPage(`/${ROUTES.Chat}`);
    await startSaved(page, question);

    // Depois de recarregar a página, só resta o que está no Grafana.
    await gotoPage(`/${ROUTES.Chat}`);
    const found = await inHistory(page, question);
    await expect(found).toHaveCount(1);
    await found.getByTestId(testIds.chat.openConversation).click();
    await expect(page.getByText(answerTo(question))).toBeVisible();

    await gotoPage(`/${ROUTES.Chat}`);
    await expect(await inHistory(page, question)).toHaveCount(1);
    await deleteConversation(page, question);
    await gotoPage(`/${ROUTES.Chat}`);
    await expect(await inHistory(page, question)).toHaveCount(0);

    for (const request of requests) {
      // O Grafana recusa um pedido cuja organização não é a da página.
      expect(request.headers()['x-grafana-org-id']).toBeTruthy();
      expect(request.postData() ?? '').not.toContain(question);
    }
  });

  test('two windows with the same conversation never overwrite each other', async ({ context, gotoPage, page }) => {
    const [question, here, there] = ['first', 'here', 'there'].map((name) => `${name} ${randomUUID()}`);
    await scriptProvider(context);
    await gotoPage(`/${ROUTES.Chat}`);
    await startSaved(page, question);

    const other = await context.newPage();
    await other.goto(page.url());
    await (await inHistory(other, question)).getByTestId(testIds.chat.openConversation).click();
    let saved = messagesSaved(other);
    await ask(other, there);
    await saved;

    // Esta janela não sabe da pergunta feita na outra: o que ela salva vira outra conversa.
    saved = messagesSaved(page);
    await ask(page, here);
    await saved;

    await gotoPage(`/${ROUTES.Chat}`);
    for (const [mine, theirs] of [
      [here, there],
      [there, here],
    ]) {
      // A última salva vem primeiro.
      const found = await inHistory(page, question);
      await expect(found).toHaveCount(2);
      await found
        .nth(mine === here ? 0 : 1)
        .getByTestId(testIds.chat.openConversation)
        .click();
      await expect(page.getByText(answerTo(question))).toBeVisible();
      await expect(page.getByText(answerTo(mine))).toBeVisible();
      await expect(page.getByText(answerTo(theirs))).toHaveCount(0);
    }

    await expect(await inHistory(page, question)).toHaveCount(2);
    await deleteConversation(page, question);
    await deleteConversation(page, question);
  });
});
