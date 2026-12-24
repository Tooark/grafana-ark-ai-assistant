import { useEffect, useState } from 'react';
import { ModelPreviewInput, errorMessage } from '../services/api';
import { Model } from '../types';

type Fetcher = (input: ModelPreviewInput, signal?: AbortSignal) => Promise<Model[]>;

interface Result {
  key: string;
  models: Model[];
  error?: string;
}

const DEBOUNCE_MS = 600;

/**
 * Lista os modelos de um provider que está sendo editado. `input` undefined
 * significa que o formulário ainda não tem o suficiente para conectar (sem URL
 * ou chave): nada é buscado e os campos de modelo ficam desabilitados. A
 * digitação passa por debounce, e uma entrada mais nova cancela a requisição
 * de uma mais antiga. Com `active` false os campos são utilizáveis, mas nada é
 * buscado ainda (os providers salvos esperam até o usuário abrir um campo de
 * modelo, para que carregar a página não chame todos os providers).
 */
export function useModelPreview(input: ModelPreviewInput | undefined, fetcher: Fetcher, active = true) {
  const ready = input !== undefined;
  const key = input && active ? JSON.stringify(input) : '';
  const [result, setResult] = useState<Result>({ key: '', models: [] });

  useEffect(() => {
    if (!key) {
      return;
    }
    const request = JSON.parse(key) as ModelPreviewInput;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      fetcher(request, ctrl.signal).then(
        (models) => setResult({ key, models }),
        (err) => {
          if (!ctrl.signal.aborted) {
            setResult({ key, models: [], error: errorMessage(err) });
          }
        }
      );
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [key, fetcher]);

  const fetching = key !== '';
  const current = result.key === key;
  return {
    ready,
    /** Pronto, mas ainda não buscado (aguardando o foco). */
    idle: ready && !fetching,
    loading: fetching && !current,
    // Mantém a lista anterior enquanto uma nova carrega, para evitar que a tela pisque.
    models: fetching ? result.models : [],
    error: fetching && current ? result.error : undefined,
  };
}
