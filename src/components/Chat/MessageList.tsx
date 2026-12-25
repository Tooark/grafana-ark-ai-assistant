import React, { useEffect, useRef } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2, locationUtil } from '@grafana/data';
import { t } from '@grafana/i18n';
import { Icon, LinkButton, Spinner, Stack, useStyles2 } from '@grafana/ui';
import { Message, ToolLink } from '../../types';
import { testIds } from '../testIds';
import { localPath } from '../../utils/links';
import { safeMarkdownHtml } from '../../utils/markdown';
import { ChangeCard } from './ChangeCard';
import { DashboardCard } from './DashboardCard';

interface Props {
  messages: Message[];
  busy: boolean;
  /** A conversa poderia ser salva, e não é. */
  temporary: boolean;
  onCreateDashboard: (message: Message) => Promise<void>;
  onRemoveDashboard: (message: Message) => Promise<void>;
  onApplyChange: (message: Message) => Promise<void>;
}

/**
 * A saída do modelo não é confiável. safeMarkdownHtml passa o HTML pelo
 * textUtil.sanitize do Grafana e retira ainda as imagens e os links externos.
 */
export function Markdown({ text }: { text: string }) {
  const s = useStyles2(getStyles);
  const html = safeMarkdownHtml(text);
  return <div className={s.markdown} dangerouslySetInnerHTML={{ __html: html }} />;
}

function argsSummary(args: unknown): string {
  try {
    const text = JSON.stringify(args ?? {});
    return text.length > 160 ? `${text.slice(0, 160)}…` : text;
  } catch {
    return '';
  }
}

function linkLabel(kind: ToolLink['kind']): string {
  switch (kind) {
    case 'alert':
      return t('chat.link.alert', 'Open alert');
    case 'logs':
      return t('chat.link.logs', 'Open logs');
    case 'trace':
      return t('chat.link.trace', 'Open trace');
  }
}

