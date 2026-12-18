import { Image, Video } from 'react-native-compressor';
import { isImage, isVideo, withExtension } from '../utils';
import type { LocalFile } from './chatApi';

// GIFs would lose their animation and SVGs aren't raster, so those always go as-is.
export const canCompress = (type: string) => (isImage(type) && type !== 'image/gif') || isVideo(type);

// Some native paths come back without a scheme; RN's FormData needs file:// to stream them.
const asFileUri = (uri: string) => (uri.startsWith('/') ? `file://${uri}` : uri);

// Same limits as web's compressImage: JPEG, long edge ≤ 1920px. Videos use the library's WhatsApp-style 'auto' preset.
export async function compressMedia(file: LocalFile): Promise<LocalFile> {
  if (isVideo(file.type)) {
    const uri = await Video.compress(file.uri, { compressionMethod: 'auto' });
    return { uri: asFileUri(uri), name: withExtension(file.name, 'mp4'), type: 'video/mp4' };
  }
  const uri = await Image.compress(file.uri, {
    compressionMethod: 'manual',
    maxWidth: 1920,
    maxHeight: 1920,
    quality: 0.8,
    output: 'jpg',
  });
  return { uri: asFileUri(uri), name: withExtension(file.name, 'jpg'), type: 'image/jpeg' };
}
