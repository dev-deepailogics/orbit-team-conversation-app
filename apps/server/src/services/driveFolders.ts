import { prisma } from '@orbit/db';
import { getWorkspaceDrive } from './driveAuth.js';

// Folder layout in a workspace's Drive:
//   <root>/<Project name>/...                 one per project, created with the project, renamed with it
//   <root>/Orbit Chat Uploads/<channel>/...   one per channel, created on its first upload, renamed with it

const FOLDER_MIME = 'application/vnd.google-apps.folder';

export type WorkspaceDrive = Exclude<Awaited<ReturnType<typeof getWorkspaceDrive>>, { error: string }>;

export function escapeDriveQueryValue(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function createFolder(ws: WorkspaceDrive, name: string, parentId: string) {
  const created = await ws.drive.files.create({
    requestBody: { name, mimeType: FOLDER_MIME, parents: [parentId] },
    fields: 'id, name, webViewLink',
    supportsAllDrives: true,
  });
  return created.data as { id: string; name?: string; webViewLink?: string };
}

/** A remembered folder may have been deleted in Drive, or belong to a previously connected account. */
async function folderUsable(ws: WorkspaceDrive, folderId: string | null): Promise<boolean> {
  if (!folderId) return false;
  try {
    const res = await ws.drive.files.get({ fileId: folderId, fields: 'trashed', supportsAllDrives: true });
    return !res.data.trashed;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Project folders
// ---------------------------------------------------------------------------------------------

/**
 * The project's root folder, creating it if needed. adoptByName reuses an existing folder of the same name in the
 * root folder (for projects that existed before Drive was connected); new projects always get a fresh folder.
 */
export async function ensureProjectFolder(
  ws: WorkspaceDrive,
  project: { id: string; name: string },
  { adoptByName = false } = {}
) {
  const existing = await prisma.mediaFolder.findFirst({ where: { projectId: project.id, isProjectRoot: true } });
  if (existing) return existing;

  let folder: { id: string; name?: string; webViewLink?: string } | undefined;
  if (adoptByName) {
    const found = await ws.drive.files.list({
      q: `'${ws.rootFolderId}' in parents and name = '${escapeDriveQueryValue(project.name)}' and mimeType = '${FOLDER_MIME}' and trashed = false`,
      fields: 'files(id, name, webViewLink)',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    folder = found.data.files?.[0];
  }
  folder ??= await createFolder(ws, project.name, ws.rootFolderId);

  return prisma.mediaFolder.create({
    data: {
      folderId: folder.id,
      name: folder.name || project.name,
      projectId: project.id,
      parentId: ws.rootFolderId,
      isProjectRoot: true,
      webViewLink: folder.webViewLink || null,
    },
  });
}

/** Called after a project is created. Skipped when the workspace has no Drive connected. */
export async function createProjectFolder(project: { id: string; name: string; workspaceId: string }) {
  const ws = await getWorkspaceDrive(project.workspaceId);
  if ('error' in ws) return;
  await ensureProjectFolder(ws, project);
}

/** Called after a project is renamed. Only renames a folder that already exists. */
export async function renameProjectFolder(project: { id: string; name: string; workspaceId: string }) {
  const folder = await prisma.mediaFolder.findFirst({ where: { projectId: project.id, isProjectRoot: true } });
  if (!folder || folder.name === project.name) return;
  const ws = await getWorkspaceDrive(project.workspaceId);
  if ('error' in ws) return;
  await ws.drive.files.update({ fileId: folder.folderId, requestBody: { name: project.name }, supportsAllDrives: true });
  await prisma.mediaFolder.update({ where: { id: folder.id }, data: { name: project.name } });
}

// ---------------------------------------------------------------------------------------------
// Chat folders
// ---------------------------------------------------------------------------------------------

/** "Orbit Chat Uploads" in the workspace's root folder. */
async function ensureChatRootFolder(workspaceId: string, ws: WorkspaceDrive): Promise<string> {
  if (await folderUsable(ws, ws.chatFolderId)) return ws.chatFolderId!;
  const folder = await createFolder(ws, 'Orbit Chat Uploads', ws.rootFolderId);
  await prisma.googleConnection.update({ where: { workspaceId }, data: { chatFolderId: folder.id } });
  return folder.id;
}

/** Folder name for a channel: its name, or the people in it for DMs (whose internal names are ids). */
export async function channelFolderName(channel: { id: string; name: string; type: string }): Promise<string> {
  if (channel.type !== 'DIRECT' && channel.type !== 'GROUP_DIRECT') return channel.name;
  const members = await prisma.channelMember.findMany({
    where: { channelId: channel.id },
    select: { user: { select: { displayName: true } } },
    orderBy: { user: { displayName: 'asc' } },
  });
  return `DM – ${members.map((m) => m.user.displayName).join(', ') || channel.name}`;
}

/**
 * The channel's folder inside "Orbit Chat Uploads", created on first use.
 * ponytail: two first-ever uploads to a channel at the same moment can create two folders; harmless, files still save.
 */
export async function ensureChannelFolder(ws: WorkspaceDrive, workspaceId: string, channelId: string): Promise<string> {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { id: true, name: true, type: true, driveFolderId: true },
  });
  if (!channel) return ensureChatRootFolder(workspaceId, ws);
  if (await folderUsable(ws, channel.driveFolderId)) return channel.driveFolderId!;

  const parentId = await ensureChatRootFolder(workspaceId, ws);
  const folder = await createFolder(ws, await channelFolderName(channel), parentId);
  await prisma.channel.update({ where: { id: channelId }, data: { driveFolderId: folder.id } });
  return folder.id;
}

/** Called after a channel is renamed. Only renames a folder that already exists. */
export async function renameChannelFolder(channel: { workspaceId: string; name: string; driveFolderId: string | null }) {
  if (!channel.driveFolderId) return;
  const ws = await getWorkspaceDrive(channel.workspaceId);
  if ('error' in ws) return;
  await ws.drive.files.update({ fileId: channel.driveFolderId, requestBody: { name: channel.name }, supportsAllDrives: true });
}
