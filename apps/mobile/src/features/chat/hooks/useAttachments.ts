import { useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { errorCodes, isErrorWithCode, pick } from '@react-native-documents/picker';
import { launchImageLibrary } from 'react-native-image-picker';
import { useWorkspaceStore } from '@/features/workspaces/store';
import { getErrorMessage } from '@/lib/api';
import { uploadFile, type LocalFile, type StagedAttachment } from '../services/chatApi';
import { canCompress, compressMedia } from '../services/compressMedia';

export interface PendingFile extends LocalFile {
  key: string;
  // Bytes of `uri` when known (picked files); edited/pasted ones are checked by the server instead.
  size?: number | null;
  // Send the original instead of a compressed copy. Starts at the workspace default.
  hd: boolean;
  // Set when the upload finishes; the message can't be sent until every file has it.
  staged?: StagedAttachment;
}

// The server's limit, UPLOAD_LIMITS.maxBytes in @orbit/types (a runtime value, so it can't be imported here).
const MAX_BYTES = 500 * 1024 * 1024;

type Picked = LocalFile & { size?: number | null };

const sendsOriginal = (f: PendingFile) => f.hd || !canCompress(f.type);

// Files are compressed and uploaded as soon as they're picked (like web), so Send is instant once they're done.
export function useAttachments(channelId: string) {
  const defaultHd = useWorkspaceStore(s => s.current?.settings?.uploadQuality === 'hd');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const nextKey = useRef(0);
  // key → latest run. Toggling HD or editing restarts a file; results from older runs are dropped.
  const runs = useRef(new Map<string, number>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const process = (f: PendingFile) => {
    const run = (runs.current.get(f.key) ?? 0) + 1;
    runs.current.set(f.key, run);
    const isLatest = () => mounted.current && runs.current.get(f.key) === run;
    const original = { uri: f.uri, name: f.name, type: f.type };
    // If compression fails, sending the original beats losing the file; the server still enforces the size limit.
    const prepared = sendsOriginal(f) ? Promise.resolve(original) : compressMedia(original).catch(() => original);
    prepared
      .then(file => uploadFile(channelId, file))
      .then(
        staged => isLatest() && setFiles(prev => prev.map(p => (p.key === f.key ? { ...p, staged } : p))),
        err => {
          if (!isLatest()) return;
          runs.current.delete(f.key);
          setFiles(prev => prev.filter(p => p.key !== f.key));
          Alert.alert('Upload failed', `${f.name}: ${getErrorMessage(err, 'Please try again.')}`);
        },
      );
  };

  const tooBig = (f: PendingFile) => sendsOriginal(f) && (f.size ?? 0) > MAX_BYTES;

  const add = (picked: Picked[]) => {
    const next = picked.map(p => ({ ...p, key: String(nextKey.current++), hd: defaultHd }));
    const rejected = next.filter(tooBig);
    if (rejected.length) {
      Alert.alert('File too large', `${rejected.map(f => f.name).join(', ')} is over the 500 MB limit.`);
    }
    const accepted = next.filter(f => !tooBig(f));
    setFiles(prev => [...prev, ...accepted]);
    accepted.forEach(process);
  };

  // Restarts one file with changes (HD switched, or replaced by an edited copy).
  const update = (key: string, changes: Partial<PendingFile>) => {
    const current = files.find(f => f.key === key);
    if (!current) return;
    const next: PendingFile = { ...current, ...changes, staged: undefined };
    if (tooBig(next)) {
      Alert.alert('File too large', `${next.name} is over the 500 MB limit, so it has to be compressed.`);
      return;
    }
    setFiles(prev => prev.map(f => (f.key === key ? next : f)));
    process(next);
  };

  const pickMedia = async () => {
    // Originals: compression happens afterwards (compressMedia) so HD can be chosen per file.
    const res = await launchImageLibrary({ mediaType: 'mixed', selectionLimit: 10 });
    if (res.errorCode) {
      Alert.alert('Could not open photos', res.errorMessage || 'Please try again.');
      return;
    }
    add(
      (res.assets ?? []).flatMap(a =>
        a.uri ? [{ uri: a.uri, name: a.fileName || 'photo', type: a.type || 'application/octet-stream', size: a.fileSize }] : [],
      ),
    );
  };

  const pickFiles = async () => {
    try {
      const picked = await pick({ allowMultiSelection: true });
      add(picked.map(f => ({ uri: f.uri, name: f.name || 'file', type: f.type || 'application/octet-stream', size: f.size })));
    } catch (err) {
      if (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) return;
      Alert.alert('Could not open files', 'Please try again.');
    }
  };

  return {
    files,
    staged: files.flatMap(f => (f.staged ? [f.staged] : [])),
    isUploading: files.some(f => !f.staged),
    add,
    pickMedia,
    pickFiles,
    setHd: (key: string, hd: boolean) => update(key, { hd }),
    // The editor's flattened copy replaces the file (size unknown until the server sees it).
    replace: (key: string, file: LocalFile) => update(key, { ...file, size: null }),
    remove: (key: string) => {
      runs.current.delete(key);
      setFiles(prev => prev.filter(f => f.key !== key));
    },
    clear: () => {
      runs.current.clear();
      setFiles([]);
    },
  };
}
