/**
 * Onde o assistente aparece no Grafana. Este arquivo faz parte do module.js,
 * que o Grafana carrega com todo dashboard: mantenha-o pequeno e carregue a
 * janela em si só no clique.
 */
import { PluginExtensionAddedLinkConfig, PluginExtensionPanelContext, PluginExtensionPoints } from '@grafana/data';
import { t } from '@grafana/i18n';
import type { PanelFocus } from './store';

/** Valores de um painel repetido. Nada mais sai do contexto. */
function focusOf(context: PluginExtensionPanelContext): PanelFocus {
  const variables: Record<string, string[]> = {};
  for (const [name, v] of Object.entries(context.scopedVars ?? {})) {
    if (v && !name.startsWith('__')) {
      variables[name] = [v.value].flat().map(String);
    }
  }
  return { dashboardUid: context.dashboard.uid, panelId: context.id, variables };
}

// Os títulos e as descrições precisam coincidir com o plugin.json, por isso
// são traduzidos em configure().
export const sidebarLink: PluginExtensionAddedLinkConfig = {
  title: 'Ark AI Assistant',
  description: 'Ask about this dashboard',
  targets: [PluginExtensionPoints.DashboardSidebar],
  icon: 'ai-sparkle',
  configure: () => ({ description: t('assistant.link.dashboard', 'Ask about this dashboard') }),
  onClick: async () => {
    const { toggleAssistant } = await import('./mount');
    toggleAssistant();
  },
};

export const panelMenuLink: PluginExtensionAddedLinkConfig<PluginExtensionPanelContext> = {
  title: 'Ask AI about this panel',
  description: 'Ask Ark AI Assistant about this panel',
  targets: [PluginExtensionPoints.DashboardPanelMenu],
  icon: 'ai-sparkle',
  configure: (context) =>
    // Um dashboard que nunca foi salvo não tem nada que as ferramentas possam ler.
    context?.dashboard?.uid && context.id
      ? {
          title: t('assistant.link.panel', 'Ask AI about this panel'),
          description: t('assistant.link.panel-description', 'Ask Ark AI Assistant about this panel'),
        }
      : undefined,
  onClick: async (_, { context }) => {
    if (context) {
      const { openAssistant } = await import('./mount');
      openAssistant(focusOf(context));
    }
  },
};
