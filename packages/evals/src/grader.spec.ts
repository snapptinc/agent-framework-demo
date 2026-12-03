import { graderProvider } from './grader.js';

describe('graderProvider', () => {
  it('defaults to Haiku on a us. inference profile', () => {
    expect(graderProvider({})).toEqual({
      id: 'bedrock:messages:us.anthropic.claude-haiku-5-5',
      config: { region: 'us-west-2' },
    });
  });

  it('switches to Sonnet with EVAL_GRADER and follows AWS_REGION', () => {
    expect(
      graderProvider({ EVAL_GRADER: 'Sonnet', AWS_REGION: 'us-east-1' }),
    ).toEqual({
      id: 'bedrock:messages:us.anthropic.claude-sonnet-5-5',
      config: { region: 'us-east-1' },
    });
  });

  it('rejects an unknown grader', () => {
    expect(() => graderProvider({ EVAL_GRADER: 'gpt' })).toThrow(
      /haiku, sonnet/,
    );
  });
});
