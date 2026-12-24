import React, { Suspense, lazy } from 'react';
import { AppPlugin } from '@grafana/data';
import { initPluginTranslations, t } from '@grafana/i18n';
import { LoadingPlaceholder } from '@grafana/ui';
import { panelMenuLink, sidebarLink } from './assistant/links';
import pluginJson from './plugin.json';
import type { AppConfigProps } from './components/AppConfig/AppConfig';
import type { AppSettings } from './types';

// Carrega src/locales/<language>/<plugin id>.json para o idioma do usuário.
// Idiomas não listados no plugin.json usam os textos padrão em inglês do código.
await initPluginTranslations(pluginJson.id);

const App = lazy(() => import('./components/App/App'));
const LazyAppConfig = lazy(() => import('./components/AppConfig/AppConfig'));

const AppConfig = (props: AppConfigProps) => (
  <Suspense fallback={<LoadingPlaceholder text="" />}>
    <LazyAppConfig {...props} />
  </Suspense>
);

export const plugin = new AppPlugin<AppSettings>()
  .setRootPage(App)
  .addLink(sidebarLink)
  .addLink(panelMenuLink)
  .addConfigPage({
    // As traduções são inicializadas acima, antes de isto rodar.
    // eslint-disable-next-line @grafana/i18n/no-translation-top-level
    title: t('config.page-title', 'Configuration'),
    icon: 'cog',
    body: AppConfig,
    id: 'configuration',
  });
