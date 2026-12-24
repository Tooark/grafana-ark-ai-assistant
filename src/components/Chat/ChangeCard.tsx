import React, { useEffect, useRef, useState } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2, locationUtil } from '@grafana/data';
import { t } from '@grafana/i18n';
import { Button, Icon, LinkButton, Stack, useStyles2 } from '@grafana/ui';
import { errorMessage } from '../../services/api';
import { draftErrorText } from '../../services/errorText';
import { applyButtonLabel, EditChange } from '../../tools/changes';
import { FieldChange } from '../../tools/panelEdit';
import { Message } from '../../types';
import { testIds } from '../testIds';
import { getCardStyles, PanelCaption } from './DashboardCard';
import { PanelChart, useChangePlan } from './DashboardPreview';

interface Props {
  /** Uma mensagem de ferramenta com uma mudança. */
  message: Message;
  /** O assistente está trabalhando: os botões esperam. */
  disabled: boolean;
  onApply: (message: Message) => Promise<void>;
}

function fieldLabel(field: FieldChange['field']): string {
  switch (field) {
    case 'title':
      return t('change.field.title', 'Title');
    case 'description':
      return t('change.field.description', 'Description');
    case 'visualization':
      return t('change.field.visualization', 'Kind of chart');
    case 'unit':
      return t('change.field.unit', 'Unit');
    case 'thresholds':
      return t('change.field.thresholds', 'Thresholds');
    case 'query':
      return t('change.field.query', 'Query');
  }
}

/**
 * A prévia de uma mudança em um dashboard que já existe: painéis novos no fim
 * dele, ou um painel antes e depois. Nada é salvo até o botão.
 */
