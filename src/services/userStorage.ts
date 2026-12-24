/**
 * O armazenamento por usuário do Grafana: objetos de pares chave e texto, no
 * banco de dados do próprio Grafana. Só o dono e o administrador do servidor
 * leem um objeto. Este é o único módulo que conhece a API dele.
 *
 * O Grafana não criptografa o que está aqui: o que é privado chega já selado
 * pelo backend do plugin.
 *
 * O hook usePluginUserStorage não serve para isto. Quando uma gravação falha,
 * ele guarda uma cópia no navegador e não avisa quem chamou.
 */
import { lastValueFrom } from 'rxjs';
import { t } from '@grafana/i18n';
import { config, getBackendSrv, isFetchError } from '@grafana/runtime';
import { PLUGIN_ID } from '../constants';
import { api, ApiError } from './api';
import { noAnswerText } from './errorText';

const GROUP = 'userstorage.grafana.app';
/** A resposta de uma gravação sem o conteúdo, que quem gravou já tem. */
const METADATA_ONLY = { Accept: 'application/json;as=PartialObjectMetadata;g=meta.k8s.io;v=v1' };
/** Cada tentativa é uma leitura e uma gravação. */
const MAX_ATTEMPTS = 5;
const PAUSE_MS = 40;

export type StoredData = Record<string, string>;

export interface StoredObject {
  data: StoredData;
  /** Muda a cada gravação do objeto. */
  version: string;
}

/**
 * O Grafana recusou uma gravação porque o objeto não está mais como quem grava
 * o conhece. Quem mudou pode ter sido outra janela, ou uma gravação desta cuja
 * resposta se perdeu.
 */
export class StorageConflict extends ApiError {}

/** O objeto não existe. Para uma gravação, é mais um caso de mudança no meio. */
class ObjectMissing extends StorageConflict {}

interface Resource {
  metadata: { resourceVersion: string };
  spec?: { data?: StoredData };
}

/** O corpo de um erro das APIs de recursos do Grafana. */
interface Status {
  reason?: string;
  details?: { kind?: string };
}

/**
 * O nome completo é "<id do plugin>.<name>:<uid do usuário>". A parte antes dos
 * dois-pontos vira uma métrica do Grafana, então os nomes vêm de um conjunto
 * pequeno e fixo. O label service é igual em todos os objetos, para que o
 * administrador do servidor encontre os deste plugin.
 */
function describe(name: string) {
  const { isSignedIn, uid } = config.bootData.user;
  if (!isSignedIn || !uid) {
    // Todos os visitantes anônimos dividem o mesmo armazenamento.
    throw new ApiError(t('error.sign-in-to-save', 'Sign in to Grafana with a user of your own to save anything.'));
  }
  const fullName = `${PLUGIN_ID}.${name}:${uid}`;
  const collection = `/apis/${GROUP}/v0alpha1/namespaces/${config.namespace}/user-storage`;
  return {
    collection,
    url: `${collection}/${encodeURIComponent(fullName)}`,
    metadata: { name: fullName, labels: { user: uid, service: PLUGIN_ID } },
  };
}

/**
 * Confere para quem o backend selou ou abriu algo. Depois de carregada a
 * página, outra aba pode ter entrado no Grafana com outro usuário.
 */
export function checkLogin(login: string) {
  if (login !== config.bootData.user.login) {
    throw new ApiError(
      t(
        'error.other-user',
        'Another user is signed in in this browser now, or your login was changed. If it is another user, sign in again in another tab and try again here. If your login was changed, copy what you need before you reload the page: what is not saved is lost.'
      )
    );
  }
}

/** O administrador do servidor também lê e apaga os objetos dos outros: antes disso, confere quem está na sessão. */
export async function checkUser(): Promise<void> {
  checkLogin((await api.settings()).login);
}

