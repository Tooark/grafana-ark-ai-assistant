import { assistantStore } from './store';

let listen: () => void;
let location = { pathname: '/d/one/x', search: '?var-host=a' };

jest.mock('@grafana/runtime', () => ({
  locationService: {
    getLocation: () => location,
    getHistory: () => ({ listen: (fn: () => void) => (listen = fn) }),
  },
}));

const go = (pathname: string, search = '') => {
  location = { pathname, search };
  listen();
};
const focus = { dashboardUid: 'one', panelId: 4, variables: { host: ['b'] } };

describe('assistantStore', () => {
  it('follows the page and keeps the chosen panel while it is on screen', () => {
    assistantStore.open(focus);
    expect(assistantStore.get()).toMatchObject({ open: true, screen: { panelId: 4, variables: { host: ['b'] } } });

    go('/d/one/x', '?var-host=a&from=now-1h&to=now');
    expect(assistantStore.get().screen).toMatchObject({ panelId: 4, from: 'now-1h' });

    go('/d/one/x', '?viewPanel=panel-9');
    expect(assistantStore.get()).toMatchObject({ focus: undefined, screen: { panelId: 9 } });
  });

  it('drops the chosen panel on another dashboard and the screen on other pages', () => {
    assistantStore.open(focus);
    go('/d/two/x');
    expect(assistantStore.get().focus).toBeUndefined();
    expect(assistantStore.get().screen).toMatchObject({ dashboardUid: 'two', panelId: undefined });
    go('/explore');
    expect(assistantStore.get()).toMatchObject({ open: true, screen: undefined });
  });

  it('can go back from a panel to the whole dashboard', () => {
    go('/d/one/x', '?var-host=a');
    assistantStore.open(focus);
    assistantStore.clearFocus();
    expect(assistantStore.get().screen).toMatchObject({ panelId: undefined, variables: { host: ['a'] } });
  });
});
