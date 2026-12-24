/**
 * O backend e as ferramentas descrevem falhas em inglês: o backend para o log
 * e para clientes da API, as ferramentas para o modelo. Aqui, as que um
 * usuário encontra são postas no idioma dele. Um texto que não é conhecido
 * aqui é mostrado como veio.
 */
import { t } from '@grafana/i18n';
import { isFetchError } from '@grafana/runtime';
import { ToolError } from '../tools/args';

const PROVIDER_PREFIX = 'provider error: ';
const NOT_READY_PREFIX = 'the conversation history is not ready: ';
const PERSONAL_NOT_READY_PREFIX = 'personal provider storage is not ready: ';

/** O navegador não chegou ao Grafana, ou um proxy respondeu no lugar dele. */
export const noAnswerText = () =>
  t('error.network', 'Grafana did not answer. Try again in a moment, and check your connection if it goes on.');
export const tooLargeText = () => t('error.too-large', 'This conversation is too long to be sent. Start a new one.');

/** Uma falha respondida pelo backend do plugin. */
export function backendErrorText(status: number | undefined, message: string): string {
  if (status === 502 && message.startsWith(PROVIDER_PREFIX)) {
    return t('error.provider', 'The AI provider answered with an error: {{detail}}', {
      interpolation: { escapeValue: false },
      detail: message.slice(PROVIDER_PREFIX.length),
    });
  }
  switch (message) {
    case 'authentication required':
      return t('error.session', 'Your session has ended. Sign in to Grafana again.');
    case 'an org role is required':
      return t('error.no-role', 'Your user has no role in this organization, so it cannot use the assistant.');
    case 'administrator role required':
      return t('error.admin-only', 'Only an administrator can do this.');
    case 'too many requests per minute':
      return t('error.rate', 'Too many questions in one minute. Wait a moment and try again.');
    case 'too many concurrent requests':
      return t('error.concurrent', 'Another answer of yours is still running. Wait for it, or stop it.');
    case 'internal error':
      return t('error.internal', 'The assistant failed. An administrator can find the cause in the Grafana log.');
    case 'provider not found':
      return t('error.provider-gone', 'This provider no longer exists. Choose another one.');
    case 'this provider has no API key configured':
    case 'this provider has no API key':
      return t('error.no-key', 'This provider has no API key yet.');
    case 'this model is not allowed for this provider':
      return t('error.model-not-allowed', 'The administrator does not allow this model for this provider.');
    case "this Ollama host is not in the administrator's allowlist":
      return t('error.ollama-host', 'The administrator does not allow this Ollama address.');
    case 'saving conversations is disabled by the administrator':
      return t(
        'error.saving-off',
        'The administrator turned off saving conversations. What was saved before is still in your history.'
      );
    case 'the request is too large':
      return tooLargeText();
    case 'the conversation is too long to be saved: start a new one':
      return t('error.conversation-size', 'This conversation is too long to be saved. Start a new one.');
    case 'cannot open the conversation; was the storage key or the login changed?':
      return t('history.unreadable', 'Cannot be opened: the storage key of the plugin or your login was changed.');
    case 'storage key must be 32 bytes, base64 encoded':
      return t(
        'error.storage-key-invalid',
        'The storage key is not valid: it must be 32 bytes in base64. Until it is corrected, nothing can be saved or opened. If the key comes from a provisioning file, correct it there and restart Grafana. If not, press "Replace key" and save.'
      );
    case 'storage key is not configured':
      return t(
        'error.storage-key-missing',
        'The plugin has no storage key, so nothing can be saved or opened. If it had one before, look for "Failed to decrypt" in the Grafana log first: Grafana may be unable to read it only for now, and a new key makes what is stored unreadable.'
      );
    case 'the plugin settings could not be read':
      return t(
        'error.settings-unreadable',
        'The plugin settings cannot be read, so nothing can be saved or opened. The first message on the configuration page of the plugin says what is wrong.'
      );
    case 'personal providers are disabled by the administrator':
      return t('error.personal-off', 'The administrator turned off personal providers.');
    case 'cannot open this provider: enter its API key again':
      return t(
        'error.provider-unreadable',
        'This provider cannot be opened: the storage key of the plugin or your login was changed. Enter its API key again under "My providers".'
      );
    case 'the provider or its URL changed: enter the API key again':
      return t('error.key-again', 'The address changed. Enter the API key again.');
    case 'choose a model':
      return t('error.choose-model', 'Choose a model.');
    case 'enter the API key to list models':
      return t('error.key-to-list', 'Enter the API key to list the models.');
    case 'API key is required for this provider':
      return t('error.key-required', 'This provider needs an API key.');
    case 'Ollama requires a base URL':
      return t('error.ollama-url', 'Ollama needs a base URL.');
    case 'name is required (max 100 characters)':
      return t('error.name', 'Enter a name of up to 100 characters.');
  }
  if (status === 503 && message.startsWith(NOT_READY_PREFIX)) {
    return t(
      'error.storage-not-ready',
      'Conversations cannot be saved or opened now: the storage of the plugin is not ready. Ask an administrator.'
    );
  }
  if (status === 503 && message.startsWith(PERSONAL_NOT_READY_PREFIX)) {
    return t(
      'error.personal-not-ready',
      'Personal providers cannot be used now: the storage of the plugin is not ready. Ask an administrator.'
    );
  }
  if (status === 429) {
    return t('error.rate', 'Too many questions in one minute. Wait a moment and try again.');
  }
  return message;
}

/**
 * Uma falha enquanto um dashboard preparado era desenhado, criado ou excluído.
 * As ferramentas redigem seus erros para o modelo, então aqui eles viram o
 * detalhe de uma frase.
 */
export function draftErrorText(err: unknown, fallback: (err: unknown) => string): string {
  if (err instanceof ToolError) {
    return t(
      'dashboard.error.stale',
      'This draft no longer matches Grafana, or you cannot read part of it. Ask the assistant to prepare it again. ({{detail}})',
      { interpolation: { escapeValue: false }, detail: err.message }
    );
  }
  if (isFetchError(err)) {
    if (err.status === 401 || err.status === 403) {
      return t('error.grafana-denied', 'Grafana denied it: your user has no permission for this.');
    }
    if (err.status === 404) {
      return t('error.grafana-missing', 'Grafana did not find it. It may have been deleted, or you cannot see it.');
    }
  }
  return fallback(err);
}
