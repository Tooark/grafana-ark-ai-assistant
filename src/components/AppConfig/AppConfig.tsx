import React, { useEffect, useMemo, useState } from 'react';
import { lastValueFrom } from 'rxjs';
import { css } from '@emotion/css';
import { AppPluginMeta, GrafanaTheme2, PluginConfigPageProps, PluginMeta } from '@grafana/data';
import { t } from '@grafana/i18n';
import { getBackendSrv } from '@grafana/runtime';
import {
  Alert,
  Button,
  Checkbox,
  Combobox,
  ConfirmButton,
  Field,
  FieldSet,
  InlineSwitch,
  Input,
  SecretInput,
  Stack,
  Switch,
  TagsInput,
  Text,
  TextArea,
  useStyles2,
} from '@grafana/ui';
import { OLLAMA_URL_EXAMPLE } from '../../constants';
import { useModelPreview } from '../../hooks/useModelPreview';
import { ModelPreviewInput, api, errorMessage } from '../../services/api';
import { backendErrorText } from '../../services/errorText';
import { FOLDER_TITLE } from '../../services/dashboards';
import { MAX_PROVIDERS } from '../../services/personalProviders';
import { AppSettings, GlobalProvider, KIND_LABELS, OrgRole, PROVIDER_KINDS, ProviderKind, ToolInfo } from '../../types';
import { AllowedModelsField, DefaultModelField } from '../ModelFields/ModelFields';
import { UrlDescription } from '../UrlDescription/UrlDescription';
import { testIds } from '../testIds';

export interface AppConfigProps extends PluginConfigPageProps<AppPluginMeta<AppSettings>> {}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const URL_PATTERN = /^https?:\/\/[^/\s]/i;
/** Metade do limite em bytes de pkg/config, porque acentos ocupam dois. */
const MAX_INSTRUCTIONS = 2000;
const providerKey = (id: string) => `providerKey_${id}`;
const DATA_TOOLS = [
  'get_panel_data',
  'query_prometheus',
  'query_loki',
  'list_metrics',
  'list_alert_rules',
  'investigate',
];
const DEFAULT_TOOLS = ['list_dashboards', 'get_dashboard', 'list_datasources'];
const TOOL_NAMES = [...DEFAULT_TOOLS, ...DATA_TOOLS, 'create_dashboard', 'add_to_dashboard', 'edit_panel'];
/**
 * Ferramentas que alteram o Grafana pelo clique do usuário: o administrador escolhe quem as recebe.
 * O papel é o padrão de pkg/tools.
 */
const ROLE_TOOLS: Record<string, OrgRole> = {
  create_dashboard: 'Editor',
  add_to_dashboard: 'Editor',
  edit_panel: 'Editor',
};
/** Os providers novos são numerados: provider-1, provider-2... */
const NUMBERED_ID = /^provider-(\d+)$/;
const numberOf = (id: string) => Number(NUMBERED_ID.exec(id)?.[1] ?? 0);

const roleOptions = (): Array<{ value: OrgRole; label: string }> => [
  { value: 'Viewer', label: t('config.role.viewer', 'Viewer') },
  { value: 'Editor', label: t('config.role.editor', 'Editor') },
  { value: 'Admin', label: t('config.role.admin', 'Admin') },
];

function toolLabel(name: string): string {
  switch (name) {
    case 'list_dashboards':
      return t('config.tools.list-dashboards', 'List dashboards');
    case 'get_dashboard':
      return t('config.tools.get-dashboard', 'Read dashboard structure (panels and queries)');
    case 'get_panel_data':
      return t('config.tools.get-panel-data', 'Read the values of dashboard panels (any data source)');
    case 'list_metrics':
      return t('config.tools.list-metrics', 'List metric and label names (Prometheus and Loki)');
    case 'list_datasources':
      return t('config.tools.list-datasources', 'List data sources');
    case 'query_prometheus':
      return t('config.tools.query-prometheus', 'Write and run Prometheus queries');
    case 'query_loki':
      return t('config.tools.query-loki', 'Write and run Loki queries (log lines)');
    case 'list_alert_rules':
      return t('config.tools.list-alert-rules', 'List alert rules and their state');
    case 'investigate':
      return t('config.tools.investigate', 'Investigate alerts and errors (follows alert, logs and traces)');
    case 'create_dashboard':
      return t('config.tools.create-dashboard', 'Prepare new dashboards (the user confirms each one)');
    case 'add_to_dashboard':
      return t(
        'config.tools.add-to-dashboard',
        'Prepare new panels for existing dashboards (the user confirms each change)'
      );
    case 'edit_panel':
      return t(
        'config.tools.edit-panel',
        'Prepare changes to panels of existing dashboards (the user confirms each change)'
      );
    default:
      return name;
  }
}

