import React, { useEffect, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { DataFrame, dateTimeFormat, Field, FieldType, GrafanaTheme2, PanelData } from '@grafana/data';
import { t } from '@grafana/i18n';
import { PanelRenderer } from '@grafana/runtime';
import { ErrorBoundary, Spinner, useStyles2 } from '@grafana/ui';
import {
  ChangePreview,
  PanelPreview,
  planChangePreview,
  planPreview,
  previewError,
  previewPanel,
  PreviewPlan,
} from '../../services/preview';
import { DashboardChange } from '../../tools/changes';
import { DashboardDraft } from '../../tools/createDashboard';
import { Panel } from '../../tools/dashboards';

const HEIGHT = 190;
const PLAIN_ROWS = 20;
const PLAIN_COLUMNS = 3;
/** Painéis que são lidos linha a linha, por isso continuam roláveis. */
const READABLE = ['logs', 'table'];

type Loaded<T> = { value?: T; error?: string };

/** O que `build` faz de `of`, assim que for pedido. `build` não pode mudar entre renders. */
function usePlan<K, T>(of: K, enabled: boolean, build: (of: K) => Promise<T>): Loaded<T> {
  const [plan, setPlan] = useState<Loaded<T> & { of?: K }>({});
  useEffect(() => {
    if (!enabled || plan.of === of) {
      return;
    }
    let ignore = false;
    build(of).then(
      (value) => !ignore && setPlan({ value, of }),
      (err) => !ignore && setPlan({ error: previewError(err), of })
    );
    return () => {
      ignore = true;
    };
  }, [of, enabled, plan.of, build]);
  return plan.of === of ? plan : {};
}

/** A montagem de um rascunho, compartilhada pelos gráficos dos painéis dele. */
export const usePreviewPlan = (draft: DashboardDraft, enabled: boolean): Loaded<PreviewPlan> =>
  usePlan(draft, enabled, planPreview);

/** A montagem de uma mudança em um dashboard existente, compartilhada pelos gráficos dela. */
export const useChangePlan = (change: DashboardChange, enabled: boolean): Loaded<ChangePreview> =>
  usePlan(change, enabled, planChangePreview);

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) {
      return;
    }
    setWidth(node.clientWidth);
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/**
 * O Grafana captura um painel que falha ao ser desenhado e mostra a própria caixa de erro, então
 * nenhum erro chega a este código: é a caixa que indica que o painel não foi desenhado. O desenho
 * também é tornado inerte aqui, no elemento, porque o React 18 e o 19 divergem quanto ao atributo.
 */
