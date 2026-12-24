import { useCallback, useRef, useState } from 'react';
import { t } from '@grafana/i18n';
import { api, errorMessage } from '../services/api';
import { personalProviders } from '../services/personalProviders';
import { ToolContext } from '../tools/args';
import { executeTool, ToolResult } from '../tools/grafanaTools';
import { visibleDatasourceTypes } from '../tools/http';
import { Message, ToolDecision, Usage } from '../types';
import { Screen } from '../utils/screen';

/** Parada forçada do loop no navegador; o backend também limita as rodadas de ferramentas. */
const MAX_STEPS = 12;

export interface ChatOptions {
  profile: string;
  model: string;
  useTools: boolean;
  /** O dashboard que o usuário está vendo ao perguntar. */
  screen?: Screen;
}

/**
 * Responde às chamadas de ferramenta que ficaram sem resultado (após um
 * cancelamento ou um erro), para que o histórico continue válido para a
 * próxima requisição.
 */
export function closeDanglingToolCalls(history: Message[]): Message[] {
  // Os IDs de chamada de ferramenta podem se repetir entre turnos, por isso só
  // contam os resultados depois da última mensagem do assistente.
  let lastIdx = -1;
  history.forEach((m, i) => {
    if (m.role === 'assistant') {
      lastIdx = i;
    }
  });
  if (lastIdx < 0) {
    return history;
  }
  const answered = new Set(
    history
      .slice(lastIdx + 1)
      .filter((m) => m.role === 'tool')
      .map((m) => m.toolCallId)
  );
  const out = [...history];
  for (const call of history[lastIdx].toolCalls ?? []) {
    if (!answered.has(call.id)) {
      out.push({
        role: 'tool',
        toolCallId: call.id,
        toolName: call.name,
        content: 'Cancelled by the user.',
        isError: true,
      });
    }
  }
  return out;
}

/**
 * Executa uma ferramenta, a menos que esta pergunta já tenha feito a mesma
 * chamada. Modelos menores podem repetir uma chamada para sempre; é o lembrete
 * que os faz responder.
 */
export async function executeOnce(
  decision: ToolDecision,
  done: Map<string, ToolResult>,
  ctx?: ToolContext
): Promise<ToolResult> {
  const key = `${decision.name} ${JSON.stringify(decision.arguments ?? {})}`;
  const previous = done.get(key);
  if (previous) {
    return {
      content: `You already made this exact call. Use its result to answer, or try something else. It was: ${previous.content}`,
      isError: previous.isError,
    };
  }
  const result = await executeTool(decision, ctx);
  done.set(key, result);
  return result;
}

/**
 * Mantém só os campos que o backend aceita. Ele rejeita os desconhecidos, por
 * isso os campos só de exibição não podem voltar junto com o histórico.
 */
export function toWire({ role, content, toolCalls, toolCallId, toolName, isError }: Message): Message {
  return {
    role,
    content,
    toolCalls: toolCalls?.map(({ id, name, arguments: args, providerMeta }) => ({
      id,
      name,
      arguments: args,
      providerMeta,
    })),
    toolCallId,
    toolName,
    isError,
  };
}

interface Run {
  cancelled: boolean;
  abort: AbortController;
  /** A conversa até aqui, com a pergunta. */
  history: Message[];
}

/**
 * Conduz o loop da conversa: pergunta ao backend, executa as chamadas de
 * ferramenta permitidas com a sessão do próprio usuário e devolve os
 * resultados, até uma resposta final. Salvá-la é trabalho do useConversation.
 */
export function useChat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [usage, setUsage] = useState<Usage>({ inputTokens: 0, outputTokens: 0 });
  const [notice, setNotice] = useState<string>();
  const runRef = useRef<Run | undefined>(undefined);

  const send = useCallback(
    async (text: string, { screen, ...opts }: ChatOptions) => {
      const run: Run = { cancelled: false, abort: new AbortController(), history: messages };
      runRef.current = run;
      const add = (message: Message) => {
        run.history = [...run.history, message];
        setMessages(run.history);
      };
      add({ role: 'user', content: text });
      setBusy(true);
      setError(undefined);
      setNotice(undefined);
      const done = new Map<string, ToolResult>();
      try {
        // Lido a cada pergunta: outra janela pode ter alterado ou excluído um provider pessoal.
        const sealed = await personalProviders.sealedFor(opts.profile);
        if (run.cancelled) {
          return;
        }
        const base = {
          ...opts,
          sealed,
          datasourceTypes: visibleDatasourceTypes(),
          // O resto da tela fica aqui: as próprias ferramentas o aplicam.
          screen: screen && { dashboardUid: screen.dashboardUid, panelId: screen.panelId },
        };
        for (let step = 0; step < MAX_STEPS; step++) {
          const resp = await api.chat({ ...base, messages: run.history.map(toWire) }, run.abort.signal);
          if (run.cancelled) {
            return;
          }
          add({ ...resp.message, unverifiedValues: resp.unverifiedValues });
          setUsage((u) => ({
            inputTokens: u.inputTokens + (resp.usage?.inputTokens ?? 0),
            outputTokens: u.outputTokens + (resp.usage?.outputTokens ?? 0),
          }));
          if (resp.toolLimitReached) {
            setNotice(t('chat.notice.tool-limit', 'The tool call limit for this question was reached.'));
          }
          if (!resp.toolCalls?.length) {
            return;
          }
          for (const decision of resp.toolCalls) {
            const result = await executeOnce(decision, done, { offered: resp.toolsOffered, question: text, screen });
            if (run.cancelled) {
              return;
            }
            add({
              role: 'tool',
              toolCallId: decision.id,
              toolName: decision.name,
              content: result.content,
              isError: result.isError,
              links: result.links?.length ? result.links : undefined,
              draft: result.draft,
              change: result.change,
            });
          }
        }
        setNotice(t('chat.notice.too-many-steps', 'Stopped after too many steps.'));
      } catch (err) {
        if (!run.cancelled) {
          setError(errorMessage(err));
          setMessages(closeDanglingToolCalls(run.history));
        }
      } finally {
        if (runRef.current === run) {
          setBusy(false);
        }
      }
    },
    [messages]
  );

  const cancel = useCallback(() => {
    const run = runRef.current;
    if (!run) {
      return;
    }
    run.cancelled = true;
    run.abort.abort();
    setMessages((prev) => closeDanglingToolCalls(prev));
    setBusy(false);
  }, []);

  const reset = useCallback(() => {
    cancel();
    setMessages([]);
    setError(undefined);
    setNotice(undefined);
    setUsage({ inputTokens: 0, outputTokens: 0 });
  }, [cancel]);

  /** Continua uma conversa salva. */
  const load = useCallback((saved: Message[]) => setMessages(saved), []);

  /** Altera uma mensagem, também na lista da pergunta em andamento, que substitui a da tela a cada passo. */
  const patch = useCallback((message: Message, change: Partial<Message>) => {
    const next = { ...message, ...change };
    const apply = (list: Message[]) => list.map((m) => (m === message ? next : m));
    if (runRef.current) {
      runRef.current.history = apply(runRef.current.history);
    }
    setMessages(apply);
  }, []);

  return { messages, busy, error, notice, usage, send, cancel, reset, load, patch };
}