function toolNote(name: string): string | undefined {
  if (name === 'add_to_dashboard') {
    return t(
      'config.tools.adds-own',
      'Saved with the permissions of the user, as a new version of the dashboard. Each new panel is a copy of a panel the user can read, or a PromQL or LogQL query'
    );
  }
  if (name === 'edit_panel') {
    return t(
      'config.tools.edits-own',
      'Saved with the permissions of the user, as a new version of the dashboard. Only title, description, kind of chart, unit, thresholds, and a query that is PromQL or LogQL'
    );
  }
  if (name === 'create_dashboard') {
    return t(
      'config.tools.creates-own',
      'Saved with the permissions of the user, in a folder "{{folder}} - user name" that only that user and administrators can open',
      { interpolation: { escapeValue: false }, folder: FOLDER_TITLE }
    );
  }
  return DATA_TOOLS.includes(name) ? t('config.tools.sends-data', 'Sends data to the provider') : undefined;
}

interface ProviderRow extends GlobalProvider {
  /** Key estável do React; não é salva. */
  uid: number;
  isNew?: boolean;
  /** undefined mantém a chave armazenada; '' a remove. */
  newKey?: string;
}

let nextUid = 1;

function randomKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

const trimUrl = (u?: string) => (u ?? '').trim().replace(/\/+$/, '');

function validate(rows: ProviderRow[]): string | undefined {
  const seen = new Set<string>();
  for (const p of rows) {
    if (!ID_PATTERN.test(p.id)) {
      return t('config.validate.id', 'Provider ID "{{id}}" must use lowercase letters, digits and hyphens (max 40).', {
        interpolation: { escapeValue: false },
        id: p.id,
      });
    }
    if (seen.has(p.id)) {
      return t('config.validate.duplicate', 'Duplicate provider ID "{{id}}".', {
        interpolation: { escapeValue: false },
        id: p.id,
      });
    }
    seen.add(p.id);
    if (!p.name.trim()) {
      return t('config.validate.name', 'Provider "{{id}}" needs a name.', {
        interpolation: { escapeValue: false },
        id: p.id,
      });
    }
    if (p.kind === 'ollama' && !p.baseUrl?.trim()) {
      return t('config.validate.ollama-url', 'Provider "{{id}}" (Ollama) needs a base URL.', {
        interpolation: { escapeValue: false },
        id: p.id,
      });
    }
    const allowed = p.allowedModels ?? [];
    const def = p.defaultModel?.trim();
    if (def && allowed.length > 0 && !allowed.includes(def)) {
      return t(
        'config.validate.default-not-allowed',
        'Provider "{{id}}": the default model must be one of the allowed models.',
        { interpolation: { escapeValue: false }, id: p.id }
      );
    }
  }
  return undefined;
}

/**
 * O que a prévia de modelos pode usar para uma linha. Uma chave armazenada é
 * oferecida (pelo ID) só quando o tipo e a URL ainda coincidem com o provider
 * salvo; o backend confere isso de novo.
 */
function previewInput(
  row: ProviderRow,
  saved: GlobalProvider | undefined,
  keyStored: boolean
): ModelPreviewInput | undefined {
  const baseUrl = trimUrl(row.baseUrl);
  if (baseUrl && !URL_PATTERN.test(baseUrl)) {
    return undefined;
  }
  const typed = row.newKey?.trim() ?? '';
  const reuse =
    !row.isNew &&
    keyStored &&
    row.newKey === undefined &&
    saved !== undefined &&
    saved.kind === row.kind &&
    trimUrl(saved.baseUrl) === baseUrl;
  if (row.kind === 'ollama' ? !baseUrl : !typed && !reuse) {
    return undefined;
  }
  return {
    kind: row.kind,
    baseUrl: baseUrl || undefined,
    apiKey: typed || undefined,
    id: !typed && reuse ? row.id : undefined,
  };
}

