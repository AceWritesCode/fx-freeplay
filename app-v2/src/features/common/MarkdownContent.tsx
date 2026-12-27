import React from 'react';
import { parseInlineMarkdown, parseSimpleMarkdownBlocks } from '@v2/services/releaseNotesParser';

interface MarkdownContentProps {
  markdown: string;
}

const InlineText: React.FC<{ text: string }> = ({ text }) => {
  const segments = parseInlineMarkdown(text);
  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.type === 'bold') {
          return (
            <strong key={idx} className="text-txt-primary font-semibold">
              {seg.text}
            </strong>
          );
        }
        if (seg.type === 'code') {
          return (
            <code
              key={idx}
              className="px-1 py-0.5 rounded bg-surface-elevated font-mono text-[11px] text-accent"
            >
              {seg.text}
            </code>
          );
        }
        if (seg.type === 'italic') {
          return <em key={idx}>{seg.text}</em>;
        }
        return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
      })}
    </>
  );
};

export const MarkdownContent: React.FC<MarkdownContentProps> = ({ markdown }) => {
  const blocks = parseSimpleMarkdownBlocks(markdown);

  return (
    <div className="space-y-2.5">
      {blocks.map((block, idx) => {
        if (block.type === 'list') {
          return (
            <ul key={idx} className="list-disc pl-5 space-y-1.5 text-xs text-txt-secondary">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>
                  <InlineText text={item} />
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={idx} className="text-xs text-txt-secondary leading-relaxed">
            <InlineText text={block.items[0] || ''} />
          </p>
        );
      })}
    </div>
  );
};
