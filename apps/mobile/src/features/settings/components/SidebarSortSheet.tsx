import { Pressable, View } from 'react-native';
import { Check } from '@/components/icons';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/ui/text';
import { useWorkspaceStore } from '@/features/workspaces/store';
import { SIDEBAR_SORT_OPTIONS } from '@/features/workspaces/utils';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

// More → Sidebar sort (web's Settings → Sidebar). Saved per workspace, so it follows the user to web.
export function SidebarSortSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const sort = useWorkspaceStore(s => s.sidebarSort);
  const setSort = useWorkspaceStore(s => s.setSidebarSort);
  const { colors } = useTheme();

  return (
    <Sheet visible={visible} title="Sort conversations" onClose={onClose}>
      <Text className="mb-3 text-sm text-muted-foreground">
        Unread conversations always move to the top until you read them.
      </Text>
      <View className="overflow-hidden rounded-xl border border-border">
        {SIDEBAR_SORT_OPTIONS.map((o, i) => (
          <Pressable
            key={o.value}
            onPress={() => setSort(o.value)}
            className={cn('min-h-[60px] flex-row items-center gap-3 px-4 active:bg-muted', i > 0 && 'border-t border-border')}
            accessibilityRole="radio"
            accessibilityState={{ selected: sort === o.value }}
          >
            <View className="flex-1">
              <Text className="font-bold">{o.label}</Text>
              <Text className="text-sm text-muted-foreground">{o.hint}</Text>
            </View>
            {sort === o.value && <Check size={20} color={colors.primary} strokeWidth={2.5} />}
          </Pressable>
        ))}
      </View>
    </Sheet>
  );
}