interface ProviderCardProps {
  row: ProviderRow;
  saved?: GlobalProvider;
  keyStored: boolean;
  testResult?: string;
  onChange: (patch: Partial<ProviderRow>) => void;
  onRemove: () => void;
  onTest: () => void;
}

function ProviderCard({ row, saved, keyStored, testResult, onChange, onRemove, onTest }: ProviderCardProps) {
  const s = useStyles2(getStyles);
  // Um provider novo ou editado carrega seus modelos na hora; um salvo e
  // intocado espera até que um campo de modelo receba o foco.
  const [active, setActive] = useState(Boolean(row.isNew));
  const input = previewInput(row, saved, keyStored);
  const models = useModelPreview(input, api.previewGlobal, active);
  const change = (patch: Partial<ProviderRow>) => {
    if ('kind' in patch || 'baseUrl' in patch || 'newKey' in patch) {
      setActive(true);
    }
    onChange(patch);
  };
  const activate = () => setActive(true);
  const isOllama = row.kind === 'ollama';
  const disabledHint = isOllama
    ? t('config.provider.hint-url', 'Enter the base URL to load the models')
    : t('config.provider.hint-key', 'Enter the API key to load the models');

  return (
    // Nomeado, para que os mesmos campos de vários providers possam ser distinguidos sem ver o cartão.
    <div
      className={s.card}
      role="group"
      aria-label={row.name.trim() || row.id}
      data-testid={testIds.appConfig.provider}
    >
      <div className={s.cardHeader}>
        <Stack gap={1} alignItems="center">
          <Text weight="medium">{row.name.trim() || row.id}</Text>
          <Text color="secondary">{KIND_LABELS[row.kind]}</Text>
        </Stack>
        <Stack gap={1} alignItems="center">
          <InlineSwitch
            label={t('config.provider.enabled', 'Enabled')}
            showLabel
            transparent
            value={row.enabled}
            onChange={(e) => change({ enabled: e.currentTarget.checked })}
          />
          <Button
            size="sm"
            variant="secondary"
            icon="heart-rate"
            disabled={row.isNew}
            onClick={onTest}
            tooltip={t('config.provider.test-tooltip', 'Tests the saved configuration')}
          >
            {t('config.provider.test', 'Test')}
          </Button>
          <ConfirmButton
            size="sm"
            confirmText={t('config.provider.remove', 'Remove')}
            confirmVariant="destructive"
            onConfirm={onRemove}
          >
            {t('config.provider.remove', 'Remove')}
          </ConfirmButton>
        </Stack>
      </div>
      {/* Sempre presente, para que o resultado seja lido em voz alta quando chegar. */}
      <div className={s.muted} role="status">
        {testResult}
      </div>

      <div className={s.grid}>
        <Field label={t('config.provider.id', 'ID')}>
          {/* Atribuído por esta página e nunca alterado: a chave armazenada depende dele. */}
          <Input value={row.id} disabled />
        </Field>
        <Field label={t('config.provider.name', 'Name')}>
          <Input
            data-testid={testIds.appConfig.providerName}
            value={row.name}
            onChange={(e) => change({ name: e.currentTarget.value })}
          />
        </Field>
        <Field label={t('config.provider.kind', 'Provider')}>
          <Combobox<ProviderKind>
            options={PROVIDER_KINDS.map((k) => ({ value: k, label: KIND_LABELS[k] }))}
            value={row.kind}
            onChange={(opt) =>
              // A chave de um serviço nunca é mandada para outro, nem para listar os modelos.
              opt.value !== row.kind && change({ kind: opt.value, newKey: '', defaultModel: '', allowedModels: [] })
            }
          />
        </Field>
        <Field label={t('config.provider.min-role', 'Minimum role')}>
          <Combobox<OrgRole>
            options={roleOptions()}
            value={row.minRole ?? 'Viewer'}
            onChange={(opt) => change({ minRole: opt.value })}
          />
        </Field>

        <Field
          className={s.span2}
          label={t('config.provider.base-url', 'Base URL')}
          description={
            <UrlDescription url={row.baseUrl}>
              {isOllama
                ? t('config.provider.base-url-ollama', 'Required, e.g. http://192.168.1.50:11434')
                : t('config.provider.base-url-cloud', 'Optional; empty uses the public API')}
            </UrlDescription>
          }
          invalid={Boolean(row.baseUrl?.trim()) && !URL_PATTERN.test(row.baseUrl!.trim())}
          error={t('config.provider.base-url-error', 'Use an http:// or https:// URL')}
        >
          <Input
            value={row.baseUrl ?? ''}
            placeholder={isOllama ? OLLAMA_URL_EXAMPLE : ''}
            onChange={(e) => change({ baseUrl: e.currentTarget.value })}
          />
        </Field>
        <Field
          className={s.span2}
          label={t('config.provider.api-key', 'API key')}
          description={
            isOllama
              ? t('config.provider.api-key-ollama', 'Only for an authenticating proxy')
              : t('config.provider.api-key-cloud', 'Stored encrypted by Grafana; never shown to users')
          }
        >
          <SecretInput
            value={row.newKey ?? ''}
            isConfigured={keyStored && !row.isNew && row.newKey === undefined}
            onReset={() => change({ newKey: '' })}
            onChange={(e) => change({ newKey: e.currentTarget.value })}
            autoComplete="off"
          />
        </Field>

        <div className={s.span2} onFocus={activate}>
          <DefaultModelField
            state={models}
            value={row.defaultModel}
            allowed={row.allowedModels}
            disabledHint={disabledHint}
            onChange={(defaultModel) => change({ defaultModel })}
          />
        </div>
        <div className={s.span2} onFocus={activate}>
          <AllowedModelsField
            state={models}
            value={row.allowedModels ?? []}
            disabledHint={disabledHint}
            onChange={(allowedModels) => change({ allowedModels })}
          />
        </div>
      </div>
    </div>
  );
}

