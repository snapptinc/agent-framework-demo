import {
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProxyTokenGuard } from './bedrock-proxy.guards.js';

const TOKEN = 'proxy-token-0123456789';

function context(headers: Record<string, string>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers }) }),
  } as unknown as ExecutionContext;
}

function guard(env: Record<string, string>) {
  return new ProxyTokenGuard(new ConfigService(env));
}

describe('ProxyTokenGuard', () => {
  let warn: ReturnType<typeof vi.fn<(message: unknown) => void>>;
  beforeEach(() => {
    warn = vi.fn<(message: unknown) => void>();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(warn);
  });
  afterEach(() => vi.restoreAllMocks());

  it('fails closed with 503 when the token is not configured', () => {
    expect(() =>
      guard({}).canActivate(context({ 'x-api-key': TOKEN })),
    ).toThrow(ServiceUnavailableException);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('status=503'));
  });

  it('rejects a missing header with 401', () => {
    expect(() =>
      guard({ BEDROCK_PROXY_TOKEN: TOKEN }).canActivate(context({})),
    ).toThrow(UnauthorizedException);
  });

  it('rejects a wrong token of the same or a different length with 401', () => {
    const g = guard({ BEDROCK_PROXY_TOKEN: TOKEN });
    const sameLength = TOKEN.replace(/.$/, 'x');
    expect(sameLength).toHaveLength(TOKEN.length);
    expect(() => g.canActivate(context({ 'x-api-key': sameLength }))).toThrow(
      UnauthorizedException,
    );
    expect(() => g.canActivate(context({ 'x-api-key': 'short' }))).toThrow(
      UnauthorizedException,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('status=401 error_type=proxy_rejected'),
    );
  });

  it('passes with the right token', () => {
    expect(
      guard({ BEDROCK_PROXY_TOKEN: TOKEN }).canActivate(
        context({ 'x-api-key': TOKEN }),
      ),
    ).toBe(true);
  });

  it('never logs the token', () => {
    const g = guard({ BEDROCK_PROXY_TOKEN: TOKEN });
    expect(() =>
      g.canActivate(context({ 'x-api-key': `${TOKEN}x` })),
    ).toThrow();
    for (const [message] of warn.mock.calls) {
      expect(String(message)).not.toContain(TOKEN);
    }
  });
});
