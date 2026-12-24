import React, { useEffect, useRef, useState } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2, locationUtil } from '@grafana/data';
import { t } from '@grafana/i18n';
import { Button, ConfirmModal, Icon, IconName, LinkButton, Stack, useStyles2 } from '@grafana/ui';
import { errorMessage } from '../../services/api';
import { draftErrorText } from '../../services/errorText';
import { ownFolderTitle } from '../../services/dashboards';
import { createButtonLabel, DraftPanel } from '../../tools/createDashboard';
import { Message } from '../../types';
import { testIds } from '../testIds';
import { PanelChart, usePreviewPlan } from './DashboardPreview';

const ICONS: Record<string, IconName> = {
  stat: 'calculator-alt',
  table: 'table',
  logs: 'gf-logs',
  gauge: 'dashboard',
  bargauge: 'graph-bar',
};

type Styles = ReturnType<typeof getCardStyles>;

/** O que é um painel preparado e de onde ele vem. O gráfico dele vem em seguida. */
export function PanelCaption({ panel: p, s }: { panel: DraftPanel; s: Styles }) {
  return (
    <>
      <Icon name={ICONS[p.visualization ?? ''] ?? 'graph-bar'} size="sm" title={p.visualization ?? 'timeseries'} />{' '}
      {p.shownTitle ?? p.title}{' '}
      <span className={s.muted}>
        {p.dashboardUid
          ? t('dashboard.panel.copy', 'copy of {{source}}', {
              interpolation: { escapeValue: false },
              source: p.source,
            })
          : p.source}
      </span>
      {p.empty && <span className={s.warning}> {t('dashboard.panel.empty', 'no data in the last hour')}</span>}
      {p.query && (
        <details>
          <summary className={s.muted}>{t('dashboard.panel.query', 'Query')}</summary>
          <pre className={s.query}>{p.query}</pre>
        </details>
      )}
    </>
  );
}

interface Props {
  /** Uma mensagem de ferramenta com um rascunho. */
  message: Message;
  /** O assistente está trabalhando: os botões esperam. */
  disabled: boolean;
  /** A conversa poderia ser salva, e não é. */
  temporary: boolean;
  onCreate: (message: Message) => Promise<void>;
  onRemove: (message: Message) => Promise<void>;
}

