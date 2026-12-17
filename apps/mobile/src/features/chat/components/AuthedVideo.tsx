import { useRef, useState } from 'react';
import { View } from 'react-native';
import Video from 'react-native-video';
import type { Attachment } from '@orbit/types';
import { Text } from '@/components/ui/text';
import { getAuthToken, refreshAuthToken } from '@/lib/api';
import { fileUrl } from '../utils';

const FILL = { flex: 1 };

interface Props {
  item: Pick<Attachment, 'fileUrl' | 'fileName'>;
  paused: boolean;
  // Android only: the player reports when its controls show/hide (iOS doesn't).
  onControlsChange?: (visible: boolean) => void;
}

// Streams a video or audio file with the app's token (ranges, so it plays and seeks before it has all arrived).
// Fills its parent.
export function AuthedVideo({ item, paused, onControlsChange }: Props) {
  const [token, setToken] = useState(getAuthToken);
  const [failed, setFailed] = useState(false);
  const retried = useRef(false);

  const onError = () => {
    // Most likely an expired access token: renew it once (a new header reloads the video), then give up.
    if (retried.current) return setFailed(true);
    retried.current = true;
    refreshAuthToken()
      .then(t => (t ? setToken(t) : setFailed(true)))
      .catch(() => setFailed(true));
  };

  if (failed) {
    return (
      <View className="flex-1 items-center justify-center px-6">
        <Text className="text-center text-overlay-foreground">Can't play this file. Use download to save it instead.</Text>
      </View>
    );
  }
  return (
    <Video
      source={{ uri: fileUrl(item), headers: token ? { Authorization: `Bearer ${token}` } : undefined }}
      style={FILL}
      resizeMode="contain"
      controls
      paused={paused}
      ignoreSilentSwitch="ignore"
      onError={onError}
      onControlsVisibilityChange={onControlsChange && (e => onControlsChange(e.isVisible))}
      accessibilityLabel={item.fileName}
    />
  );
}
