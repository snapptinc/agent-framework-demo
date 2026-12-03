import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('prefers LANGGRAPH_INTAKE_API_URL over INTAKE_API_URL', () => {
    expect(
      loadConfig({
        INTAKE_API_URL: 'http://host.docker.internal:3000',
        LANGGRAPH_INTAKE_API_URL: 'http://127.0.0.1:3000',
      }).INTAKE_API_URL,
    ).toBe('http://127.0.0.1:3000');
  });

  it('defaults to a local database and treats empty values as unset', () => {
    const config = loadConfig({ LANGGRAPH_DB: '', PORT: '' });
    expect(config.LANGGRAPH_DB).toBe('checkpoints.db');
    expect(config.PORT).toBe(8900);
  });
});

describe('loadConfig (models)', () => {
  it('defaults to Sonnet 5.5 inference profiles on Bedrock in us-west-2', () => {
    const config = loadConfig({ LANGGRAPH_BEDROCK_INTAKE_MODEL: '' });
    expect(config.LANGGRAPH_BEDROCK_INTAKE_MODEL).toBe(
      'us.anthropic.claude-sonnet-5-5',
    );
    expect(config.LANGGRAPH_BEDROCK_PLANNING_MODEL).toBe(
      'us.anthropic.claude-sonnet-5-5',
    );
    expect(config.LANGGRAPH_BEDROCK_REGION).toBe('us-west-2');
  });
});

describe('loadConfig (knowledge base)', () => {
  it('defaults RAG off and accepts tool and node only', () => {
    expect(loadConfig({}).LANGGRAPH_KB_MODE).toBe('off');
    expect(loadConfig({ LANGGRAPH_KB_MODE: 'node' }).LANGGRAPH_KB_MODE).toBe(
      'node',
    );
    expect(() => loadConfig({ LANGGRAPH_KB_MODE: 'both' })).toThrow(
      /LANGGRAPH_KB_MODE/,
    );
  });
});

describe('loadConfig (guardrail)', () => {
  it('takes the guardrail id and version together, or neither', () => {
    const off = loadConfig({
      LANGGRAPH_GUARDRAIL_ID: '',
      LANGGRAPH_GUARDRAIL_VERSION: '',
    });
    expect(off.LANGGRAPH_GUARDRAIL_ID).toBeUndefined();
    const on = loadConfig({
      LANGGRAPH_GUARDRAIL_ID: 'bb3kw6gm44tq',
      LANGGRAPH_GUARDRAIL_VERSION: '2',
    });
    expect(on.LANGGRAPH_GUARDRAIL_VERSION).toBe('2');
    expect(() =>
      loadConfig({ LANGGRAPH_GUARDRAIL_ID: 'bb3kw6gm44tq' }),
    ).toThrow(/go together/);
    expect(() => loadConfig({ LANGGRAPH_GUARDRAIL_VERSION: '2' })).toThrow(
      /go together/,
    );
  });
});

describe('loadConfig (postgres)', () => {
  it('needs a URL for the postgres checkpointer', () => {
    expect(() => loadConfig({ LANGGRAPH_CHECKPOINTER: 'postgres' })).toThrow(
      /LANGGRAPH_DATABASE_URL/,
    );
    const config = loadConfig({
      LANGGRAPH_CHECKPOINTER: 'postgres',
      LANGGRAPH_DATABASE_URL: 'postgresql://langgraph:pw@db-rw:5432/langgraph',
      LANGGRAPH_DATABASE_SSL_ROOT_CERT: '/etc/postgres-ca/ca.crt',
    });
    expect(config.LANGGRAPH_CHECKPOINTER).toBe('postgres');
  });

  it('reads the plaintext switch as a strict boolean', () => {
    expect(loadConfig({}).LANGGRAPH_DATABASE_SSL_DISABLED).toBe(false);
    expect(
      loadConfig({ LANGGRAPH_DATABASE_SSL_DISABLED: 'true' })
        .LANGGRAPH_DATABASE_SSL_DISABLED,
    ).toBe(true);
    expect(() =>
      loadConfig({ LANGGRAPH_DATABASE_SSL_DISABLED: 'yes' }),
    ).toThrow(/LANGGRAPH_DATABASE_SSL_DISABLED/);
  });
});
