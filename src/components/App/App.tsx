import React, { Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import { AppRootProps } from '@grafana/data';
import { t } from '@grafana/i18n';
import { LoadingPlaceholder } from '@grafana/ui';
import { ROUTES } from '../../constants';

const ChatPage = React.lazy(() => import('../../pages/ChatPage'));
const MyProvidersPage = React.lazy(() => import('../../pages/MyProvidersPage'));

function App(_props: AppRootProps) {
  return (
    <Suspense fallback={<LoadingPlaceholder text={t('app.loading', 'Loading…')} />}>
      <Routes>
        <Route path={ROUTES.Providers} element={<MyProvidersPage />} />
        <Route path="*" element={<ChatPage />} />
      </Routes>
    </Suspense>
  );
}

export default App;
