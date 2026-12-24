/**
 * O caminho de um endereço que fica neste Grafana, ou undefined. Um navegador
 * lê "/\\host" e "/<tab>/host" como outro site, então olhar os primeiros
 * caracteres não basta: o endereço é interpretado do jeito que o navegador faz.
 */
export function localPath(href: string | null | undefined): string | undefined {
  const h = href?.trim();
  if (!h || !h.startsWith('/')) {
    return undefined;
  }
  try {
    const url = new URL(h, window.location.origin);
    return url.origin === window.location.origin ? url.pathname + url.search + url.hash : undefined;
  } catch {
    return undefined;
  }
}
