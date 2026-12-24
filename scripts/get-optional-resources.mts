import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Agent } from 'node:https';
import { join } from 'node:path';
import got from 'got';
import PQueue from 'p-queue';
import z from 'zod';
import { OptionalResourcesDictSchema } from './utils/optionalResources.mts';

const ROOT_DIR = join(import.meta.dirname, '..');
const RESOURCES_DIR = join(ROOT_DIR, 'build', 'optional-resources');

async function readJSON(path: string): Promise<unknown> {
  return JSON.parse(await readFile(join(ROOT_DIR, path), 'utf8'));
}

const resources = OptionalResourcesDictSchema.parse(
  await readJSON('build/optional-resources.json')
);
const { certificateAuthority } = z
  .object({ certificateAuthority: z.string() })
  .parse(await readJSON('config/default.json'));
const agent = new Agent({ ca: certificateAuthority, proxyEnv: process.env });

await mkdir(RESOURCES_DIR, { recursive: true });
await new PQueue({ concurrency: 8 }).addAll(
  Object.entries(resources).map(([name, { digest, url }]) => async () => {
    const path = join(RESOURCES_DIR, name);
    const isValid = (data: Uint8Array<ArrayBuffer>): boolean =>
      createHash('sha512').update(data).digest('base64') === digest;
    if (isValid(await readFile(path).catch(() => Buffer.alloc(0)))) {
      return;
    }

    const data = Buffer.from(
      await got(url, {
        agent: { https: agent },
        timeout: { socket: 60_000 },
      }).buffer()
    );
    if (!isValid(data)) {
      throw new Error(`Invalid optional resource ${name}`);
    }
    await writeFile(path, data);
  })
);
