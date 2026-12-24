/**
 * Cria e exclui os dashboards do assistente, e aplica a outros dashboards as
 * mudanças que ele preparou, com a sessão do próprio usuário atual.
 * Chamado só a partir de botões: nenhuma ferramenta alcança este módulo.
 */
import { t } from '@grafana/i18n';
import { config, getBackendSrv, isFetchError } from '@grafana/runtime';
import { lastValueFrom } from 'rxjs';
import { truncate } from '../tools/args';
import { buildChange, ChangedSince, DashboardChange } from '../tools/changes';
import { ARK_TAG, buildDashboard, DashboardDraft } from '../tools/createDashboard';
import { savedForm, V2Dashboard, v2Url } from '../tools/dashboardV2';
import { get, post } from '../tools/http';
import type { AppliedChange, LinkedDashboard } from '../types';

/** Toda pasta do assistente começa com isto. */
export const FOLDER_TITLE = 'Ark AI Assistant';
/**
 * A pasta que todos os usuários compartilhavam antes de cada um ter a sua. Os
 * dashboards criados lá continuam lá, e ainda cabe ao assistente excluí-los.
 */
export const SHARED_FOLDER_UID = ARK_TAG;

/** Admin, nas permissões de pasta do Grafana. */
const ADMIN = 4;
const MAX_NAME = 100;

interface User {
  id: number;
  login: string;
  name?: string;
}

interface FolderPermission {
  userId?: number;
  teamId?: number;
  role?: string;
  permission: number;
}

const status = (err: unknown) => (isFetchError(err) ? err.status : undefined);

/**
 * O UID vem do ID do usuário, que nunca muda. Não do nome: nomes mudam, e o
 * Grafana aceita duas pastas com o mesmo título.
 */
export const folderUidOf = (userId: number) => `${ARK_TAG}-u${userId}`;
export const folderTitleOf = (user: Pick<User, 'login' | 'name'>) =>
  `${FOLDER_TITLE} - ${(user.name?.trim() || user.login).slice(0, MAX_NAME)}`;

/** O usuário desta página, para os textos e para distinguir as pastas. Salvar pergunta de novo ao Grafana. */
const pageUser = (): User => config.bootData.user;

/** O título da pasta para onde vai um dashboard novo deste usuário. */
export const ownFolderTitle = () => folderTitleOf(pageUser());

function folderError(key: 'create' | 'private', folder: string): Error {
  const values = { interpolation: { escapeValue: false }, folder };
  return new Error(
    key === 'create'
      ? t(
          'dashboard.error.folder-create',
          'You may not create folders in Grafana, so your folder "{{folder}}" could not be created. Ask an administrator for the permission to create folders.',
          values
        )
      : t(
          'dashboard.error.folder-private',
          'Your folder "{{folder}}" could not be made private, so nothing was saved. Ask an administrator to check its permissions.',
          values
        )
  );
}

/** Só este usuário, como Admin: nenhum papel, nenhuma equipe, mais ninguém, nada herdado. */
const onlyOf = (userId: number, list: FolderPermission[]) =>
  list.length === 1 && list[0].userId === userId && list[0].permission === ADMIN && !list[0].teamId && !list[0].role;

/**
 * Encontra ou cria a pasta do usuário, e garante que só o usuário consiga
 * abri-la antes de qualquer coisa ser salva nela. Os administradores da
 * organização sempre conseguem: o Grafana não deixa fechar uma pasta para eles.
 *
 * Falha em vez de salvar em uma pasta que não é privada. Isso cobre uma pasta
 * com este UID criada por outra pessoa, e uma que foi movida para dentro de
 * uma pasta compartilhada, onde o acesso da pasta pai não pode ser removido.
 */
async function ensureOwnFolder(): Promise<{ uid: string; title: string }> {
  // É a sessão que decide quem é o usuário, não o que esta página lembra.
  const user = await get<User>('/api/user');
  const uid = folderUidOf(user.id);
  const title = folderTitleOf(user);
  const url = `/api/folders/${uid}`;

  let found: { title?: string; parentUid?: string } | undefined;
  try {
    found = await get<{ title?: string; parentUid?: string }>(url);
  } catch (err) {
    // 403 também significa "não existe" para um usuário sem acesso a ela.
    if (status(err) !== 404 && status(err) !== 403) {
      throw err;
    }
  }
  if (!found) {
    try {
      await post('/api/folders', { uid, title });
    } catch (err) {
      // 409 e 412: ela existe, e este usuário não pode nem vê-la.
      throw [409, 412].includes(status(err) ?? 0)
        ? folderError('private', title)
        : status(err) === 403
          ? folderError('create', title)
          : err;
    }
  }
  const shown = found?.title ?? title;
  if (found?.parentUid) {
    throw folderError('private', shown);
  }
  try {
    // As permissões demoram um pouco para chegar aos outros usuários, por isso a
    // pasta é fechada antes de o dashboard existir, nunca depois.
    if (!onlyOf(user.id, await get<FolderPermission[]>(`${url}/permissions`))) {
      await post(`${url}/permissions`, { items: [{ userId: user.id, permission: ADMIN }] });
      if (!onlyOf(user.id, await get<FolderPermission[]>(`${url}/permissions`))) {
        throw folderError('private', shown);
      }
    }
  } catch (err) {
    throw status(err) === 403 || status(err) === 404 ? folderError('private', shown) : err;
  }
  return { uid, title: shown };
}

