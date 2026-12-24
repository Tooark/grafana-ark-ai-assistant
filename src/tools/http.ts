/** Chamadas à API do Grafana feitas com a sessão de navegador do próprio usuário atual. */
import { lastValueFrom } from 'rxjs';
import { getBackendSrv, getDataSourceSrv, isFetchError } from '@grafana/runtime';
import { ToolError, truncate } from './args';

export async function get<T>(url: string, params?: Record<string, unknown>): Promise<T> {
  const res = await lastValueFrom(
    getBackendSrv().fetch<T>({ url, params, method: 'GET', showErrorAlert: false, showSuccessAlert: false })
  );
  return res.data;
}

export async function post<T>(url: string, data: unknown): Promise<T> {
  const res = await lastValueFrom(
    getBackendSrv().fetch<T>({ url, data, method: 'POST', showErrorAlert: false, showSuccessAlert: false })
  );
  return res.data;
}

/** Explica uma falha ao modelo sem expor mais do que ele precisa. */
export function describeError(err: unknown): string {
  if (err instanceof ToolError) {
    return err.message;
  }
  if (isFetchError(err)) {
    if (err.status === 401 || err.status === 403) {
      return 'access denied: the current user does not have permission for this resource';
    }
    if (err.status === 404) {
      return 'not found (or not visible to the current user)';
    }
    const data = err.data as { message?: string } | undefined;
    return `Grafana API error ${err.status}: ${truncate(data?.message ?? err.statusText ?? '', 300)}`;
  }
  return truncate(err instanceof Error ? err.message : String(err), 500);
}

// Manter em sincronia com prometheusTypes e lokiTypes em pkg/tools/tools.go.
export const PROMETHEUS_TYPES = [
  'prometheus',
  'grafana-amazonprometheus-datasource',
  'grafana-azureprometheus-datasource',
];
export const LOKI_TYPES = ['loki'];

/** Confere que a fonte de dados existe para este usuário e tem um dos tipos. */
export function requireDatasourceType(dsUid: string, types: string[]): string {
  const ds = getDataSourceSrv().getInstanceSettings(dsUid);
  if (!ds) {
    throw new ToolError(`data source ${dsUid} not found or not accessible; use a UID from list_datasources`);
  }
  if (!types.includes(ds.type)) {
    throw new ToolError(`data source ${dsUid} is of type ${ds.type}, not ${types[0]}`);
  }
  return ds.type;
}

/** Tipos das fontes de dados que este usuário pode consultar, para restringir as ferramentas oferecidas. */
export function visibleDatasourceTypes(): string[] {
  return Array.from(
    new Set(
      getDataSourceSrv()
        .getList({})
        .map((ds) => ds.type)
    )
  ).slice(0, 100);
}
