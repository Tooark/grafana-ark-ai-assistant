import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppEvents } from '@grafana/data';
import { t } from '@grafana/i18n';
import { config, getAppEvents } from '@grafana/runtime';
import { api, errorMessage } from '../services/api';
import { conversations } from '../services/conversations';
import { deleteDashboard, readDashboardState, saveChange, saveDraft } from '../services/dashboards';
import {
  enqueue,
  firstQuestion,
  leave,
  messagesOf,
  newSession,
  Session,
  sessionsOf,
  sessions,
  settled,
  show,
  track,
  unsavedError,
  Viewer,
} from '../services/saving';
import { DashboardChange } from '../tools/changes';
import { createButtonName } from '../tools/createDashboard';
import { ConversationHeader, LinkedDashboard, Message, UserSettings } from '../types';
import { closeDanglingToolCalls, useChat } from './useChat';

/** Como está a gravação da conversa da tela. */
interface Status {
  id?: string;
  error?: string;
  /** Outra janela mexeu nesta conversa, e o que esta mostra foi salvo como uma segunda. */
  apart?: boolean;
}

const statusOf = ({ stored, failed, apart }: Session): Status => ({
  id: stored.id,
  error: failed?.error,
  apart: apart && !failed,
});

/** Os dashboards que o usuário criou a partir destas mensagens, e que o plugin não sabe excluídos. */
const createdIn = (messages: Message[]) => messages.flatMap((m) => m.created ?? []);

/** O que o modelo lê depois que o usuário decidiu sobre um rascunho. */
const CREATED = (d: LinkedDashboard) =>
  `The user pressed Create. The dashboard now exists: ${JSON.stringify({ title: d.title, uid: d.uid, url: `/d/${d.uid}` })}`;
/**
 * O rascunho continua no cartão, então o texto diz o que o usuário vê: um
 * modelo que só leu "deleted" disse ao usuário que não havia botão.
 */
const DELETED = () =>
  `This dashboard was deleted, so it does not exist now. The user sees its preview again, with the button ${createButtonName()}, and only that button creates it again.`;

/**
 * O que o modelo lê depois que o usuário aplicou uma mudança. O backend
 * procura a primeira frase (appliedByUser em pkg/chat/grounding.go).
 */
const APPLIED = (c: DashboardChange) =>
  `The user pressed Apply. The dashboard was changed: ${JSON.stringify({
    title: c.dashboard.title,
    uid: c.dashboard.uid,
    url: `/d/${c.dashboard.uid}`,
    change: c.kind === 'add' ? `${c.panels.length} new panels at its end` : `the panel "${c.panelTitle}"`,
  })}`;

/** O que muda em uma mensagem cujo dashboard não existe mais. */
const withoutDashboard = (): Partial<Message> => ({ created: undefined, content: DELETED() });

/** Lê uma conversa salva, e percebe os dashboards excluídos no Grafana. */
async function read(header: ConversationHeader): Promise<Session> {
  const { messages, stored } = await conversations.open(header);
  const states = await Promise.all(createdIn(messages).map(readDashboardState));
  const gone = states.filter((d) => d.state === 'gone').map((d) => d.uid);
  return newSession(
    stored,
    messages.map((m) => (m.created && gone.includes(m.created.uid) ? { ...m, ...withoutDashboard() } : m))
  );
}

/**
 * Um chat e os dashboards criados a partir dele. É temporário até o usuário
 * escolher salvá-lo, se o administrador permitir isso. A janela fechada continua
 * com a conversa, mas o usuário não a vê: visible é false.
 */
