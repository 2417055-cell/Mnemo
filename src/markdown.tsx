import type { ReactNode } from 'react';

/** Small markdown subset: headings, bullets, numbers, bold, code, citations. */
type Block = { type: 'h' | 'p'; text: string } | { type: 'ul' | 'ol'; items: string[] };

function toBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let list: { type: 'ul' | 'ol'; items: string[] } | null = null;
  const flush = () => {
    if (list) blocks.push(list);
    list = null;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flush();
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line) ?? /^\*\*([^*]{2,90})\*\*:?$/.exec(line);
    if (bullet) {
      if (!list || list.type !== 'ul') {
        flush();
        list = { type: 'ul', items: [] };
      }
      list.items.push(bullet[1]);
      continue;
    }
    if (numbered) {
      if (!list || list.type !== 'ol') {
        flush();
        list = { type: 'ol', items: [] };
      }
      list.items.push(numbered[1]);
      continue;
    }
    flush();
    if (heading) blocks.push({ type: 'h', text: heading[1] });
    else blocks.push({ type: 'p', text: line });
  }
  flush();
  return blocks;
}

function inline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[Doc:[^\]]+\])/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${match.index}-${token.slice(0, 8)}`;
    if (token.startsWith('**')) parts.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    else if (token.startsWith('`')) parts.push(<code key={key} className="md-code">{token.slice(1, -1)}</code>);
    else parts.push(<span key={key} className="cite-inline">{token}</span>);
    last = match.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** Renders an answer with the small markdown subset the model writes. */
export function MessageText({ text }: { text: string }) {
  const blocks = toBlocks(text);
  return (
    <div className="bubble-text md">
      {blocks.map((block, index) => {
        if ('items' in block) {
          const Tag = block.type === 'ol' ? 'ol' : 'ul';
          return (
            <Tag key={index} className="md-list">
              {block.items.map((item, i) => <li key={i}>{inline(item)}</li>)}
            </Tag>
          );
        }
        return (
          <p key={index} className={block.type === 'h' ? 'md-h' : 'md-p'}>{inline(block.text)}</p>
        );
      })}
    </div>
  );
}
