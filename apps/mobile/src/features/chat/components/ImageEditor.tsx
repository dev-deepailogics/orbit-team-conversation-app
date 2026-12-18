import { useRef, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Platform, Pressable, TextInput, View, type GestureResponderEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fs } from 'react-native-blob-util';
import {
  Canvas,
  drawAsImage,
  Group,
  Image as SkiaImage,
  ImageFormat,
  Line,
  matchFont,
  Oval,
  Path,
  Rect,
  Skia,
  Text as SkiaText,
  useImage,
  type SkImage,
} from '@shopify/react-native-skia';
import { Brush, Circle, MoveUpRight, Square, Type, Undo2, X, type LucideIcon } from '@/components/icons';
import { Text } from '@/components/ui/text';
import { inkColors, useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { arrowHead, fitContain, toImagePoint, type Annotation, type Size, type Tool } from '../annotations';
import type { LocalFile } from '../services/chatApi';
import { withExtension } from '../utils';

interface Props {
  // The photo being edited; null hides the editor.
  file: LocalFile | null;
  hd: boolean;
  onToggleHd: () => void;
  onClose: () => void;
  // The flattened copy (JPEG at full resolution). Only called when something was drawn.
  onSave: (file: LocalFile) => void;
}

const TOOLS: { tool: Tool; Icon: LucideIcon; label: string }[] = [
  { tool: 'pen', Icon: Brush, label: 'Draw' },
  { tool: 'arrow', Icon: MoveUpRight, label: 'Arrow' },
  { tool: 'rect', Icon: Square, label: 'Box' },
  { tool: 'ellipse', Icon: Circle, label: 'Circle' },
  { tool: 'text', Icon: Type, label: 'Text' },
];

// Sizes as they look on screen; divided by the fit scale so marks keep that look on any photo size.
const STROKE = 4;
const TEXT_SIZE = 28;
// Shorter drags than this (screen px) are taps, not shapes.
const MIN_DRAG = 3;

const CANVAS_STYLE = { flex: 1 };
const FONT_FAMILY = Platform.select({ ios: 'Helvetica', default: 'sans-serif' });

function penPath(points: number[]) {
  const path = Skia.PathBuilder.Make().moveTo(points[0], points[1]);
  // A single tap still leaves a dot (a zero-length line draws nothing).
  if (points.length === 2) path.lineTo(points[0] + 0.01, points[1]);
  for (let i = 2; i < points.length; i += 2) path.lineTo(points[i], points[i + 1]);
  return path.detach();
}

// One mark, in photo pixels. Plain function (no hooks) so drawAsImage can render it offscreen too.
function Mark({ a }: { a: Annotation }) {
  const stroke = { color: a.color, style: 'stroke' as const, strokeCap: 'round' as const, strokeJoin: 'round' as const };
  switch (a.kind) {
    case 'pen':
      return <Path path={penPath(a.points)} strokeWidth={a.width} {...stroke} />;
    case 'arrow': {
      const [l, r] = arrowHead(a.x1, a.y1, a.x2, a.y2, a.width * 4.5);
      const tip = { x: a.x2, y: a.y2 };
      return (
        <Group {...stroke} strokeWidth={a.width}>
          <Line p1={{ x: a.x1, y: a.y1 }} p2={tip} />
          <Line p1={l} p2={tip} />
          <Line p1={r} p2={tip} />
        </Group>
      );
    }
    case 'rect':
    case 'ellipse': {
      const Shape = a.kind === 'rect' ? Rect : Oval;
      return (
        <Shape
          x={Math.min(a.x1, a.x2)}
          y={Math.min(a.y1, a.y2)}
          width={Math.abs(a.x2 - a.x1)}
          height={Math.abs(a.y2 - a.y1)}
          strokeWidth={a.width}
          {...stroke}
        />
      );
    }
    case 'text':
      return (
        <SkiaText
          x={a.x}
          y={a.y}
          text={a.text}
          color={a.color}
          font={matchFont({ fontFamily: FONT_FAMILY, fontSize: a.size, fontWeight: 'bold' })}
        />
      );
  }
}

function Scene({ image, marks }: { image: SkImage; marks: Annotation[] }) {
  return (
    <Group>
      <SkiaImage image={image} x={0} y={0} width={image.width()} height={image.height()} fit="fill" />
      {marks.map((a, i) => (
        <Mark key={i} a={a} />
      ))}
    </Group>
  );
}

async function flatten(image: SkImage, marks: Annotation[], name: string): Promise<LocalFile> {
  const snapshot = await drawAsImage(<Scene image={image} marks={marks} />, { width: image.width(), height: image.height() });
  if (!snapshot) throw new Error('Could not draw the image');
  const path = `${fs.dirs.CacheDir}/edited-${Date.now()}.jpg`;
  await fs.writeFile(path, snapshot.encodeToBase64(ImageFormat.JPEG, 92), 'base64');
  return { uri: `file://${path}`, name: withExtension(name, 'jpg'), type: 'image/jpeg' };
}

// Slack/WhatsApp-style markup: draw, arrows, boxes, circles and text over a photo before sending it.
// ponytail: no pinch-zoom or moving marks after they're placed (undo instead); add with gesture-handler if asked for.
export function ImageEditor({ file, hd, onToggleHd, onClose, onSave }: Props) {
  // Remount per file so marks never carry over to another photo.
  return (
    <Modal visible={!!file} animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      {file && <Editor key={file.uri} file={file} hd={hd} onToggleHd={onToggleHd} onClose={onClose} onSave={onSave} />}
    </Modal>
  );
}

function Editor({ file, hd, onToggleHd, onClose, onSave }: Props & { file: LocalFile }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [loadFailed, setLoadFailed] = useState(false);
  const image = useImage(file.uri, () => setLoadFailed(true));
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState(inkColors[0].value);
  const [marks, setMarks] = useState<Annotation[]>([]);
  // The mark under the finger: state to render it, ref so handlers see moves that haven't rendered yet.
  const [draft, setDraftState] = useState<Annotation | null>(null);
  const draftRef = useRef<Annotation | null>(null);
  const setDraft = (d: Annotation | null) => {
    draftRef.current = d;
    setDraftState(d);
  };
  // Where a text mark goes while its words are typed.
  const [textAt, setTextAt] = useState<{ x: number; y: number } | null>(null);
  const [textValue, setTextValue] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const size = image ? { width: image.width(), height: image.height() } : null;
  const fit = size && box.width ? fitContain(size, box) : null;

  const point = (e: GestureResponderEvent) => toImagePoint(e.nativeEvent.locationX, e.nativeEvent.locationY, fit!, size!);

  const onGrant = (e: GestureResponderEvent) => {
    if (!fit || tool === 'text') return;
    const { x, y } = point(e);
    const width = STROKE / fit.scale;
    setDraft(tool === 'pen' ? { kind: 'pen', color, width, points: [x, y] } : { kind: tool, color, width, x1: x, y1: y, x2: x, y2: y });
  };

  const onMove = (e: GestureResponderEvent) => {
    const d = draftRef.current;
    if (!d || d.kind === 'text') return;
    const { x, y } = point(e);
    setDraft(d.kind === 'pen' ? { ...d, points: [...d.points, x, y] } : { ...d, x2: x, y2: y });
  };

  const onRelease = (e: GestureResponderEvent) => {
    if (!fit) return;
    if (tool === 'text') {
      setTextAt(point(e));
      return;
    }
    const d = draftRef.current;
    if (!d) return;
    const isShape = d.kind !== 'pen' && d.kind !== 'text';
    const tooSmall = isShape && Math.hypot(d.x2 - d.x1, d.y2 - d.y1) * fit.scale < MIN_DRAG;
    if (!tooSmall) setMarks(m => [...m, d]);
    setDraft(null);
  };

  const commitText = () => {
    const text = textValue.trim();
    if (text && textAt && fit) {
      const textSize = TEXT_SIZE / fit.scale;
      // Tap point ≈ the text's vertical middle (Skia's y is the baseline).
      setMarks(m => [...m, { kind: 'text', color, size: textSize, x: textAt.x, y: textAt.y + textSize * 0.35, text }]);
    }
    setTextAt(null);
    setTextValue('');
  };

  const cancel = () => {
    if (!marks.length) return onClose();
    Alert.alert('Discard changes?', 'Your drawing on this photo will be lost.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: onClose },
    ]);
  };

  const done = async () => {
    if (isSaving) return;
    if (!marks.length || !image) return onClose();
    setIsSaving(true);
    try {
      onSave(await flatten(image, marks, file.name));
      onClose();
    } catch {
      Alert.alert('Could not save', 'Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const iconButton = (Icon: LucideIcon, label: string, onPress: () => void, disabled = false) => (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      className="h-11 w-11 items-center justify-center rounded-lg active:bg-muted"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <Icon size={22} color={disabled ? colors.subtle : colors.foreground} />
    </Pressable>
  );

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
      <View className="flex-row items-center gap-1 px-2 py-1">
        {iconButton(X, 'Cancel', cancel)}
        <View className="flex-1" />
        {iconButton(Undo2, 'Undo', () => setMarks(m => m.slice(0, -1)), !marks.length)}
        <Pressable
          onPress={onToggleHd}
          hitSlop={6}
          className={cn('h-8 justify-center rounded-md border px-2', hd ? 'border-primary bg-primary' : 'border-border')}
          accessibilityRole="switch"
          accessibilityLabel="Send in HD"
          accessibilityState={{ checked: hd }}
        >
          <Text className={cn('text-sm font-bold', hd ? 'text-primary-foreground' : 'text-muted-foreground')}>HD</Text>
        </Pressable>
        <Pressable
          onPress={done}
          disabled={isSaving}
          className="ml-2 h-9 min-w-[64px] items-center justify-center rounded-lg bg-primary px-3 active:bg-primary/90"
          accessibilityRole="button"
          accessibilityLabel="Done"
        >
          {isSaving ? <ActivityIndicator color={colors.primaryForeground} size="small" /> : <Text className="font-bold text-primary-foreground">Done</Text>}
        </Pressable>
      </View>

      {textAt && (
        <View className="flex-row items-center gap-2 border-b border-border px-3 py-2">
          <TextInput
            autoFocus
            value={textValue}
            onChangeText={setTextValue}
            onSubmitEditing={commitText}
            returnKeyType="done"
            placeholder="Type text"
            placeholderTextColor={colors.subtle}
            className="h-10 flex-1 rounded-lg border border-input px-3 text-base text-foreground"
          />
          <Pressable onPress={commitText} hitSlop={6} className="h-10 justify-center px-2" accessibilityRole="button">
            <Text className="font-bold text-link">Add</Text>
          </Pressable>
        </View>
      )}

      <View className="flex-1" onLayout={e => setBox(e.nativeEvent.layout)}>
        {image && fit ? (
          <>
            <Canvas style={CANVAS_STYLE}>
              <Group transform={[{ translateX: fit.x }, { translateY: fit.y }, { scale: fit.scale }]}>
                <Scene image={image} marks={draft ? [...marks, draft] : marks} />
              </Group>
            </Canvas>
            {/* One childless layer takes every touch, so locationX/Y are always relative to the canvas. */}
            <View
              className="absolute inset-0"
              onStartShouldSetResponder={() => true}
              onMoveShouldSetResponder={() => true}
              onResponderGrant={onGrant}
              onResponderMove={onMove}
              onResponderRelease={onRelease}
              onResponderTerminate={() => setDraft(null)}
            />
          </>
        ) : (
          <View className="flex-1 items-center justify-center p-6">
            {loadFailed ? (
              <Text className="text-center text-muted-foreground">This image can't be edited. You can still send it as it is.</Text>
            ) : (
              <ActivityIndicator color={colors.foreground} />
            )}
          </View>
        )}
      </View>

      <View className="gap-2 px-3 pt-2">
        <View className="flex-row justify-center gap-2">
          {TOOLS.map(({ tool: t, Icon, label }) => (
            <Pressable
              key={t}
              onPress={() => setTool(t)}
              className={cn('h-11 w-11 items-center justify-center rounded-lg', tool === t ? 'bg-accent' : 'active:bg-muted')}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: tool === t }}
            >
              <Icon size={22} color={colors.foreground} />
            </Pressable>
          ))}
        </View>
        <View className="flex-row justify-center gap-3 pb-2">
          {inkColors.map(({ name, value }) => (
            <Pressable
              key={value}
              onPress={() => setColor(value)}
              hitSlop={6}
              className={cn('h-8 w-8 rounded-full border-2', color === value ? 'border-foreground' : 'border-border')}
              style={{ backgroundColor: value }}
              accessibilityRole="button"
              accessibilityLabel={name}
              accessibilityState={{ selected: color === value }}
            />
          ))}
        </View>
      </View>
    </View>
  );
}