export function MessageList({ messages, busy, temporary, onCreateDashboard, onRemoveDashboard, onApplyChange }: Props) {
  const s = useStyles2(getStyles);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const still =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // "nearest" move só a lista, não a página ao redor dela.
    endRef.current?.scrollIntoView?.({ behavior: still ? 'auto' : 'smooth', block: 'nearest' });
  }, [messages.length, busy]);

  // Indexa os resultados de ferramenta pelo ID da chamada dentro de cada turno do assistente.
  const results = new Map<Message, Message[]>();
  let current: Message | undefined;
  // O último rascunho de uma pergunta fica abaixo de toda a resposta a ela. Uma mudança em um dashboard
  // também é um rascunho.
  const drafts = new Map<Message, Message>();
  let draft: Message | undefined;
  messages.forEach((m, i) => {
    draft = m.draft || m.change ? m : m.role === 'user' ? undefined : draft;
    if (draft && (i === messages.length - 1 || messages[i + 1].role === 'user')) {
      drafts.set(m, draft);
    }
  });
  for (const m of messages) {
    if (m.role === 'assistant') {
      current = m;
      results.set(m, []);
    } else if (m.role === 'tool' && current) {
      results.get(current)?.push(m);
    } else if (m.role === 'user') {
      current = undefined;
    }
  }

  return (
    <div className={s.list} data-testid={testIds.chat.messages}>
      {messages.map((m, i) => {
        const prepared = drafts.get(m);
        const card = prepared?.change ? (
          <ChangeCard key={`change-${i}`} message={prepared} disabled={busy} onApply={onApplyChange} />
        ) : (
          prepared && (
            <DashboardCard
              key={`draft-${i}`}
              message={prepared}
              disabled={busy}
              temporary={temporary}
              onCreate={onCreateDashboard}
              onRemove={onRemoveDashboard}
            />
          )
        );
        if (m.role === 'user') {
          return (
            <div key={i} className={cx(s.bubble, s.user)}>
              <span className="sr-only">{t('chat.role.you', 'You:')} </span>
              {m.content}
            </div>
          );
        }
        if (m.role !== 'assistant') {
          return card ?? null;
        }
        const toolResults = results.get(m) ?? [];
        return (
          <React.Fragment key={i}>
            <div className={cx(s.bubble, s.assistant)}>
              <span className="sr-only">{t('chat.role.assistant', 'Assistant:')} </span>
              {m.content && <Markdown text={m.content} />}
              {m.unverifiedValues?.length ? (
                <div className={s.unverified} role="note">
                  <Icon name="exclamation-triangle" size="sm" />{' '}
                  {t(
                    'chat.unverified-values',
                    'Check before you rely on it: {{values}} could not be confirmed with the Grafana data.',
                    { interpolation: { escapeValue: false }, values: m.unverifiedValues.join(', ') }
                  )}
                </div>
              ) : null}
              {toolResults.some((r) => r.links) && (
                <Stack gap={1} wrap="wrap">
                  {toolResults
                    .flatMap((r) => r.links ?? [])
                    // As ferramentas só montam caminhos deste Grafana; numa conversa salva não se pode confiar nisso.
                    .flatMap((link) => {
                      const url = localPath(link.url);
                      return url ? [{ ...link, url }] : [];
                    })
                    .map((link) => (
                      <LinkButton
                        key={link.url}
                        href={locationUtil.assureBaseUrl(link.url)}
                        target="_blank"
                        size="sm"
                        variant="secondary"
                        icon="external-link-alt"
                      >
                        {linkLabel(link.kind)}
                        <span className="sr-only"> {t('chat.link.new-tab', '(opens in a new tab)')}</span>
                      </LinkButton>
                    ))}
                </Stack>
              )}
              {(m.toolCalls ?? []).map((call) => {
                const result = toolResults.find((r) => r.toolCallId === call.id);
                return (
                  <details key={call.id} className={s.tool}>
                    <summary>
                      {!result ? (
                        <>
                          <Spinner inline size="sm" />
                          <span className="sr-only">{t('chat.tool.running', 'Running:')}</span>
                        </>
                      ) : result.isError ? (
                        <Icon name="exclamation-triangle" size="sm" title={t('chat.tool.failed', 'Failed:')} />
                      ) : (
                        <Icon name="check" size="sm" title={t('chat.tool.done', 'Done:')} />
                      )}{' '}
                      <code>{call.name}</code> <span className={s.args}>{argsSummary(call.arguments)}</span>
                    </summary>
                    {result && (
                      // Focalizável, para que um resultado longo possa ser rolado com o teclado.
                      <pre
                        className={s.result}
                        tabIndex={0}
                        role="region"
                        aria-label={t('chat.tool.result', 'Result of {{tool}}', {
                          interpolation: { escapeValue: false },
                          tool: call.name,
                        })}
                      >
                        {result.content}
                      </pre>
                    )}
                  </details>
                );
              })}
            </div>
            {card}
          </React.Fragment>
        );
      })}
      {busy && (
        <div className={cx(s.bubble, s.assistant)}>
          <Spinner inline /> {t('chat.thinking', 'Thinking…')}
        </div>
      )}
      <div ref={endRef} />
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  list: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1.5),
    padding: theme.spacing(1, 0),
  }),
  bubble: css({
    padding: theme.spacing(1, 2),
    borderRadius: theme.shape.radius.default,
    // A linha toda na janela estreita, a maior parte dela em uma página larga.
    maxWidth: `min(100%, max(85%, ${theme.spacing(40)}))`,
    overflowWrap: 'anywhere',
  }),
  user: css({
    alignSelf: 'flex-end',
    background: theme.colors.primary.transparent,
    whiteSpace: 'pre-wrap',
  }),
  assistant: css({
    alignSelf: 'flex-start',
    background: theme.colors.background.secondary,
    border: `1px solid ${theme.colors.border.weak}`,
  }),
  markdown: css({
    // O Grafana zera a margem e o recuo das listas, e os marcadores ficariam fora da caixa da resposta.
    'ul, ol': { margin: theme.spacing(0, 0, 1.5), paddingLeft: theme.spacing(3) },
    'li + li, li > ul, li > ol': { marginTop: theme.spacing(0.5) },
    'li > p': { marginBottom: theme.spacing(0.5) },
    // O Grafana desenha um texto citado com letra maior e mais fina, e sem espaço entre os parágrafos.
    blockquote: { marginBottom: theme.spacing(1.5) },
    'blockquote p': { marginBottom: theme.spacing(1), font: 'inherit' },
    // Depois das margens acima, porque vale também para um parágrafo ou uma lista dentro de um item.
    'p:last-child, li > ul, li > ol, & > ul:last-child, & > ol:last-child': { marginBottom: 0 },
    'blockquote > :last-child, & > blockquote:last-child': { marginBottom: 0 },
    pre: { whiteSpace: 'pre-wrap' },
    // Uma tabela rola para os lados dentro da própria caixa, em vez de partir suas palavras.
    '.ark-table': { overflowX: 'auto', maxWidth: '100%', marginBottom: theme.spacing(1) },
    table: { borderCollapse: 'collapse' },
    'th, td': {
      border: `1px solid ${theme.colors.border.medium}`,
      padding: theme.spacing(0.5, 1),
      overflowWrap: 'normal',
      wordBreak: 'normal',
    },
    '.ark-heading': { fontSize: theme.typography.h5.fontSize, margin: theme.spacing(1, 0, 0.5) },
  }),
  unverified: css({
    marginTop: theme.spacing(1),
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.warning.text,
  }),
  tool: css({
    marginTop: theme.spacing(1),
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.secondary,
    summary: { cursor: 'pointer' },
  }),
  args: css({ fontFamily: theme.typography.fontFamilyMonospace }),
  result: css({
    maxHeight: theme.spacing(30),
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    marginTop: theme.spacing(0.5),
  }),
});
