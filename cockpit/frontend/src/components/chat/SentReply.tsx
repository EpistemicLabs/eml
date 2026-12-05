// The user's message in the chat's bubble. A reply sent from collected answers (reply-format) shows each answer under
// its quoted passage, a quote leading back to the passage, then the free text; any other text shows as it was written.
import { CornerUpLeft } from 'lucide-react';

import { cn } from '@/lib/utils';
import { FOCUS } from '@/shared/view/ui';

import { ANSWER_WORD } from './ReplyBlocks';
import { BLOCK_ATTR } from './reply-blocks';
import { parseReply } from './reply-format';

const BUBBLE = 'max-w-(--size-chat-bubble) rounded-2xl bg-muted px-3 py-1.5 whitespace-pre-wrap break-words';

/** The passage a sent answer is about: its quote, and the question's number (null for a comment). */
export interface SentPassage { quote: string; question: number | null }

export function SentReply({ text, onJump }: { text: string; onJump: (passage: SentPassage) => void }) {
  // The bubble is one block, so a passage of the user's own message can be commented on like any other.
  const block = { [BLOCK_ATTR]: '0' };
  const reply = parseReply(text);
  if (!reply) return <div {...block} className={BUBBLE}>{text}</div>;
  return (
    <div {...block} className={cn(BUBBLE, 'flex flex-col gap-2')}>
      {reply.lines.map((line, index) => (
        <div key={index} className="flex flex-col gap-0.5">
          {/* Named by the quote it shows; what a press does is its title. */}
          <button
            type="button"
            title="Show in the message"
            onClick={() => onJump({ quote: line.quote, question: line.question })}
            className={cn(
              'flex min-h-(--target-min) min-w-0 items-center gap-1.5 border-s-2 border-border-strong ps-2 text-left text-ui text-muted-foreground hover:text-foreground',
              FOCUS,
            )}
          >
            <CornerUpLeft aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{line.quote}</span>
          </button>
          <div className="ps-2.5">{line.kind === 'comment' ? line.text : ANSWER_WORD[line.kind]}</div>
        </div>
      ))}
      {reply.free && <div>{reply.free}</div>}
    </div>
  );
}
