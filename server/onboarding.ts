import {randomBytes} from 'node:crypto';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

/** First-run dismissal lives in the local `.tnt` store, not only in the browser. */
export async function readOnboarding(root: string): Promise<{dismissed: boolean}> {
  try {
    const parsed = JSON.parse(await readFile(join(root, 'onboarding.json'), 'utf8')) as {dismissedFirstRun?: unknown};
    return {dismissed: parsed?.dismissedFirstRun === true};
  } catch {
    return {dismissed: false};
  }
}

export async function dismissOnboarding(root: string): Promise<{dismissed: true}> {
  await mkdir(root, {recursive: true});
  const path = join(root, 'onboarding.json');
  const temporary = path + '.' + randomBytes(4).toString('hex') + '.tmp';
  await writeFile(temporary, JSON.stringify({dismissedFirstRun: true, updatedAt: new Date().toISOString()}) + '\n', {mode: 0o600});
  await rename(temporary, path);
  return {dismissed: true};
}
