/**
 * A API userstorage.grafana.app em memória, para os testes. Segue as regras
 * medidas no Grafana 13.2 a 13.4: versões, conflitos e o corpo dos erros.
 */
/* eslint-disable @grafana/i18n/no-untranslated-strings -- só os testes usam este arquivo, nada daqui vai para a tela */
import { defer } from 'rxjs';
import type { BackendSrvRequest } from '@grafana/runtime';
import { StoredData } from './userStorage';

interface Stored {
  data: StoredData;
  version: string;
}

interface Body {
  metadata?: { name?: string; resourceVersion?: string };
  spec?: { data?: Record<string, string | null> };
  preconditions?: { resourceVersion?: string };
}

export interface FakeUserStorage {
  fetch: jest.Mock;
  /** Os objetos por nome completo, "<serviço>:<uid>". */
  objects: Map<string, Stored>;
  /** Os pedidos atendidos, como "PUT tooark-arkaiassistant-app.x:u1". */
  calls: string[];
  /** Roda antes de cada pedido: muda um objeto, como outra janela, ou lança um erro. */
  before?: (call: string) => void;
  /** Roda depois de o pedido ser atendido: um erro aqui é uma resposta que se perdeu. */
  after?: (call: string) => void;
  /** Grava como outra janela do mesmo usuário. */
  write: (name: string, data: StoredData) => void;
}

/** Um erro como o que getBackendSrv() lança. */
export const fetchError = (status: number, data: object = {}) => ({
  status,
  statusText: '',
  config: { url: '' },
  data,
});

const status = (code: number, reason: string, name: string) =>
  fetchError(code, {
    kind: 'Status',
    reason,
    code,
    details: { name, group: 'userstorage.grafana.app', kind: 'user-storage' },
    message: 'must never be shown: it can repeat the whole object',
  });

export function fakeUserStorage(namespace = 'default'): FakeUserStorage {
  const collection = `/apis/userstorage.grafana.app/v0alpha1/namespaces/${namespace}/user-storage`;
  const objects = new Map<string, Stored>();
  const calls: string[] = [];
  let last = 0;
  const put = (name: string, data: StoredData) => {
    const stored = { data, version: String(++last) };
    objects.set(name, stored);
    return stored;
  };

  const answer = ({ url, method = 'GET', data, headers }: BackendSrvRequest) => {
    if (!url.startsWith(collection)) {
      throw fetchError(403, { message: 'namespace mismatch' });
    }
    const body = (data ?? {}) as Body;
    const name = method === 'POST' ? (body.metadata?.name ?? '') : decodeURIComponent(url.slice(collection.length + 1));
    calls.push(`${method} ${name}`);
    fake.before?.(`${method} ${name}`);
    const current = objects.get(name);
    const wanted = body.metadata?.resourceVersion ?? body.preconditions?.resourceVersion;
    if (method === 'POST' && current) {
      throw status(409, 'AlreadyExists', name);
    }
    if (method === 'PUT' && !wanted) {
      throw new Error('a PUT without a version overwrites whatever is there');
    }
    if (method === 'PUT' && !current) {
      throw status(409, 'Conflict', name);
    }
    if (['GET', 'PATCH', 'DELETE'].includes(method) && !current) {
      throw status(404, 'NotFound', name);
    }
    if (wanted && wanted !== current?.version) {
      throw status(409, 'Conflict', name);
    }
    if (method === 'DELETE') {
      objects.delete(name);
      return { kind: 'Status', status: 'Success' };
    }
    if (method === 'PATCH' && headers?.['Content-Type'] !== 'application/merge-patch+json') {
      throw status(415, 'UnsupportedMediaType', name);
    }
    const kept = method === 'PATCH' ? current?.data : undefined;
    const merged = Object.entries({ ...kept, ...body.spec?.data }).filter(([, value]) => value !== null);
    const stored = method === 'GET' && current ? current : put(name, Object.fromEntries(merged) as StoredData);
    const metadata = { name, resourceVersion: stored.version };
    return headers?.Accept?.includes('PartialObjectMetadata')
      ? { kind: 'PartialObjectMetadata', metadata }
      : { kind: 'UserStorage', metadata, spec: { data: { ...stored.data } } };
  };

  const handle = (options: BackendSrvRequest) => {
    const data = answer(options);
    fake.after?.(calls[calls.length - 1]);
    return { status: 200, data };
  };

  const fake: FakeUserStorage = {
    fetch: jest.fn((options: BackendSrvRequest) => defer(async () => handle(options))),
    objects,
    calls,
    write: put,
  };
  return fake;
}
