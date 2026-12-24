import { localPath } from './links';

describe('localPath', () => {
  it('keeps paths of this site', () => {
    expect(localPath('/d/abc?orgId=1#panel-2')).toBe('/d/abc?orgId=1#panel-2');
    expect(localPath(' /explore ')).toBe('/explore');
  });

  it('refuses what a browser would open on another site', () => {
    for (const href of [
      '//evil.example/x',
      '/\\evil.example/x',
      '\\\\evil.example/x',
      '/\t/evil.example/x',
      '/\n/evil.example/x',
      'https://evil.example/x',
      'javascript:alert(1)',
      'data:text/html,x',
      '#top',
      '',
      null,
      undefined,
    ]) {
      expect(localPath(href)).toBeUndefined();
    }
  });
});
