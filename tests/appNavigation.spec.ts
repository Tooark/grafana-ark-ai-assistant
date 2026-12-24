import { test, expect } from './fixtures';
import { testIds } from '../src/components/testIds';
import { ROUTES } from '../src/constants';

// A primeira visita carrega chunks lazy e, depois de uma mudança nas
// configurações, uma nova instância do plugin: dê mais que os 5 s padrão.
test.describe('navigating app', () => {
  test('chat page renders', async ({ gotoPage, page }) => {
    await gotoPage(`/${ROUTES.Chat}`);
    // Com um provider, o chat é renderizado; sem nenhum, uma chamada para ação.
    await expect(page.getByTestId(testIds.chat.container).or(page.getByTestId(testIds.chat.empty))).toBeVisible({
      timeout: 15000,
    });
  });

  test('my providers page renders', async ({ gotoPage, page }) => {
    await gotoPage(`/${ROUTES.Providers}`);
    await expect(page.getByTestId(testIds.providers.container)).toBeVisible({ timeout: 15000 });
  });
});
