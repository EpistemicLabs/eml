import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Streamdown } from 'streamdown';

import { replyRehypePlugins } from '@/components/chat/reply-markdown';
import { rehypeFileRefs } from './inline-refs';

/** A static message as the chat renders it: Streamdown's own plugins, then the file references. */
const render = (markdown: string, refs: string[]) =>
  renderToStaticMarkup(<Streamdown mode="static" rehypePlugins={[...replyRehypePlugins, rehypeFileRefs(refs)]}>{markdown}</Streamdown>);

describe('rehypeFileRefs in the chat', () => {
  it('marks each message with its own file references, not those of a message rendered before it', () => {
    const text = 'Changed src/first.ts and src/second.ts.';
    expect(render(text, ['src/first.ts'])).toContain('data-file-ref="src/first.ts"');
    const second = render(text, ['src/second.ts']);
    expect(second).toContain('data-file-ref="src/second.ts"');
    expect(second).not.toContain('data-file-ref="src/first.ts"');
  });
});
