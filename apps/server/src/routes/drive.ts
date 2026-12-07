import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '@orbit/db';
import {
  getOAuthClient,
  getWorkspaceDrive,
  getGoogleAuthErrorPayload,
  isGoogleConfigured,
  sealConnectState,
  openConnectState,
  ensureOrbitRootFolder,
  GOOGLE_DRIVE_RECONNECT_MESSAGE,
  GOOGLE_ERROR_STATUS,
} from '../services/driveAuth.js';
import { getWorkspaceAccess } from '../services/permissions.js';
import { projectAccessError } from './projects.js';
import { ensureProjectFolder } from '../services/driveFolders.js';
import { resolveRequesterId } from '../services/fileAccess.js';
import { audit } from '../services/audit.js';

const userIdOf = (request: FastifyRequest) => (request.user as { id: string }).id;

/** The project's workspace, if the user may see the project. */
async function checkProjectAccess(
  userId: string,
  projectId: string
): Promise<{ workspaceId: string } | { error: string; status: number }> {
  if (!projectId) return { error: 'Project ID missing', status: 400 };
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { workspaceId: true, createdById: true, assignedEmployees: true, selectedManagers: true },
  });
  if (!project) return { error: 'Project not found', status: 404 };
  return (await projectAccessError(project, userId)) ?? { workspaceId: project.workspaceId };
}

/**
 * Drive client of the Google account connected to the project's workspace.
 * File/folder IDs in a request are checked separately (requireFolderInProject / requireFolderAccess / requireFileAccess).
 */
async function getProjectDrive(userId: string, projectId: string) {
  const access = await checkProjectAccess(userId, projectId);
  return 'error' in access ? access : getWorkspaceDrive(access.workspaceId);
}

/** Workspace members may see the connection; only owners/admins may change it. */
async function checkWorkspaceAccess(
  userId: string,
  workspaceId: string,
  manage: boolean
): Promise<{ canManage: boolean } | { error: string; status: number }> {
  if (!workspaceId) return { error: 'Workspace ID missing', status: 400 };
  const access = await getWorkspaceAccess(userId, workspaceId);
  if (!access.isMember && access.systemRole !== 'SUPER_ADMIN') {
    return { error: 'You are not a member of this workspace', status: 403 };
  }
  if (manage && !access.can('manageMembers')) {
    return { error: 'Only workspace owners and admins can manage Google Drive', status: 403 };
  }
  return { canManage: access.can('manageMembers') };
}

// Project media lives in one shared Google Drive, so every route must check that the caller may see the project the
// folder/file belongs to (same rule as viewing the project itself). Unknown folders/files are refused outright.
type Reply = FastifyReply;

async function requireProjectAccess(userId: string, projectId: string, reply: Reply): Promise<boolean> {
  const project = projectId
    ? await prisma.project.findUnique({
        where: { id: projectId },
        select: { workspaceId: true, createdById: true, assignedEmployees: true, selectedManagers: true },
      })
    : null;
  if (!project) {
    reply.status(404).send({ error: 'Project not found' });
    return false;
  }
  const caller = await prisma.user.findUnique({ where: { id: userId }, select: { systemRole: true } });
  if (caller?.systemRole === 'SUPER_ADMIN') return true;
  const denied = await projectAccessError(project, userId);
  if (denied) {
    reply.status(denied.status).send({ error: denied.error });
    return false;
  }
  return true;
}

/** The folder must be one we track, belong to the given project, and the caller must be able to see that project. */
async function requireFolderInProject(userId: string, folderId: string, projectId: string, reply: Reply): Promise<boolean> {
  if (!(await requireProjectAccess(userId, projectId, reply))) return false;
  const folder = await prisma.mediaFolder.findUnique({ where: { folderId }, select: { projectId: true } });
  if (!folder || folder.projectId !== projectId) {
    reply.status(403).send({ error: 'That folder does not belong to this project' });
    return false;
  }
  return true;
}

/** Folder identified only by its Drive id: find its project, then check access. */
async function requireFolderAccess(userId: string, folderId: string, reply: Reply): Promise<boolean> {
  const folder = await prisma.mediaFolder.findUnique({ where: { folderId }, select: { projectId: true } });
  if (!folder) {
    reply.status(404).send({ error: 'Folder not found' });
    return false;
  }
  return requireProjectAccess(userId, folder.projectId, reply);
}

