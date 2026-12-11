import { create } from 'zustand';
import type { Attachment } from '@orbit/types';
import { isMedia } from './utils';

export interface Gallery {
  images: Attachment[];
  index: number;
}

// The media viewer (ImageViewer) and the file preview (FilePreview) are mounted once in App.tsx, next to the root
// navigator: a Modal inside a covered screen never shows on iOS, and chat, threads and search can all open them.
export const useFilePreviewStore = create<{ file: Attachment | null; gallery: Gallery | null }>(() => ({
  file: null,
  gallery: null,
}));

export const openGallery = (gallery: Gallery) => useFilePreviewStore.setState({ gallery });
export const closeGallery = () => useFilePreviewStore.setState({ gallery: null });

// Photos and videos open in the swipeable media viewer, everything else in the file preview.
export const openFilePreview = (file: Attachment) =>
  isMedia(file.fileType) ? openGallery({ images: [file], index: 0 }) : useFilePreviewStore.setState({ file });
export const closeFilePreview = () => useFilePreviewStore.setState({ file: null, gallery: null });
