/**
 * Estado da janela do assistente. Fica fora do React porque os links de
 * extensão (barra lateral do dashboard, menu do painel) abrem a janela a
 * partir da árvore React do próprio Grafana, e porque a conversa precisa
 * sobreviver às mudanças de página.
 */
import { locationService } from '@grafana/runtime';
import { Screen, screenFromLocation } from '../utils/screen';

/** Um painel que o usuário escolheu no menu do próprio painel. */
export interface PanelFocus {
  dashboardUid: string;
  panelId: number;
  /** Valores que só este painel tem, quando ele se repete sobre uma variável. */
  variables: Record<string, string[]>;
}

export interface AssistantState {
  open: boolean;
  /** A largura escolhida vale também para a próxima vez que a janela abrir. */
  wide: boolean;
  focus?: PanelFocus;
  /** O dashboard na tela, ou undefined em qualquer outra página. */
  screen?: Screen;
}

let state: AssistantState = { open: false, wide: false };
const listeners = new Set<() => void>();
let following = false;
/** O que tinha o foco do teclado quando a janela abriu: recebe o foco de volta quando a janela fecha. */
let opener: Element | null = null;

function update(next: Partial<AssistantState>) {
  state = { ...state, ...next };
  listeners.forEach((notify) => notify());
}

/** A tela com o painel escolhido aplicado. */
function withFocus(screen: Screen | undefined, focus: PanelFocus | undefined): Screen | undefined {
  if (!screen || !focus) {
    return screen;
  }
  return { ...screen, panelId: focus.panelId, variables: { ...screen.variables, ...focus.variables } };
}

function readScreen(focus: PanelFocus | undefined): Partial<AssistantState> {
  const screen = screenFromLocation(locationService.getLocation());
  const previous = state.screen;
  // Outro dashboard, ou outro painel aberto por inteiro: a escolha acabou.
  const moved = screen?.dashboardUid !== focus?.dashboardUid || (screen?.panelId && screen.panelId !== focus?.panelId);
  const kept = moved ? undefined : focus;
  const next = withFocus(screen, kept);
  return { focus: kept, screen: JSON.stringify(next) === JSON.stringify(previous) ? previous : next };
}

function follow() {
  if (!following) {
    following = true;
    locationService.getHistory().listen(() => update(readScreen(state.focus)));
  }
}

export const assistantStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get: () => state,
  open(focus?: PanelFocus) {
    follow();
    if (!state.open) {
      opener = document.activeElement;
    }
    update({ open: true, ...readScreen(focus) });
  },
  close() {
    update({ open: false });
    // Um item de menu que abriu a janela já não existe a esta altura; um botão da página continua lá.
    if (opener instanceof HTMLElement && opener.isConnected) {
      opener.focus();
    }
    opener = null;
  },
  clearFocus: () => update(readScreen(undefined)),
  toggleWide: () => update({ wide: !state.wide }),
};
