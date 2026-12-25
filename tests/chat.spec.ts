import { test, expect } from './fixtures';
import { scriptProvider } from './helpers';
import { testIds } from '../src/components/testIds';
import { ROUTES } from '../src/constants';

// Quem responde é o roteiro de dev/demo/ai.mjs; as ferramentas, a sessão e os dados são os de verdade.
test('the chat reads a panel and answers with its value', async ({ gotoPage, page }) => {
  await gotoPage(`/${ROUTES.Chat}`);
  await page.getByTestId(testIds.chat.input).fill('Is any disk almost full?');
  await page.getByTestId(testIds.chat.send).click();
  await expect(page.getByText('db1 /var/lib/postgresql: 93.0%').first()).toBeVisible({ timeout: 30000 });
});

// O estilo global do Grafana tira o recuo das listas, e cada versão dele pode mudar isso.
test('the markers of a list stay inside the answer', async ({ gotoPage, page }) => {
  await scriptProvider(page.context());
  await gotoPage(`/${ROUTES.Chat}`);
  // O provider de mentira repete a pergunta, e na resposta ela é Markdown.
  const question = 'the steps:\n\n- first step\n- second step\n\n1. third step';
  await page.getByTestId(testIds.chat.input).fill(question, { timeout: 15000 });
  await page.getByTestId(testIds.chat.send).click();
  const lists = page.getByTestId(testIds.chat.messages).getByRole('list');
  await expect(lists).toHaveCount(2);
  for (const list of await lists.all()) {
    await expect(list).not.toHaveCSS('padding-left', '0px');
  }
});

// O estilo global do Grafana aumenta e afina o texto citado.
test('a quoted text has the same letter as the rest of the answer', async ({ gotoPage, page }) => {
  await scriptProvider(page.context());
  await gotoPage(`/${ROUTES.Chat}`);
  const question = 'the note:\n\n> quoted text';
  await page.getByTestId(testIds.chat.input).fill(question, { timeout: 15000 });
  await page.getByTestId(testIds.chat.send).click();
  const quoted = page.getByTestId(testIds.chat.messages).getByRole('blockquote').getByText('quoted text');
  await expect(quoted).toBeVisible();
  const [quote, answer] = await quoted.evaluate((paragraph) =>
    [paragraph, paragraph.closest('blockquote')!.parentElement!].map((element) => {
      const { fontSize, fontWeight, lineHeight } = getComputedStyle(element);
      return { fontSize, fontWeight, lineHeight };
    })
  );
  expect(quote).toEqual(answer);
});
