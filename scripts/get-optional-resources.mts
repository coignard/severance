import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { Agent } from 'node:https';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import got from 'got';
import PQueue from 'p-queue';
import z from 'zod';
import {
  OptionalResourcesDictSchema,
  type OptionalResourceType,
} from './utils/optionalResources.mts';

const ROOT_DIR = join(import.meta.dirname, '..');
const RESOURCES_DIR = join(ROOT_DIR, 'build', 'optional-resources');

async function readJSON(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function isValidOnDisk(
  path: string,
  { digest, size }: OptionalResourceType
): Promise<boolean> {
  let data: Buffer<ArrayBuffer>;
  try {
    data = await readFile(path);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
  return (
    data.length === size &&
    createHash('sha512').update(data).digest('base64') === digest
  );
}

const resources = OptionalResourcesDictSchema.parse(
  await readJSON(join(ROOT_DIR, 'build', 'optional-resources.json'))
);
const { certificateAuthority } = z
  .object({ certificateAuthority: z.string() })
  .parse(await readJSON(join(ROOT_DIR, 'config', 'default.json')));
const agent = new Agent({ ca: certificateAuthority, proxyEnv: process.env });

await mkdir(RESOURCES_DIR, { recursive: true });

const staleNames = (await readdir(RESOURCES_DIR)).filter(
  name => !Object.hasOwn(resources, name)
);
await Promise.all(staleNames.map(name => rm(join(RESOURCES_DIR, name))));

const queue = new PQueue({ concurrency: 8 });
await queue.addAll(
  Object.entries(resources).map(([name, resource]) => async () => {
    const path = join(RESOURCES_DIR, name);
    if (await isValidOnDisk(path, resource)) {
      return;
    }

    await pipeline(
      got.stream(resource.url, {
        agent: { https: agent },
        timeout: { socket: 60_000 },
      }),
      createWriteStream(path)
    );
    if (!(await isValidOnDisk(path, resource))) {
      throw new Error(`Invalid optional resource ${name}`);
    }
  })
);
