import { packageDir } from '../paths.js';
import { filterByEnv, loadScenarios } from '../scenario.js';
import { toTest } from './build.js';

export default function scenarioTests() {
  return filterByEnv(loadScenarios(packageDir('scenarios'))).map((s) =>
    toTest(s),
  );
}
