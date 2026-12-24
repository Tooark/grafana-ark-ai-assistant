import { useEffect, useState } from 'react';

/** True enquanto a janela do navegador tiver no máximo `maxWidth` pixels de largura. */
export function useNarrow(maxWidth = 600): boolean {
  const query = `(max-width: ${maxWidth}px)`;
  const supported = typeof window !== 'undefined' && typeof window.matchMedia === 'function';
  const [narrow, setNarrow] = useState(() => supported && window.matchMedia(query).matches);
  useEffect(() => {
    if (!supported) {
      return;
    }
    const list = window.matchMedia(query);
    const onChange = () => setNarrow(list.matches);
    onChange();
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query, supported]);
  return narrow;
}
