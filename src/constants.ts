import pluginJson from './plugin.json';

export const PLUGIN_ID = pluginJson.id;
export const PLUGIN_BASE_URL = `/a/${pluginJson.id}`;
export const RESOURCES_URL = `/api/plugins/${pluginJson.id}/resources`;

export enum ROUTES {
  Chat = 'chat',
  Providers = 'providers',
}

/** URL de exemplo mostrada como placeholder; não é traduzível. */
export const OLLAMA_URL_EXAMPLE = 'http://192.168.1.50:11434';
