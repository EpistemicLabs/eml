import { cn } from '@/lib/utils';
import { buttonVariants } from '@/shared/view/ui';

/** A secondary action in a card: outline, the touch size on a phone. */
export const CARD_BUTTON = cn(buttonVariants({ variant: 'outline' }), 'max-md:min-h-(--target-touch)');
