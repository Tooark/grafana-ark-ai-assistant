import React, { KeyboardEvent, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2, ThemeContext } from '@grafana/data';
import { t } from '@grafana/i18n';
import { config, getAppEvents, ThemeChangedEvent } from '@grafana/runtime';
import { ErrorBoundaryAlert, Icon, IconButton, useStyles2 } from '@grafana/ui';
import { ChatView } from '../components/Chat/ChatView';
import { testIds } from '../components/testIds';
import { useConversation } from '../hooks/useConversation';
import { assistantStore } from './store';

interface Props {
  /** A janela está fechada e não tem nada a guardar. */
  onUnused: () => void;
}

/** Esta árvore não fica dentro da do Grafana, por isso precisa do próprio provider de tema. */
export function AssistantWindow({ onUnused }: Props) {
  const [theme, setTheme] = useState(config.theme2);
  useEffect(() => {
    const sub = getAppEvents()
      .getStream(ThemeChangedEvent)
      .subscribe((event) => setTheme(event.payload));
    return () => sub.unsubscribe();
  }, []);
  return (
    <ThemeContext.Provider value={theme}>
      <Window onUnused={onUnused} />
    </ThemeContext.Provider>
  );
}

function Window({ onUnused }: Props) {
  const s = useStyles2(getStyles);
  const { open, wide, screen, focus } = useSyncExternalStore(assistantStore.subscribe, assistantStore.get);
  const [showSettings, setShowSettings] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  // Fica aqui, para que fechar a janela não encerre a conversa.
  const chat = useConversation(open);
  // Também fica aqui: Escape fecha a janela, e uma mensagem escrita pela metade precisa continuar lá.
  const [draft, setDraft] = useState('');
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);
  const unused = !open && !chat.messages.length && !chat.busy && !chat.unsaved && !draft;

  useEffect(() => {
    if (unused) {
      onUnused();
    }
  }, [unused, onUnused]);

  // Abrir leva o teclado para dentro da janela: ela é a última coisa da página, longe do botão.
  useEffect(() => {
    if (open) {
      (ref.current?.querySelector<HTMLElement>('textarea') ?? ref.current)?.focus();
    }
  }, [open]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // Um diálogo aberto daqui é desenhado em outro ponto da página, mas ainda informa suas teclas aqui,
    // e uma lista de opções aberta se fecha antes.
    const inside = e.target instanceof Element && e.currentTarget.contains(e.target);
    const listOpen = e.target instanceof Element && e.target.getAttribute('aria-expanded') === 'true';
    if (e.key === 'Escape' && inside && !listOpen && !e.nativeEvent.isComposing) {
      e.stopPropagation();
      assistantStore.close();
    }
  };

  if (!open) {
    return null;
  }
  return (
    // Não é modal: o dashboard ao lado continua utilizável.
    <section
      ref={ref}
      className={cx(s.window, wide && s.wide)}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      data-testid={testIds.assistant.window}
    >
      <div className={s.header}>
        <Icon name="ai-sparkle" />
        <h2 id={titleId} className={s.title}>
          {t('assistant.title', 'Ark AI Assistant')}
        </h2>
        <IconButton
          name="plus"
          tooltip={t('chat.new', 'New conversation')}
          onClick={() => {
            chat.reset();
            setShowHistory(false);
          }}
          disabled={!chat.messages.length && !chat.busy}
        />
        {chat.historyOn && (
          <IconButton
            name="history"
            tooltip={t('chat.history', 'History')}
            aria-expanded={showHistory}
            onClick={() => setShowHistory(!showHistory)}
          />
        )}
        <IconButton
          name="sliders-v-alt"
          tooltip={t('assistant.settings', 'Provider and model')}
          aria-expanded={showSettings}
          onClick={() => setShowSettings(!showSettings)}
        />
        <IconButton
          name={wide ? 'compress-arrows' : 'expand-arrows-alt'}
          tooltip={wide ? t('assistant.narrow', 'Make narrower') : t('assistant.wide', 'Make wider')}
          onClick={assistantStore.toggleWide}
          className={s.resize}
        />
        <IconButton
          name="times"
          tooltip={t('assistant.close', 'Close')}
          onClick={assistantStore.close}
          data-testid={testIds.assistant.close}
        />
      </div>
      <ErrorBoundaryAlert>
        <ChatView
          compact
          chat={chat}
          draft={draft}
          onDraft={setDraft}
          showSettings={showSettings}
          showHistory={showHistory}
          onShowHistory={setShowHistory}
          screen={screen}
          onClearPanel={focus ? assistantStore.clearFocus : undefined}
        />
      </ErrorBoundaryAlert>
    </section>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  window: css({
    position: 'fixed',
    // Deixa livre a barra lateral do próprio dashboard, na borda direita.
    right: theme.spacing(8),
    bottom: theme.spacing(2),
    width: theme.spacing(52.5),
    height: `min(${theme.spacing(90)}, calc(100vh - ${theme.spacing(14)}))`,
    maxWidth: `calc(100vw - ${theme.spacing(10)})`,
    display: 'flex',
    flexDirection: 'column',
    // Acima da página, abaixo dos menus abertos pelos controles da janela.
    zIndex: theme.zIndex.sidemenu,
    background: theme.colors.background.primary,
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
    boxShadow: theme.shadows.z3,
    // Celular: a largura toda, já que ali a barra lateral do dashboard não fica ao lado.
    [theme.breakpoints.down('sm')]: {
      left: theme.spacing(1),
      right: theme.spacing(1),
      width: 'auto',
      maxWidth: 'none',
    },
    // Tela baixa ou zoom grande: a altura toda, para que o campo de mensagem continue na tela.
    '@media (max-height: 520px)': {
      top: theme.spacing(1),
      bottom: theme.spacing(1),
      height: 'auto',
    },
  }),
  // Não há para onde alargar em uma tela mais estreita que a janela larga.
  resize: css({ '@media (max-width: 820px)': { display: 'none' } }),
  wide: css({ width: theme.spacing(90) }),
  header: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(1, 1.5),
    borderBottom: `1px solid ${theme.colors.border.weak}`,
  }),
  title: css({ flex: 1, margin: 0, fontSize: theme.typography.h5.fontSize }),
});
