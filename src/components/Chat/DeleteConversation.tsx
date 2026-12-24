import React, { useEffect, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { Alert, Button, Checkbox, Modal, Spinner, useStyles2 } from '@grafana/ui';
import { Conversation } from '../../hooks/useConversation';
import { errorMessage } from '../../services/api';
import { DashboardState, deleteDashboard, readDashboardState } from '../../services/dashboards';
import { ConversationHeader } from '../../types';
import { testIds } from '../testIds';

interface Props {
  chat: Pick<Conversation, 'dashboardsOf' | 'dashboardDeleted' | 'remove'>;
  conversation: ConversationHeader;
  /** A conversa está aberta, e continua como temporária. */
  staysOpen?: boolean;
  onDismiss: () => void;
  onDeleted: () => void;
}

function note(d: DashboardState): string | undefined {
  switch (d.state) {
    case 'moved':
      return t('history.delete-moved', 'Was moved to another folder, so it stays.');
    case 'unknown':
      return t('history.delete-no-access', 'You cannot access it, so it stays.');
    default:
      return d.edited ? t('history.delete-edited', 'Was edited after it was created.') : undefined;
  }
}

/** Pergunta se os dashboards de uma conversa vão embora com ela. Por padrão eles ficam. */
export function DeleteConversation({ chat, conversation, staysOpen, onDismiss, onDeleted }: Props) {
  const s = useStyles2(getStyles);
  const [dashboards, setDashboards] = useState<DashboardState[] | undefined>(conversation.unreadable ? [] : undefined);
  const [unlisted, setUnlisted] = useState(Boolean(conversation.unreadable));
  // A lista é a do momento em que a pergunta abriu: uma resposta que termina depois não desfaz a escolha.
  const [dashboardsOf] = useState(() => chat.dashboardsOf);
  const [chosen, setChosen] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (conversation.unreadable) {
      return;
    }
    let ignore = false;
    const find = async () => {
      const all = await Promise.all((await dashboardsOf(conversation)).map(readDashboardState));
      return all.filter((d) => d.state !== 'gone');
    };
    find()
      .then((found) => !ignore && setDashboards(found))
      .catch(() => {
        // Uma conversa que não abre ainda pode ser excluída.
        if (!ignore) {
          setDashboards([]);
          setUnlisted(true);
        }
      });
    return () => {
      ignore = true;
    };
  }, [conversation, dashboardsOf]);

  const remove = async () => {
    setWorking(true);
    setError(undefined);
    try {
      // Dashboards primeiro: se um falhar, a conversa ainda leva até ele.
      for (const d of dashboards?.filter((x) => chosen.includes(x.uid)) ?? []) {
        await deleteDashboard(d);
        chat.dashboardDeleted(d.uid);
        setDashboards((prev) => prev?.filter((x) => x.uid !== d.uid));
      }
      await chat.remove(conversation.id);
      onDeleted();
    } catch (err) {
      setError(errorMessage(err));
      setWorking(false);
    }
  };

  return (
    // Enquanto exclui, Escape não a fecha: o usuário precisa saber se deu certo.
    <Modal isOpen title={t('history.delete', 'Delete conversation')} onDismiss={() => !working && onDismiss()}>
      <p>
        {conversation.unreadable
          ? t('history.delete-unreadable', 'This conversation can no longer be opened. Delete it?')
          : t('history.delete-question', 'Delete "{{title}}" from your history?', {
              interpolation: { escapeValue: false },
              title: conversation.title,
            })}
      </p>
      {staysOpen && (
        <p>{t('history.delete-stays-open', 'It stays on screen as a temporary conversation until you leave it.')}</p>
      )}
      {!dashboards && <Spinner />}
      {unlisted && (
        <p>
          {t(
            'history.delete-unlisted',
            'Dashboards that were created in it cannot be listed here. They stay in Grafana.'
          )}
        </p>
      )}
      {dashboards && dashboards.length > 0 && (
        <>
          <p>
            {t(
              'history.delete-dashboards',
              'These dashboards were created in it. Select the ones to delete too, for everyone:'
            )}
          </p>
          {dashboards.map((d) => (
            <div key={d.uid} className={s.dashboard}>
              <Checkbox
                label={d.title}
                description={note(d)}
                disabled={working || d.state !== 'ok'}
                value={chosen.includes(d.uid)}
                onChange={(e) =>
                  setChosen(e.currentTarget.checked ? [...chosen, d.uid] : chosen.filter((x) => x !== d.uid))
                }
              />
            </div>
          ))}
        </>
      )}
      {error && (
        <Alert title={t('history.delete-failed', 'The deletion did not finish')} severity="error">
          {error}
        </Alert>
      )}
      <Modal.ButtonRow>
        <Button variant="secondary" fill="outline" onClick={onDismiss} disabled={working}>
          {t('history.cancel', 'Cancel')}
        </Button>
        <Button
          variant="destructive"
          onClick={remove}
          disabled={working || !dashboards}
          data-testid={testIds.chat.confirmDelete}
        >
          {chosen.length
            ? t('history.delete-both', 'Delete conversation and dashboards')
            : t('history.delete', 'Delete conversation')}
        </Button>
      </Modal.ButtonRow>
    </Modal>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  dashboard: css({ marginBottom: theme.spacing(1) }),
});
