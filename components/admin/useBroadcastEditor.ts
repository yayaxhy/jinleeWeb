import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { editBroadcastText, type BroadcastEmoji, type BroadcastText } from '@/lib/guild-broadcast';
import {
  expandSelection, formatSelection, insertOrderLink, linkSelection, styleSelection,
  type EditResult, type FontStyle, type FormatAction, type TextSelection,
} from '@/lib/guild-broadcast-format';

const empty: EditResult = { draft: { text: '', ranges: [] }, selection: { start: 0, end: 0 } };

function readSelection(field: HTMLTextAreaElement): TextSelection {
  return { start: field.selectionStart, end: field.selectionEnd };
}

// Native textarea history does not include controlled replacements or the
// identities of picker emojis. Keep both together for every undo step.
export function useBroadcastEditor() {
  const field = useRef<HTMLTextAreaElement>(null);
  const [current, setCurrent] = useState(empty);
  const [undo, setUndo] = useState<EditResult[]>([]);
  const [redo, setRedo] = useState<EditResult[]>([]);
  const pending = useRef<TextSelection | null>(null);
  const typing = useRef<{ type: string; time: number; end: number } | null>(null);
  const { draft, selection } = current;

  useLayoutEffect(() => {
    if (!pending.current || !field.current) return;
    const { start, end } = pending.current;
    pending.current = null;
    field.current.focus({ preventScroll: true });
    field.current.setSelectionRange(start, end);
  }, [current]);

  function snapshot() {
    return { draft, selection: field.current ? readSelection(field.current) : selection };
  }

  function select(target: HTMLTextAreaElement) {
    const next = readSelection(target);
    setCurrent(prev => prev.selection.start === next.start && prev.selection.end === next.end
      ? prev : { draft: prev.draft, selection: next });
  }

  function restore(next: EditResult) {
    typing.current = null;
    pending.current = next.selection;
    setCurrent({ ...next });
  }

  function replace(before: EditResult, after: EditResult) {
    if (after.draft !== before.draft) {
      setUndo([...undo.slice(-99), before]);
      setRedo([]);
    }
    restore(after);
  }

  function change(target: HTMLTextAreaElement, type: string, time: number) {
    if (type === 'historyUndo' || type === 'historyRedo') {
      travel(type === 'historyUndo');
      return;
    }
    const next = readSelection(target);
    const last = typing.current;
    const continuing = last && last.type === type && time - last.time < 800 &&
      (type === 'insertCompositionText' || (selection.start === selection.end && selection.start === last.end));
    if (!continuing) setUndo([...undo.slice(-99), current]);
    typing.current = ['insertText', 'insertCompositionText', 'deleteContentBackward', 'deleteContentForward'].includes(type)
      ? { type, time, end: next.end } : null;
    setRedo([]);
    setCurrent({ draft: editBroadcastText(draft, target.value, next.end), selection: next });
  }

  function travel(back: boolean) {
    const source = back ? undo : redo;
    if (!source.length) return;
    if (back) {
      setUndo(source.slice(0, -1));
      setRedo([...redo, snapshot()]);
    } else {
      setRedo(source.slice(0, -1));
      setUndo([...undo, snapshot()]);
    }
    restore(source[source.length - 1]);
  }

  function format(action: FormatAction) {
    const before = snapshot();
    replace(before, formatSelection(draft, before.selection, action));
  }

  function font(style: FontStyle) {
    const before = snapshot();
    replace(before, styleSelection(draft, before.selection, style));
  }

  function link(range: TextSelection, text: string, url: string) {
    replace({ draft, selection: range }, linkSelection(draft, range, text, url));
  }

  function insertOrder(url: string) {
    replace(snapshot(), insertOrderLink(draft, url));
  }

  function insert(emoji: BroadcastEmoji) {
    const before = snapshot();
    const { start, end } = expandSelection(draft, before.selection);
    const code = ':' + emoji.name + ':';
    const text = draft.text.slice(0, start) + code + draft.text.slice(end);
    const caret = start + code.length;
    replace(before, { draft: editBroadcastText(draft, text, caret, emoji), selection: { start: caret, end: caret } });
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>, openLink: () => void) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey) return;
    if (event.metaKey || event.ctrlKey) {
      const key = event.key.toLowerCase();
      const shortcut = { b: 'bold', i: 'italic', u: 'underline' } as const;
      if (key === 'z' || key === 'y') travel(key === 'z' && !event.shiftKey);
      else if (key === 'k') openLink();
      else if (event.shiftKey && key === 's') format('strike');
      else if (key === 'b' || key === 'i' || key === 'u') format(shortcut[key]);
      else return;
      event.preventDefault();
      return;
    }
    const target = event.currentTarget;
    if (target.selectionStart !== target.selectionEnd) return;
    const range = draft.ranges.find(mark =>
      (event.key === 'Backspace' && mark.end === target.selectionStart) ||
      (event.key === 'Delete' && mark.start === target.selectionStart));
    if (range) target.setSelectionRange(range.start, range.end);
  }

  function reset(next?: BroadcastText) {
    setUndo([]);
    setRedo([]);
    typing.current = null;
    setCurrent(next ? { draft: next, selection: empty.selection } : empty);
  }

  return {
    field, draft, selection, select, change, format, font, link, insert, insertOrder, keyDown, reset,
    canUndo: !!undo.length, canRedo: !!redo.length,
    undo: () => travel(true), redo: () => travel(false),
    focus: () => restore(current), syncSelection: () => field.current && select(field.current),
    selected: () => expandSelection(draft, snapshot().selection),
  };
}
