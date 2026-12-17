import { ScrollView, View } from 'react-native';
import { Sheet } from '@/components/Sheet';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useWorkspaceStore } from '@/features/workspaces/store';
import { useProjectStore } from '../store';
import { activeFilterCount, getLabels, NO_FILTERS, PRIORITIES, projectMembers, TICKET_TYPES, type TicketFilters } from '../utils';
import { Chip } from './Chip';

interface Props {
  visible: boolean;
  filters: TicketFilters;
  onChange: (f: TicketFilters) => void;
  onClose: () => void;
}

type Option = { value: string; label: string; color?: string };

export function TicketFilterSheet({ visible, filters, onChange, onClose }: Props) {
  const workspaceMembers = useWorkspaceStore(s => s.current?.members);
  const project = useProjectStore(s => s.current);
  const people = projectMembers(project, workspaceMembers ?? []);
  // Labels come from the tickets loaded so far (no labels endpoint), like the web board.
  const labels = [...new Set((project?.columns ?? []).flatMap(c => (c.tickets ?? []).flatMap(getLabels)))].sort();

  const groups: { key: keyof TicketFilters; title: string; options: Option[] }[] = [
    {
      key: 'assignee',
      title: 'Assignee',
      options: [
        { value: 'ME', label: 'Me' },
        { value: 'UNASSIGNED', label: 'Unassigned' },
        ...people.map(p => ({ value: p.uid, label: p.name })),
      ],
    },
    { key: 'priority', title: 'Priority', options: PRIORITIES },
    { key: 'type', title: 'Type', options: TICKET_TYPES },
    { key: 'label', title: 'Label', options: labels.map(l => ({ value: l, label: l })) },
  ];

  return (
    <Sheet visible={visible} title="Filter tickets" onClose={onClose}>
      <ScrollView className="max-h-[440px]" contentContainerClassName="gap-5">
        {groups
          .filter(g => g.options.length > 0)
          .map(g => (
            <View key={g.key} className="gap-2">
              <Text className="font-bold">{g.title}</Text>
              <View className="flex-row flex-wrap gap-2">
                {[{ value: 'ALL', label: 'All' } as Option, ...g.options].map(o => (
                  <Chip
                    key={o.value}
                    label={o.label}
                    color={o.color}
                    selected={filters[g.key] === o.value}
                    onPress={() => onChange({ ...filters, [g.key]: o.value })}
                  />
                ))}
              </View>
            </View>
          ))}
      </ScrollView>
      <View className="flex-row gap-3">
        <Button
          variant="outline"
          className="flex-1"
          disabled={activeFilterCount(filters) === 0}
          onPress={() => onChange({ ...NO_FILTERS, query: filters.query })}
        >
          <Text>Clear</Text>
        </Button>
        <Button className="flex-1" onPress={onClose}>
          <Text>Done</Text>
        </Button>
      </View>
    </Sheet>
  );
}
