import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomBytes } from 'crypto';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import type { Storage } from 'megajs';
import { prisma } from '@orbit/db';
import { channelFolderName } from './driveFolders.js';
import {
  getWorkspaceMega,
  megaErrorCode,
  noteMegaError,
  refreshMegaTree,
  WorkspaceMega,
  MEGA_AUTH_EXPIRED,
} from './megaAuth.js';

// MEGA storage: the workspace's attached MEGA account. Keys look like "mega/<workspaceId>/<nodeHandle>", so reads
// and deletes know where a file lives without a DB lookup. Folder layout mirrors Google Drive:
//   Cloud Drive/Orbit Chat Uploads/<channel>/...   one per channel, created on its first upload, renamed with it

type MegaNode = Storage['root'];

export const MEGA_KEY_PREFIX = 'mega/';
const NODE_HANDLE = /^[A-Za-z0-9_-]{8}$/;
// Before choosing a folder for an upload, refresh a tree older than this, so a folder someone deleted on MEGA's
// website is noticed instead of receiving files.
const FOLDER_CHECK_MS = 5 * 60_000;

export function parseMegaKey(fileKey: string): { workspaceId: string; nodeId: string } | null {
  if (!fileKey.startsWith(MEGA_KEY_PREFIX)) return null;
  const [workspaceId, nodeId, ...rest] = fileKey.slice(MEGA_KEY_PREFIX.length).split('/');
  return workspaceId && nodeId && rest.length === 0 && NODE_HANDLE.test(nodeId) ? { workspaceId, nodeId } : null;
}

/** Why an upload was refused, in words for the uploader; null for an unexpected failure. */
export function megaUploadProblem(err: unknown): string | null {
  if ((err as { megaUnavailable?: string })?.megaUnavailable) return (err as { megaUnavailable: string }).megaUnavailable;
  const code = megaErrorCode(err);
  if (code === 'EOVERQUOTA' || code === 'EGOINGOVERQUOTA') return 'The MEGA account for this workspace is full.';
  if (code === 'ESID' || code === 'EBLOCKED') return MEGA_AUTH_EXPIRED.error;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------------------------

/** A remembered folder that still exists and isn't in the Rubbish Bin (it may belong to a previous account). */
function liveFolder(storage: Storage, nodeId: string | null): MegaNode | undefined {
  const node = nodeId ? storage.files[nodeId] : undefined;
  if (!node?.directory) return undefined;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent === storage.trash) return undefined;
  }
  return node;
}

async function ensureChatRootFolder(mega: WorkspaceMega): Promise<MegaNode> {
  const existing = liveFolder(mega.storage, mega.chatFolderId);
  if (existing) return existing;
  const folder = await mega.storage.root.mkdir('Orbit Chat Uploads');
  await prisma.megaConnection.updateMany({ where: { workspaceId: mega.workspaceId }, data: { chatFolderId: folder.nodeId } });
  return folder;
}

/**
 * The channel's folder inside "Orbit Chat Uploads", created on first use.
 * ponytail: two first-ever uploads to a channel at the same moment can create two folders; harmless, files still save.
 */
async function ensureChannelFolder(mega: WorkspaceMega, channelId: string): Promise<MegaNode> {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { id: true, name: true, type: true, megaFolderId: true },
  });
  if (!channel) return ensureChatRootFolder(mega);
  const existing = liveFolder(mega.storage, channel.megaFolderId);
  if (existing) return existing;

  const parent = await ensureChatRootFolder(mega);
  const folder = await parent.mkdir(await channelFolderName(channel));
  await prisma.channel.update({ where: { id: channelId }, data: { megaFolderId: folder.nodeId } });
  return folder;
}

/** Called after a channel is renamed. Only renames a folder that already exists. */
export async function renameMegaChannelFolder(channel: { workspaceId: string; name: string; megaFolderId: string | null }) {
  if (!channel.megaFolderId) return;
  const mega = await getWorkspaceMega(channel.workspaceId);
  if ('error' in mega) return;
  await liveFolder(mega.storage, channel.megaFolderId)?.rename(channel.name);
}

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------

function uploadNode(folder: MegaNode, name: string, file: string, size: number): Promise<MegaNode> {
  return new Promise((resolve, reject) => {
    // MEGA needs the size up front; an empty file is passed as an empty buffer.
    const upload = folder.upload({ name, size }, size > 0 ? (fs.createReadStream(file) as any) : Buffer.alloc(0)) as unknown as
      NodeJS.WritableStream & { complete: Promise<MegaNode> };
    upload.on('error', reject);
    upload.complete.then(resolve, reject);
  });
}

