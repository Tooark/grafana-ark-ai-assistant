/**
 * As conversas salvas, no armazenamento do usuário no Grafana (userStorage.ts).
 * O backend do plugin sela e abre o conteúdo, e não guarda nada.
 *
 * O objeto "conversations" é o índice: o cabeçalho selado de cada conversa,
 * pelo ID dela. As mensagens ficam em um objeto por conversa. O nome dele traz
 * a vaga da conversa e não o ID, porque os nomes viram métricas do Grafana e
 * precisam vir de um conjunto pequeno. Uma vaga volta a ser usada depois de uma
 * exclusão, e é a parte sorteada do ID que distingue as duas conversas.
 *
 * O índice é preciso porque a API não lista os objetos de um usuário: sem ele,
 * abrir o histórico custaria um pedido por vaga, e cada vaga livre seria um
 * erro 404 no log do Grafana.
 */
import { t } from '@grafana/i18n';
import { ConversationHeader, Message, SealedConversation } from '../types';
import { api, ApiError } from './api';
import { checkLogin, checkUser, StorageConflict, userStorage } from './userStorage';

const INDEX = 'conversations';
/** O limite de um backend que ainda não o envia. */
const DEFAULT_LIMIT = 100;
const MAX_ATTEMPTS = 5;
/** "<vaga>-<16 dígitos hexadecimais>", como o backend os aceita. */
const ID = /^[1-9][0-9]{0,3}-[0-9a-f]{16}$/;

/** Uma conversa que esta janela abriu ou salva. Muda a cada gravação. */
export interface StoredConversation {
  /** Com um ID, pode haver algo gravado, mesmo que a gravação não tenha sido confirmada. */
  id?: string;
  /** O que o histórico mostra, depois da primeira gravação confirmada. */
  header?: ConversationHeader;
  /** A versão do objeto das mensagens que esta janela conhece. */
  version?: string;
  /** Os textos desta janela que podem estar gravados: o último confirmado e os que ficaram sem resposta. */
  sent: string[];
}

export const newStoredConversation = (): StoredConversation => ({ sent: [] });

/** Outra janela mudou ou excluiu a conversa. O que está gravado não é tocado. */
export class ConversationChanged extends ApiError {
  constructor() {
    super(t('error.storage-conflict', 'This was changed in another window. Try again.'), 409);
  }
}

const slotOf = (id: string) => id.split('-')[0];
const objectName = (id: string) => `conversation-${slotOf(id)}`;

/** Versão, chave e nonce: o começo de um texto selado já o distingue de qualquer outro. */
const fingerprint = (sealed = '') => sealed.slice(0, 32);

