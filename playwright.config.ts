import type { PluginOptions } from '@grafana/plugin-e2e';
import { defineConfig } from '@playwright/test';
import baseConfig from './.config/playwright.config';

/**
 * Lê as variáveis de ambiente de um arquivo.
 * https://github.com/motdotla/dotenv
 */
// require('dotenv').config();

/**
 * Veja https://playwright.dev/docs/test-configuration.
 */
export default defineConfig<PluginOptions>(baseConfig, {
  // Adicione aqui a sua própria configuração. Para mais informações, veja
  // https://grafana.com/developers/plugin-tools/how-to-guides/extend-configurations#extend-the-playwright-config
});
