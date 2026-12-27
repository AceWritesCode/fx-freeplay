/**
 * Extracts the "What's New" section from GitHub release notes.
 * Matches headings such as ## What's New, ### What's New, ## What’s New (case-insensitive)
 * and captures content until the next markdown header (## or ###) or end of string.
 */
export function extractWhatsNew(rawNotes: unknown): string {
  if (!rawNotes) return 'Performance improvements and bug fixes.';

  let notesText = '';
  if (typeof rawNotes === 'string') {
    notesText = rawNotes;
  } else if (Array.isArray(rawNotes)) {
    notesText = rawNotes
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'note' in item) {
          return String((item as { note?: unknown }).note || '');
        }
        return '';
      })
      .filter(Boolean)
      .join('\n\n');
  } else if (typeof rawNotes === 'object' && 'note' in rawNotes) {
    notesText = String((rawNotes as { note?: unknown }).note || '');
  }

  if (!notesText.trim()) {
    return 'Performance improvements and bug fixes.';
  }

  const regex = /#{2,3}\s*What['’]?s\s+New[\r\n]+([\s\S]*?)(?=(?:\r?\n#{2,3}\s+)|$)/i;
  const match = notesText.match(regex);

  if (match && match[1]?.trim()) {
    return match[1].trim();
  }

  return 'Performance improvements and bug fixes.';
}

export interface MarkdownBlock {
  type: 'paragraph' | 'list';
  items: string[];
}

export interface InlineSegment {
  type: 'text' | 'bold' | 'code' | 'italic';
  text: string;
}

/**
 * Parses simple markdown into structured blocks so React can render it without dangerouslySetInnerHTML.
 */
export function parseSimpleMarkdownBlocks(markdown: string): MarkdownBlock[] {
  if (!markdown) return [];

  const lines = markdown.split(/\r?\n/);
  const blocks: MarkdownBlock[] = [];
  let currentList: string[] | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (currentList) {
        blocks.push({ type: 'list', items: currentList });
        currentList = null;
      }
      continue;
    }

    if (line.startsWith('- ') || line.startsWith('* ')) {
      if (!currentList) currentList = [];
      currentList.push(line.slice(2).trim());
    } else {
      if (currentList) {
        blocks.push({ type: 'list', items: currentList });
        currentList = null;
      }
      blocks.push({ type: 'paragraph', items: [line] });
    }
  }

  if (currentList) {
    blocks.push({ type: 'list', items: currentList });
  }

  return blocks;
}

/**
 * Tokenizes inline markdown (**bold**, `code`, *italic*) into safe React-renderable segments.
 */
export function parseInlineMarkdown(text: string): InlineSegment[] {
  const segments: InlineSegment[] = [];
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;

  for (const match of text.matchAll(tokenRegex)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      segments.push({ type: 'text', text: text.slice(lastIndex, index) });
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      segments.push({ type: 'bold', text: token.slice(2, -2) });
    } else if (token.startsWith('`') && token.endsWith('`')) {
      segments.push({ type: 'code', text: token.slice(1, -1) });
    } else if (token.startsWith('*') && token.endsWith('*')) {
      segments.push({ type: 'italic', text: token.slice(1, -1) });
    } else {
      segments.push({ type: 'text', text: token });
    }
    lastIndex = index + token.length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', text: text.slice(lastIndex) });
  }

  return segments;
}
