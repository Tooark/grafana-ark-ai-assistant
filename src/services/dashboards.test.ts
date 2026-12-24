import { of, throwError } from 'rxjs';
import { DashboardDraft } from '../tools/createDashboard';
import { folderUidOf, ownFolderTitle, readDashboardState, saveDraft } from './dashboards';

interface Call {
  method: string;
  url: string;
  data?: unknown;
}

type Permission = { userId?: number; teamId?: number; role?: string; permission: number };

/** Um Grafana pequeno: no máximo uma pasta, e o que o usuário atual pode fazer com ela. */
const grafana = {
  user: { id: 7, login: 'ana', name: 'Ana Souza' },
  folder: undefined as undefined | { title: string; parentUid?: string; permissions: Permission[] },
  /** Status com que responder, por "METHOD url". */
  refuse: {} as Record<string, number>,
  /** O que uma pasta nova recebe, como o Grafana faz. */
  defaults: [
    { userId: 7, permission: 4 },
    { role: 'Editor', permission: 2 },
    { role: 'Viewer', permission: 1 },
  ] as Permission[],
  /** Entradas que o usuário não pode remover, como o acesso de uma pasta pai. */
  inherited: [] as Permission[],
  calls: [] as Call[],
};

const UID = 'ark-ai-assistant-u7';
const FOLDER = `/api/folders/${UID}`;

const answer = ({ method = 'GET', url, data }: { method?: string; url: string; data?: unknown }) => {
  grafana.calls.push({ method, url, data });
  const fail = (status: number) => throwError(() => ({ status, data: { message: 'no' } }));
  const refused = grafana.refuse[`${method} ${url}`];
  if (refused) {
    return fail(refused);
  }
  if (url === '/api/user') {
    return of({ data: grafana.user });
  }
  if (method === 'GET' && url === FOLDER) {
    return grafana.folder ? of({ data: { uid: UID, ...grafana.folder } }) : fail(404);
  }
  if (method === 'POST' && url === '/api/folders') {
    if (grafana.folder) {
      return fail(412);
    }
    grafana.folder = { title: (data as { title: string }).title, permissions: [...grafana.defaults] };
    return of({ data: { uid: UID } });
  }
  if (url === `${FOLDER}/permissions` && grafana.folder) {
    if (method === 'POST') {
      grafana.folder.permissions = [...(data as { items: Permission[] }).items, ...grafana.inherited];
    }
    return of({ data: method === 'GET' ? grafana.folder.permissions : {} });
  }
  if (method === 'POST' && url === '/api/dashboards/db') {
    return of({ data: { uid: 'd1', version: 1 } });
  }
  if (method === 'GET' && url.startsWith('/api/dashboards/uid/')) {
    return of({ data: { dashboard: { title: 'Sales' }, meta: { folderUid: url.split('/').pop(), version: 1 } } });
  }
  return fail(404);
};

jest.mock('@grafana/runtime', () => ({
  config: { bootData: { user: { id: 7, login: 'ana', name: 'Ana Souza' } } },
  getBackendSrv: () => ({ fetch: (options: { method?: string; url: string; data?: unknown }) => answer(options) }),
  getDataSourceSrv: () => ({ getInstanceSettings: () => undefined, getList: () => [] }),
  hasPermission: () => true,
  isFetchError: (e: unknown) => typeof e === 'object' && e !== null && 'status' in e && 'data' in e,
}));

jest.mock('../tools/createDashboard', () => ({
  ...jest.requireActual('../tools/createDashboard'),
  buildDashboard: async (draft: { title: string }) => ({ title: draft.title, panels: [] }),
}));

const DRAFT = { title: 'Sales', panels: [] } as unknown as DashboardDraft;
const made = (method: string, url: string) => grafana.calls.filter((c) => c.method === method && c.url === url);
const saved = () => made('POST', '/api/dashboards/db');

beforeEach(() => {
  grafana.folder = undefined;
  grafana.refuse = {};
  grafana.inherited = [];
  grafana.calls = [];
});