/** File identified only by its Drive id: our record first, otherwise the folder it sits in on Drive. */
async function requireFileAccess(userId: string, fileId: string, drive: any, reply: Reply): Promise<boolean> {
  const file = await prisma.mediaFile.findUnique({ where: { id: fileId }, select: { projectId: true } });
  let projectId = file?.projectId ?? null;
  if (!projectId) {
    const meta = await drive.files.get({ fileId, fields: 'parents', supportsAllDrives: true }).catch(() => null);
    const parents: string[] = meta?.data?.parents ?? [];
    const folder = parents.length
      ? await prisma.mediaFolder.findFirst({ where: { folderId: { in: parents } }, select: { projectId: true } })
      : null;
    projectId = folder?.projectId ?? null;
  }
  if (!projectId) {
    reply.status(404).send({ error: 'File not found' });
    return false;
  }
  return requireProjectAccess(userId, projectId, reply);
}

const callerId = (request: FastifyRequest) => (request.user as { id: string }).id;

export const driveRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  // -------------------------------------------------------------
  // 1. Connecting a workspace's Google account
  //    POST /google/connect  -> consent URL (state = signed {workspaceId, userId})
  //    GET  /google/callback -> Google redirects here; bounced to the web app with code + state
  //    POST /google/finish   -> web app (signed in) exchanges the code; state must belong to this user
  // -------------------------------------------------------------

  fastify.post('/google/connect', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    if (!isGoogleConfigured()) return reply.status(503).send({ error: 'Google is not configured on this server' });

    const userId = userIdOf(request);
    const workspaceId = String((request.body as any)?.workspaceId || '').trim();
    const access = await checkWorkspaceAccess(userId, workspaceId, true);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });

    const url = getOAuthClient().generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent', // always return a refresh token, even when the account granted access before
      scope: ['https://www.googleapis.com/auth/drive'],
      state: sealConnectState({ workspaceId, userId }),
    });
    return reply.send({ url });
  });

  fastify.get('/google/callback', async (request, reply) => {
    const { code, state, error } = request.query as { code?: string; state?: string; error?: string };
    // The web page /integrations/google finishes the connect (POST /google/finish) as the signed-in user.
    const back = new URL('/integrations/google', process.env.CLIENT_URL || 'http://localhost:3000');
    if (code && state) {
      back.searchParams.set('code', code);
      back.searchParams.set('state', state);
    } else {
      back.searchParams.set('error', error || 'missing_code');
    }
    return reply.redirect(back.toString());
  });

  fastify.post('/google/finish', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const userId = userIdOf(request);
    const { code, state } = (request.body as { code?: string; state?: string }) || {};
    const connect = openConnectState(state);
    if (!code || !connect || connect.userId !== userId) {
      return reply.status(400).send({ error: 'This Google sign-in link is invalid or expired. Please connect again.' });
    }
    const access = await checkWorkspaceAccess(userId, connect.workspaceId, true);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });

    try {
      const oauth2Client = getOAuthClient();
      const { tokens } = await oauth2Client.getToken(code);
      if (!tokens.refresh_token) {
        return reply.status(GOOGLE_ERROR_STATUS).send({ error: 'Google did not return a refresh token. Please connect again.' });
      }
      oauth2Client.setCredentials(tokens);
      const { google } = await import('googleapis');
      const drive = google.drive({ version: 'v3', auth: oauth2Client });

      const existing = await prisma.googleConnection.findUnique({ where: { workspaceId: connect.workspaceId } });
      if (existing) {
        // Reconnecting keeps the existing root folder (null = env root for the migrated legacy account).
        await prisma.googleConnection.update({ where: { id: existing.id }, data: { tokens: tokens as any } });
      } else {
        const rootFolderId = await ensureOrbitRootFolder(drive).catch((err) => {
          console.warn('Could not create the Orbit root folder in Google Drive:', err);
          return null;
        });
        await prisma.googleConnection.create({
          data: { workspaceId: connect.workspaceId, tokens: tokens as any, rootFolderId },
        });
      }

      const about = await drive.about.get({ fields: 'user(emailAddress)' }).catch(() => null);
      return reply.send({ connected: true, email: about?.data.user?.emailAddress || null });
    } catch (error: any) {
      // Details go to the log only: Google's error text is not for the client.
      request.log.error({ err: error }, 'Google OAuth code exchange failed');
      return reply.status(502).send({ error: 'Google sign-in could not be completed' });
    }
  });

  // GET /api/google/status?workspaceId= - Connection status for a workspace
  fastify.get('/google/status', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const workspaceId = String((request.query as any)?.workspaceId || '').trim();
    const access = await checkWorkspaceAccess(userIdOf(request), workspaceId, false);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });
    const { canManage } = access;
    const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
    // What chat uploads do while Drive is unavailable: 'server' (default) or 'block'.
    const chatStorageFallback = (workspace?.settings as any)?.chatStorageFallback === 'block' ? 'block' : 'server';

    try {
      const authResult = await getWorkspaceDrive(workspaceId);

      if ('error' in authResult) {
        return reply.send({
          connected: false,
          canManage,
          chatStorageFallback,
          error: authResult.error,
          ...(authResult.requiresReconnect && {
            code: authResult.code,
            requiresReconnect: true,
          }),
        });
      }

      const about = await authResult.drive.about.get({ fields: 'user(emailAddress,displayName,photoLink)' });

      return reply.send({
        connected: true,
        canManage,
        chatStorageFallback,
        email: about.data.user?.emailAddress || null,
        displayName: about.data.user?.displayName || null,
        photoLink: about.data.user?.photoLink || null,
        updatedAt: authResult.updatedAt,
      });
    } catch (error: any) {
      const authError = getGoogleAuthErrorPayload(error);
      if (authError) {
        return reply.send({ connected: false, canManage, chatStorageFallback, ...authError });
      }

      return reply.status(503).send({
        error: 'Unable to check Google Drive connection. Please try again.',
      });
    }
  });

  // DELETE /api/google/disconnect?workspaceId= - Disconnect the workspace's Google account
  // (Not revoked at Google: the same account may be connected to another workspace.)
  fastify.delete('/google/disconnect', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const workspaceId = String((request.query as any)?.workspaceId || '').trim();
    const access = await checkWorkspaceAccess(userIdOf(request), workspaceId, true);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });

    await prisma.googleConnection.deleteMany({ where: { workspaceId } });
    return reply.send({ success: true });
  });

  // -------------------------------------------------------------
  // 2. Upload Sessions (Resumable 16MB Chunk Loop)
  // -------------------------------------------------------------

  // POST /api/upload/session - Create resumable upload session
  fastify.post('/upload/session', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    try {
      const body = request.body as any;
      const requestedFolderId = (body?.folderId || '').trim();
      const projectId = (body?.projectId || '').trim();
      const projectTitle = (body?.projectTitle || '').trim();
      const originalFileName = (body?.fileName || '').trim().replace(/\s+/g, ' ');
      const fileNamePrefix = (body?.fileNamePrefix || '').trim().replace(/\s+/g, ' ');
      const description = (body?.description || '').trim();
      const mimeType = (body?.mimeType || '').trim() || 'application/octet-stream';
      const size = Number(body?.size || 0);

      if (!originalFileName) {
        return reply.status(400).send({ error: 'File name missing' });
      }

      if (!Number.isFinite(size) || size <= 0) {
        return reply.status(400).send({ error: 'File size missing' });
      }

      if (!projectId) {
        return reply.status(400).send({ error: 'Project ID missing' });
      }
      // 'root' (or none) means the workspace's Orbit root folder; any other folder must belong to this project.
      if (requestedFolderId && requestedFolderId !== 'root') {
        if (!(await requireFolderInProject(callerId(request), requestedFolderId, projectId, reply))) return;
      } else if (!(await requireProjectAccess(callerId(request), projectId, reply))) {
        return;
      }

      const authResult = await getProjectDrive(userIdOf(request), projectId);
      if ('error' in authResult) {
        return reply.status(authResult.status).send({ error: authResult.error });
      }

      const { drive, auth } = authResult;
      let resolvedFolderId =
        requestedFolderId && requestedFolderId !== 'root' ? requestedFolderId : authResult.rootFolderId;

      let targetFolderMime = 'application/vnd.google-apps.folder';
      if (resolvedFolderId && resolvedFolderId !== 'root') {
        try {
          const targetFolder = await drive.files.get({
            fileId: resolvedFolderId,
            fields: 'id, name, mimeType',
            supportsAllDrives: true,
          });
          targetFolderMime = targetFolder.data.mimeType;
        } catch (folderFetchErr: any) {
          console.warn('Could not fetch target folder, falling back to root folder:', folderFetchErr.message);
          resolvedFolderId = 'root';
        }
      }

      if (targetFolderMime !== 'application/vnd.google-apps.folder') {
        return reply.status(400).send({ error: 'Selected target is not a Google Drive folder' });
      }

      const accessTokenResult = await auth.getAccessToken();
      const accessToken = typeof accessTokenResult === 'string' ? accessTokenResult : accessTokenResult?.token;

      if (!accessToken) {
        return reply.status(GOOGLE_ERROR_STATUS).send({ error: 'Google Drive access token missing. Reconnect Google Drive.' });
      }

      const uploadFileName = fileNamePrefix ? `${fileNamePrefix}_${originalFileName}` : originalFileName;
      const uploadUrl = new URL('https://www.googleapis.com/upload/drive/v3/files');
      uploadUrl.searchParams.set('uploadType', 'resumable');
      uploadUrl.searchParams.set('supportsAllDrives', 'true');
      uploadUrl.searchParams.set('fields', 'id,name,mimeType,size,modifiedTime,webViewLink');

      const origin = (request.headers.origin as string) || (request.headers.referer as string) || '';

      const parents = resolvedFolderId && resolvedFolderId !== 'root' ? [resolvedFolderId] : [];

      const response = await fetch(uploadUrl.toString(), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': mimeType,
          'X-Upload-Content-Length': String(size),
          ...(origin ? { Origin: origin } : {}),
        },
        body: JSON.stringify({
          name: uploadFileName,
          description,
          ...(parents.length > 0 ? { parents } : {}),
          appProperties: {
            projectId,
            projectTitle,
            folderId: resolvedFolderId || 'root',
            originalFileName,
            fileNamePrefix,
          },
        }),
      });

      if (!response.ok) {
        if (response.status === 401) {
          return reply.status(GOOGLE_ERROR_STATUS).send({
            error: GOOGLE_DRIVE_RECONNECT_MESSAGE,
            code: 'GOOGLE_DRIVE_AUTH_EXPIRED',
            requiresReconnect: true,
          });
        }
        const errText = await response.text();
        return reply.status(response.status).send({ error: errText || 'Google Drive upload session failed' });
      }

      const sessionUrl = response.headers.get('location');
      if (!sessionUrl) {
        return reply.status(502).send({ error: 'Google Drive did not return a resumable session URL' });
      }

      return reply.send({
        sessionUrl,
        fileName: uploadFileName,
        originalFileName,
        fileNamePrefix,
        folderId: resolvedFolderId,
        size,
        mimeType,
      });
    } catch (error: any) {
      console.error('Upload session error details:', error);
      const authError = getGoogleAuthErrorPayload(error);
      if (authError) {
        return reply.status(GOOGLE_ERROR_STATUS).send(authError);
      }
      request.log.error({ err: error }, 'Upload session could not be created'); return reply.status(500).send({ error: 'Upload session could not be created' });
    }
  });

  // POST /api/upload/complete - Finalize upload and store metadata
  fastify.post('/upload/complete', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    try {
      const body = request.body as any;
      const fileId = (body?.fileId || '').trim();
      const folderId = (body?.folderId || '').trim();
      const projectId = (body?.projectId || '').trim();
      const projectTitle = (body?.projectTitle || '').trim();
      const originalFileName = (body?.originalFileName || '').trim().replace(/\s+/g, ' ');
      const fileNamePrefix = (body?.fileNamePrefix || '').trim().replace(/\s+/g, ' ');
      const description = (body?.description || '').trim();

      if (!fileId) return reply.status(400).send({ error: 'File ID missing' });
      if (!folderId) return reply.status(400).send({ error: 'Folder ID missing' });
      if (!projectId) return reply.status(400).send({ error: 'Project ID missing' });
      if (!(await requireFolderInProject(callerId(request), folderId, projectId, reply))) return;

      const authResult = await getProjectDrive(userIdOf(request), projectId);
      if ('error' in authResult) {
        return reply.status(authResult.status).send({ error: authResult.error });
      }

      const { drive } = authResult;
      const driveFile = await drive.files.get({
        fileId,
        fields: 'id, name, mimeType, size, modifiedTime, webViewLink, parents',
        supportsAllDrives: true,
      });

      const fileData = driveFile.data;
      const resolvedSize = fileData.size ? BigInt(fileData.size) : null;
      const resolvedModified = fileData.modifiedTime ? new Date(fileData.modifiedTime) : new Date();

      const savedFile = await prisma.mediaFile.upsert({
        where: { id: fileId },
        update: {
          name: fileData.name || originalFileName,
          originalFileName: originalFileName || fileData.name || '',
          fileNamePrefix: fileNamePrefix || null,
          description: description || null,
          mimeType: fileData.mimeType || 'application/octet-stream',
          size: resolvedSize,
          webViewLink: fileData.webViewLink || null,
          folderId,
          projectId,
          projectTitle: projectTitle || null,
          modifiedTime: resolvedModified,
        },
        create: {
          id: fileId,
          name: fileData.name || originalFileName,
          originalFileName: originalFileName || fileData.name || '',
          fileNamePrefix: fileNamePrefix || null,
          description: description || null,
          mimeType: fileData.mimeType || 'application/octet-stream',
          size: resolvedSize,
          webViewLink: fileData.webViewLink || null,
          folderId,
          projectId,
          projectTitle: projectTitle || null,
          shareAccess: 'linkReady',
          modifiedTime: resolvedModified,
        },
      });

      return reply.send({
        success: true,
        file: {
          ...savedFile,
          size: savedFile.size ? savedFile.size.toString() : '0',
        },
      });
    } catch (error: any) {
      const authError = getGoogleAuthErrorPayload(error);
      if (authError) return reply.status(GOOGLE_ERROR_STATUS).send(authError);
      request.log.error({ err: error }, 'Upload could not be finalized'); return reply.status(500).send({ error: 'Upload could not be finalized' });
    }
  });

  // -------------------------------------------------------------
  // 3. Folder Management (/api/drive/folders)
  // -------------------------------------------------------------

  // GET /api/drive/folders
  fastify.get('/drive/folders', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    try {
      const query = request.query as any;
      const projectId = (query?.projectId || '').trim();
      const projectTitle = (query?.projectTitle || '').trim();
      const parentId = (query?.parentId || '').trim();

      if (!projectId) {
        return reply.status(400).send({ error: 'Project ID missing' });
      }
      if (parentId) {
        if (!(await requireFolderInProject(callerId(request), parentId, projectId, reply))) return;
      } else if (!(await requireProjectAccess(callerId(request), projectId, reply))) {
        return;
      }

      const authResult = await getProjectDrive(userIdOf(request), projectId);
      if ('error' in authResult) {
        return reply.status(authResult.status).send({ error: authResult.error });
      }

      const { drive } = authResult;

      // 1. Ensure project root folder exists (new projects get it on creation; older ones adopt a same-named folder)
      const project = await prisma.project.findUnique({ where: { id: projectId }, select: { name: true } });
      const projectRoot = await ensureProjectFolder(
        authResult,
        { id: projectId, name: project?.name || projectTitle || `Project_${projectId.slice(0, 8)}` },
        { adoptByName: true }
      );

      const currentParentId = parentId || projectRoot.folderId;

      // List subfolders from Drive
      const listRes = await drive.files.list({
        q: `'${currentParentId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
        fields: 'files(id, name, webViewLink)',
        orderBy: 'name',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });

      const folders = (listRes.data.files || []).map((f: any) => ({
        id: f.id,
        name: f.name,
        webViewLink: f.webViewLink || null,
      }));

      return reply.send({
        projectRoot: {
          id: projectRoot.folderId,
          name: projectRoot.name,
          webViewLink: projectRoot.webViewLink,
        },
        currentFolderId: currentParentId,
        folders,
      });
    } catch (error: any) {
      const authError = getGoogleAuthErrorPayload(error);
      if (authError) return reply.status(GOOGLE_ERROR_STATUS).send(authError);
      request.log.error({ err: error }, 'Failed to load folders'); return reply.status(500).send({ error: 'Failed to load folders' });
    }
  });

  // POST /api/drive/folders - Create subfolder
  fastify.post('/drive/folders', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    try {
      const body = request.body as any;
      const projectId = (body?.projectId || '').trim();
      const parentId = (body?.parentId || '').trim();
      const name = (body?.name || '').trim().replace(/\s+/g, ' ');

      if (!name) return reply.status(400).send({ error: 'Folder name is required' });
      if (!parentId) return reply.status(400).send({ error: 'Parent folder ID missing' });
      if (!projectId) return reply.status(400).send({ error: 'Project ID missing' });
      if (!(await requireFolderInProject(callerId(request), parentId, projectId, reply))) return;

      const authResult = await getProjectDrive(userIdOf(request), projectId);
      if ('error' in authResult) return reply.status(authResult.status).send({ error: authResult.error });

      const { drive } = authResult;
      const created = await drive.files.create({
        requestBody: {
          name,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [parentId],
        },
        fields: 'id, name, webViewLink',
        supportsAllDrives: true,
      });

      const driveFolder = created.data;

      const saved = await prisma.mediaFolder.create({
        data: {
          folderId: driveFolder.id!,
          name: driveFolder.name || name,
          projectId,
          parentId,
          isProjectRoot: false,
          webViewLink: driveFolder.webViewLink || null,
        },
      });

      return reply.status(201).send({
        success: true,
        folder: {
          id: saved.folderId,
          name: saved.name,
          webViewLink: saved.webViewLink,
        },
      });
    } catch (error: any) {
      const authError = getGoogleAuthErrorPayload(error);
      if (authError) return reply.status(GOOGLE_ERROR_STATUS).send(authError);
      request.log.error({ err: error }, 'Failed to create folder'); return reply.status(500).send({ error: 'Failed to create folder' });
    }
  });

  // PATCH /api/drive/folders - Rename folder
  fastify.patch('/drive/folders', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    try {
      const body = request.body as any;
      const folderId = (body?.folderId || '').trim();
      const projectId = (body?.projectId || '').trim();
      const name = (body?.name || '').trim().replace(/\s+/g, ' ');

      if (!folderId || !name) return reply.status(400).send({ error: 'folderId and name required' });
      if (!(await requireFolderAccess(callerId(request), folderId, reply))) return;

      const authResult = await getProjectDrive(userIdOf(request), projectId);
      if ('error' in authResult) return reply.status(authResult.status).send({ error: authResult.error });

      await authResult.drive.files.update({
        fileId: folderId,
        requestBody: { name },
        supportsAllDrives: true,
      });

      await prisma.mediaFolder.updateMany({
        where: { folderId },
        data: { name },
      });

      return reply.send({ success: true, folderId, name });
    } catch (error: any) {
      const authError = getGoogleAuthErrorPayload(error);
      if (authError) return reply.status(GOOGLE_ERROR_STATUS).send(authError);
      request.log.error({ err: error }, 'Failed to rename folder'); return reply.status(500).send({ error: 'Failed to rename folder' });
    }
  });

  // DELETE /api/drive/folders - Delete folder
  fastify.delete('/drive/folders', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    try {
      const query = request.query as any;
      const folderId = (query?.folderId || '').trim();
      const projectId = (query?.projectId || '').trim();

      if (!folderId) return reply.status(400).send({ error: 'folderId required' });
      if (!(await requireFolderAccess(callerId(request), folderId, reply))) return;

      const authResult = await getProjectDrive(userIdOf(request), projectId);
      if ('error' in authResult) return reply.status(authResult.status).send({ error: authResult.error });

      await authResult.drive.files.delete({
        fileId: folderId,
        supportsAllDrives: true,
      });

      await prisma.mediaFolder.deleteMany({
        where: { folderId },
      });

      return reply.send({ success: true, folderId });
    } catch (error: any) {
      const authError = getGoogleAuthErrorPayload(error);
      if (authError) return reply.status(GOOGLE_ERROR_STATUS).send(authError);
      request.log.error({ err: error }, 'Failed to delete folder'); return reply.status(500).send({ error: 'Failed to delete folder' });
    }
  });

  // -------------------------------------------------------------
  // 4. File Actions (/api/drive/files)
  // -------------------------------------------------------------

  // GET /api/drive/files - List files in folder
  fastify.get('/drive/files', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    try {
      const query = request.query as any;
      const folderId = (query?.folderId || '').trim();
      const projectId = (query?.projectId || '').trim();

      if (!folderId) return reply.send({ files: [] });
      if (!(await requireFolderAccess(callerId(request), folderId, reply))) return;

      const authResult = await getProjectDrive(userIdOf(request), projectId);
      if ('error' in authResult) return reply.status(authResult.status).send({ error: authResult.error });

      const driveRes = await authResult.drive.files.list({
        q: `'${folderId}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`,
        fields: 'files(id, name, mimeType, size, modifiedTime, thumbnailLink, webViewLink)',
        orderBy: 'modifiedTime desc,name',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });

      const driveFiles = driveRes.data.files || [];
      const fileIds = driveFiles.map((f: any) => f.id);

      const dbFiles = await prisma.mediaFile.findMany({
        where: { id: { in: fileIds } },
      });

      const dbMap = new Map(dbFiles.map((f) => [f.id, f]));

      const files = driveFiles.map((df: any) => {
        const stored = dbMap.get(df.id);
        return {
          id: df.id,
          name: df.name,
          originalFileName: stored?.originalFileName || df.name,
          fileNamePrefix: stored?.fileNamePrefix || '',
          description: stored?.description || '',
          mimeType: df.mimeType,
          size: df.size || (stored?.size ? stored.size.toString() : '0'),
          modifiedTime: df.modifiedTime,
          thumbnailLink: df.thumbnailLink || null,
          webViewLink: df.webViewLink || null,
          shareAccess: stored?.shareAccess || 'linkReady',
        };
      });

      return reply.send({ files });
    } catch (error: any) {
      const authError = getGoogleAuthErrorPayload(error);
      if (authError) return reply.status(GOOGLE_ERROR_STATUS).send(authError);
      request.log.error({ err: error }, 'Failed to load files'); return reply.status(500).send({ error: 'Failed to load files' });
    }
  });

  // PATCH /api/drive/files - Rename file
  fastify.patch('/drive/files', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    try {
      const body = request.body as any;
      const fileId = (body?.fileId || '').trim();
      const projectId = (body?.projectId || '').trim();
      const name = (body?.name || '').trim().replace(/\s+/g, ' ');

      if (!fileId || !name) return reply.status(400).send({ error: 'fileId and name required' });

      const authResult = await getProjectDrive(userIdOf(request), projectId);
      if ('error' in authResult) return reply.status(authResult.status).send({ error: authResult.error });
      if (!(await requireFileAccess(callerId(request), fileId, authResult.drive, reply))) return;

      await authResult.drive.files.update({
        fileId,
        requestBody: { name },
        supportsAllDrives: true,
      });

      await prisma.mediaFile.updateMany({
        where: { id: fileId },
        data: { name },
      });

      return reply.send({ success: true, fileId, name });
    } catch (error: any) {
      const authError = getGoogleAuthErrorPayload(error);
      if (authError) return reply.status(GOOGLE_ERROR_STATUS).send(authError);
      request.log.error({ err: error }, 'Failed to rename file'); return reply.status(500).send({ error: 'Failed to rename file' });
    }
  });

  // DELETE /api/drive/files - Delete file
  fastify.delete('/drive/files', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    try {
      const query = request.query as any;
      const fileId = (query?.fileId || '').trim();
      const projectId = (query?.projectId || '').trim();

      if (!fileId) return reply.status(400).send({ error: 'fileId required' });

      const authResult = await getProjectDrive(userIdOf(request), projectId);
      if ('error' in authResult) return reply.status(authResult.status).send({ error: authResult.error });
      if (!(await requireFileAccess(callerId(request), fileId, authResult.drive, reply))) return;

      await authResult.drive.files.delete({
        fileId,
        supportsAllDrives: true,
      });

      await prisma.mediaFile.deleteMany({
        where: { id: fileId },
      });

      return reply.send({ success: true, fileId });
    } catch (error: any) {
      const authError = getGoogleAuthErrorPayload(error);
      if (authError) return reply.status(GOOGLE_ERROR_STATUS).send(authError);
      request.log.error({ err: error }, 'Failed to delete file'); return reply.status(500).send({ error: 'Failed to delete file' });
    }
  });

  // POST /api/drive/files/share - Toggle share access (anyone vs restricted)
  fastify.post('/drive/files/share', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    try {
      const body = request.body as any;
      const fileId = (body?.fileId || '').trim();
      const projectId = (body?.projectId || '').trim();
      const action = (body?.action || 'linkReady').trim(); // 'linkReady' | 'restricted'

      if (!fileId) return reply.status(400).send({ error: 'fileId is required' });

      const authResult = await getProjectDrive(userIdOf(request), projectId);
      if ('error' in authResult) return reply.status(authResult.status).send({ error: authResult.error });

      const { drive } = authResult;
      if (!(await requireFileAccess(callerId(request), fileId, drive, reply))) return;
      audit(request, { action: 'drive.file_share_change', actorId: callerId(request), targetType: 'drive_file', targetId: fileId, metadata: { action } });

      const permsRes = await drive.permissions.list({
        fileId,
        fields: 'permissions(id,type,role)',
        supportsAllDrives: true,
      });

      const existingAnyone = (permsRes.data.permissions || []).find((p: any) => p.type === 'anyone');

      if (action === 'restricted') {
        if (existingAnyone) {
          await drive.permissions.delete({
            fileId,
            permissionId: existingAnyone.id!,
            supportsAllDrives: true,
          });
        }
        await prisma.mediaFile.updateMany({
          where: { id: fileId },
          data: { shareAccess: 'restricted' },
        });
        return reply.send({ success: true, shareAccess: 'restricted' });
      } else {
        // Link Ready
        if (!existingAnyone) {
          await drive.permissions.create({
            fileId,
            requestBody: {
              role: 'reader',
              type: 'anyone',
            },
            supportsAllDrives: true,
          });
        }

        const driveFile = await drive.files.get({
          fileId,
          fields: 'webViewLink',
          supportsAllDrives: true,
        });

        await prisma.mediaFile.updateMany({
          where: { id: fileId },
          data: { shareAccess: 'linkReady' },
        });

        return reply.send({
          success: true,
          shareAccess: 'linkReady',
          link: driveFile.data.webViewLink || `https://drive.google.com/file/d/${fileId}/view`,
        });
      }
    } catch (error: any) {
      const authError = getGoogleAuthErrorPayload(error);
      if (authError) return reply.status(GOOGLE_ERROR_STATUS).send(authError);
      request.log.error({ err: error }, 'Failed to update share permissions'); return reply.status(500).send({ error: 'Failed to update share permissions' });
    }
  });

  // GET /api/drive/files/content - Stream file proxy with HTTP range support
  // <video>/<img> tags can't send an Authorization header, so the access token may come as ?token=.
  const tokenFromQuery = async (request: FastifyRequest) => {
    const token = (request.query as any)?.token;
    if (typeof token === 'string' && token && !request.headers.authorization) {
      request.headers.authorization = `Bearer ${token}`;
    }
  };

  // No fastify.authenticate here: resolveRequesterId accepts the Bearer token (header or ?token=) or the signed-in
  // file-session cookie, and checks the user still exists and isn't disabled.
  fastify.get('/drive/files/content', { preHandler: [tokenFromQuery] }, async (request, reply) => {
    try {
      const query = request.query as any;
      const fileId = (query?.fileId || '').trim();
      const projectId = (query?.projectId || '').trim();

      if (!fileId) return reply.status(400).send({ error: 'fileId missing' });

      // Media tags can't send a header, so this accepts the signed-in file-session cookie as well as a Bearer token.
      const requesterId = await resolveRequesterId(fastify, request);
      if (!requesterId) return reply.status(401).send({ error: 'Authentication required' });

      const authResult = await getProjectDrive(requesterId, projectId);
      if ('error' in authResult) return reply.status(authResult.status).send({ error: authResult.error });
      if (!(await requireFileAccess(requesterId, fileId, authResult.drive, reply))) return;

      const metadata = await authResult.drive.files.get({
        fileId,
        fields: 'id, name, mimeType, size',
        supportsAllDrives: true,
      });

      const range = (request.headers.range as string) || undefined;
      const media = await authResult.drive.files.get(
        {
          fileId,
          alt: 'media',
          supportsAllDrives: true,
        },
        {
          responseType: 'stream',
          headers: range ? { Range: range } : undefined,
        }
      );

      reply.header('Content-Type', metadata.data.mimeType || 'application/octet-stream');
      reply.header('Accept-Ranges', 'bytes');
      if (metadata.data.size) {
        reply.header('Content-Length', metadata.data.size);
      }

      return reply.send(media.data);
    } catch (error: any) {
      request.log.error({ err: error }, 'Failed to stream media'); return reply.status(500).send({ error: 'Failed to stream media' });
    }
  });

  // GET /api/drive/project-stats - Aggregate stats for project media
  fastify.get('/drive/project-stats', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    try {
      const query = request.query as any;
      const projectId = (query?.projectId || '').trim();

      if (!projectId) return reply.status(400).send({ error: 'Project ID missing' });
      if (!(await requireProjectAccess(callerId(request), projectId, reply))) return;

      const files = await prisma.mediaFile.findMany({
        where: { projectId },
      });

      const folders = await prisma.mediaFolder.findMany({
        where: { projectId },
      });

      let totalSize = BigInt(0);
      let videoCount = 0;
      let imageCount = 0;

      files.forEach((f) => {
        if (f.size) totalSize += f.size;
        const mime = f.mimeType || '';
        if (mime.startsWith('video/')) videoCount += 1;
        else if (mime.startsWith('image/')) imageCount += 1;
      });

      return reply.send({
        folderCount: folders.length,
        fileCount: files.length,
        videoCount,
        imageCount,
        totalSize: totalSize.toString(),
      });
    } catch (error: any) {
      request.log.error({ err: error }, 'Failed to load project media stats'); return reply.status(500).send({ error: 'Failed to load project media stats' });
    }
  });
};