/** A mensagem da API não é usada: a de um dos erros repete o objeto inteiro. */
function explain(err: unknown): ApiError {
  if (!isFetchError<Status | undefined>(err)) {
    return new ApiError(noAnswerText());
  }
  const conflict = () => t('error.storage-conflict', 'This was changed in another window. Try again.');
  switch (err.status) {
    case 401:
      return new ApiError(t('error.session', 'Your session has ended. Sign in to Grafana again.'), 401);
    case 403:
      // Com o acesso anônimo ligado, é assim que o Grafana responde a uma sessão que acabou.
      return new ApiError(
        t(
          'error.storage-refused',
          'Grafana refused access to your data. Your session may have ended, or somebody signed in as another user in this browser. Sign in again in another tab, then come back and try again: reloading this page loses what is not saved.'
        ),
        403
      );
    case 404:
      // Um 404 sem estes dados diz que é a API que não existe.
      if (err.data?.reason === 'NotFound' && err.data.details?.kind === 'user-storage') {
        return new ObjectMissing(conflict(), 404);
      }
      break;
    case 409:
      return new StorageConflict(conflict(), 409);
    case 413:
      return new ApiError(t('error.storage-size', 'This is too large to be saved. Start a new conversation.'), 413);
  }
  return new ApiError(
    t(
      'error.user-storage',
      'Grafana could not read or change your data (HTTP {{status}}). Try again in a moment. If it goes on, tell an administrator.',
      { status: err.status }
    ),
    err.status
  );
}

async function request<T>(method: string, url: string, data?: unknown, headers?: Record<string, string>): Promise<T> {
  try {
    const res = await lastValueFrom(
      getBackendSrv().fetch<T>({
        url,
        method,
        data,
        headers: { 'Content-Type': 'application/json', ...headers },
        showErrorAlert: false,
        showSuccessAlert: false,
      })
    );
    if (typeof res.data !== 'object') {
      throw new Error('not JSON: the page of a proxy');
    }
    return res.data;
  } catch (err) {
    throw explain(err);
  }
}

/** Um objeto do usuário, ou undefined quando ele não existe. */
async function read(name: string): Promise<StoredObject | undefined> {
  try {
    const res = await request<Resource>('GET', describe(name).url);
    return { data: res.spec?.data ?? {}, version: res.metadata.resourceVersion };
  } catch (err) {
    if (err instanceof ObjectMissing) {
      return undefined;
    }
    throw err;
  }
}

/**
 * Cria um objeto e devolve a versão dele. O Grafana pode responder que ele já
 * existe sem que seja verdade, quando outra gravação falha no mesmo instante.
 */
async function create(name: string, data: StoredData): Promise<string> {
  const { collection, metadata } = describe(name);
  const res = await request<Resource>('POST', collection, { metadata, spec: { data } }, METADATA_ONLY);
  return res.metadata.resourceVersion;
}

/** Substitui um objeto, se ele ainda está na versão conhecida, e devolve a versão nova. */
async function replace(name: string, data: StoredData, version: string): Promise<string> {
  const { url, metadata } = describe(name);
  const body = { metadata: { ...metadata, resourceVersion: version }, spec: { data } };
  return (await request<Resource>('PUT', url, body, METADATA_ONLY)).metadata.resourceVersion;
}

/**
 * Muda algumas chaves de um objeto que outra janela também pode mudar. compute
 * recebe o que está gravado agora e devolve o que gravar (null apaga a chave),
 * ou undefined para não gravar nada. Roda de novo quando alguém gravou no meio.
 */
async function change(
  name: string,
  compute: (data: StoredData) => Promise<Record<string, string | null> | undefined>
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const stored = await read(name);
    const changes = await compute(stored?.data ?? {});
    if (!changes) {
      return;
    }
    try {
      if (stored) {
        const body = { metadata: { resourceVersion: stored.version }, spec: { data: changes } };
        const headers = { ...METADATA_ONLY, 'Content-Type': 'application/merge-patch+json' };
        await request('PATCH', describe(name).url, body, headers);
      } else {
        const data = Object.entries(changes).filter((entry): entry is [string, string] => entry[1] !== null);
        await create(name, Object.fromEntries(data));
      }
      return;
    } catch (err) {
      if (!(err instanceof StorageConflict) || attempt === MAX_ATTEMPTS) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * PAUSE_MS));
    }
  }
}

/** Apaga um objeto, se ele ainda está na versão que foi lida. */
async function remove(name: string, version: string): Promise<void> {
  const options = { apiVersion: 'v1', kind: 'DeleteOptions', preconditions: { resourceVersion: version } };
  try {
    await request('DELETE', describe(name).url, options);
  } catch (err) {
    if (!(err instanceof ObjectMissing)) {
      throw err;
    }
  }
}

export const userStorage = { read, create, replace, change, remove };