export function useConversation(visible = true) {
  const chat = useChat();
  const { messages, busy, load, patch, reset: resetChat } = chat;
  const [settings, setSettings] = useState<UserSettings>();
  const [settingsError, setSettingsError] = useState<string>();
  const [status, setStatus] = useState<Status>({});
  /** A escolha do usuário para esta conversa. Uma nova é temporária. */
  const [saving, setSaving] = useState(false);
  /** A cópia salva que é excluída se o usuário confirmar que não quer mais salvar a conversa. */
  const [unsaving, setUnsaving] = useState<ConversationHeader>();
  /** Uma conversa que saiu da tela sem ter sido salva por completo. */
  const [unsaved, setUnsaved] = useState<{ session: Session; error: string }>();
  // Refs, porque algo pode terminar depois de o usuário ter ido para outra conversa ou outra página.
  const sessionRef = useRef<Session>(newSession());
  const visibleRef = useRef(false);
  // Quem salvou conversas ainda as abre e exclui depois que o administrador deixa de permitir novas.
  const historyOn = Boolean(settings?.storageReady && config.bootData.user.isSignedIn);
  const canSave = historyOn && Boolean(settings?.historyEnabled);
  // Enquanto o usuário decide sobre a cópia salva, nada novo é gravado.
  const saves = canSave && saving && !unsaving;
  const screenRef = useRef({ messages, saves });
  useEffect(() => {
    screenRef.current = { messages, saves };
  });

  useEffect(() => {
    api
      .settings()
      .then(setSettings)
      .catch((err) => setSettingsError(errorMessage(err)));
  }, []);

  /** Sai da conversa da tela. O que ela tem de novo é gravado, mesmo com uma resposta a caminho. */
  const leaveScreen = useCallback(() => {
    const session = sessionRef.current;
    const { messages: shown, saves: unfinished } = screenRef.current;
    if (unfinished && shown.length && session.saved !== shown) {
      enqueue(session, closeDanglingToolCalls(shown));
    }
    leave(session);
  }, []);

  /** Troca a conversa da tela. */
  const start = useCallback(
    (next: Session) => {
      leaveScreen();
      show(next, sessionRef.current.viewer);
      sessionRef.current = next;
      // Até a tela mostrar a nova, o que está nela ainda é da anterior.
      screenRef.current.saves = false;
      setStatus(statusOf(next));
      setSaving(Boolean(next.stored.id));
      setUnsaving(undefined);
      setUnsaved((prev) => (prev?.session === next ? undefined : prev));
    },
    [leaveScreen]
  );

  const viewer = useMemo<Viewer>(
    () => ({
      written: (session) => {
        const error = unsavedError(session);
        if (session.onScreen) {
          setStatus(statusOf(session));
        } else {
          setUnsaved((prev) => (error ? { session, error } : prev?.session === session ? undefined : prev));
        }
        if (error && !visibleRef.current) {
          getAppEvents().publish({
            type: AppEvents.alertWarning.name,
            payload: [
              t('chat.left-not-saved', 'The assistant could not save your last conversation completely'),
              error,
            ],
          });
        }
      },
      changed: (session, message, change) => {
        // Não faz nada quando a mensagem não está mais na tela.
        patch(message, change);
        const all = messagesOf(session);
        if (!session.onScreen && all?.includes(message)) {
          enqueue(
            session,
            all.map((m) => (m === message ? { ...m, ...change } : m))
          );
        }
      },
      // Aqui ela continua, como temporária.
      deleted: () => start(newSession()),
    }),
    [patch, start]
  );

  useEffect(() => {
    visibleRef.current = visible;
    return () => {
      visibleRef.current = false;
    };
  }, [visible]);

  useEffect(() => {
    show(sessionRef.current, viewer);
    return () => {
      leaveScreen();
      resetChat();
    };
  }, [leaveScreen, resetChat, viewer]);

  const reset = useCallback(() => {
    start(newSession());
    resetChat();
  }, [resetChat, start]);

  // Salva sempre que o chat fica em repouso com algo novo. A primeira gravação não espera a
  // resposta, porque uma aba que é fechada ou recarregada não salva mais nada.
  useEffect(() => {
    const session = sessionRef.current;
    if (saves && messages.length && session.saved !== messages && !(busy && session.saved)) {
      enqueue(session, busy ? closeDanglingToolCalls(messages) : messages);
    }
  }, [saves, busy, messages]);

  /** Tenta de novo depois de uma gravação que falhou. */
  const retrySave = useCallback(() => {
    setStatus((prev) => ({ ...prev, error: undefined }));
    enqueue(sessionRef.current, messages);
  }, [messages]);

  /** Tenta salvar de novo a conversa que saiu da tela, ou desiste dela. */
  const retryUnsaved = useCallback(() => {
    setUnsaved(undefined);
    const session = unsaved?.session;
    // Sem o erro, uma gravação mais nova já está na fila.
    if (session?.failed && unsavedError(session)) {
      enqueue(session, session.failed.messages);
    }
  }, [unsaved]);
  const forgetUnsaved = useCallback(() => setUnsaved(undefined), []);

  /** Salva esta conversa, desde a primeira mensagem. */
  const keep = useCallback(() => {
    setSaving(true);
    setUnsaving(undefined);
  }, []);

  /**
   * O usuário não quer mais salvar esta conversa. Com uma cópia salva, ele antes
   * confirma a exclusão dela (unsaving): enquanto ela existe, a tela diz que a
   * conversa está salva.
   */
  const stopSaving = useCallback(async () => {
    const session = sessionRef.current;
    await settled(session);
    if (sessionRef.current !== session || session.deleted) {
      return;
    }
    const { id, header } = session.stored;
    if (id) {
      // Sem cabeçalho, nenhuma gravação foi confirmada, mas uma pode ter deixado algo.
      setUnsaving(header ?? { id, title: firstQuestion(messages), updatedAt: '', dashboards: 0 });
    } else {
      session.deleted = true;
      start(newSession());
    }
  }, [messages, start]);

  /** A cópia salva foi excluída. A conversa continua na tela. */
  const makeTemporary = useCallback(() => start(newSession()), [start]);

  /**
   * Abre uma conversa salva. A tela não muda se o signal for abortado: o usuário
   * escolheu outra coisa enquanto a conversa vinha.
   */
  const open = useCallback(
    async (header: ConversationHeader, signal?: AbortSignal) => {
      const known = sessionsOf(header.id);
      if (known.includes(sessionRef.current)) {
        // Já está na tela, talvez com algo que a cópia salva não tem.
        return;
      }
      let next = known.find((session) => !session.onScreen);
      if (!next) {
        // Na outra tela desta aba, ela pode ter uma gravação em andamento.
        await Promise.all(known.map(settled));
        next = await read(header);
      }
      if (!signal?.aborted) {
        start(next);
        resetChat();
        load(messagesOf(next) ?? []);
      }
    },
    [load, resetChat, start]
  );

  /** Os dashboards criados a partir de uma conversa salva, para perguntar o que fazer com eles. */
  const dashboardsOf = useCallback(
    async (header: ConversationHeader): Promise<LinkedDashboard[]> => {
      const own = sessionsOf(header.id);
      const known = own.includes(sessionRef.current) ? messages : own.map(messagesOf)[0];
      return createdIn(known ?? (await conversations.open(header)).messages);
    },
    [messages]
  );

  /** Um dashboard foi excluído com uma conversa salva, ou antes de a exclusão dela falhar. */
  const dashboardDeleted = useCallback(
    (uid: string) => {
      for (const m of messages) {
        if (m.created?.uid === uid) {
          patch(m, withoutDashboard());
        }
      }
    },
    [messages, patch]
  );

  /** Exclui uma conversa salva. Nada desta aba volta a gravá-la. */
  const remove = useCallback(async (id: string) => {
    const own = sessionsOf(id);
    own.forEach((session) => (session.deleted = true));
    try {
      await Promise.all(own.map(settled));
      // Uma primeira gravação que terminou agora pode ter ficado com outro ID.
      for (const now of new Set([id, ...own.flatMap((session) => session.stored.id ?? [])])) {
        await conversations.remove(now);
      }
    } catch (err) {
      for (const session of own) {
        session.deleted = false;
        const all = messagesOf(session);
        if (all) {
          // O que chegou durante a exclusão foi pulado, e as mensagens gravadas podem já não existir.
          enqueue(session, all);
        }
      }
      throw err;
    }
    for (const session of own) {
      if (!session.onScreen) {
        sessions.delete(session);
      } else if (session !== sessionRef.current) {
        session.viewer?.deleted();
      }
    }
    setUnsaved((prev) => (prev?.session.deleted ? undefined : prev));
  }, []);

  /** Chamado quando uma conversa foi excluída a partir da lista. */
  const deleted = useCallback(
    (id: string) => {
      if (sessionRef.current.stored.id === id) {
        reset();
      }
    },
    [reset]
  );

  /**
   * Faz no Grafana o que o usuário pediu em uma mensagem, e registra nela o que
   * aconteceu. Enquanto isso ele pode ter ido para outra conversa.
   */
  const perform = useCallback((message: Message, work: () => Promise<Partial<Message>>) => {
    const session = sessionRef.current;
    return track(
      session,
      work().then((change) => session.viewer?.changed(session, message, change))
    );
  }, []);

  /** O usuário pressionou "Create" em um rascunho. O único jeito de um dashboard ser salvo. */
  const createDashboard = useCallback(
    async (message: Message) => {
      const { draft } = message;
      if (draft && !message.created) {
        await perform(message, async () => {
          const created = await saveDraft(draft);
          return { created, content: CREATED(created) };
        });
      }
    },
    [perform]
  );

  /** O usuário pressionou "Apply" em uma mudança. O único jeito de um dashboard existente ser alterado. */
  const applyChange = useCallback(
    async (message: Message) => {
      const { change } = message;
      if (change && !message.applied) {
        await perform(message, async () => ({ applied: await saveChange(change), content: APPLIED(change) }));
      }
    },
    [perform]
  );

  /** O usuário confirmou que o dashboard desta mensagem deve ser excluído. */
  const removeDashboard = useCallback(
    async (message: Message) => {
      const { created } = message;
      if (created) {
        await perform(message, async () => {
          await deleteDashboard(created);
          return withoutDashboard();
        });
      }
    },
    [perform]
  );

  return {
    ...chat,
    settings,
    settingsError,
    historyOn,
    canSave,
    saving: canSave && saving,
    keep,
    stopSaving,
    unsaving,
    makeTemporary,
    saveError: status.error,
    retrySave,
    savedApart: Boolean(status.apart),
    unsaved: unsaved?.error,
    retryUnsaved,
    forgetUnsaved,
    currentId: status.id,
    reset,
    open,
    dashboardsOf,
    dashboardDeleted,
    remove,
    deleted,
    createDashboard,
    removeDashboard,
    applyChange,
  };
}

export type Conversation = ReturnType<typeof useConversation>;
