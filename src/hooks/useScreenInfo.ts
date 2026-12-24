import { useEffect, useState } from 'react';
import { flattenPanels, loadDashboard, LoadedDashboard, panelTitle, withScreenValues } from '../tools/dashboards';
import { Screen } from '../utils/screen';

export interface ScreenInfo {
  dashboard: string;
  panel?: string;
}

/**
 * Nomes do que está na tela, para que o usuário veja sobre o que será a
 * pergunta. Undefined quando o dashboard não pode ser lido: nesse caso a
 * pergunta é enviada sem isso.
 */
export function useScreenInfo(screen: Screen | undefined): ScreenInfo | undefined {
  const [loaded, setLoaded] = useState<{ uid: string; data?: LoadedDashboard }>();
  const uid = screen?.dashboardUid;

  useEffect(() => {
    if (!uid) {
      return;
    }
    let cancelled = false;
    loadDashboard(uid)
      .then((data) => !cancelled && setLoaded({ uid, data }))
      .catch(() => !cancelled && setLoaded({ uid }));
    return () => {
      cancelled = true;
    };
  }, [uid]);

  if (!screen || loaded?.uid !== uid || !loaded?.data) {
    return undefined;
  }
  const dashboard = withScreenValues(loaded.data.dashboard, screen);
  const panel = flattenPanels(dashboard.panels).find((p) => p.id === screen.panelId);
  return {
    dashboard: dashboard.title ?? screen.dashboardUid,
    panel: screen.panelId ? (panel && panelTitle(panel, dashboard)) || `#${screen.panelId}` : undefined,
  };
}
