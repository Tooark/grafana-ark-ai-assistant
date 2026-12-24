import { ToolError } from '../tools/args';
import { backendErrorText, draftErrorText } from './errorText';

jest.mock('@grafana/runtime', () => ({
  isFetchError: (e: unknown) => typeof e === 'object' && e !== null && 'status' in e,
}));

describe('backendErrorText', () => {
  it('puts known backend messages into a sentence for the user', () => {
    expect(backendErrorText(429, 'too many requests per minute')).toMatch(/Too many questions/);
    expect(backendErrorText(500, 'internal error')).toMatch(/Grafana log/);
    expect(backendErrorText(403, 'this model is not allowed for this provider')).toMatch(/does not allow this model/);
    expect(backendErrorText(413, 'the conversation is too long to be saved: start a new one')).toMatch(
      /Start a new one/
    );
    expect(backendErrorText(422, 'cannot open the conversation; was the storage key or the login changed?')).toMatch(
      /your login was changed/
    );
    expect(backendErrorText(503, 'the conversation history is not ready: storage key is not configured')).toMatch(
      /storage of the plugin is not ready/
    );
    expect(backendErrorText(403, 'personal providers are disabled by the administrator')).toMatch(
      /turned off personal/
    );
    expect(backendErrorText(503, 'personal provider storage is not ready: storage key is not configured')).toMatch(
      /^Personal providers cannot be used/
    );
    expect(backendErrorText(422, 'cannot open this provider: enter its API key again')).toMatch(/under "My providers"/);
    expect(backendErrorText(400, 'the provider or its URL changed: enter the API key again')).toMatch(
      /^The address changed/
    );
  });

  it('tells an administrator why the storage is not ready, with what to do', () => {
    expect(backendErrorText(undefined, 'storage key must be 32 bytes, base64 encoded')).toMatch(/32 bytes in base64/);
    expect(backendErrorText(undefined, 'storage key is not configured')).toMatch(/"Failed to decrypt"/);
    expect(backendErrorText(undefined, 'the plugin settings could not be read')).toMatch(/what is wrong/);
  });

  it('keeps what the provider said as the detail', () => {
    expect(backendErrorText(502, 'provider error: anthropic: HTTP 401: invalid x-api-key')).toBe(
      'The AI provider answered with an error: anthropic: HTTP 401: invalid x-api-key'
    );
  });

  it('shows an unknown message as it came', () => {
    expect(backendErrorText(400, 'invalid request body: unexpected EOF')).toBe('invalid request body: unexpected EOF');
    expect(backendErrorText(503, 'overloaded')).toBe('overloaded');
  });
});

describe('draftErrorText', () => {
  const fallback = () => 'fallback';

  it('wraps what a tool wrote for the model', () => {
    const text = draftErrorText(
      new ToolError('data source x is not prometheus; use a UID from list_datasources'),
      fallback
    );
    expect(text).toMatch(/^This draft no longer matches Grafana/);
    expect(text).toContain('data source x is not prometheus');
  });

  it('explains what Grafana refused or did not find', () => {
    expect(draftErrorText({ status: 403 }, fallback)).toMatch(/no permission/);
    expect(draftErrorText({ status: 404 }, fallback)).toMatch(/did not find/);
    expect(draftErrorText(new Error('x'), fallback)).toBe('fallback');
  });
});