describe('the folder of the user', () => {
  it('is named after the user and found by their ID', () => {
    expect(folderUidOf(7)).toBe(UID);
    expect(ownFolderTitle()).toBe('Ark AI Assistant - Ana Souza');
  });

  it('is created, closed to everyone else, and only then gets the dashboard', async () => {
    await expect(saveDraft(DRAFT)).resolves.toEqual({ uid: 'd1', title: 'Sales', version: 1 });

    expect(made('POST', '/api/folders')[0].data).toEqual({ uid: UID, title: 'Ark AI Assistant - Ana Souza' });
    expect(made('POST', `${FOLDER}/permissions`)[0].data).toEqual({ items: [{ userId: 7, permission: 4 }] });
    expect(grafana.folder?.permissions).toEqual([{ userId: 7, permission: 4 }]);
    expect(saved()[0].data).toMatchObject({ folderUid: UID, overwrite: false });

    const order = grafana.calls.map((c) => `${c.method} ${c.url}`);
    expect(order.indexOf(`POST ${FOLDER}/permissions`)).toBeLessThan(order.indexOf('POST /api/dashboards/db'));
    // O bloqueio é conferido, não presumido.
    expect(order.lastIndexOf(`GET ${FOLDER}/permissions`)).toBeGreaterThan(order.indexOf(`POST ${FOLDER}/permissions`));
  });

  it('is used as it is when it is already private, also after the user renamed it', async () => {
    grafana.folder = { title: 'My drafts', permissions: [{ userId: 7, permission: 4 }] };
    await saveDraft(DRAFT);
    expect(made('POST', '/api/folders')).toHaveLength(0);
    expect(made('POST', `${FOLDER}/permissions`)).toHaveLength(0);
    expect(saved()).toHaveLength(1);
  });

  it('is closed again when somebody was given access to it', async () => {
    grafana.folder = {
      title: 'Ark AI Assistant - Ana Souza',
      permissions: [
        { userId: 7, permission: 4 },
        { teamId: 3, permission: 1 },
      ],
    };
    await saveDraft(DRAFT);
    expect(grafana.folder.permissions).toEqual([{ userId: 7, permission: 4 }]);
    expect(saved()).toHaveLength(1);
  });

  const NOT_PRIVATE: Array<{ name: string; arrange: () => void }> = [
    {
      name: 'a folder with this UID belongs to somebody else',
      arrange: () => (grafana.refuse[`GET ${FOLDER}/permissions`] = 403),
    },
    {
      name: 'the user may not change its permissions',
      arrange: () => (grafana.refuse[`POST ${FOLDER}/permissions`] = 403),
    },
    {
      name: 'access that cannot be removed remains',
      arrange: () => (grafana.inherited = [{ role: 'Editor', permission: 2 }]),
    },
    {
      name: 'it was moved into another folder',
      arrange: () => (grafana.folder!.parentUid = 'shared'),
    },
  ];
  it.each(NOT_PRIVATE)('saves nothing when $name', async ({ arrange }) => {
    grafana.folder = { title: 'Ark AI Assistant - Ana Souza', permissions: [...grafana.defaults] };
    arrange();
    await expect(saveDraft(DRAFT)).rejects.toThrow(/could not be made private, so nothing was saved/);
    expect(saved()).toHaveLength(0);
  });

  it('saves nothing when the folder exists but the user cannot see it', async () => {
    grafana.folder = { title: 'Taken', permissions: [{ userId: 9, permission: 4 }] };
    grafana.refuse[`GET ${FOLDER}`] = 403;
    await expect(saveDraft(DRAFT)).rejects.toThrow(/could not be made private/);
    expect(saved()).toHaveLength(0);
  });

  it('says so when the user may not create folders', async () => {
    grafana.refuse['POST /api/folders'] = 403;
    await expect(saveDraft(DRAFT)).rejects.toThrow(/You may not create folders in Grafana/);
    expect(saved()).toHaveLength(0);
  });

  it('asks Grafana who the user is, instead of trusting the page', async () => {
    grafana.user = { id: 7, login: 'ana', name: 'Ana Souza' };
    await saveDraft(DRAFT);
    expect(made('GET', '/api/user')).toHaveLength(1);
  });
});

describe('a linked dashboard', () => {
  const linked = (uid: string) => ({ uid, title: 'Sales', version: 1 });

  it("is ours in the user's folder and in the folder all shared before", async () => {
    await expect(readDashboardState(linked(UID))).resolves.toMatchObject({ state: 'ok' });
    await expect(readDashboardState(linked('ark-ai-assistant'))).resolves.toMatchObject({ state: 'ok' });
  });

  it("is not ours anywhere else, another user's folder included", async () => {
    await expect(readDashboardState(linked('general'))).resolves.toMatchObject({ state: 'moved' });
    await expect(readDashboardState(linked('ark-ai-assistant-u8'))).resolves.toMatchObject({ state: 'moved' });
  });
});