/** Um ID em uma vaga livre: o de uma tentativa que não chegou ao Grafana, se a vaga dele ainda está assim. */
function freeId(taken: string[], limit: number, tried?: string): string {
  const ids = taken.filter((id) => ID.test(id));
  if (ids.length >= limit) {
    throw new ApiError(
      t('error.history-full', 'Your history is full (limit: {{total}}). Delete old conversations to save new ones.', {
        total: limit,
      })
    );
  }
  const slots = new Set(ids.map(slotOf));
  if (tried && !slots.has(slotOf(tried))) {
    return tried;
  }
  let slot = 1;
  while (slots.has(String(slot))) {
    slot++;
  }
  const random = crypto.getRandomValues(new Uint8Array(8));
  return `${slot}-${Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** As conversas salvas do usuário, a última salva primeiro. */
async function list(): Promise<ConversationHeader[]> {
  const index = await userStorage.read(INDEX);
  const headers = Object.entries(index?.data ?? {}).filter(([id]) => ID.test(id));
  if (!headers.length) {
    return [];
  }
  const { login, conversations } = await api.openHeaders(Object.fromEntries(headers));
  checkLogin(login);
  return conversations;
}

async function open(header: ConversationHeader): Promise<{ messages: Message[]; stored: StoredConversation }> {
  const { id } = header;
  const object = await userStorage.read(objectName(id));
  if (object?.data.id !== id) {
    throw new ApiError(
      t(
        'error.conversation-gone',
        'This conversation was deleted, or it was never saved completely. You can delete it from the list.'
      ),
      404
    );
  }
  let messages;
  try {
    messages = await api.openMessages(id, object.data.messages);
  } catch (err) {
    // O administrador do servidor chega até aqui com uma conversa de outro, que não está perdida.
    await checkUser();
    throw err;
  }
  return { messages, stored: { id, header, version: object.version, sent: [fingerprint(object.data.messages)] } };
}

/**
 * Salva uma conversa nova ou já salva, a partir da versão que esta janela
 * conhece. Nada é desfeito quando uma etapa falha: o que já foi gravado fica em
 * stored, e a próxima tentativa continua dali. O índice vem primeiro, para que
 * uma conversa salva pela metade continue à vista e possa ser excluída.
 */
async function save(stored: StoredConversation, title: string, messages: Message[]): Promise<void> {
  const seal = async (id: string) => {
    const dashboards = messages.filter((m) => m.created).length;
    const sealed = await api.sealConversation({ id, title, dashboards, messages });
    checkLogin(sealed.login);
    return sealed;
  };
  const sealed = stored.id && stored.version ? await seal(stored.id) : await reserve(stored, seal);
  const { id } = sealed.header;
  await writeMessages(stored, id, sealed.sealedMessages);
  await writeHeader(id, sealed.sealedHeader);
  stored.header = sealed.header;
}

/** Põe uma conversa no índice, antes das mensagens dela. */
async function reserve(
  stored: StoredConversation,
  seal: (id: string) => Promise<SealedConversation>
): Promise<SealedConversation> {
  // Lido a cada conversa nova, porque o administrador pode mudar o limite com esta página aberta.
  const { limits } = await api.settings();
  let sealed!: SealedConversation;
  await userStorage.change(INDEX, async (index) => {
    if (stored.id && stored.id in index) {
      // Uma tentativa anterior chegou ao Grafana, e só a resposta se perdeu.
      sealed = await seal(stored.id);
      return undefined;
    }
    const id = freeId(Object.keys(index), limits.maxSavedConversations ?? DEFAULT_LIMIT, stored.id);
    sealed = await seal(id);
    // Antes do pedido, porque a resposta dele pode se perder.
    stored.id = id;
    return { [id]: sealed.sealedHeader };
  });
  return sealed;
}

async function writeMessages(stored: StoredConversation, id: string, messages: string): Promise<void> {
  const name = objectName(id);
  // Também antes do pedido: é por aqui que esta janela reconhece uma gravação própria.
  stored.sent.push(fingerprint(messages));
  let { version } = stored;
  for (let attempt = 1; ; attempt++) {
    try {
      const data = { id, messages };
      stored.version = version ? await userStorage.replace(name, data, version) : await userStorage.create(name, data);
      stored.sent = [fingerprint(messages)];
      return;
    } catch (err) {
      if (!(err instanceof StorageConflict) || attempt === MAX_ATTEMPTS) {
        throw err;
      }
      version = await afterConflict(stored, id);
    }
  }
}

/**
 * O Grafana recusou uma gravação das mensagens. Devolve a versão que esta
 * janela pode substituir, ou undefined quando deve criar o objeto.
 */
async function afterConflict(stored: StoredConversation, id: string): Promise<string | undefined> {
  const found = await userStorage.read(objectName(id));
  if (found && stored.sent.includes(fingerprint(found.data.messages))) {
    // Esta janela gravou isto, e só a resposta se perdeu.
    return found.version;
  }
  if (!found && !stored.version) {
    // "Já existe", sem que seja verdade: o Grafana responde isto quando outra gravação falha no mesmo instante.
    return undefined;
  }
  // Sem mensagens, uma exclusão parou no meio. Com as de outra, é a sobra de uma excluída, e a vaga é desta.
  if ((!found || (!stored.version && found.data.id !== id)) && (await isInIndex(id))) {
    return found?.version;
  }
  throw new ConversationChanged();
}

async function isInIndex(id: string): Promise<boolean> {
  const index = await userStorage.read(INDEX);
  return Boolean(index && id in index.data);
}

/** Atualiza o índice, e percebe uma conversa excluída enquanto era salva. */
async function writeHeader(id: string, sealedHeader: string): Promise<void> {
  let listed = false;
  try {
    await userStorage.change(INDEX, async (index) => {
      listed = id in index;
      if (!listed) {
        throw new ConversationChanged();
      }
      return index[id] === sealedHeader ? undefined : { [id]: sealedHeader };
    });
  } catch (err) {
    // Com ela na lista, as mensagens já podem ser abertas, e a próxima gravação leva o cabeçalho de novo.
    if (!listed) {
      throw err;
    }
  }
}

/** Exclui uma conversa. O índice por último: enquanto algo falha, ela continua na lista. */
async function remove(id: string): Promise<void> {
  await checkUser();
  const name = objectName(id);
  for (let attempt = 1; ; attempt++) {
    const found = await userStorage.read(name);
    if (found?.data.id !== id) {
      break;
    }
    try {
      await userStorage.remove(name, found.version);
      break;
    } catch (err) {
      if (!(err instanceof StorageConflict) || attempt === MAX_ATTEMPTS) {
        throw err;
      }
    }
  }
  await userStorage.change(INDEX, async (index) => (id in index ? { [id]: null } : undefined));
}

export const conversations = { list, open, save, remove };
