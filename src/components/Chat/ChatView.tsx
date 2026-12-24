import React, { KeyboardEvent, ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2, locationUtil } from '@grafana/data';
import { t } from '@grafana/i18n';
import { config } from '@grafana/runtime';
import {
  Alert,
  Button,
  Combobox,
  ComboboxOption,
  EmptyState,
  Field,
  Icon,
  IconButton,
  InlineField,
  InlineSwitch,
  LinkButton,
  Stack,
  TextArea,
  Tooltip,
  useStyles2,
} from '@grafana/ui';
import { PLUGIN_ID, ROUTES } from '../../constants';
import { Conversation } from '../../hooks/useConversation';
import { useNarrow } from '../../hooks/useNarrow';
import { ScreenInfo, useScreenInfo } from '../../hooks/useScreenInfo';
import { api, errorMessage } from '../../services/api';
import { isPersonal, personalProviders, toView } from '../../services/personalProviders';
import { KIND_LABELS, Model, ProfileView } from '../../types';
import { Screen } from '../../utils/screen';
import { prefixRoute } from '../../utils/utils.routing';
import { testIds } from '../testIds';
import { DeleteConversation } from './DeleteConversation';
import { HistoryList } from './HistoryList';
import { MessageList } from './MessageList';
import { SaveAlerts } from './SaveAlerts';

/** Por usuário e organização: o "provider-1" de cada um é outro provider, e o navegador pode ser dividido. */
const selectionKey = () => [PLUGIN_ID, 'lastSelection', config.namespace, config.bootData.user.uid].join('.');

interface Selection {
  profile?: string;
  model?: string;
  useTools: boolean;
}

function loadSelection(): Selection {
  try {
    const raw = window.localStorage.getItem(selectionKey());
    if (raw) {
      return { useTools: true, ...JSON.parse(raw) };
    }
  } catch {
    // ignora
  }
  return { useTools: true };
}

function suggestions(info: ScreenInfo | undefined): string[] {
  if (info?.panel) {
    return [
      t('chat.suggestions.panel-explain', 'Explain this panel and its current values.'),
      t('chat.suggestions.panel-abnormal', 'Is there anything abnormal in this panel?'),
    ];
  }
  if (info) {
    return [
      t('chat.suggestions.dashboard-summary', 'Summarize what this dashboard shows now.'),
      t('chat.suggestions.dashboard-abnormal', 'Is there anything abnormal in this dashboard?'),
    ];
  }
  return [
    t('chat.suggestions.dashboards', 'Which dashboards can I access?'),
    t('chat.suggestions.datasources', 'Which data sources are available to me?'),
    t('chat.suggestions.summary', 'Summarize what the main dashboard shows.'),
  ];
}

interface Props {
  /** Pertence ao pai, para que a conversa possa sobreviver a esta view. */
  chat: Conversation;
  /** O layout estreito da janela do assistente. */
  compact?: boolean;
  /** Só no layout compacto: mostra os campos de provider e modelo. */
  showSettings?: boolean;
  /** Mostra as conversas salvas no lugar da atual. */
  showHistory: boolean;
  onShowHistory: (show: boolean) => void;
  /** O dashboard que o usuário está vendo. */
  screen?: Screen;
  onClearPanel?: () => void;
  /** A mensagem em escrita, quando o pai a guarda (a janela guarda, mesmo depois de fechada). */
  draft?: string;
  onDraft?: (text: string) => void;
}