/**
 * Saves a chat upload in the channel's folder. The incoming stream has no known length and MEGA needs one, so it is
 * written to a private temp file first (removed afterwards, whatever happens).
 */
export async function uploadToMega(
  mega: WorkspaceMega,
  params: { stream: NodeJS.ReadableStream; fileName: string; channelId: string }
) {
  const { workspaceId } = mega;
  const tmp = path.join(os.tmpdir(), `orbit-mega-${randomBytes(12).toString('hex')}`);
  try {
    await pipeline(params.stream, fs.createWriteStream(tmp, { mode: 0o600 }));
    const { size } = await fs.promises.stat(tmp);

    await refreshMegaTree(workspaceId, { olderThanMs: FOLDER_CHECK_MS });
    const current = await getWorkspaceMega(workspaceId);
    if ('error' in current) throw Object.assign(new Error(current.error), { megaUnavailable: current.error });

    const folder = await ensureChannelFolder(current, params.channelId);
    const node = await uploadNode(folder, params.fileName, tmp, size);
    const fileKey = `${MEGA_KEY_PREFIX}${workspaceId}/${node.nodeId}`;
    return { fileKey, fileUrl: `/api/files/download/${fileKey}`, fileSize: size, storageProvider: 'MEGA' };
  } catch (err) {
    noteMegaError(workspaceId, err);
    throw err;
  } finally {
    await fs.promises.unlink(tmp).catch(() => {});
  }
}

/** The file's node; if this process doesn't know it yet (added by another Orbit server), refresh once and look again. */
async function findFile(workspaceId: string, nodeId: string): Promise<MegaNode | null> {
  let mega = await getWorkspaceMega(workspaceId);
  if ('error' in mega) return null;
  if (!mega.storage.files[nodeId]) {
    await refreshMegaTree(workspaceId);
    mega = await getWorkspaceMega(workspaceId);
    if ('error' in mega) return null;
  }
  const node = mega.storage.files[nodeId];
  return node && !node.directory ? node : null;
}

/** Starts the download only when the stream is first read, so a stream that is never used costs nothing. */
function lazyStream(open: () => Readable): Readable {
  let source: Readable | undefined;
  const out = new Readable({
    read() {
      if (source) {
        source.resume();
        return;
      }
      source = open();
      source.on('data', (chunk) => {
        if (!out.push(chunk)) source!.pause();
      });
      source.on('end', () => out.push(null));
      source.on('error', (err) => out.destroy(err));
    },
    destroy(err, callback) {
      source?.destroy();
      callback(err);
    },
  });
  return out;
}

/** Passes the first n bytes and drops the rest. */
function firstBytes(n: number): Transform {
  let left = n;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (left > 0) {
        const part = chunk.subarray(0, left);
        left -= part.length;
        this.push(part);
      }
      callback();
    },
  });
}

export async function getMegaFileStream(fileKey: string, options?: { start?: number; end?: number }) {
  const key = parseMegaKey(fileKey);
  if (!key) return null;
  const node = await findFile(key.workspaceId, key.nodeId);
  if (!node) return null; // detached, session ended, or deleted on MEGA

  const size = node.size ?? 0;
  const start = options?.start ?? 0;
  const end = options?.end;
  const open = (): Readable => {
    if (!options || size === 0) return node.download({});
    // megajs reads end = 0 as "to the end", so the one-byte range 0-0 fetches a single AES block and trims it.
    if (end === 0) return size === 1 ? node.download({}) : node.download({ start: 0, end: Math.min(15, size - 1) }).pipe(firstBytes(1));
    return node.download({ start, end });
  };
  const stream = lazyStream(open);
  stream.on('error', (err) => {
    noteMegaError(key.workspaceId, err);
    console.error(`Failed to read MEGA file ${fileKey}:`, err?.message);
  });
  return { stream, size, fileName: node.name || undefined };
}

export async function deleteMegaFile(fileKey: string): Promise<boolean> {
  const key = parseMegaKey(fileKey);
  if (!key) return false;
  const node = await findFile(key.workspaceId, key.nodeId);
  if (!node) return false;
  try {
    await node.delete(true); // permanent, like Drive: a deleted chat file shouldn't linger in the Rubbish Bin
    return true;
  } catch (err) {
    noteMegaError(key.workspaceId, err);
    console.error(`Failed to delete MEGA file ${fileKey}:`, (err as Error)?.message);
    return false;
  }
}
