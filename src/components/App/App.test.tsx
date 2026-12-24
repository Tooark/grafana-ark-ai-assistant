import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { of } from 'rxjs';
import { AppRootProps, PluginType } from '@grafana/data';
import { render, waitFor } from '@testing-library/react';
import App from './App';

const fetchMock = jest.fn((opts: { url: string }) => {
  if (opts.url.endsWith('/settings')) {
    return of({
      data: {
        isAdmin: false,
        personalProvidersEnabled: false,
        allowDataToCloud: false,
        tools: [],
        limits: {},
        kinds: [],
      },
    });
  }
  if (opts.url.endsWith('/providers')) {
    return of({ data: { providers: [] } });
  }
  return of({ data: {} });
});

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getBackendSrv: () => ({ fetch: fetchMock, resolveCancelerIfExists: jest.fn() }),
  PluginPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

describe('Components/App', () => {
  const props = {
    basename: 'a/tooark-arkaiassistant-app',
    meta: {
      id: 'tooark-arkaiassistant-app',
      name: 'Ark AI Assistant',
      type: PluginType.app,
      enabled: true,
      jsonData: {},
    },
    query: {},
    path: '',
    onNavChanged: jest.fn(),
  } as unknown as AppRootProps;

  // O App só carrega a página quando a mostra. Carregar o código dela leva segundos em uma máquina ocupada, então isso
  // acontece antes, e o limite de tempo do teste vale só para a tela.
  beforeAll(() => import('../../pages/ChatPage'), 60_000);

  test('shows the empty state when no provider is available', async () => {
    const { findByText } = render(
      <MemoryRouter>
        <App {...props} />
      </MemoryRouter>
    );
    await waitFor(async () => expect(await findByText(/No AI provider is available/i)).toBeInTheDocument(), {
      timeout: 3000,
    });
  });
});
