/**
 * Os providers pessoais, no armazenamento do usuário no Grafana
 * (userStorage.ts). O backend do plugin sela a chave de API junto do tipo e da
 * URL, e não guarda nada. O texto selado vai com cada pedido que usa o provider.
 *
 * Todos ficam em um só objeto, "providers", pelo ID. O ID de um provider
 * excluído não volta: as janelas abertas lembram o último escolhido pelo ID, e
 * passariam a usar outro sem que o usuário soubesse.
 */
import { t } from '@grafana/i18n';
import { PersonalInput, PersonalProfile, ProfileView, PROVIDER_KINDS } from '../types';
import { api, ApiError } from './api';
import { backendErrorText } from './errorText';
import { checkLogin, checkUser, StoredData, userStorage } from './userStorage';

const OBJECT = 'providers';
/** O maior número já usado em um ID. */
const SEQ = 'providerSeq';
const ID = /^provider-([1-9][0-9]*)$/;
export const MAX_PROVIDERS = 20;
const SCOPE = 'personal:';

export const isPersonal = (ref = '') => ref.startsWith(SCOPE);

/** O provider que um formulário grava. Muda a cada tentativa. */
export interface ProviderTarget {
  /** Um novo recebe o ID na primeira tentativa. */
  id?: string;
  /** Só de um novo: os textos selados que podem estar gravados, porque a resposta não chegou. */
  sent?: string[];
}

export const newProvider = (): ProviderTarget => ({ sent: [] });

const numberOf = (key: string) => Number(ID.exec(key)?.[1] ?? 0);
const highest = (data: StoredData) => Math.max(Number(data[SEQ]) || 0, ...Object.keys(data).map(numberOf));
const gone = () => new ApiError(backendErrorText(404, 'provider not found'), 404);

function parse(id: string, text: string | undefined): PersonalProfile | undefined {
  try {
    const profile = JSON.parse(text ?? '') as PersonalProfile;
    const known = PROVIDER_KINDS.includes(profile.kind) && [profile.name, profile.sealed].every(isText);
    return known ? { ...profile, id } : undefined;
  } catch {
    return undefined;
  }
}
const isText = (value: unknown) => typeof value === 'string' && value !== '';

/** Os que esta versão do plugin entende, na ordem em que foram criados. */
function profilesIn(data: StoredData): PersonalProfile[] {
  return Object.keys(data)
    .filter((key) => ID.test(key))
    .sort((a, b) => numberOf(a) - numberOf(b))
    .flatMap((id) => parse(id, data[id]) ?? []);
}

/** Os providers pessoais do usuário. */
async function list(): Promise<PersonalProfile[]> {
  return profilesIn((await userStorage.read(OBJECT))?.data ?? {});
}

/** Um provider pessoal como o chat o mostra, ao lado dos globais. */
export const toView = ({ id, name, kind, defaultModel, sealed }: PersonalProfile): ProfileView => ({
  ref: SCOPE + id,
  scope: 'personal',
  name,
  kind,
  defaultModel,
  sealed,
});

/** O texto selado que o backend precisa para usar um provider. Um global não tem. */
async function sealedFor(ref: string): Promise<string | undefined> {
  if (!isPersonal(ref)) {
    return undefined;
  }
  const id = ref.slice(SCOPE.length);
  const found = (await list()).find((p) => p.id === id);
  if (!found) {
    throw gone();
  }
  return found.sealed;
}

/**
 * Cria ou altera um provider. Quando a resposta de uma criação se perde, a
 * próxima tentativa reconhece o que gravou, em vez de criar outro.
 */
async function save(input: PersonalInput, target: ProviderTarget): Promise<void> {
  await userStorage.change(OBJECT, async (data) => {
    const current = target.id ? parse(target.id, data[target.id]) : undefined;
    const isNew = target.sent && !(current && target.sent.includes(current.sealed));
    if (!isNew && !current) {
      throw gone();
    }
    if (isNew && profilesIn(data).length >= MAX_PROVIDERS) {
      throw new ApiError(
        t('error.providers-full', 'You already have {{total}} providers. Delete one to add another.', {
          total: MAX_PROVIDERS,
        })
      );
    }
    const last = highest(data) + (isNew ? 1 : 0);
    const id = isNew ? `provider-${last}` : target.id!;
    // Sem uma chave digitada, o backend continua com a que está no texto selado de agora. Se não há nenhuma, não há o
    // que manter, e o texto selado nem precisa abrir. Quem diz é o que está gravado: outra janela pode ter posto uma.
    const kept = isNew ? undefined : current;
    const apiKey = input.apiKey ?? (kept?.hasSecret ? undefined : '');
    const { login, provider } = await api.sealPersonal({ ...input, apiKey, id, sealed: kept?.sealed });
    checkLogin(login);
    // Antes do pedido, porque a resposta dele pode se perder.
    target.id = id;
    target.sent?.push(provider.sealed);
    return { [id]: JSON.stringify(provider), [SEQ]: String(last) };
  });
}

/** Exclui um provider. A chave de API continua válida no serviço de IA. */
async function remove(id: string): Promise<void> {
  await checkUser();
  await userStorage.change(OBJECT, async (data) =>
    id in data ? { [id]: null, [SEQ]: String(highest(data)) } : undefined
  );
}

export const personalProviders = { list, sealedFor, save, remove };
