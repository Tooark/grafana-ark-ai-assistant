import React, { useMemo } from 'react';
import { t } from '@grafana/i18n';
import { Combobox, ComboboxOption, Field, MultiCombobox } from '@grafana/ui';
import { Model } from '../../types';

export interface ModelListState {
  ready: boolean;
  idle?: boolean;
  loading: boolean;
  models: Model[];
  error?: string;
}

function toOptions(models: Model[], extra: string[] = [], only?: string[]): Array<ComboboxOption<string>> {
  const seen = new Set<string>();
  const out: Array<ComboboxOption<string>> = [];
  const add = (id: string, name?: string) => {
    if (!id || seen.has(id)) {
      return;
    }
    seen.add(id);
    out.push({ value: id, label: id, description: name && name !== id ? name : undefined });
  };
  const restrict = only?.length ? new Set(only) : undefined;
  for (const m of models) {
    if (!restrict || restrict.has(m.id)) {
      add(m.id, m.name);
    }
  }
  for (const id of [...(only ?? []), ...extra]) {
    add(id);
  }
  return out;
}

function statusText(state: ModelListState, disabledHint: string): string | undefined {
  if (!state.ready) {
    return disabledHint;
  }
  if (state.idle) {
    return undefined;
  }
  if (state.loading) {
    return t('models.loading', 'Loading models…');
  }
  if (!state.error && state.models.length === 0) {
    return t('models.empty', 'The provider returned no models. You can still type a model ID.');
  }
  return undefined;
}

interface DefaultModelProps {
  state: ModelListState;
  value?: string;
  /** Quando definido, só estes modelos são oferecidos. */
  allowed?: string[];
  disabledHint: string;
  onChange: (model: string) => void;
}

export function DefaultModelField({ state, value, allowed, disabledHint, onChange }: DefaultModelProps) {
  const options = useMemo(() => toOptions(state.models, value ? [value] : [], allowed), [state.models, value, allowed]);
  return (
    <Field
      label={t('models.default.label', 'Default model')}
      description={
        statusText(state, disabledHint) ?? t('models.default.description', 'Used when the user does not pick one')
      }
      invalid={Boolean(state.error)}
      error={
        state.error &&
        t('models.error', 'Could not list models: {{error}}', {
          interpolation: { escapeValue: false },
          error: state.error,
        })
      }
    >
      <Combobox<string>
        options={options}
        value={value || null}
        disabled={!state.ready}
        loading={state.loading}
        createCustomValue
        isClearable
        placeholder={t('models.default.placeholder', 'Select or type a model')}
        onChange={(opt) => onChange(opt?.value ?? '')}
      />
    </Field>
  );
}

interface AllowedModelsProps {
  state: ModelListState;
  value: string[];
  disabledHint: string;
  onChange: (models: string[]) => void;
}

export function AllowedModelsField({ state, value, disabledHint, onChange }: AllowedModelsProps) {
  const options = useMemo(() => toOptions(state.models, value), [state.models, value]);
  return (
    <Field
      label={t('models.allowed.label', 'Allowed models')}
      description={
        state.ready ? t('models.allowed.description', 'Empty allows every model of the provider') : disabledHint
      }
    >
      <MultiCombobox<string>
        options={options}
        value={value}
        disabled={!state.ready && value.length === 0}
        loading={state.loading}
        createCustomValue
        isClearable
        placeholder={t('models.allowed.placeholder', 'All models')}
        onChange={(opts) => onChange(opts.map((o) => o.value))}
      />
    </Field>
  );
}
