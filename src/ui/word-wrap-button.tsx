import { WrapText } from 'lucide-react';
import { Button } from './button';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';
import { useUI } from './use-ui';

export function WordWrapButton({ wrap, onToggle }: { wrap: boolean; onToggle: () => void }) {
  const { t } = useUI();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant={wrap ? 'secondary' : 'ghost'}
            size="icon-xs"
            aria-label={t('Word wrap')}
            aria-pressed={wrap}
            onClick={onToggle}
          >
            <WrapText className="size-4" strokeWidth={1.5} aria-hidden="true" />
          </Button>
        }
      />
      <TooltipContent>
        {t(wrap ? 'Word wrap is on. Click to turn off.' : 'Word wrap is off. Click to turn on.')}
      </TooltipContent>
    </Tooltip>
  );
}
