import { Text } from '@/components/ui/text';
import { cn } from '@/lib/utils';
import { matchParts } from '../utils';

interface Props {
  text: string;
  term: string;
  // bold: quick matches ("Noor ul **H**armain"); mark: tinted background, like message results.
  mode?: 'bold' | 'mark';
  className?: string;
  numberOfLines?: number;
}

export function Highlight({ text, term, mode = 'bold', className, numberOfLines }: Props) {
  return (
    <Text className={className} numberOfLines={numberOfLines}>
      {matchParts(text, term).map((p, i) =>
        p.match ? (
          <Text key={i} className={cn(className, mode === 'bold' ? 'font-bold' : 'bg-warning/30')}>
            {p.text}
          </Text>
        ) : (
          p.text
        ),
      )}
    </Text>
  );
}