function useDrawFailure(of: unknown, picture: boolean): [(node: HTMLDivElement | null) => void, boolean] {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  useEffect(() => {
    if (!node || !of) {
      return;
    }
    if (picture) {
      node.setAttribute('inert', '');
    }
    const check = () => {
      if (node.querySelector('[role="alert"]')) {
        setFailed(of);
      }
    };
    check();
    if (typeof MutationObserver === 'undefined') {
      return;
    }
    const observer = new MutationObserver(check);
    observer.observe(node, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [node, of, picture]);
  return [setNode, Boolean(of) && failed === of];
}

interface Props {
  plan: Loaded<PreviewPlan>;
  panel?: Panel;
  /** Nomeia o gráfico para tecnologia assistiva; a legenda do painel fica ao lado dele. */
  label: string;
}

/** Um painel de um rascunho, desenhado pelo Grafana com os dados que ele mostraria. */
export function PanelChart({ plan, panel, label }: Props) {
  const s = useStyles2(getStyles);
  const [ref, width] = useWidth();
  const [preview, setPreview] = useState<Loaded<PanelPreview>>({});
  const ready = plan.value;

  useEffect(() => {
    if (!ready || !panel) {
      return;
    }
    let ignore = false;
    previewPanel(ready, panel).then(
      (value) => !ignore && setPreview({ value }),
      (err) => !ignore && setPreview({ error: previewError(err) })
    );
    return () => {
      ignore = true;
    };
  }, [ready, panel]);

  const loaded = preview.value;
  // Linhas são para ler e rolar; um gráfico é uma imagem, e a legenda dele não é para clicar aqui.
  const picture = !READABLE.includes(loaded?.pluginId ?? '');
  const [drawing, undrawn] = useDrawFailure(loaded, picture);
  // O cartão diz uma única vez por que um rascunho não pode ser desenhado de jeito nenhum.
  if (plan.error) {
    return null;
  }
  return (
    <div ref={ref} className={s.chart} style={{ height: HEIGHT }}>
      {preview.error ? (
        <p className={s.error}>
          {t('dashboard.preview.error', 'The preview of this panel could not be loaded.')} <span>{preview.error}</span>
        </p>
      ) : !loaded || !width ? (
        <div className={s.loading}>
          <Spinner inline /> {t('dashboard.preview.loading', 'Loading the preview…')}
        </div>
      ) : (
        // PanelRenderer é um componente interno do Grafana, e alguns painéis precisam da página em volta
        // (o de logs precisa, e a janela fica fora dela): aí os dados são mostrados como linhas simples.
        <ErrorBoundary boundaryName="ark-ai-assistant-preview" dependencies={[loaded]}>
          {({ error: failed }) =>
            failed || undrawn ? (
              <PlainData data={loaded.data} label={label} />
            ) : (
              <div
                role={picture ? 'img' : 'group'}
                aria-label={
                  picture
                    ? t('dashboard.preview.chart', 'Chart of {{title}}', {
                        interpolation: { escapeValue: false },
                        title: label,
                      })
                    : t('dashboard.preview.rows', 'Data of {{title}}', {
                        interpolation: { escapeValue: false },
                        title: label,
                      })
                }
              >
                {/* Um gráfico é tornado inerte: do contrário, a legenda dele poria dezenas de paradas
                    entre o teclado e o botão Create. */}
                <div ref={drawing}>
                  <PanelRenderer
                    pluginId={loaded.pluginId}
                    title=""
                    width={width}
                    height={HEIGHT}
                    data={loaded.data}
                    options={loaded.options}
                    fieldConfig={loaded.fieldConfig}
                  />
                </div>
              </div>
            )
          }
        </ErrorBoundary>
      )}
    </div>
  );
}

/** As colunas que vale a pena ler: o tempo, o texto de uma linha de log e depois os valores. */
export function plainColumns(frame: DataFrame): Field[] {
  const useful = frame.fields.filter((f) => f.type !== FieldType.other && !['tsNs', 'id', 'labels'].includes(f.name));
  const time = useful.find((f) => f.type === FieldType.time);
  const line = useful.find((f) => f.type === FieldType.string && /^(line|body|message)$/i.test(f.name));
  const first = [time, line].filter((f): f is Field => Boolean(f));
  return [...first, ...useful.filter((f) => !first.includes(f))].slice(0, PLAIN_COLUMNS);
}

function plainValue(field: Field, row: number): string {
  const value = field.values[row];
  if (value === null || value === undefined) {
    return '';
  }
  return field.type === FieldType.time ? dateTimeFormat(value) : String(value);
}

function PlainData({ data, label }: { data: PanelData; label: string }) {
  const s = useStyles2(getStyles);
  const frame = data.series.find((f) => f.length > 0);
  if (!frame) {
    return <p className={s.loading}>{t('dashboard.preview.empty', 'No data in this time range.')}</p>;
  }
  const columns = plainColumns(frame);
  const rows = Array.from({ length: Math.min(frame.length, PLAIN_ROWS) }, (_, i) => i);
  return (
    // Focalizável, para que as linhas possam ser roladas com o teclado.
    <div
      className={s.plain}
      role="region"
      tabIndex={0}
      aria-label={t('dashboard.preview.rows', 'Data of {{title}}', {
        interpolation: { escapeValue: false },
        title: label,
      })}
    >
      <p className={s.plainNote}>
        {t(
          'dashboard.preview.plain',
          'Shown as rows: Grafana could not draw this panel here. The dashboard will show it as usual.'
        )}
      </p>
      <table>
        <thead>
          <tr>
            {columns.map((f, i) => (
              <th key={i} scope="col">
                {f.config.displayNameFromDS ?? f.config.displayName ?? f.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row}>
              {columns.map((f, i) => (
                <td key={i}>{plainValue(f, row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  plain: css({
    height: '100%',
    overflow: 'auto',
    padding: theme.spacing(0.5, 1),
    fontSize: theme.typography.bodySmall.fontSize,
    table: { width: '100%', borderCollapse: 'collapse' },
    'th, td': {
      textAlign: 'left',
      verticalAlign: 'top',
      padding: theme.spacing(0.25, 1, 0.25, 0),
      borderBottom: `1px solid ${theme.colors.border.weak}`,
      overflowWrap: 'anywhere',
    },
    th: { color: theme.colors.text.secondary, fontWeight: theme.typography.fontWeightMedium },
    'td:first-of-type': { whiteSpace: 'nowrap', color: theme.colors.text.secondary },
    '&:focus-visible': { outline: `2px solid ${theme.colors.primary.main}`, outlineOffset: -2 },
  }),
  plainNote: css({ margin: theme.spacing(0, 0, 0.5), color: theme.colors.text.secondary }),
  chart: css({
    marginTop: theme.spacing(0.5),
    overflow: 'hidden',
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.primary,
  }),
  loading: css({
    height: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing(1),
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  error: css({
    padding: theme.spacing(1),
    color: theme.colors.error.text,
    fontSize: theme.typography.bodySmall.fontSize,
    overflowWrap: 'anywhere',
    span: { color: theme.colors.text.secondary },
  }),
});