/** Salva o dashboard que o usuário acabou de confirmar. */
export async function saveDraft(draft: DashboardDraft): Promise<LinkedDashboard> {
  const dashboard = await buildDashboard(draft);
  const folder = await ensureOwnFolder();
  try {
    const res = await post<{ uid: string; version: number }>('/api/dashboards/db', {
      dashboard,
      folderUid: folder.uid,
      overwrite: false,
      message: t('dashboard.version-message', 'Created with Ark AI Assistant'),
    });
    return { uid: res.uid, title: draft.title, version: res.version };
  } catch (err) {
    if (status(err) === 403) {
      throw new Error(
        t('dashboard.error.save-forbidden', 'You may not create dashboards in the folder "{{folder}}".', {
          interpolation: { escapeValue: false },
          folder: folder.title,
        })
      );
    }
    throw err;
  }
}

/** As pastas onde um dashboard ainda é do assistente: a do próprio usuário e a que todos compartilhavam antes. */
const isOurFolder = (uid?: string) => uid === SHARED_FOLDER_UID || uid === folderUidOf(pageUser().id);

export interface DashboardState extends LinkedDashboard {
  /**
   * gone: excluído no Grafana. moved: alguém o levou para outra pasta, então já
   * não cabe a nós excluí-lo. unknown: sem acesso, ou o Grafana não respondeu.
   */
  state: 'ok' | 'gone' | 'moved' | 'unknown';
  /** Salvo de novo depois de criado. */
  edited?: boolean;
}

/** Olha um dashboard vinculado como ele está agora. */
export async function readDashboardState(linked: LinkedDashboard): Promise<DashboardState> {
  try {
    const { dashboard, meta } = await get<{
      dashboard: { title?: string };
      meta: { folderUid?: string; version?: number };
    }>(`/api/dashboards/uid/${encodeURIComponent(linked.uid)}`);
    return {
      ...linked,
      title: dashboard.title ?? linked.title,
      state: isOurFolder(meta.folderUid) ? 'ok' : 'moved',
      edited: Boolean(linked.version && meta.version && meta.version > linked.version),
    };
  } catch (err) {
    return { ...linked, state: status(err) === 404 ? 'gone' : 'unknown' };
  }
}

/** Exclui um dashboard do assistente. Um que já não existe não é problema. */
export async function deleteDashboard(linked: LinkedDashboard): Promise<void> {
  const now = await readDashboardState(linked);
  if (now.state === 'gone') {
    return;
  }
  if (now.state === 'moved') {
    throw new Error(
      t('dashboard.error.moved', '"{{title}}" was moved to another folder. Delete it there if you no longer need it.', {
        interpolation: { escapeValue: false },
        title: now.title,
      })
    );
  }
  try {
    await lastValueFrom(
      getBackendSrv().fetch({
        url: `/api/dashboards/uid/${encodeURIComponent(linked.uid)}`,
        method: 'DELETE',
        showErrorAlert: false,
        showSuccessAlert: false,
      })
    );
  } catch (err) {
    if (status(err) === 403) {
      throw new Error(
        t('dashboard.error.delete-forbidden', 'You may not delete "{{title}}".', {
          interpolation: { escapeValue: false },
          title: now.title,
        })
      );
    }
    if (status(err) !== 404) {
      throw err;
    }
  }
}

// ---- Mudanças em dashboards que já existem ----

const changedSince = (title: string) =>
  new Error(
    t(
      'change.error.changed',
      '"{{title}}" was changed after this preview was prepared, so nothing was saved. Ask the assistant to prepare the change again.',
      { interpolation: { escapeValue: false }, title }
    )
  );

/** O que o histórico de versões do dashboard diz sobre a mudança. */
function versionMessage(change: DashboardChange): string {
  const values = { interpolation: { escapeValue: false } };
  const text =
    change.kind === 'add'
      ? t('change.version-message.add', 'Ark AI Assistant: new panels: {{panels}}', {
          ...values,
          panels: change.panels.map((p) => p.title).join(', '),
        })
      : t('change.version-message.edit', 'Ark AI Assistant: changed the panel "{{panel}}"', {
          ...values,
          panel: change.panelTitle,
        });
  return truncate(text, 250);
}

/**
 * Aplica a mudança que o usuário acabou de confirmar. O dashboard é lido de
 * novo e salvo do jeito que a interface do Grafana salva: com a versão que foi
 * lida, para que uma mudança feita por outra pessoa nesse intervalo nunca seja
 * sobrescrita, e na pasta onde ele está.
 */
export async function saveChange(change: DashboardChange): Promise<AppliedChange> {
  const { uid, title } = change.dashboard;
  let next: V2Dashboard;
  try {
    next = await buildChange(change);
  } catch (err) {
    throw err instanceof ChangedSince ? changedSince(title) : err;
  }
  try {
    const res = await lastValueFrom(
      getBackendSrv().fetch<V2Dashboard>({
        url: v2Url(uid),
        method: 'PUT',
        data: savedForm(next, versionMessage(change)),
        showErrorAlert: false,
        showSuccessAlert: false,
      })
    );
    return { uid, title, version: res.data?.metadata?.generation ?? change.dashboard.version + 1 };
  } catch (err) {
    if (status(err) === 409) {
      throw changedSince(title);
    }
    if (status(err) === 403) {
      throw new Error(
        t('change.error.forbidden', 'You may not save changes to "{{title}}".', {
          interpolation: { escapeValue: false },
          title,
        })
      );
    }
    throw err;
  }
}
