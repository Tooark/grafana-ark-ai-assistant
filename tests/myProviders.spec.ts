import { randomUUID } from 'node:crypto';
import type { Request } from '@playwright/test';
import { test, expect } from './fixtures';
import { ask, isRoute, isStorage, scriptProvider } from './helpers';
import { testIds } from '../src/components/testIds';
import { ROUTES } from '../src/constants';

const ids = testIds.providers;

test.describe('personal providers', () => {
  // O teste abre a página várias vezes.
  test.describe.configure({ timeout: 120_000 });

  test('a user adds a provider, uses it in the chat and deletes it', async ({ context, gotoPage, page, selectors }) => {
    const [name, key] = [`e2e ${randomUUID()}`, `e2e-key-${randomUUID()}`];
    const mine = page.getByTestId(ids.provider).filter({ hasText: name });
    const requests: Request[] = [];
    page.on('request', (request) => isStorage(request, 'providers') && requests.push(request));
    await scriptProvider(context, []);

    await gotoPage(`/${ROUTES.Providers}`);
    await page.getByTestId(ids.add).click({ timeout: 15000 });
    await page.getByTestId(ids.name).fill(name);
    await page.getByTestId(ids.apiKey).fill(key);
    await page.getByTestId(ids.save).click();
    await expect(mine).toHaveCount(1);

    // Para manter a chave, o backend tem de abrir o texto que o Grafana guardou.
    await gotoPage(`/${ROUTES.Providers}`);
    await mine.getByTestId(ids.edit).click({ timeout: 15000 });
    await expect(page.getByTestId(ids.apiKey)).toBeDisabled();
    await page.getByTestId(ids.name).fill(`${name} renamed`);
    const sealed = page.waitForResponse((res) => isRoute('me/providers/seal')(new URL(res.url())));
    await page.getByTestId(ids.save).click();
    expect((await (await sealed).json()).provider).toMatchObject({ name: `${name} renamed`, hasSecret: true });
    await expect(mine).toContainText('renamed');

    await gotoPage(`/${ROUTES.Chat}`);
    await page.getByTestId(testIds.chat.model).fill('scripted', { timeout: 15000 });
    await page.getByTestId(testIds.chat.model).press('Enter');
    const asked = page.waitForRequest((request) => isRoute('chat')(new URL(request.url())));
    await ask(page, `question ${randomUUID()}`);
    expect((await asked).postDataJSON()).toMatchObject({
      profile: expect.stringMatching(/^personal:provider-\d+$/),
      sealed: expect.stringMatching(/^v1\./),
    });

    const providersPage = await gotoPage(`/${ROUTES.Providers}`);
    await mine.getByTestId(ids.delete).click({ timeout: 15000 });
    await providersPage.getByGrafanaSelector(selectors.pages.ConfirmModal.delete).click();
    await expect(mine).toHaveCount(0);
    await gotoPage(`/${ROUTES.Providers}`);
    // O botão só fica ativo depois que a lista chega.
    await expect(page.getByTestId(ids.add)).toBeEnabled({ timeout: 15000 });
    await expect(mine).toHaveCount(0);

    const sent = requests.map((request) => request.postData() ?? '');
    expect(sent.filter((body) => body.includes(name)).length).toBeGreaterThan(1);
    expect(sent.join()).not.toContain(key);
  });
});
