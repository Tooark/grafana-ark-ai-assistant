// Tipos que espelham a API do backend em Go (pkg/plugin, pkg/llm, pkg/chat, pkg/history).
import type { DashboardChange } from './tools/changes';
import type { DashboardDraft } from './tools/createDashboard';

export type ProviderKind = 'anthropic' | 'openai' | 'gemini' | 'openrouter' | 'ollama';

export const PROVIDER_KINDS: ProviderKind[] = ['anthropic', 'openai', 'gemini', 'openrouter', 'ollama'];

export const KIND_LABELS: Record<ProviderKind, string> = {
  anthropic: 'Anthropic Claude',
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
};

export interface ToolLink {
  kind: 'alert' | 'logs' | 'trace';
  url: string;
}

export type Role = 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
  /** Dados opacos do provider; devem ser devolvidos sem alteração. */
  providerMeta?: unknown;
}

export interface Message {
  role: Role;
  content?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  /** Só para exibição: nunca é devolvido (veja toWire em useChat). */
  unverifiedValues?: string[];
  /** Só para exibição: páginas do Grafana por trás de um resultado de ferramenta. */
  links?: ToolLink[];
  /** Só para exibição: um dashboard preparado para o usuário confirmar. */
  draft?: DashboardDraft;
  /** Só para exibição: o dashboard que o usuário criou a partir do rascunho. */
  created?: LinkedDashboard;
  /** Só para exibição: uma mudança em um dashboard existente, preparada para o usuário confirmar. */
  change?: DashboardChange;
  /** Só para exibição: a versão que o dashboard recebeu quando o usuário aplicou a mudança. */
  applied?: AppliedChange;
}

/** Uma mudança que o usuário aplicou a um dashboard existente. */
export interface AppliedChange {
  uid: string;
  title: string;
  version: number;
}

/** Um dashboard criado a partir de uma conversa. */
export interface LinkedDashboard {
  uid: string;
  title: string;
  /** A versão com que foi criado; uma maior significa que foi editado. */
  version?: number;
}

/** Uma conversa salva sem as mensagens (history.Header). */
export interface ConversationHeader {
  id: string;
  title: string;
  updatedAt: string;
  /** Quantos dashboards foram criados nela. */
  dashboards: number;
  /** O backend não a abre mais, e o resto deste objeto falta: só pode ser excluída. */
  unreadable?: boolean;
}

/** Uma conversa selada pelo backend para o usuário que a enviou. */
export interface SealedConversation {
  /** O login desse usuário. */
  login: string;
  header: ConversationHeader;
  sealedHeader: string;
  sealedMessages: string;
}

export interface ToolDecision extends ToolCall {
  allowed: boolean;
  reason?: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface ChatResponse {
  message: Message;
  toolCalls: ToolDecision[];
  usage: Usage;
  stopReason?: string;
  toolsOffered: string[];
  toolLimitReached?: boolean;
  /** Medições na resposta que nenhuma ferramenta retornou nem a aritmética sobre os valores delas explica. */
  unverifiedValues?: string[];
}

export interface ProfileView {
  ref: string;
  scope: 'global' | 'personal';
  name: string;
  kind: ProviderKind;
  defaultModel?: string;
  allowedModels?: string[];
  /** Só de um provider pessoal: o que o backend precisa receber para usá-lo. */
  sealed?: string;
}

export interface Model {
  id: string;
  name?: string;
}

/** Um provider do próprio usuário, como fica no armazenamento dele no Grafana. */
export interface PersonalProfile {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl?: string;
  defaultModel?: string;
  hasSecret: boolean;
  /** O tipo, a URL e a chave de API, selados pelo backend. É só isto que ele usa. */
  sealed: string;
}

export interface PersonalInput {
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  defaultModel: string;
  /** Omitido mantém a chave armazenada; '' a remove. */
  apiKey?: string;
}

export interface Limits {
  requestsPerMinute?: number;
  maxConcurrent?: number;
  maxOutputTokens?: number;
  maxToolRounds?: number;
  requestTimeoutSeconds?: number;
  ollamaContextTokens?: number;
  maxSavedConversations?: number;
}

export type OrgRole = 'Viewer' | 'Editor' | 'Admin';

export interface ToolInfo {
  name: string;
  sharesData: boolean;
  enabled: boolean;
  /** O menor papel na organização que recebe a ferramenta. */
  minRole: OrgRole;
  /** Se o usuário que pergunta a recebe: está habilitada, e o papel dele é alto o bastante. */
  allowed: boolean;
}

export interface UserSettings {
  /** Quem está na sessão agora, que pode não ser mais quem abriu a página. */
  login: string;
  isAdmin: boolean;
  /** Se o administrador permite providers pessoais. */
  personalProvidersEnabled: boolean;
  /** Os únicos endereços que um Ollama pessoal pode ter. */
  ollamaAllowedHosts?: string[];
  /** Por que a chave de armazenamento não pode ser usada; só para administradores. */
  storageError?: string;
  allowDataToCloud: boolean;
  tools: ToolInfo[];
  limits: Limits;
  kinds: ProviderKind[];
  /** Se o administrador permite salvar conversas. */
  historyEnabled?: boolean;
  /** Se há uma chave de armazenamento, sem a qual nada é salvo nem aberto. */
  storageReady?: boolean;
  /** Identifica essa chave: é a segunda parte de tudo o que foi selado com ela. */
  storageKeyId?: string;
  configError?: string;
  providerKeysConfigured?: Record<string, boolean>;
}

// jsonData do plugin (pkg/config.Settings).
export interface GlobalProvider {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl?: string;
  defaultModel?: string;
  allowedModels?: string[];
  enabled: boolean;
  minRole?: OrgRole;
}

export interface AppSettings {
  providers?: GlobalProvider[];
  /** O maior número usado em um ID "provider-<n>", para que nenhum ID seja dado duas vezes. */
  providerSeq?: number;
  personalProvidersEnabled?: boolean;
  /** Se os usuários podem salvar conversas. Permitido quando ausente. */
  savedConversations?: boolean;
  ollamaAllowedHosts?: string[];
  /** Se já houve uma chave de armazenamento. Se ela falta agora, o Grafana pode só não conseguir lê-la. */
  storageKeyCreated?: boolean;
  enabledTools?: string[];
  /** O menor papel na organização que recebe uma ferramenta, pelo nome dela. Ausente: o padrão da ferramenta. */
  toolMinRoles?: Record<string, OrgRole>;
  allowDataToCloud?: boolean;
  /** Notas sobre este ambiente para o prompt de sistema. */
  instructions?: string;
  /** Só em instâncias de teste: habilita GET /whoami. Mantido como está ao salvar. */
  diagnostics?: boolean;
  limits?: Limits;
}
