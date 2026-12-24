/**
 * As gravações das conversas desta aba do navegador. Fica fora do React por dois
 * motivos: uma gravação pode terminar depois de o usuário ter ido para outra
 * conversa ou outra página, e a página de chat e a janela nos dashboards, que
 * podem estar abertas juntas, dividem o mesmo histórico.
 */
import { Message } from '../types';
import { errorMessage } from './api';
import { ConversationChanged, conversations, newStoredConversation, StoredConversation } from './conversations';

/** Uma conversa como ela é salva. Uma conversa nova é um objeto novo. */
export interface Session {
  stored: StoredConversation;
  /** As mensagens da última gravação pedida, a menos que ela tenha falhado. */
  saved?: Message[];
  /** O que a última gravação não conseguiu guardar. */
  failed?: { messages: Message[]; error: string };
  /** Outra janela mexeu na conversa, e o que esta tinha virou uma segunda. */
  apart?: boolean;
  /** Nada mais pode gravá-la: o usuário a excluiu, ou desistiu de salvá-la. */
  deleted?: boolean;
  /**
   * O que ela tem por terminar. As gravações rodam uma após a outra, porque cada
   * uma parte da versão que a anterior deixou.
   */
  queue: Promise<unknown>;
  onScreen?: boolean;
  /** A tela que a mostra, ou a última que a mostrou. */
  viewer?: Viewer;
}

export interface Viewer {
  /** Uma gravação terminou, bem ou mal. */
  written: (session: Session) => void;
  /** O Grafana fez o que o usuário pediu em uma mensagem. */
  changed: (session: Session, message: Message, change: Partial<Message>) => void;
  /** Uma conversa que esta tela mostra foi excluída a partir de outra. */
  deleted: () => void;
}

/** As que estão em alguma tela desta aba, e as que saíram dela com algo por terminar ou por salvar. */
export const sessions = new Set<Session>();

export const sessionsOf = (id: string) => [...sessions].filter((session) => session.stored.id === id);

export const newSession = (stored = newStoredConversation(), saved?: Message[]): Session => ({
  stored,
  saved,
  queue: Promise.resolve(),
});

/** As mensagens de uma conversa como esta aba as conhece, salvas ou não. */
export const messagesOf = (session: Session): Message[] | undefined => session.saved ?? session.failed?.messages;

/** O erro de uma conversa com algo que não foi salvo, e que nenhuma gravação na fila ainda pode salvar. */
export const unsavedError = ({ saved, deleted, failed }: Session): string | undefined =>
  saved || deleted ? undefined : failed?.error;

/** Espera tudo o que uma conversa tem por terminar, também o que começa durante a espera. */
export async function settled(session: Session): Promise<void> {
  let queue;
  do {
    queue = session.queue;
    await queue;
  } while (queue !== session.queue);
}

/** Esquece uma conversa que saiu da tela, quando não falta mais nada nela. */
async function release(session: Session): Promise<void> {
  await settled(session);
  if (!session.onScreen && !unsavedError(session)) {
    sessions.delete(session);
  }
}

export function show(session: Session, viewer?: Viewer): void {
  session.viewer = viewer;
  session.onScreen = true;
  sessions.add(session);
}

export function leave(session: Session): void {
  session.onScreen = false;
  void release(session);
}

/** Inclui no que falta terminar algo que o usuário pediu ao Grafana a partir de uma conversa. */
export function track(session: Session, work: Promise<void>): Promise<void> {
  session.queue = Promise.allSettled([session.queue, work]);
  return work;
}

/** Grava uma conversa depois do que já está na fila dela. */
export function enqueue(session: Session, messages: Message[]): void {
  session.saved = messages;
  session.queue = session.queue.then(async () => {
    if (session.deleted || session.saved !== messages) {
      // Excluída, ou uma gravação mais nova já está na fila.
      return;
    }
    try {
      await save(session, messages);
      session.failed = undefined;
    } catch (err) {
      session.failed = { messages, error: errorMessage(err) };
      if (session.saved === messages) {
        session.saved = undefined;
      }
    }
    session.viewer?.written(session);
  });
  if (!session.onScreen) {
    void release(session);
  }
}

export const firstQuestion = (messages: Message[]) => messages.find((m) => m.role === 'user')?.content ?? '';

async function save(session: Session, messages: Message[]): Promise<void> {
  const title = session.stored.header?.title ?? firstQuestion(messages);
  try {
    await conversations.save(session.stored, title, messages);
  } catch (err) {
    if (!(err instanceof ConversationChanged)) {
      throw err;
    }
    if (session.deleted) {
      return;
    }
    // Alterada ou excluída em outra janela: mantém as duas, como duas conversas.
    session.apart = true;
    session.stored = newStoredConversation();
    await conversations.save(session.stored, title, messages);
  }
}
