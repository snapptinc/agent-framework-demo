import type { ProviderOptions } from 'promptfoo';
import { InkeepSession } from '../backends/inkeep.js';
import {
  ScenarioProvider,
  turnTimeoutFrom,
  type ProviderDeps,
} from './base.js';

export default class InkeepProvider extends ScenarioProvider {
  readonly backend = 'inkeep' as const;
  protected readonly deps: ProviderDeps;

  constructor(options: ProviderOptions = {}, deps?: Partial<ProviderDeps>) {
    super(options);
    this.deps = {
      createSession: (apiUrl) =>
        new InkeepSession({
          apiUrl,
          turnTimeoutMs: turnTimeoutFrom(process.env),
        }),
      ...deps,
    };
  }
}