/** A prévia de um dashboard e, depois da confirmação, a forma de desfazê-la. */
export function DashboardCard({ message, disabled, temporary, onCreate, onRemove }: Props) {
  const s = useStyles2(getCardStyles);
  const [working, setWorking] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string>();
  const { draft, created } = message;
  // Gráficos executam consultas, por isso um dashboard existente só os mostra a pedido.
  const [charts, setCharts] = useState(!created);
  const plan = usePreviewPlan(draft ?? NO_DRAFT, Boolean(draft) && charts);
  // Create dá lugar a Open: o teclado segue dali, não do topo da página.
  const openRef = useRef<HTMLAnchorElement>(null);
  const justCreated = useRef(false);
  useEffect(() => {
    if (created && justCreated.current) {
      justCreated.current = false;
      openRef.current?.focus();
    }
  }, [created]);
  if (!draft) {
    return null;
  }

  const run = async (action: (m: Message) => Promise<void>) => {
    setWorking(true);
    setError(undefined);
    try {
      await action(message);
    } catch (err) {
      setError(draftErrorText(err, errorMessage));
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className={s.card} role="group" aria-label={draft.title} data-testid={testIds.chat.dashboard}>
      <div className={s.header}>
        <Icon name="apps" />
        <strong className={s.title}>{draft.title}</strong>
        <span className={s.muted}>
          {created ? t('dashboard.state.created', 'Created') : t('dashboard.state.draft', 'Preview, not created yet')}
        </span>
      </div>
      <ul className={cx(s.panels, charts && s.grid)}>
        {draft.panels.map((p, i) => (
          <li key={i} className={cx(charts && s.wide(p.visualization))}>
            <PanelCaption panel={p} s={s} />
            {charts && <PanelChart plan={plan} panel={plan.value?.panels[i]} label={p.shownTitle ?? p.title} />}
          </li>
        ))}
      </ul>
      {!created && (
        <p className={s.muted}>
          {t(
            'dashboard.own-folder-note',
            'Goes to your folder "{{folder}}": only you and administrators can open it.',
            {
              interpolation: { escapeValue: false },
              folder: ownFolderTitle(),
            }
          )}
        </p>
      )}
      {created && temporary && (
        <p className={s.muted}>
          {t(
            'dashboard.temporary-note',
            'This conversation is temporary. Save it to find this dashboard from it later.'
          )}
        </p>
      )}
      {charts && plan.error && (
        <p className={s.error} role="status">
          {t('dashboard.preview.unavailable', 'The preview could not be drawn.')} {plan.error}
        </p>
      )}
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
      <Stack gap={1} wrap="wrap">
        <Button
          size="sm"
          variant="secondary"
          fill="outline"
          icon={charts ? 'eye-slash' : 'eye'}
          aria-expanded={charts}
          onClick={() => setCharts(!charts)}
        >
          {charts ? t('dashboard.preview.hide', 'Hide charts') : t('dashboard.preview.show', 'Show charts')}
        </Button>
        {created ? (
          <>
            <LinkButton
              size="sm"
              icon="external-link-alt"
              target="_blank"
              ref={openRef}
              href={locationUtil.assureBaseUrl(`/d/${encodeURIComponent(created.uid)}`)}
            >
              {t('dashboard.open', 'Open dashboard')}
            </LinkButton>
            <Button
              size="sm"
              variant="destructive"
              fill="outline"
              icon="trash-alt"
              disabled={disabled || working}
              onClick={() => setAsking(true)}
            >
              {t('dashboard.delete', 'Delete dashboard')}
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            icon={working ? 'spinner' : 'plus'}
            disabled={disabled || working}
            aria-busy={working}
            onClick={() => {
              justCreated.current = true;
              run(onCreate);
            }}
            data-testid={testIds.chat.createDashboard}
          >
            {createButtonLabel()}
          </Button>
        )}
      </Stack>
      <ConfirmModal
        isOpen={asking}
        title={t('dashboard.delete', 'Delete dashboard')}
        body={t(
          'dashboard.delete-body',
          'Delete "{{title}}" for everyone? Changes made to it in Grafana are lost too.',
          { interpolation: { escapeValue: false }, title: created?.title ?? draft.title }
        )}
        confirmText={t('dashboard.delete-confirm', 'Delete')}
        dismissText={t('history.cancel', 'Cancel')}
        onConfirm={() => {
          setAsking(false);
          run(onRemove);
        }}
        onDismiss={() => setAsking(false)}
      />
    </div>
  );
}

const NO_DRAFT = { title: '', from: '', to: '', panels: [] };

export const getCardStyles = (theme: GrafanaTheme2) => ({
  card: css({
    alignSelf: 'flex-start',
    width: '100%',
    maxWidth: theme.spacing(120),
    padding: theme.spacing(1.5, 2),
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.secondary,
  }),
  header: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(1), flexWrap: 'wrap' }),
  title: css({ overflowWrap: 'anywhere' }),
  panels: css({
    listStyle: 'none',
    margin: theme.spacing(1, 0),
    overflowWrap: 'anywhere',
    li: { marginBottom: theme.spacing(0.5) },
    summary: { cursor: 'pointer' },
  }),
  grid: css({
    display: 'grid',
    gridTemplateColumns: `repeat(auto-fill, minmax(min(${theme.spacing(32.5)}, 100%), 1fr))`,
    gap: theme.spacing(1.5),
    // As legendas quebram em alturas diferentes; os gráficos de uma linha ainda começam juntos.
    li: { minWidth: 0, marginBottom: 0, display: 'flex', flexDirection: 'column' },
    'li > :last-child': { marginTop: 'auto' },
  }),
  // Logs e tabelas precisam da linha toda para serem lidos.
  wide: (visualization?: string) =>
    css({ gridColumn: visualization === 'logs' || visualization === 'table' ? '1 / -1' : undefined }),
  muted: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
  warning: css({ color: theme.colors.warning.text, fontSize: theme.typography.bodySmall.fontSize }),
  error: css({ color: theme.colors.error.text, overflowWrap: 'anywhere' }),
  query: css({ whiteSpace: 'pre-wrap', margin: theme.spacing(0.5, 0), fontSize: theme.typography.bodySmall.fontSize }),
});
