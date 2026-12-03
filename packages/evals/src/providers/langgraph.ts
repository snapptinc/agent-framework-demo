import type { ProviderOptions } from 'promptfoo';
import { LangGraphSession } from '../backends/langgraph.js';
import {
  ScenarioProvider,
  turnTimeoutFrom,
  type ProviderDeps,
} from './base.js';

export default class LangGraphProvider extends ScenarioProvider {
  readonly backend = 'langgraph' as const;
  protected readonly deps: ProviderDeps;

  constructor(options: ProviderOptions = {}, deps?: Partial<ProviderDeps>) {
    super(options);
    this.deps = {
      createSession: (apiUrl) =>
        new LangGraphSession({
          apiUrl,
          turnTimeoutMs: turnTimeoutFrom(process.env),
        }),
      ...deps,
    };
  }
}
