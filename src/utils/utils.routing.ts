import { PLUGIN_BASE_URL } from '../constants';

// Prefixa a rota com a URL base do plugin
export function prefixRoute(route: string): string {
  return `${PLUGIN_BASE_URL}/${route}`;
}
