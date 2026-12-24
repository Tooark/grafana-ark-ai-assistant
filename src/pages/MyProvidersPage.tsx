import React, { useCallback, useEffect, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { PluginPage } from '@grafana/runtime';
import { Alert, Button, Card, Combobox, ConfirmModal, Field, Input, Modal, SecretInput, useStyles2 } from '@grafana/ui';
import { DefaultModelField } from '../components/ModelFields/ModelFields';
import { UrlDescription } from '../components/UrlDescription/UrlDescription';
import { testIds } from '../components/testIds';
import { OLLAMA_URL_EXAMPLE } from '../constants';
import { useModelPreview } from '../hooks/useModelPreview';
import { ModelPreviewInput, api, errorMessage } from '../services/api';
import { backendErrorText } from '../services/errorText';
import { newProvider, personalProviders, ProviderTarget } from '../services/personalProviders';
import { KIND_LABELS, PersonalInput, PersonalProfile, PROVIDER_KINDS, ProviderKind, UserSettings } from '../types';

interface EditState {
  target: ProviderTarget;
  /** Como está salvo. Ausente em um provider novo. */
  saved?: PersonalProfile;
  input: PersonalInput;
  /** undefined = mantém a chave salva */
  newKey?: string;
}

const emptyInput: PersonalInput = { name: '', kind: 'anthropic', baseUrl: '', defaultModel: '' };

/** Foi selado com uma chave de armazenamento que o plugin não tem mais: só digitando a chave de API de novo. */
const isUnusable = (p: PersonalProfile, settings?: UserSettings) =>
  Boolean(settings?.storageKeyId) && p.sealed.split('.')[1] !== settings?.storageKeyId;

const canUse = (settings: UserSettings) => Boolean(settings.personalProvidersEnabled && settings.storageReady);

/** As configurações, e os providers do usuário. Quando não podem ser usados, os que ficaram ainda podem ser excluídos. */
async function read() {
  const settings = await api.settings();
  const list = personalProviders.list();
  return { settings, list: await (canUse(settings) ? list : list.catch(() => undefined)) };
}

function MyProvidersPage() {
  const s = useStyles2(getStyles);
  const [settings, setSettings] = useState<UserSettings>();
  const [list, setList] = useState<PersonalProfile[]>();
  const [error, setError] = useState<string>();
  const [edit, setEdit] = useState<EditState>();
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string>();
  const [deleting, setDeleting] = useState<PersonalProfile>();
  const [deleteError, setDeleteError] = useState<string>();
  const [testResults, setTestResults] = useState<Record<string, string>>({});

  const show = useCallback((found: Awaited<ReturnType<typeof read>>) => {
    setSettings(found.settings);
    setList(found.list);
  }, []);
  const reload = useCallback(() => read().then(show, (err) => setError(errorMessage(err))), [show]);

  useEffect(() => {
    reload();
  }, [reload]);

  const openForm = (next?: EditState) => {
    setFormError(undefined);
    setEdit(next);
  };

  const save = async () => {
    if (!edit) {
      return;
    }
    setSaving(true);
    setFormError(undefined);
    try {
      await personalProviders.save({ ...edit.input, apiKey: edit.newKey }, edit.target);
      // O resultado do último teste era o do provider como estava antes.
      setTestResults(({ [edit.target.id!]: _, ...others }) => others);
      openForm();
      await reload();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const test = async ({ id, sealed }: PersonalProfile) => {
    const show = (text: string) => setTestResults((r) => ({ ...r, [id]: text }));
    const failed = (reason: string) =>
      t('providers.test.failed', 'Failed: {{error}}', { interpolation: { escapeValue: false }, error: reason });
    show(t('providers.test.running', 'Testing…'));
    try {
      const res = await api.testPersonal(id, sealed);
      show(
        res.ok
          ? t('providers.test.ok', '', {
              count: res.modelCount ?? 0,
              defaultValue_one: 'OK: {{count}} model available',
              defaultValue_other: 'OK: {{count}} models available',
            })
          : failed(backendErrorText(undefined, res.error ?? String()))
      );
    } catch (err) {
      show(failed(errorMessage(err)));
    }
  };

  const remove = async ({ id }: PersonalProfile) => {
    setDeleting(undefined);
    setDeleteError(undefined);
    try {
      await personalProviders.remove(id);
      await reload();
    } catch (err) {
      setDeleteError(errorMessage(err));
      // Ela pode ter chegado ao Grafana, e só a resposta se perdeu.
      await read().then(show, () => undefined);
    }
  };

  let notice: React.ReactNode;
  if (error) {
    notice = (
      <Alert title={t('providers.error', 'Error')} severity="error">
        {error}
      </Alert>
    );
  } else if (settings && !settings.personalProvidersEnabled) {
    notice = (
      <Alert title={t('providers.disabled.title', 'Personal providers are disabled')} severity="info">
        {t('providers.disabled.body', 'An administrator can enable them in the plugin configuration.')}
      </Alert>
    );
  } else if (settings && !settings.storageReady) {
    notice = (
      <Alert title={t('providers.storage.title', 'Personal provider storage is not ready')} severity="warning">
        {settings.storageError
          ? backendErrorText(undefined, settings.storageError)
          : t('providers.storage.body', 'The storage of the plugin is not ready. Ask an administrator.')}
      </Alert>
    );
  }

  const body = (
    <>
      {notice ?? (
        <>
          <p className={s.muted}>
            {t(
              'providers.description',
              'Providers with API keys of your own, which other users cannot use. The keys are encrypted on the Grafana server and never shown again.'
            )}
          </p>
          <Button
            icon="plus"
            // A lista diz quais números já foram usados.
            disabled={!list}
            onClick={() => openForm({ target: newProvider(), input: { ...emptyInput }, newKey: '' })}
            data-testid={testIds.providers.add}
          >
            {t('providers.add', 'Add provider')}
          </Button>
        </>
      )}
      {notice && !error && Boolean(list?.length) && (
        <p>{t('providers.only-delete', 'What you added before is still stored. You can delete it here.')}</p>
      )}
      {deleteError && (
        <Alert
          className={s.list}
          title={t('providers.delete.failed', 'The deletion did not finish')}
          severity="error"
          onRemove={() => setDeleteError(undefined)}
        >
          {deleteError}
        </Alert>
      )}
      <div className={s.list}>
        {(error ? [] : list)?.map((p) => {
          const unusable = !notice && isUnusable(p, settings);
          return (
            <Card key={p.id} noMargin data-testid={testIds.providers.provider}>
              <Card.Heading>{p.name}</Card.Heading>
              <Card.Meta>
                {[
                  KIND_LABELS[p.kind],
                  p.defaultModel || t('providers.card.no-model', 'no default model'),
                  p.baseUrl,
                  p.hasSecret ? t('providers.card.key-set', 'key set') : t('providers.card.no-key', 'no key'),
                ]}
              </Card.Meta>
              {(unusable || testResults[p.id]) && (
                <Card.Description>
                  <span role="status">
                    {unusable
                      ? t(
                          'providers.card.unusable',
                          'Cannot be used: the storage key of the plugin was replaced. Edit this provider and enter its API key again.'
                        )
                      : testResults[p.id]}
                  </span>
                </Card.Description>
              )}
              {!notice && (
                <Card.Actions>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={unusable}
                    onClick={() => test(p)}
                    data-testid={testIds.providers.test}
                  >
                    {t('providers.card.test', 'Test')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      openForm({
                        target: { id: p.id },
                        saved: p,
                        input: {
                          name: p.name,
                          kind: p.kind,
                          baseUrl: p.baseUrl ?? '',
                          defaultModel: p.defaultModel ?? '',
                        },
                        newKey: unusable ? '' : undefined,
                      })
                    }
                    data-testid={testIds.providers.edit}
                  >
                    {t('providers.card.edit', 'Edit')}
                  </Button>
                </Card.Actions>
              )}
              <Card.SecondaryActions>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setDeleting(p)}
                  data-testid={testIds.providers.delete}
                >
                  {t('providers.card.delete', 'Delete')}
                </Button>
              </Card.SecondaryActions>
            </Card>
          );
        })}
      </div>
    </>
  );

  return (
    // O menu e o breadcrumb pegam o nome do plugin.json, que o Grafana não traduz;
    // o título da página pode ser traduzido.
    <PluginPage renderTitle={() => <h1>{t('providers.title', 'My providers')}</h1>}>
      <div data-testid={testIds.providers.container}>{body}</div>
      {edit && (
        <EditModal
          edit={edit}
          settings={settings}
          saving={saving}
          formError={formError}
          onChange={setEdit}
          onSave={save}
          // O que já foi pedido ao Grafana não volta atrás: fechar agora esconderia o resultado.
          onDismiss={() => !saving && openForm()}
        />
      )}
      {deleting && (
        <ConfirmModal
          isOpen
          title={t('providers.delete.title', 'Delete provider')}
          body={t('providers.delete.question', 'Delete "{{name}}" from your providers?', {
            interpolation: { escapeValue: false },
            name: deleting.name,
          })}
          description={
            deleting.hasSecret
              ? t(
                  'providers.delete.not-revoked',
                  'Deleting it here does not revoke its API key. If you no longer need the key, revoke it at the AI service.'
                )
              : undefined
          }
          confirmText={t('providers.card.delete', 'Delete')}
          dismissText={t('providers.edit.cancel', 'Cancel')}
          onConfirm={() => remove(deleting)}
          onDismiss={() => setDeleting(undefined)}
        />
      )}
    </PluginPage>
  );
}

const URL_PATTERN = /^https?:\/\/[^/\s]/i;

/** O que a prévia de modelos pode usar. A chave salva é oferecida (selada) só enquanto não for trocada. */
function previewInput({ input, saved, newKey }: EditState): ModelPreviewInput | undefined {
  const { kind } = input;
  const baseUrl = input.baseUrl.trim();
  const typed = newKey?.trim() ?? '';
  const reused = saved?.hasSecret && newKey === undefined ? saved : undefined;
  if (kind === 'ollama' ? !URL_PATTERN.test(baseUrl) : !typed && !reused) {
    return undefined;
  }
  return {
    kind,
    baseUrl: kind === 'ollama' ? baseUrl : undefined,
    apiKey: typed || undefined,
    // Para o Ollama o backend reutiliza a chave salva só se a URL não tiver mudado.
    id: reused?.id,
    sealed: reused?.sealed,
  };
}

interface EditModalProps {
  edit: EditState;
  settings?: UserSettings;
  saving: boolean;
  formError?: string;
  onChange: (edit: EditState) => void;
  onSave: () => void;
  onDismiss: () => void;
}

function EditModal({ edit, settings, saving, formError, onChange, onSave, onDismiss }: EditModalProps) {
  const kind = edit.input.kind;
  const models = useModelPreview(previewInput(edit), api.previewPersonal);
  const setInput = (patch: Partial<PersonalInput>) => onChange({ ...edit, input: { ...edit.input, ...patch } });
  return (
    <Modal
      title={
        edit.saved ? t('providers.edit.title-edit', 'Edit provider') : t('providers.edit.title-add', 'Add provider')
      }
      isOpen
      onDismiss={onDismiss}
    >
      <Field label={t('providers.edit.name', 'Name')} required>
        <Input
          value={edit.input.name}
          maxLength={100}
          onChange={(e) => setInput({ name: e.currentTarget.value })}
          data-testid={testIds.providers.name}
        />
      </Field>
      <Field label={t('providers.edit.kind', 'Provider')}>
        <Combobox<ProviderKind>
          options={PROVIDER_KINDS.map((k) => ({ value: k, label: KIND_LABELS[k] }))}
          value={kind}
          onChange={(opt) =>
            // A chave de um serviço nunca é mandada para outro, nem para listar os modelos.
            opt.value !== kind &&
            onChange({
              ...edit,
              input: { ...edit.input, kind: opt.value, baseUrl: '', defaultModel: '' },
              newKey: '',
            })
          }
          disabled={Boolean(edit.saved)}
        />
      </Field>
      {kind === 'ollama' && (
        <Field
          label={t('providers.edit.ollama-url', 'Ollama URL')}
          required
          description={
            <UrlDescription url={edit.input.baseUrl}>
              {settings?.ollamaAllowedHosts?.length
                ? t('providers.edit.allowed-hosts', 'Allowed hosts: {{hosts}}', {
                    interpolation: { escapeValue: false },
                    hosts: settings.ollamaAllowedHosts.join(', '),
                  })
                : t('providers.edit.no-hosts', 'The administrator has not allowed any Ollama host yet.')}
            </UrlDescription>
          }
        >
          <Input
            value={edit.input.baseUrl}
            placeholder={OLLAMA_URL_EXAMPLE}
            onChange={(e) => setInput({ baseUrl: e.currentTarget.value })}
          />
        </Field>
      )}
      <Field
        label={t('providers.edit.api-key', 'API key')}
        required={kind !== 'ollama'}
        description={
          kind === 'ollama'
            ? t('providers.edit.api-key-ollama', 'Only if your Ollama is behind an authenticating proxy.')
            : t('providers.edit.api-key-cloud', 'Encrypted on the Grafana server and never shown again.')
        }
      >
        <SecretInput
          value={edit.newKey ?? ''}
          isConfigured={Boolean(edit.saved?.hasSecret) && edit.newKey === undefined}
          onReset={() => onChange({ ...edit, newKey: '' })}
          onChange={(e) => onChange({ ...edit, newKey: e.currentTarget.value })}
          autoComplete="off"
          data-testid={testIds.providers.apiKey}
        />
      </Field>
      <DefaultModelField
        state={models}
        value={edit.input.defaultModel}
        disabledHint={
          kind === 'ollama'
            ? t('providers.edit.hint-url', 'Enter the Ollama URL to load the models')
            : t('providers.edit.hint-key', 'Enter the API key to load the models')
        }
        onChange={(defaultModel) => setInput({ defaultModel })}
      />
      {formError && (
        <Alert title={t('providers.edit.save-error', 'Could not save')} severity="error">
          {formError}
        </Alert>
      )}
      <Modal.ButtonRow>
        <Button variant="secondary" fill="outline" onClick={onDismiss} disabled={saving}>
          {t('providers.edit.cancel', 'Cancel')}
        </Button>
        <Button onClick={onSave} disabled={saving || !edit.input.name.trim()} data-testid={testIds.providers.save}>
          {saving ? t('providers.edit.saving', 'Saving…') : t('providers.edit.save', 'Save')}
        </Button>
      </Modal.ButtonRow>
    </Modal>
  );
}

export default MyProvidersPage;

const getStyles = (theme: GrafanaTheme2) => ({
  muted: css({ color: theme.colors.text.secondary }),
  list: css({ marginTop: theme.spacing(2), display: 'flex', flexDirection: 'column', gap: theme.spacing(1) }),
});
