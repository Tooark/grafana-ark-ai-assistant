import { test, expect } from './fixtures';
import { testIds } from '../src/components/testIds';

// Os seletores usam test IDs para que os testes passem seja qual for o idioma do usuário.
test('admin can save the app configuration', async ({ appConfigPage, page }) => {
  await page.getByTestId(testIds.appConfig.addProvider).click();
  const card = page.getByTestId(testIds.appConfig.provider).last();
  await card.getByTestId(testIds.appConfig.providerName).fill('E2E provider');

  const saveResponse = appConfigPage.waitForSettingsResponse();
  await page.getByTestId(testIds.appConfig.submit).click();
  await expect(saveResponse).toBeOK();
});
