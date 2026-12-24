/**
 * Põe a janela do assistente na página, ao lado do dashboard de que trata a
 * pergunta. O Grafana reserva sua barra lateral acoplada para os próprios
 * plugins, e o modal que ele oferece aos demais cobriria o dashboard.
 *
 * A página ganha um único elemento, no clique que abre a janela. Ele sai quando
 * a janela é fechada, a menos que ela tenha uma conversa ou um texto a guardar.
 */
import React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { AssistantWindow } from './AssistantWindow';
import { assistantStore, PanelFocus } from './store';

let mounted: { host: HTMLElement; root: Root } | undefined;

function mount() {
  if (mounted) {
    return;
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  mounted = { host, root: createRoot(host) };
  mounted.root.render(<AssistantWindow onUnused={unmount} />);
}

/** Espera o React terminar o que está desenhando; até lá, a janela pode ter sido aberta de novo. */
function unmount() {
  setTimeout(() => {
    if (mounted && !assistantStore.get().open) {
      mounted.root.unmount();
      mounted.host.remove();
      mounted = undefined;
    }
  });
}

export function openAssistant(focus?: PanelFocus) {
  mount();
  assistantStore.open(focus);
}

export function toggleAssistant() {
  if (assistantStore.get().open) {
    assistantStore.close();
  } else {
    openAssistant();
  }
}
