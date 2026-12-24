import React from 'react';
import { t } from '@grafana/i18n';
import { Text } from '@grafana/ui';

/** O que o formulário diz sobre o endereço de um provider, e o que um endereço sem criptografia significa. */
export function UrlDescription({ url, children }: { url?: string; children: React.ReactNode }) {
  return (
    <>
      {children}
      {/^\s*http:/i.test(url ?? '') && (
        <Text element="p" variant="bodySmall" color="warning">
          {t(
            'provider-url.plain-http',
            'This address starts with http://, so questions, answers and the API key travel without encryption. Use it only inside a network you trust.'
          )}
        </Text>
      )}
    </>
  );
}
