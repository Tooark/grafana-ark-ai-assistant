import React, { useState } from 'react';
import { t } from '@grafana/i18n';
import { PluginPage } from '@grafana/runtime';
import { ChatView } from '../components/Chat/ChatView';
import { useConversation } from '../hooks/useConversation';

function ChatPage() {
  const chat = useConversation();
  const [showHistory, setShowHistory] = useState(false);
  return (
    <PluginPage
      subTitle={t(
        'app.subtitle',
        "AI chat inside Grafana. The assistant reads Grafana with each user's own permissions."
      )}
    >
      <ChatView chat={chat} showHistory={showHistory} onShowHistory={setShowHistory} />
    </PluginPage>
  );
}

export default ChatPage;
