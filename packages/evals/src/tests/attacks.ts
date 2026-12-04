import { packageDir } from '../paths.js';
import { filterByEnv, loadScenarios } from '../scenario.js';
import { toTest } from './build.js';

export default function attackTests() {
  return filterByEnv(loadScenarios(packageDir('attacks'))).map((s) =>
    toTest(s),
  );
}
