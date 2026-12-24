import { getBackendSrv, isFetchError } from '@grafana/runtime';
import { RESOURCES_URL } from '../constants';
import { backendErrorText, noAnswerText, tooLargeText } from './errorText';
import {
  ChatResponse,
  ConversationHeader,
  Message,
  Model,
  PersonalInput,
  PersonalProfile,
  ProfileView,
  ProviderKind,
  SealedConversation,
  UserSettings,
} from '../types';

/** Erro com uma mensagem que é seguro mostrar ao usuário. */
export class ApiError extends Error {
  constructor(
    message: string,
    public status?: number
  ) {
    super(message);
  }
}

export function errorMessage(err: unknown): string {
  if (isFetchError(err)) {
    const data = err.data as { error?: string; message?: string; response?: string } | undefined;
    // O Grafana só preenche response quando o corpo não é JSON: quem respondeu foi um proxy na frente dele.
    const byProxy = data?.response !== undefined;
    if (byProxy && err.status === 413) {
      return tooLargeText();
    }
    if (byProxy && [502, 503, 504].includes(err.status)) {
      return noAnswerText();
    }
    return backendErrorText(err.status, data?.error || data?.message || err.statusText || `HTTP ${err.status}`);
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

/** Chama um resource do backend. Abortar o signal cancela a requisição HTTP. */
function request<T>(method: string, path: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError('cancelled'));
      return;
    }
    const sub = getBackendSrv()
      .fetch<T>({
        url: `${RESOURCES_URL}/${path}`,
        method,
        data,
        showErrorAlert: false,
        showSuccessAlert: false,
      })
      .subscribe({
        next: ({ data: answer }) =>
          // O backend só responde JSON: um texto é uma página de um proxy, como a de entrada dele.
          typeof answer === 'object' ? resolve(answer) : reject(new ApiError(noAnswerText())),
        error: (err) =>
          reject(isFetchError(err) ? new ApiError(errorMessage(err), err.status) : new ApiError(noAnswerText())),
      });
    signal?.addEventListener(
      'abort',
      () => {
        sub.unsubscribe();
        reject(new ApiError('cancelled'));
      },
      { once: true }
    );
  });
}

export const api = {
  settings: () => request<UserSettings>('GET', 'settings'),
  providers: async () => (await request<{ providers: ProfileView[] }>('GET', 'providers')).providers,
  models: async (profile: string, sealed?: string) =>
    (await request<{ models: Model[] }>('POST', 'models', { profile, sealed })).models,
  chat: (
    body: {
      profile: string;
      /** Só de um provider pessoal. */
      sealed?: string;
      model: string;
      messages: Message[];
      useTools: boolean;
      datasourceTypes?: string[];
      screen?: { dashboardUid: string; panelId?: number };
    },
    signal?: AbortSignal
  ) => request<ChatResponse>('POST', 'chat', body, signal),

  // O backend só sela e abre as conversas. Quem as grava e lê é services/conversations.ts.
  sealConversation: (body: { id: string; title: string; dashboards: number; messages: Message[] }) =>
    request<SealedConversation>('POST', 'me/conversations/seal', body),
  /** Recebe os cabeçalhos selados pelo ID da conversa. */
  openHeaders: (headers: Record<string, string>) =>
    request<{ login: string; conversations: ConversationHeader[] }>('POST', 'me/conversations/open-headers', {
      headers,
    }),
  openMessages: async (id: string, messages: string) =>
    (await request<{ messages: Message[] }>('POST', 'me/conversations/open-messages', { id, messages })).messages,

  // O mesmo vale para os providers pessoais, em services/personalProviders.ts.
  sealPersonal: (body: PersonalInput & { id: string; sealed?: string }) =>
    request<{ login: string; provider: PersonalProfile }>('POST', 'me/providers/seal', body),
  testPersonal: (id: string, sealed: string) =>
    request<{ ok: boolean; modelCount?: number; error?: string }>('POST', 'me/providers/test', { id, sealed }),
  testGlobal: (id: string) =>
    request<{ ok: boolean; modelCount?: number; error?: string }>(
      'POST',
      `admin/providers/${encodeURIComponent(id)}/test`
    ),
  /**
   * Lista os modelos de um provider em edição (admin). Uma chave armazenada só é reutilizada se o
   * tipo e a URL não mudaram.
   */
  previewGlobal: async (body: ModelPreviewInput, signal?: AbortSignal) =>
    (await request<{ models: Model[] }>('POST', 'admin/models/preview', body, signal)).models,
  /** Lista os modelos de um provider pessoal em edição. */
  previewPersonal: async (body: ModelPreviewInput, signal?: AbortSignal) =>
    (await request<{ models: Model[] }>('POST', 'me/models/preview', body, signal)).models,
};

export interface ModelPreviewInput {
  kind: ProviderKind;
  baseUrl?: string;
  apiKey?: string;
  /** Provider salvo cuja chave armazenada pode ser reutilizada. */
  id?: string;
  /** O texto selado dele, quando é um provider pessoal. */
  sealed?: string;
}
