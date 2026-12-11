import { Alert, PermissionsAndroid, Platform, ToastAndroid } from 'react-native';
import { config, fs, open } from 'react-native-blob-util';
import type { Attachment } from '@orbit/types';
import { getAuthToken, refreshAuthToken } from '@/lib/api';
import { fileUrl } from './utils';

export type DownloadableFile = Pick<Attachment, 'id' | 'fileUrl' | 'fileName' | 'fileType' | 'fileSize'>;

// Files are fetched with the app's own token: the system browser has no session (that's why it got 401).
const authHeaders = (token: string | null): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
const safeName = (name: string) => name.replace(/[/\\]/g, '_') || 'file';
const isUnauthorized = (e: unknown) => /\b401\b/.test(String((e as Error)?.message ?? e));

/**
 * Fetches a file into the app's cache (renewing an expired token once) and resolves its path. A complete cached
 * copy is reused, so previewing and then downloading only fetches once.
 * ponytail: closing the preview doesn't cancel the fetch (it finishes into the cache); add task.cancel() if large
 * documents make that wasteful.
 */
export async function cacheFile(f: DownloadableFile, onProgress?: (fraction: number) => void): Promise<string> {
  const dir = `${fs.dirs.CacheDir}/files/${f.id}`;
  const path = `${dir}/${safeName(f.fileName)}`;
  const cached = await fs.stat(path).catch(() => null);
  if (cached && f.fileSize > 0 && cached.size === f.fileSize) return path;
  await fs.mkdir(dir).catch(() => {}); // EEXIST

  const get = (token: string | null) => {
    const task = config({ path, overwrite: true }).fetch('GET', fileUrl(f), authHeaders(token));
    if (onProgress) {
      task.progress({ interval: 150 }, (received, total) => {
        const all = Number(total) > 0 ? Number(total) : f.fileSize;
        if (all > 0) onProgress(Math.min(1, Number(received) / all));
      });
    }
    return task;
  };

  let res = await get(getAuthToken());
  if (res.status === 401) res = await get(await refreshAuthToken());
  if (!res.ok) {
    await fs.unlink(path).catch(() => {});
    if (res.status === 401) throw new Error('Your session expired. Please sign in again.');
    throw new Error(res.status === 403 ? 'You do not have access to this file.' : `Could not load the file (HTTP ${res.status}).`);
  }
  return path;
}

// Android: the system DownloadManager saves into Downloads with a notification (photos/videos show up in the gallery).
async function androidDownload(f: DownloadableFile, token: string | null) {
  const name = safeName(f.fileName);
  const legacy = (Platform.Version as number) < 29; // Android 9 and lower write to shared storage with a permission
  if (legacy) {
    const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE);
    if (granted !== PermissionsAndroid.RESULTS.GRANTED) throw new Error('Storage permission is needed to save files.');
  }
  await config({
    android: {
      downloadManager: {
        useDownloadManager: true,
        notification: true,
        mediaScannable: true,
        title: name,
        mime: f.fileType || 'application/octet-stream',
        ...(legacy ? { path: `${fs.dirs.LegacyDownloadDir}/${name}` } : { storeInDownloads: true }),
      },
    },
  }).fetch('GET', fileUrl(f), authHeaders(token));
}

/**
 * Saves a file to the device. Android: into Downloads. iOS: the share sheet (Save Image / Save Video / Save to Files /
 * AirDrop / open in…). Never rejects: failures are shown to the user.
 */
export async function downloadFile(f: DownloadableFile) {
  try {
    if (Platform.OS === 'android') {
      ToastAndroid.show(`Downloading ${f.fileName}…`, ToastAndroid.SHORT);
      await androidDownload(f, getAuthToken()).catch(async e => {
        if (!isUnauthorized(e)) throw e;
        await androidDownload(f, await refreshAuthToken());
      });
      return;
    }
    await open.optionsMenu(await cacheFile(f));
  } catch (e) {
    if ((e as { code?: string })?.code === 'ECANCELED') return;
    Alert.alert('Could not download', (e as Error)?.message || f.fileName);
  }
}
