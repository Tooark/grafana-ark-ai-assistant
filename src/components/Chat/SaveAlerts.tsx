import React from 'react';
import { t } from '@grafana/i18n';
import { Alert, Button } from '@grafana/ui';
import { Conversation } from '../../hooks/useConversation';

interface Props {
  chat: Pick<
    Conversation,
    'busy' | 'saveError' | 'retrySave' | 'savedApart' | 'unsaved' | 'retryUnsaved' | 'forgetUnsaved'
  >;
  /** Um alerta some com o botão que foi pressionado: o teclado precisa ir para outro lugar. */
  refocus: () => void;
}

/** O que não foi salvo, ou foi salvo de um jeito que o usuário não espera. */
export function SaveAlerts({ chat, refocus }: Props) {
  const tryAgain = (retry: () => void) => (
    <Button
      size="sm"
      variant="secondary"
      onClick={() => {
        refocus();
        retry();
      }}
    >
      {t('chat.save-again', 'Try again')}
    </Button>
  );
  return (
    <>
      {chat.unsaved && (
        <Alert
          title={t('chat.previous-not-saved', 'The previous conversation was not saved completely')}
          severity="warning"
          onRemove={() => {
            refocus();
            chat.forgetUnsaved();
          }}
        >
          <p>{chat.unsaved}</p>
          {tryAgain(chat.retryUnsaved)}
        </Alert>
      )}
      {chat.saveError && (
        <Alert title={t('chat.not-saved', 'This conversation is not being saved')} severity="warning">
          <p>{chat.saveError}</p>
          {!chat.busy && tryAgain(chat.retrySave)}
        </Alert>
      )}
      {chat.savedApart && (
        <Alert
          title={t(
            'chat.saved-apart',
            'This conversation was changed or deleted in another window, so it was saved again as a second one.'
          )}
          severity="info"
        />
      )}
    </>
  );
}