const AppConfig = ({ plugin }: AppConfigProps) => {
  const s = useStyles2(getStyles);
  const { jsonData, secureJsonFields } = plugin.meta;
  const savedById = useMemo(
    () => new Map((jsonData?.providers ?? []).map((p) => [p.id, p] as const)),
    [jsonData?.providers]
  );
  const [rows, setRows] = useState<ProviderRow[]>(() =>
    (jsonData?.providers ?? []).map((p) => ({ ...p, uid: nextUid++ }))
  );
  const [removed, setRemoved] = useState<string[]>([]);
  // O maior número que um ID já teve, para que um provider removido não empreste seu ID a um novo.
  const [seq, setSeq] = useState(() =>
    Math.max(jsonData?.providerSeq ?? 0, ...(jsonData?.providers ?? []).map((p) => numberOf(p.id)))
  );
  const [personalEnabled, setPersonalEnabled] = useState(Boolean(jsonData?.personalProvidersEnabled));
  const [historyEnabled, setHistoryEnabled] = useState(jsonData?.savedConversations ?? true);
  const [ollamaHosts, setOllamaHosts] = useState<string[]>(jsonData?.ollamaAllowedHosts ?? []);
  const [tools, setTools] = useState<string[]>(jsonData?.enabledTools ?? DEFAULT_TOOLS);
  const [toolRoles, setToolRoles] = useState<Record<string, OrgRole>>(jsonData?.toolMinRoles ?? {});
  const [dataToCloud, setDataToCloud] = useState(Boolean(jsonData?.allowDataToCloud));
  const [instructions, setInstructions] = useState(jsonData?.instructions ?? '');
  const [limits, setLimits] = useState(jsonData?.limits ?? {});
  const [newStorageKey, setNewStorageKey] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [backendInfo, setBackendInfo] = useState<{ configError?: string; storageError?: string; tools?: ToolInfo[] }>();
  const [testResults, setTestResults] = useState<Record<string, string>>({});

  const storageKeySet = Boolean(secureJsonFields?.storageKey);
  const storageKeyCreated = storageKeySet || Boolean(jsonData?.storageKeyCreated);
  /** Se algo que precisa da chave já está ligado. */
  const usesStorage = Boolean(jsonData?.personalProvidersEnabled || jsonData?.savedConversations);

  useEffect(() => {
    if (!plugin.meta.enabled) {
      return;
    }
    api
      .settings()
      .then((st) => setBackendInfo({ configError: st.configError, storageError: st.storageError, tools: st.tools }))
      .catch(() => setBackendInfo(undefined));
  }, [plugin.meta.enabled]);

  const updateRow = (uid: number, patch: Partial<ProviderRow>) =>
    setRows((r) => r.map((row) => (row.uid === uid ? { ...row, ...patch } : row)));

  const removeRow = (row: ProviderRow) => {
    if (!row.isNew) {
      setRemoved((r) => [...r, row.id]);
    }
    setRows((r) => r.filter((x) => x.uid !== row.uid));
  };

  const addRow = () => {
    const id = `provider-${seq + 1}`;
    setSeq(seq + 1);
    setRows((r) => [
      ...r,
      {
        uid: nextUid++,
        id,
        name: '',
        kind: 'anthropic',
        enabled: true,
        minRole: 'Viewer',
        isNew: true,
        newKey: '',
      },
    ]);
  };

  const test = async (id: string) => {
    setTestResults((r) => ({ ...r, [id]: t('config.test.running', 'Testing…') }));
    try {
      const res = await api.testGlobal(id);
      setTestResults((r) => ({
        ...r,
        [id]: res.ok
          ? t('config.test.ok', '', {
              count: res.modelCount ?? 0,
              defaultValue_one: 'OK: {{count}} model',
              defaultValue_other: 'OK: {{count}} models',
            })
          : t('config.test.failed', 'Failed: {{error}}', {
              interpolation: { escapeValue: false },
              error: backendErrorText(undefined, res.error ?? String()),
            }),
      }));
    } catch (err) {
      setTestResults((r) => ({
        ...r,
        [id]: t('config.test.failed', 'Failed: {{error}}', {
          interpolation: { escapeValue: false },
          error: errorMessage(err),
        }),
      }));
    }
  };

  const onSave = async () => {
    const problem = validate(rows);
    if (problem) {
      setError(problem);
      return;
    }
    setError(undefined);
    const secureJsonData: Record<string, string> = {};
    // Limpa os segredos dos providers excluídos (um valor vazio sobrescreve).
    for (const id of removed) {
      if (!rows.some((r) => r.id === id)) {
        secureJsonData[providerKey(id)] = '';
      }
    }
    for (const r of rows) {
      if (r.newKey !== undefined && (r.newKey !== '' || !r.isNew)) {
        secureJsonData[providerKey(r.id)] = r.newKey.trim();
      }
    }
    const settings: AppSettings = {
      // Mantém as configurações que esta página não mostra.
      ...jsonData,
      providers: rows.map(({ uid, isNew, newKey, ...p }) => ({
        ...p,
        baseUrl: p.baseUrl?.trim() || undefined,
        defaultModel: p.defaultModel?.trim() || undefined,
        allowedModels: p.allowedModels?.length ? p.allowedModels : undefined,
      })),
      personalProvidersEnabled: personalEnabled,
      savedConversations: historyEnabled,
      ollamaAllowedHosts: ollamaHosts,
      providerSeq: seq || undefined,
      enabledTools: tools,
      toolMinRoles: Object.keys(toolRoles).length ? toolRoles : undefined,
      allowDataToCloud: dataToCloud,
      instructions: instructions.trim() || undefined,
      limits,
    };
    setSaving(true);
    try {
      // Quem usa uma destas opções precisa de uma chave, então não o obrigue a procurar o botão. Mas só na primeira vez:
      // uma chave que falta depois pode ser uma que o Grafana não consegue ler agora, e quem decide é o administrador.
      const needsKey = personalEnabled || historyEnabled;
      const storageKey = newStorageKey ?? (needsKey && !storageKeyCreated ? randomKey() : undefined);
      settings.storageKeyCreated = storageKeyCreated || Boolean(storageKey) || undefined;
      // Uma chave no lugar de outra torna ilegível o que já foi salvo. Só quem pediu a troca faz isso.
      if (storageKey && (storageKeySet || !(await hasStorageKey(plugin.meta.id)))) {
        secureJsonData.storageKey = storageKey;
      }
      await updatePlugin(plugin.meta.id, {
        enabled: true,
        pinned: true,
        jsonData: settings,
        secureJsonData: Object.keys(secureJsonData).length ? secureJsonData : undefined,
      });
      // O Grafana não tem uma forma suportada de atualizar o meta do plugin sem recarregar a página.
      window.location.reload();
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  };

  const limitInput = (key: keyof typeof limits, label: string, description: string) => (
    <Field label={label} description={description}>
      <Input
        type="number"
        min={1}
        value={limits[key] ?? ''}
        placeholder={t('config.limits.default', 'default')}
        onChange={(e) => {
          const v = parseInt(e.currentTarget.value, 10);
          setLimits({ ...limits, [key]: Number.isNaN(v) ? undefined : v });
        }}
      />
    </Field>
  );

  return (
    <div data-testid={testIds.appConfig.container} className={s.page}>
      {backendInfo?.configError && (
        <Alert title={t('config.config-error', 'The saved configuration has problems')} severity="warning">
          {backendInfo.configError}
        </Alert>
      )}

      <FieldSet label={t('config.global.title', 'Global providers')}>
        <p className={s.muted}>
          {t(
            'config.global.description',
            'Shared by every user with the minimum role. API keys are stored encrypted by Grafana and only used by the plugin backend; users never see them.'
          )}
        </p>
        {rows.map((row) => (
          <ProviderCard
            key={row.uid}
            row={row}
            saved={savedById.get(row.id)}
            keyStored={Boolean(secureJsonFields?.[providerKey(row.id)])}
            testResult={testResults[row.id]}
            onChange={(patch) => updateRow(row.uid, patch)}
            onRemove={() => removeRow(row)}
            onTest={() => test(row.id)}
          />
        ))}
        <Button icon="plus" variant="secondary" onClick={addRow} data-testid={testIds.appConfig.addProvider}>
          {t('config.global.add', 'Add provider')}
        </Button>
      </FieldSet>

      <FieldSet label={t('config.personal.title', 'Personal providers')}>
        <Field
          label={t('config.personal.enabled', 'Allow users to add their own providers')}
          description={t(
            'config.personal.description',
            'Each user can add up to {{total}} providers with API keys of their own, which other users cannot use. The keys are encrypted and kept in the Grafana database.',
            { total: MAX_PROVIDERS }
          )}
        >
          <Switch value={personalEnabled} onChange={(e) => setPersonalEnabled(e.currentTarget.checked)} />
        </Field>
        <Field
          label={t('config.personal.ollama-hosts', 'Allowed Ollama hosts')}
          description={t(
            'config.personal.ollama-hosts-description',
            'host or host:port, e.g. 192.168.1.50:11434. Without a port, every port of the host is allowed. Anything else is refused (SSRF protection).'
          )}
        >
          <TagsInput
            tags={ollamaHosts}
            placeholder={t('config.personal.ollama-hosts-placeholder', 'Add a host and press Enter')}
            onChange={setOllamaHosts}
          />
        </Field>
      </FieldSet>

      <FieldSet label={t('config.history.title', 'Saved conversations')}>
        <Field
          label={t('config.history.enabled', 'Let users save conversations')}
          description={t(
            'config.history.description',
            'Every conversation is temporary until its user turns on "Save conversation". Saved ones are encrypted, include the Grafana data read for the answers, and cannot be opened by other users. They are kept in the Grafana database, where one can take about 20 times its size, because Grafana keeps older versions. When this is off, users can still open and delete what they saved.'
          )}
        >
          <Switch value={historyEnabled} onChange={(e) => setHistoryEnabled(e.currentTarget.checked)} />
        </Field>
      </FieldSet>

      <FieldSet label={t('config.storage.title', 'Encrypted storage')}>
        <p className={s.muted}>
          {t('config.storage.description', 'Needed for personal providers and for saved conversations.')}
        </p>
        <Field
          label={t('config.personal.storage-key', 'Storage key')}
          description={t(
            'config.personal.storage-key-description',
            'AES-256 key that encrypts personal API keys and saved conversations. If it is lost or replaced, what is stored can no longer be read.'
          )}
        >
          <Stack gap={1} alignItems="center">
            <span className={s.status}>
              {newStorageKey
                ? t('config.personal.key-generated', 'New key generated (saved on Save)')
                : storageKeySet
                  ? t('config.personal.key-configured', 'Configured')
                  : t('config.personal.key-missing', 'Not configured')}
            </span>
            {storageKeySet ? (
              <ConfirmButton
                confirmText={t('config.personal.replace-key', 'Replace key')}
                confirmVariant="destructive"
                onConfirm={() => setNewStorageKey(randomKey())}
                // Depois de confirmar, os dois botões continuam ali: este desfaz a troca.
                onCancel={() => setNewStorageKey(undefined)}
                data-testid={testIds.appConfig.generateKey}
              >
                {t('config.personal.replace-key', 'Replace key')}
              </ConfirmButton>
            ) : (
              <Button
                variant="secondary"
                onClick={() => setNewStorageKey(randomKey())}
                disabled={Boolean(newStorageKey)}
                data-testid={testIds.appConfig.generateKey}
              >
                {t('config.personal.generate-key', 'Generate key')}
              </Button>
            )}
          </Stack>
        </Field>
        {backendInfo?.storageError && (storageKeyCreated || usesStorage) && (
          <Alert title={t('config.personal.storage-error', 'Storage not ready')} severity="warning">
            {backendErrorText(undefined, backendInfo.storageError)}
          </Alert>
        )}
      </FieldSet>

      <FieldSet label={t('config.tools.title', 'Grafana tools')}>
        <p className={s.muted}>
          {t(
            'config.tools.description',
            "Tools only read, and run in the user's browser with the user's own Grafana permissions. Their results are sent to the selected AI provider. The last three prepare something that only the user's click saves."
          )}
        </p>
        <div className={s.tools}>
          {TOOL_NAMES.map((name) => (
            <div key={name}>
              <Checkbox
                label={toolLabel(name)}
                description={toolNote(name)}
                value={tools.includes(name)}
                onChange={(e) => setTools(e.currentTarget.checked ? [...tools, name] : tools.filter((x) => x !== name))}
              />
              {name in ROLE_TOOLS && tools.includes(name) && (
                <Field
                  className={s.toolRole}
                  label={t('config.tools.min-role', 'Minimum role')}
                  description={t(
                    'config.tools.min-role-description',
                    'The lowest role that gets this from the assistant. It does not give permissions: Grafana still decides what each user may save.'
                  )}
                  noMargin
                >
                  <Combobox<OrgRole>
                    data-testid={testIds.appConfig.toolRole(name)}
                    options={roleOptions()}
                    value={toolRoles[name] ?? ROLE_TOOLS[name]}
                    onChange={(opt) => setToolRoles((r) => ({ ...r, [name]: opt.value }))}
                  />
                </Field>
              )}
            </div>
          ))}
        </div>
        {!tools.includes('get_panel_data') && (
          <Alert
            severity="info"
            className={s.top}
            title={t('config.tools.no-values-title', 'The assistant cannot read values yet')}
          >
            {t(
              'config.tools.no-values',
              'It can find dashboards and describe their panels, but not answer questions such as "how much CPU is in use?". Enable "Read the values of dashboard panels" for that.'
            )}
          </Alert>
        )}
        <Field
          label={t('config.tools.data-to-cloud', 'Allow data tools with cloud providers')}
          description={t(
            'config.tools.data-to-cloud-description',
            'When off, metric, log and alert tools are only offered with models that run on your own Ollama server. The cloud models of Ollama count as cloud. Dashboard and data source metadata tools are always offered when enabled.'
          )}
          className={s.top}
        >
          <Switch value={dataToCloud} onChange={(e) => setDataToCloud(e.currentTarget.checked)} />
        </Field>
      </FieldSet>

      <FieldSet label={t('config.instructions.title', 'Instructions for the assistant')}>
        <Field
          label={t('config.instructions.label', 'What it should know about this environment')}
          description={t(
            'config.instructions.description',
            'Names, normal values and steps to investigate a problem. Sent to the AI provider with every question. Do not write passwords here: users of this Grafana can read it.'
          )}
        >
          <TextArea
            value={instructions}
            rows={6}
            maxLength={MAX_INSTRUCTIONS}
            placeholder={t(
              'config.instructions.example',
              '- pve1 and pve2 are the Proxmox hosts; nas01 is the storage.\n- Backups run from 02:00 to 04:00, so high disk use is normal then.\n- If a container is down, check the memory of its host first.'
            )}
            onChange={(e) => setInstructions(e.currentTarget.value)}
          />
        </Field>
      </FieldSet>

      <FieldSet label={t('config.limits.title', 'Limits (per user)')}>
        <div className={s.limits}>
          {limitInput(
            'requestsPerMinute',
            t('config.limits.rpm', 'Requests per minute'),
            t('config.limits.default-value', 'Default {{value}}', { interpolation: { escapeValue: false }, value: 20 })
          )}
          {limitInput(
            'maxConcurrent',
            t('config.limits.concurrent', 'Concurrent requests'),
            t('config.limits.default-value', 'Default {{value}}', { interpolation: { escapeValue: false }, value: 2 })
          )}
          {limitInput(
            'maxOutputTokens',
            t('config.limits.output-tokens', 'Max output tokens'),
            t('config.limits.default-value', 'Default {{value}}', {
              interpolation: { escapeValue: false },
              value: 4096,
            })
          )}
          {limitInput(
            'maxToolRounds',
            t('config.limits.tool-rounds', 'Tool rounds per question'),
            t('config.limits.default-value', 'Default {{value}}', { interpolation: { escapeValue: false }, value: 8 })
          )}
          {limitInput(
            'requestTimeoutSeconds',
            t('config.limits.timeout', 'Timeout (seconds)'),
            t('config.limits.default-value', 'Default {{value}}', { interpolation: { escapeValue: false }, value: 300 })
          )}
          {limitInput(
            'ollamaContextTokens',
            t('config.limits.ollama-context', 'Ollama context (tokens)'),
            t(
              'config.limits.ollama-context-description',
              'Default 8192. Higher values read larger dashboards but use more GPU memory'
            )
          )}
          {limitInput(
            'maxSavedConversations',
            t('config.limits.conversations', 'Saved conversations'),
            t(
              'config.limits.conversations-description',
              'Default 100, at most 1000. They are kept in the Grafana database'
            )
          )}
        </div>
      </FieldSet>

      {error && (
        <Alert title={t('config.save-error', 'Cannot save')} severity="error">
          {error}
        </Alert>
      )}
      <Button onClick={onSave} disabled={saving} data-testid={testIds.appConfig.submit}>
        {saving ? t('config.saving', 'Saving…') : t('config.save', 'Save configuration')}
      </Button>
    </div>
  );
};

export default AppConfig;

const getStyles = (theme: GrafanaTheme2) => ({
  page: css({ maxWidth: theme.spacing(150) }),
  muted: css({ color: theme.colors.text.secondary, marginBottom: theme.spacing(1) }),
  status: css({ color: theme.colors.text.secondary, minWidth: theme.spacing(20) }),
  card: css({
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.secondary,
    padding: theme.spacing(2),
    marginBottom: theme.spacing(2),
  }),
  cardHeader: css({
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.spacing(1),
    paddingBottom: theme.spacing(1.5),
    marginBottom: theme.spacing(1.5),
    borderBottom: `1px solid ${theme.colors.border.weak}`,
  }),
  // Cada campo preenche sua célula, para que rótulos e inputs se alinhem entre as linhas.
  grid: css({
    display: 'grid',
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    columnGap: theme.spacing(2),
    alignItems: 'start',
    [theme.breakpoints.down('lg')]: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
    [theme.breakpoints.down('sm')]: { gridTemplateColumns: 'minmax(0, 1fr)' },
  }),
  span2: css({
    gridColumn: 'span 2',
    [theme.breakpoints.down('sm')]: { gridColumn: 'auto' },
  }),
  tools: css({
    display: 'grid',
    gridTemplateColumns: `repeat(auto-fill, minmax(min(${theme.spacing(40)}, 100%), 1fr))`,
    gap: theme.spacing(1.5),
  }),
  // Abaixo do seu checkbox, alinhado com o texto do checkbox.
  toolRole: css({ marginTop: theme.spacing(1), marginLeft: theme.spacing(3), maxWidth: theme.spacing(35) }),
  limits: css({
    display: 'grid',
    gridTemplateColumns: `repeat(auto-fill, minmax(${theme.spacing(22.5)}, 1fr))`,
    columnGap: theme.spacing(2),
    // Os rótulos quebram em alturas diferentes; os inputs continuam na mesma linha.
    alignItems: 'end',
  }),
  top: css({ marginTop: theme.spacing(2) }),
});

/** Se há uma chave agora: outro administrador pode ter salvado uma depois que esta página foi aberta. */
const hasStorageKey = async (pluginId: string) => {
  const response = getBackendSrv().fetch<PluginMeta>({
    url: `/api/plugins/${pluginId}/settings`,
    showErrorAlert: false,
  });
  return Boolean((await lastValueFrom(response)).data.secureJsonFields?.storageKey);
};

const updatePlugin = async (pluginId: string, data: Partial<PluginMeta>) => {
  const response = getBackendSrv().fetch({
    url: `/api/plugins/${pluginId}/settings`,
    method: 'POST',
    data,
  });
  return lastValueFrom(response);
};