export function ChatView({
  chat,
  compact = false,
  showSettings = true,
  showHistory,
  onShowHistory,
  screen,
  onClearPanel,
  draft,
  onDraft,
}: Props) {
  const s = useStyles2(getStyles);
  const { settings } = chat;
  const [globals, setGlobals] = useState<ProfileView[]>();
  const [globalsError, setGlobalsError] = useState<string>();
  const [own, setOwn] = useState<{ profiles: ProfileView[]; error?: string }>();
  const loadError = chat.settingsError ?? globalsError;
  const [catalog, setCatalog] = useState<{ ref: string; models: Model[]; error?: string }>();
  const [selection, setSelection] = useState<Selection>(loadSelection);
  const [ownInput, setOwnInput] = useState('');
  const input = draft ?? ownInput;
  const setInput = onDraft ?? setOwnInput;
  const info = useScreenInfo(screen);
  // No celular o rótulo fica acima do campo, e o campo ocupa a linha toda.
  const stacked = useNarrow();
  const saveHelpId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    api
      .providers()
      .then(setGlobals)
      .catch((err) => setGlobalsError(errorMessage(err)));
  }, []);

  /** Se este usuário pode ter providers próprios. Eles ficam no armazenamento dele, então é preciso ser alguém. */
  const canOwn =
    settings && Boolean(settings.personalProvidersEnabled && settings.storageReady && config.bootData.user.isSignedIn);

  const loadOwn = useCallback(
    () =>
      personalProviders.list().then(
        (list) => setOwn({ profiles: list.map(toView) }),
        (err) => setOwn({ profiles: [], error: errorMessage(err) })
      ),
    []
  );

  useEffect(() => {
    if (canOwn) {
      loadOwn();
    }
  }, [canOwn, loadOwn]);

  const profiles = useMemo(
    () => (globals && (canOwn ? own : settings) ? [...globals, ...(own?.profiles ?? [])] : undefined),
    [globals, canOwn, own, settings]
  );

  const profile = useMemo(() => {
    const chosen = profiles?.find((p) => p.ref === selection.profile);
    if (chosen || !selection.profile) {
      return chosen ?? profiles?.[0];
    }
    // O que foi escolhido não está mais aqui. Um global pode dar lugar a outro, porque os dois são do administrador.
    // Entre a conta da empresa e a do usuário, só ele decide para onde vão os dados.
    return isPersonal(selection.profile) ? undefined : profiles && globals?.[0];
  }, [profiles, globals, selection.profile]);

  // Carrega o catálogo de modelos sempre que o provider muda.
  useEffect(() => {
    if (!profile) {
      return;
    }
    let cancelled = false;
    api
      .models(profile.ref, profile.sealed)
      .then((list) => !cancelled && setCatalog({ ref: profile.ref, models: list }))
      .catch((err) => !cancelled && setCatalog({ ref: profile.ref, models: [], error: errorMessage(err) }));
    return () => {
      cancelled = true;
    };
  }, [profile]);

  const current = catalog && catalog.ref === profile?.ref ? catalog : undefined;
  const models = useMemo(() => current?.models ?? [], [current]);
  const modelsError = current?.error;

  const model = selection.profile === profile?.ref && selection.model ? selection.model : (profile?.defaultModel ?? '');

  const update = useCallback((next: Partial<Selection>) => {
    setSelection((prev) => {
      const merged = { ...prev, ...next };
      window.localStorage.setItem(selectionKey(), JSON.stringify(merged));
      return merged;
    });
  }, []);

  const profileOptions: Array<ComboboxOption<string>> = (profiles ?? []).map((p) => ({
    value: p.ref,
    label: p.name,
    description: `${KIND_LABELS[p.kind]} · ${p.scope === 'global' ? t('chat.scope.global', 'global') : t('chat.scope.personal', 'personal')}`,
  }));

  const modelOptions: Array<ComboboxOption<string>> = useMemo(() => {
    const opts = models.map((m) => ({
      value: m.id,
      label: m.id,
      description: m.name && m.name !== m.id ? m.name : undefined,
    }));
    if (model && !opts.some((o) => o.value === model)) {
      opts.unshift({ value: model, label: model, description: undefined });
    }
    return opts;
  }, [models, model]);

  const canSend = Boolean(profile && model && input.trim() && !chat.busy);

  const submit = (text = input) => {
    if (!profile || !model || !text.trim() || chat.busy) {
      return;
    }
    if (profile.ref !== selection.profile) {
      // O que respondeu sem ter sido escolhido também é lembrado: a próxima pergunta não vai para outro lugar.
      update({ profile: profile.ref, model: undefined });
    }
    setInput('');
    // O botão pressionado muda ou some: o teclado volta para o campo de mensagem.
    inputRef.current?.focus();
    chat.send(text.trim(), {
      profile: profile.ref,
      model,
      useTools: selection.useTools,
      screen: info ? screen : undefined,
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter também confirma um caractere em composição (japonês, chinês, coreano).
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  // As ferramentas que este usuário recebe: algumas exigem um papel mais alto que o dele.
  const enabledTools = settings?.tools.filter((tool) => tool.enabled && tool.allowed !== false) ?? [];
  const saveHelp = t(
    'chat.save-title',
    'Off: temporary, gone when you leave or reload the page. On: kept encrypted in Grafana, where other users cannot open it.'
  );
  const layout = cx(s.view, compact && s.compact);
  // Espera a gravação em andamento, e o usuário pode já ter ido para o histórico.
  const unsaving = chat.unsaving && (
    <DeleteConversation
      chat={chat}
      staysOpen
      conversation={chat.unsaving}
      onDismiss={chat.keep}
      onDeleted={chat.makeTemporary}
    />
  );

  if (loadError) {
    return (
      <div className={layout}>
        <Alert title={t('chat.load-error', 'Could not load the assistant')} severity="error">
          {loadError}
        </Alert>
      </div>
    );
  }

  if (showHistory && chat.historyOn) {
    return (
      <div className={layout}>
        <HistoryList chat={chat} onClose={() => onShowHistory(false)} />
        {unsaving}
      </div>
    );
  }

  if (profiles && profiles.length === 0 && !own?.error) {
    return (
      <div className={layout} data-testid={testIds.chat.empty}>
        <EmptyState
          variant="call-to-action"
          hideImage={compact}
          message={t('chat.empty.title', 'No AI provider is available to you yet')}
        >
          {settings?.isAdmin
            ? t('chat.empty.admin', 'Add a global provider in the plugin configuration.')
            : t('chat.empty.user', 'Ask an administrator to add a global provider.')}
          {canOwn && ' ' + t('chat.empty.personal', 'You can also add your own provider.')}
          <div className={s.emptyActions}>
            {settings?.isAdmin && (
              <LinkButton href={locationUtil.assureBaseUrl(`/plugins/${PLUGIN_ID}`)} icon="cog">
                {t('chat.empty.configuration', 'Configuration')}
              </LinkButton>
            )}
            {canOwn && (
              <LinkButton
                href={locationUtil.assureBaseUrl(prefixRoute(ROUTES.Providers))}
                variant="secondary"
                icon="plus"
              >
                {t('chat.empty.add-mine', 'Add my provider')}
              </LinkButton>
            )}
          </div>
        </EmptyState>
      </div>
    );
  }

  return (
    <div className={layout} data-testid={testIds.chat.container}>
      {own?.error && (
        <Alert title={t('chat.own-providers.error', 'Could not load your own providers')} severity="warning">
          <p>{own.error}</p>
          <Button size="sm" variant="secondary" onClick={loadOwn}>
            {t('chat.own-providers.retry', 'Try again')}
          </Button>
        </Alert>
      )}
      {profiles && !profile && !own?.error && (
        <Alert
          title={t(
            'chat.own-providers.unavailable',
            'The provider you used last is not available. Choose another one.'
          )}
          severity="info"
        />
      )}
      {(!compact || showSettings || (profiles && !model)) && (
        <div className={cx(s.choices, stacked && s.stacked)}>
          <Choice label={t('chat.provider', 'Provider')} stacked={stacked} labelWidth={12} grow={compact}>
            <Combobox
              options={profileOptions}
              value={profile?.ref ?? null}
              onChange={(opt) => opt && update({ profile: opt.value, model: undefined })}
              width={stacked ? undefined : compact ? 30 : 32}
              placeholder={t('chat.provider-placeholder', 'Choose a provider')}
            />
          </Choice>
          <Choice
            label={t('chat.model', 'Model')}
            stacked={stacked}
            labelWidth={compact ? 12 : 10}
            invalid={Boolean(modelsError)}
            // Um modelo é sempre de um provider já escolhido.
            disabled={!profile}
            grow={compact}
          >
            <Combobox
              options={modelOptions}
              value={model || null}
              onChange={(opt) => opt && update({ profile: profile?.ref, model: opt.value })}
              createCustomValue={!profile?.allowedModels?.length}
              width={stacked ? undefined : compact ? 30 : 40}
              placeholder={t('chat.model-placeholder', 'Choose or type a model')}
              data-testid={testIds.chat.model}
            />
          </Choice>
          <InlineField
            label={t('chat.tools', 'Grafana tools')}
            tooltip={
              enabledTools.length
                ? t('chat.tools-tooltip', 'They only read, with your permissions: {{tools}}', {
                    interpolation: { escapeValue: false },
                    tools: enabledTools.map((tool) => tool.name).join(', '),
                  })
                : t('chat.tools-none', 'The administrator has not enabled any tool')
            }
            disabled={!enabledTools.length}
          >
            <InlineSwitch value={selection.useTools} onChange={(e) => update({ useTools: e.currentTarget.checked })} />
          </InlineField>
          {!compact && (
            <Button variant="secondary" icon="plus" onClick={chat.reset} disabled={!chat.messages.length && !chat.busy}>
              {t('chat.new', 'New conversation')}
            </Button>
          )}
          {!compact && chat.historyOn && (
            <Button
              variant="secondary"
              icon="history"
              onClick={() => onShowHistory(true)}
              data-testid={testIds.chat.showHistory}
            >
              {t('chat.history', 'History')}
            </Button>
          )}
          {modelsError && (
            // Abaixo dos campos, onde uma mensagem longa pode quebrar de linha.
            <p className={s.choiceError} role="alert">
              {t('models.error', 'Could not list models: {{error}}', {
                interpolation: { escapeValue: false },
                error: modelsError,
              })}
            </p>
          )}
        </div>
      )}

      {/* Um log: as respostas novas são lidas em voz alta conforme chegam. Focalizável, para rolar com o teclado. */}
      <div
        className={cx(s.messages, compact && s.compactMessages)}
        role="log"
        aria-label={t('chat.log', 'Conversation')}
        tabIndex={0}
      >
        {chat.messages.length === 0 && !chat.busy ? (
          <div className={compact ? undefined : s.welcome}>
            {!compact && <h2>{t('chat.welcome.title', 'Ask about your dashboards, metrics, logs and alerts')}</h2>}
            <p className={s.muted}>
              {profile
                ? t('chat.welcome.by', 'Answers are generated by {{provider}}.', {
                    interpolation: { escapeValue: false },
                    provider: KIND_LABELS[profile.kind],
                  })
                : t('chat.welcome.by-selected', 'Answers are generated by the provider you select.')}{' '}
              {t(
                'chat.welcome.limits',
                'The assistant sees only what you can see, and changes nothing in Grafana without your click.'
              )}
            </p>
            <Stack gap={1} wrap="wrap">
              {suggestions(info).map((q) => (
                <Button
                  key={q}
                  size="sm"
                  variant="secondary"
                  fill="outline"
                  className={s.suggestion}
                  onClick={() => submit(q)}
                  disabled={!profile || !model}
                >
                  {q}
                </Button>
              ))}
            </Stack>
          </div>
        ) : (
          <MessageList
            messages={chat.messages}
            busy={chat.busy}
            temporary={chat.canSave && !chat.saving}
            onCreateDashboard={chat.createDashboard}
            onRemoveDashboard={chat.removeDashboard}
            onApplyChange={chat.applyChange}
          />
        )}
      </div>

      {chat.error && (
        <Alert title={t('chat.request-failed', 'Request failed')} severity="error">
          {chat.error}
        </Alert>
      )}
      <SaveAlerts chat={chat} refocus={() => inputRef.current?.focus()} />
      {chat.notice && <Alert title={chat.notice} severity="info" />}

      <div className={s.status}>
        {info && selection.useTools && (
          <div className={s.screen} data-testid={testIds.chat.screen}>
            <Icon name={info.panel ? 'graph-bar' : 'apps'} size="sm" />
            <span className={s.screenName}>
              {info.panel
                ? t('chat.screen.panel', 'About the panel {{panel}}', {
                    interpolation: { escapeValue: false },
                    panel: info.panel,
                  })
                : t('chat.screen.dashboard', 'Seeing {{dashboard}}', {
                    interpolation: { escapeValue: false },
                    dashboard: info.dashboard,
                  })}
            </span>
            {info.panel && onClearPanel && (
              <IconButton
                name="times"
                size="sm"
                tooltip={t('chat.screen.clear', 'Ask about the whole dashboard')}
                onClick={onClearPanel}
              />
            )}
          </div>
        )}
        {settings?.isAdmin && settings.historyEnabled && !settings.storageReady && (
          // Um link simples: o componente de link do Grafana precisa do router dele, que a janela não tem.
          <a className={s.link} href={locationUtil.assureBaseUrl(`/plugins/${PLUGIN_ID}?page=configuration`)}>
            {t('chat.save-not-ready', 'To save conversations, open the configuration and check the storage key')}
          </a>
        )}
        {chat.canSave && (
          // A explicação aparece ao passar o mouse e no foco do teclado, e é lida junto com o switch.
          <Tooltip content={saveHelp} placement="top">
            <div className={s.save}>
              <InlineSwitch
                transparent
                showLabel
                label={t('chat.save', 'Save conversation')}
                value={chat.saving}
                onChange={(e) => (e.currentTarget.checked ? chat.keep() : chat.stopSaving())}
                aria-describedby={saveHelpId}
                data-testid={testIds.chat.save}
              />
              <span id={saveHelpId} className={s.hidden}>
                {saveHelp}
              </span>
            </div>
          </Tooltip>
        )}
        {chat.historyOn && !chat.canSave && chat.currentId && (
          <span className={s.muted}>
            {t(
              'chat.saving-off',
              'The administrator turned off saving: what you add to this conversation is not kept.'
            )}
          </span>
        )}
      </div>
      {unsaving}

      <div className={s.composer}>
        <TextArea
          value={input}
          onChange={(e) => setInput(e.currentTarget.value)}
          onKeyDown={onKeyDown}
          placeholder={t('chat.input-placeholder', 'Ask a question (Enter to send, Shift+Enter for a new line)')}
          rows={compact ? 2 : 3}
          ref={inputRef}
          data-testid={testIds.chat.input}
          aria-label={t('chat.input-label', 'Message')}
        />
        <Stack direction="column" gap={1}>
          {chat.busy ? (
            <Button key="stop" variant="destructive" icon="times" onClick={chat.cancel}>
              {t('chat.stop', 'Stop')}
            </Button>
          ) : (
            <Button
              key="send"
              icon="arrow-right"
              onClick={() => submit()}
              disabled={!canSend}
              data-testid={testIds.chat.send}
            >
              {t('chat.send', 'Send')}
            </Button>
          )}
          {(chat.usage.inputTokens > 0 || chat.usage.outputTokens > 0) && (
            <span className={s.muted} title={t('chat.tokens-title', 'Tokens used in this conversation')}>
              {t('chat.tokens', '{{total}} tokens', {
                interpolation: { escapeValue: false },
                total: new Intl.NumberFormat(config.bootData?.user?.language || undefined).format(
                  chat.usage.inputTokens + chat.usage.outputTokens
                ),
              })}
            </span>
          )}
        </Stack>
      </div>
    </div>
  );
}

interface ChoiceProps {
  label: string;
  stacked: boolean;
  labelWidth: number;
  grow?: boolean;
  invalid?: boolean;
  /** O InlineField ignora o disabled do campo que está dentro dele. */
  disabled?: boolean;
  children: React.ComponentProps<typeof Field>['children'];
}

/** Um campo com rótulo da linha superior: ao lado do rótulo, ou abaixo dele em uma tela estreita. */
function Choice({ label, stacked, labelWidth, grow, invalid, disabled, children }: ChoiceProps): ReactNode {
  return stacked ? (
    <Field label={label} invalid={invalid} disabled={disabled} noMargin>
      {children}
    </Field>
  ) : (
    <InlineField label={label} labelWidth={labelWidth} invalid={invalid} disabled={disabled} grow={grow}>
      {children}
    </InlineField>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  choices: css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: theme.spacing(1), minWidth: 0 }),
  stacked: css({ flexDirection: 'column', alignItems: 'stretch' }),
  choiceError: css({
    flexBasis: '100%',
    margin: 0,
    color: theme.colors.error.text,
    fontSize: theme.typography.bodySmall.fontSize,
    overflowWrap: 'anywhere',
  }),
  hidden: css({
    position: 'absolute',
    width: 1,
    height: 1,
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
  }),
  view: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(2),
    height: '100%',
    minHeight: theme.spacing(60),
  }),
  compact: css({
    flex: 1,
    height: 'auto',
    minHeight: 0,
    gap: theme.spacing(1),
    padding: theme.spacing(1.5),
    // Em uma tela baixa tudo rola junto, para que o campo de mensagem nunca seja cortado.
    overflowY: 'auto',
  }),
  compactMessages: css({ minHeight: theme.spacing(10) }),
  link: css({
    color: theme.colors.text.link,
    fontSize: theme.typography.bodySmall.fontSize,
    textDecoration: 'underline',
  }),
  suggestion: css({ height: 'auto', minHeight: theme.spacing(3), whiteSpace: 'normal', textAlign: 'left' }),
  messages: css({
    flex: 1,
    overflowY: 'auto',
    minHeight: theme.spacing(15),
  }),
  welcome: css({
    padding: theme.spacing(4, 0),
    maxWidth: theme.spacing(90),
    h2: { fontSize: theme.typography.h3.fontSize },
  }),
  muted: css({
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  screen: css({
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  status: css({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: theme.spacing(0, 1) }),
  save: css({ marginLeft: 'auto' }),
  screenName: css({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  composer: css({
    display: 'flex',
    gap: theme.spacing(1),
    alignItems: 'flex-start',
    textarea: { flex: 1, minWidth: 0 },
  }),
  emptyActions: css({
    display: 'flex',
    gap: theme.spacing(1),
    justifyContent: 'center',
    marginTop: theme.spacing(2),
  }),
});