export function ChangeCard({ message, disabled, onApply }: Props) {
  const s = useStyles2(getCardStyles);
  const own = useStyles2(getStyles);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const { change, applied } = message;
  // Os gráficos comparam com o dashboard como ele está, e a própria mudança já o modificou.
  const [charts, setCharts] = useState(!applied);
  const plan = useChangePlan(change ?? NO_CHANGE, Boolean(change) && charts && !applied);
  // Apply dá lugar a Open: o teclado segue dali, não do topo da página.
  const openRef = useRef<HTMLAnchorElement>(null);
  const justApplied = useRef(false);
  useEffect(() => {
    if (applied && justApplied.current) {
      justApplied.current = false;
      openRef.current?.focus();
    }
  }, [applied]);
  if (!change) {
    return null;
  }
  const drawn = charts && !applied;
  const { title } = change.dashboard;
  const values = { interpolation: { escapeValue: false } };

  const apply = async () => {
    setWorking(true);
    setError(undefined);
    justApplied.current = true;
    try {
      await onApply(message);
    } catch (err) {
      justApplied.current = false;
      setError(draftErrorText(err, errorMessage));
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className={s.card} role="group" aria-label={title} data-testid={testIds.chat.change}>
      <div className={s.header}>
        <Icon name="pen" />
        <strong className={s.title}>{title}</strong>
        <span className={s.muted}>
          {applied ? t('change.state.applied', 'Changed') : t('change.state.draft', 'Change, not applied yet')}
        </span>
      </div>
      {change.kind === 'add' ? (
        <>
          <p className={own.lead}>
            {change.inside
              ? t('change.add.inside', 'New panels at the end of "{{place}}", where the dashboard ends:', {
                  ...values,
                  place: change.inside,
                })
              : t('change.add.lead', 'New panels at the end of the dashboard:')}
          </p>
          <ul className={cx(s.panels, drawn && s.grid)}>
            {change.panels.map((p, i) => (
              <li key={i} className={cx(drawn && s.wide(p.visualization))}>
                <PanelCaption panel={p} s={s} />
                {drawn && <PanelChart plan={plan} panel={plan.value?.panels[i]} label={p.shownTitle ?? p.title} />}
              </li>
            ))}
          </ul>
          {Boolean(change.variables?.length) && (
            <p className={s.muted}>
              {t('change.add.variables', 'The copied panels bring these variables to the dashboard: {{names}}.', {
                ...values,
                names: change.variables?.join(', '),
              })}
            </p>
          )}
        </>
      ) : (
        <EditPreview change={change} plan={plan} drawn={drawn} s={s} own={own} />
      )}
      {!applied && (
        <p className={s.muted}>
          {t(
            'change.note',
            'It changes "{{title}}" for everyone who uses it, and is saved with your own permissions. The version before stays in the version history of the dashboard.',
            { ...values, title }
          )}
        </p>
      )}
      {applied && (
        <p className={s.muted}>
          {t(
            'change.applied-note',
            'Saved as version {{version}}. If the dashboard is open, reload it to see the change. To undo it, restore the version before in the version history of the dashboard.',
            { version: applied.version }
          )}
        </p>
      )}
      {drawn && plan.error && (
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
        {!applied && (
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
        )}
        {applied ? (
          <LinkButton
            size="sm"
            icon="external-link-alt"
            target="_blank"
            ref={openRef}
            href={locationUtil.assureBaseUrl(`/d/${encodeURIComponent(applied.uid)}`)}
          >
            {t('dashboard.open', 'Open dashboard')}
          </LinkButton>
        ) : (
          <Button
            size="sm"
            icon={working ? 'spinner' : 'check'}
            disabled={disabled || working}
            aria-busy={working}
            onClick={apply}
            data-testid={testIds.chat.applyChange}
          >
            {applyButtonLabel()}
          </Button>
        )}
      </Stack>
    </div>
  );
}

interface EditProps {
  change: EditChange;
  plan: ReturnType<typeof useChangePlan>;
  drawn: boolean;
  s: ReturnType<typeof getCardStyles>;
  own: ReturnType<typeof getStyles>;
}

/** Um painel: cada campo que muda, e o painel desenhado como está e como ficaria. */
function EditPreview({ change, plan, drawn, s, own }: EditProps) {
  const values = { interpolation: { escapeValue: false } };
  const before = t('change.before', 'Before');
  const after = t('change.after', 'After');
  const name = change.changes.find((c) => c.field === 'title')?.to ?? change.panelTitle;
  return (
    <>
      <p className={own.lead}>{t('change.edit.lead', 'Panel "{{panel}}":', { ...values, panel: change.panelTitle })}</p>
      <dl className={own.fields}>
        {change.changes.map((c) => (
          <React.Fragment key={c.field}>
            <dt>{fieldLabel(c.field)}</dt>
            <dd>
              <div>
                <span className={s.muted}>{before}:</span> <Value field={c.field} text={c.from} s={s} />
              </div>
              <div>
                <span className={s.muted}>{after}:</span> <Value field={c.field} text={c.to} s={s} />
              </div>
            </dd>
          </React.Fragment>
        ))}
      </dl>
      {drawn && (
        <ul className={cx(s.panels, s.grid)}>
          <li>
            <span className={s.muted}>{before}</span>
            <PanelChart
              plan={plan}
              panel={plan.value?.before}
              label={t('change.before-label', 'Before: {{panel}}', { ...values, panel: change.panelTitle })}
            />
          </li>
          <li>
            <span className={s.muted}>{after}</span>
            <PanelChart
              plan={plan}
              panel={plan.value?.panels[0]}
              label={t('change.after-label', 'After: {{panel}}', { ...values, panel: name })}
            />
          </li>
        </ul>
      )}
    </>
  );
}

function Value({ field, text, s }: { field: FieldChange['field']; text: string; s: ReturnType<typeof getCardStyles> }) {
  if (!text) {
    return <span className={s.muted}>{t('change.none', 'none')}</span>;
  }
  return field === 'query' ? <pre className={s.query}>{text}</pre> : <span>{text}</span>;
}

const NO_CHANGE: EditChange = {
  kind: 'edit',
  dashboard: { uid: '', title: '', version: 0 },
  from: '',
  to: '',
  panelId: 0,
  edit: {},
  panelTitle: '',
  changes: [],
};

const getStyles = (theme: GrafanaTheme2) => ({
  lead: css({ margin: theme.spacing(1, 0, 0) }),
  fields: css({
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    gap: theme.spacing(0.5, 1.5),
    margin: theme.spacing(1, 0),
    overflowWrap: 'anywhere',
    dt: { fontWeight: theme.typography.fontWeightMedium },
    dd: { margin: 0 },
    // No celular os valores ficam abaixo do rótulo.
    [theme.breakpoints.down('sm')]: { gridTemplateColumns: 'minmax(0, 1fr)' },
  }),
});
