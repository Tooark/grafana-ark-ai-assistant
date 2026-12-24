import { screenFromLocation } from './screen';

const at = (pathname: string, search = '') => screenFromLocation({ pathname, search });

describe('screenFromLocation', () => {
  it('reads the dashboard, time range and variables', () => {
    expect(at('/d/abc-1/my-servers', '?orgId=1&from=now%2Fd&to=now&var-host=a&var-host=b&var-env=prod')).toEqual({
      dashboardUid: 'abc-1',
      panelId: undefined,
      from: 'now/d',
      to: 'now',
      variables: { host: ['a', 'b'], env: ['prod'] },
    });
  });

  it.each([
    ['viewPanel=4', 4],
    ['viewPanel=panel-12', 12],
    ['viewPanel=panel-12-clone-3', 12],
    ['editPanel=panel-7', 7],
    ['viewPanel=other', undefined],
  ])('finds the panel in %s', (search, panelId) => {
    expect(at('/d/x/y', `?${search}`)?.panelId).toBe(panelId);
  });

  it('ignores pages that are not a saved dashboard', () => {
    for (const path of ['/', '/dashboards', '/dashboard/new', '/d/', '/d/bad%20uid/x', '/explore', '/a/some-app/d/x']) {
      expect(at(path)).toBeUndefined();
    }
  });
});
