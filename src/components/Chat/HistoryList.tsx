import React, { useCallback, useEffect, useRef, useState } from 'react';
import { css, cx } from '@emotion/css';
import { dateTimeFormat, dateTimeFormatTimeAgo, GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { Alert, Button, Icon, IconButton, Spinner, useStyles2 } from '@grafana/ui';
import { Conversation } from '../../hooks/useConversation';
import { errorMessage } from '../../services/api';
import { conversations } from '../../services/conversations';
import { ConversationHeader } from '../../types';
import { testIds } from '../testIds';
import { DeleteConversation } from './DeleteConversation';

interface Props {
  chat: Conversation;
  onClose: () => void;
}

/** As conversas salvas do usuário atual. */
export function HistoryList({ chat, onClose }: Props) {
  const s = useStyles2(getStyles);
  const { currentId, unsaving } = chat;
  const [list, setList] = useState<ConversationHeader[]>();
  const [error, setError] = useState<{ title: string; text: string }>();
  const [deleting, setDeleting] = useState<ConversationHeader>();
  // A lista substitui o chat, e uma linha excluída leva seus botões junto: o teclado continua aqui.
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => backRef.current?.focus(), []);

  const load = useCallback(() => {
    conversations.list().then(
      (found) => {
        setList(found);
        setError(undefined);
      },
      (err) => setError({ title: t('history.error', 'The history could not be read'), text: errorMessage(err) })
    );
  }, []);
  // A conversa da tela entra na lista quando a primeira gravação dela termina.
  useEffect(load, [load, currentId]);

  // Uma conversa que demora a abrir não toma a tela depois que o usuário escolheu outra
  // coisa, nem enquanto ele decide sobre a cópia salva da que está nela.
  const openingRef = useRef<AbortController>(undefined);
  useEffect(() => () => openingRef.current?.abort(), [unsaving]);

  const open = async (conversation: ConversationHeader) => {
    openingRef.current?.abort();
    const { signal } = (openingRef.current = new AbortController());
    setError(undefined);
    try {
      await chat.open(conversation, signal);
      if (!signal.aborted) {
        onClose();
      }
    } catch (err) {
      if (!signal.aborted) {
        setError({ title: t('history.open-error', 'The conversation could not be opened'), text: errorMessage(err) });
      }
    }
  };

  return (
    <div className={s.view} data-testid={testIds.chat.history}>
      <div className={s.header}>
        <Button ref={backRef} size="sm" variant="secondary" icon="arrow-left" onClick={onClose}>
          {t('history.back', 'Back to the conversation')}
        </Button>
      </div>
      {error && (
        <Alert title={error.title} severity="error">
          {error.text}
        </Alert>
      )}
      {!chat.canSave && (
        <p className={s.muted}>
          {t(
            'history.saving-off',
            'The administrator turned off saving. What you saved before can still be opened and deleted.'
          )}
        </p>
      )}
      {!list && !error && <Spinner />}
      {list?.length === 0 && (
        <p className={s.muted}>
          {chat.canSave
            ? t(
                'history.empty',
                'No saved conversations yet. Turn on "Save conversation" in a conversation to find it here later.'
              )
            : t('history.none', 'You have no saved conversations.')}
        </p>
      )}
      <ul className={s.list}>
        {list?.map((c) => (
          <li
            key={c.id}
            className={cx(s.item, c.id === currentId && s.current)}
            aria-current={c.id === currentId || undefined}
            data-testid={testIds.chat.conversation}
          >
            {c.unreadable ? (
              <span className={cx(s.open, s.muted)}>
                <Icon name="lock" size="sm" />{' '}
                {t('history.unreadable', 'Cannot be opened: the storage key of the plugin or your login was changed.')}
              </span>
            ) : (
              <button
                type="button"
                className={s.open}
                onClick={() => open(c)}
                data-testid={testIds.chat.openConversation}
              >
                <span className={s.title}>{c.title || t('history.untitled', 'Untitled')}</span>
                <span className={s.muted} title={dateTimeFormat(c.updatedAt)}>
                  {dateTimeFormatTimeAgo(c.updatedAt)}
                  <span className="sr-only"> ({dateTimeFormat(c.updatedAt)})</span>
                  {c.dashboards > 0 &&
                    ' · ' +
                      t('history.dashboards', 'dashboards: {{total}}', {
                        interpolation: { escapeValue: false },
                        total: c.dashboards,
                      })}
                </span>
              </button>
            )}
            <IconButton
              name="trash-alt"
              tooltip={t('history.delete-named', 'Delete conversation: {{title}}', {
                interpolation: { escapeValue: false },
                title: c.title || t('history.untitled', 'Untitled'),
              })}
              onClick={() => {
                openingRef.current?.abort();
                setDeleting(c);
              }}
              data-testid={testIds.chat.deleteConversation}
            />
          </li>
        ))}
      </ul>
      {deleting && (
        <DeleteConversation
          chat={chat}
          conversation={deleting}
          onDismiss={() => setDeleting(undefined)}
          onDeleted={() => {
            setDeleting(undefined);
            chat.deleted(deleting.id);
            load();
            backRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  view: css({ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: theme.spacing(1) }),
  header: css({ display: 'flex' }),
  list: css({ listStyle: 'none', flex: 1, minHeight: 0, overflowY: 'auto', maxWidth: theme.spacing(90) }),
  item: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(0.5, 1),
    borderBottom: `1px solid ${theme.colors.border.weak}`,
    '&:hover': { background: theme.colors.action.hover },
  }),
  // Sobre o fundo selecionado a cor secundária fica apagada demais para ler.
  current: css({ background: theme.colors.action.selected, '& span': { color: theme.colors.text.primary } }),
  open: css({
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    textAlign: 'left',
    background: 'none',
    border: 'none',
    padding: theme.spacing(0.5, 0),
  }),
  title: css({ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  muted: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
});
