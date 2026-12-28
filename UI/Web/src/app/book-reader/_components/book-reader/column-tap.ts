const TAP_SLOP = 6;
const LONG_PRESS_MS = 450;
const DOUBLE_CLICK_MS = 350;
const INTERACTIVE = 'a, button, input, textarea, select, [role], [contenteditable], [onclick], [kavita-part], app-epub-highlight, .epub-highlight, .bottom-bar';

interface ColumnReader {
  root: HTMLElement;
  section: HTMLElement;
  book: HTMLElement;
  enabled: () => boolean;
  overlayOpen: () => boolean;
  dismiss: () => void;
  turn: (side: 'left' | 'right') => void;
}

function contains(rect: DOMRect, x: number, y: number) {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

function edgeAt(root: HTMLElement, event: MouseEvent) {
  const zones = root.querySelectorAll('.tap-to-paginate > div');
  for (const zone of zones) {
    if (contains(zone.getBoundingClientRect(), event.clientX, event.clientY)) {
      return zone.classList.contains('left') ? 'left' : 'right';
    }
  }
  return undefined;
}

// A caret can also be returned for nearby whitespace. Only delay clicks on text.
function hitsText(book: HTMLElement, event: MouseEvent) {
  const {clientX: x, clientY: y} = event;
  const caret = document.caretPositionFromPoint?.(x, y);
  if (!caret) return true;
  const node = caret.offsetNode;
  if (!(node instanceof Text) || !book.contains(node)) return false;

  const range = document.createRange();
  range.setStart(node, Math.max(0, caret.offset - 1));
  range.setEnd(node, Math.min(node.length, caret.offset + 1));
  return Array.from(range.getClientRects()).some(rect => contains(rect, x, y));
}

function visibleCaret(book: HTMLElement, rect: DOMRect, event: PointerEvent) {
  const x = Math.min(rect.right - 1, Math.max(rect.left + 1, event.clientX));
  const y = Math.min(rect.bottom - 1, Math.max(rect.top + 1, event.clientY));
  const caret = document.caretPositionFromPoint?.(x, y);
  return caret && book.contains(caret.offsetNode) ? caret : null;
}

/** Let the EPUB receive the original pointer event. Only a completed tap turns the page. */
export function bindColumnTaps(reader: ColumnReader) {
  const {root, section, book} = reader;
  const controller = new AbortController();
  const options = {capture: true, signal: controller.signal};
  let down: PointerEvent | undefined;
  let side: 'left' | 'right' | undefined;
  let margin = false;
  let endpoint: CaretPosition | null = null;
  let pending: number | undefined;

  function cancel() {
    window.clearTimeout(pending);
    down = undefined;
    side = undefined;
    endpoint = null;
    margin = false;
  }

  document.addEventListener('pointerdown', event => {
    cancel();
    const target = event.target;
    if (!(target instanceof Element) || !section.contains(target) || !reader.enabled() ||
        !event.isPrimary || event.button !== 0 || target.closest(INTERACTIVE)) return;

    down = event;
    const rect = book.getBoundingClientRect();
    const outside = event.clientX < rect.left || event.clientX >= rect.right;
    margin = outside && event.pointerType === 'mouse' && !!document.caretPositionFromPoint;
    if (reader.overlayOpen() || !window.getSelection()?.isCollapsed) {
      if (outside) reader.dismiss();
      return;
    }
    side = edgeAt(root, event);
  }, options);

  // A native selection starting in the gutter may anchor in a hidden column.
  section.addEventListener('mousedown', event => {
    if (margin && event.button === 0) event.preventDefault();
  }, options);

  function constrainEndpoint() {
    const selection = window.getSelection();
    if (!endpoint || !selection || selection.isCollapsed || !book.contains(selection.anchorNode)) return;
    if (selection.focusNode !== endpoint.offsetNode || selection.focusOffset !== endpoint.offset) {
      selection.extend(endpoint.offsetNode, endpoint.offset);
    }
  }

  function track(event: PointerEvent) {
    if (!down || event.pointerId !== down.pointerId) return;
    if (event.type === 'pointermove' && !(event.buttons & 1)) {
      cancel();
      return;
    }
    if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > TAP_SLOP) side = undefined;
    if (event.pointerType !== 'mouse' || !document.caretPositionFromPoint) return;

    const rect = book.getBoundingClientRect();
    const outside = event.clientX < rect.left || event.clientX >= rect.right;
    if (margin) {
      if (side || outside) return;
      const anchor = visibleCaret(book, rect, down);
      const focus = visibleCaret(book, rect, event);
      if (anchor && focus) {
        window.getSelection()?.setBaseAndExtent(anchor.offsetNode, anchor.offset, focus.offsetNode, focus.offset);
      }
      return;
    }
    // Chromium can extend a native drag past the visible column after pointermove.
    endpoint = outside ? visibleCaret(book, rect, event) : null;
    if (endpoint) constrainEndpoint();
  }

  document.addEventListener('selectionchange', constrainEndpoint, options);
  document.addEventListener('pointermove', track, options);
  document.addEventListener('pointerup', event => {
    track(event);
    endpoint = null;
    margin = false;
  }, options);

  section.addEventListener('click', event => {
    const start = down;
    const tap = side;
    cancel();
    if (!start || !tap || !event.detail || event.button !== 0 ||
        event.timeStamp - start.timeStamp > LONG_PRESS_MS ||
        !(event.target instanceof Element) || event.target.closest(INTERACTIVE) ||
        !window.getSelection()?.isCollapsed || edgeAt(root, event) !== tap) return;

    event.stopPropagation();
    const offset = book.scrollLeft;
    const content = book.firstChild;
    const turn = () => {
      if (book.isConnected && book.firstChild === content && book.scrollLeft === offset && reader.enabled() &&
          !reader.overlayOpen() && window.getSelection()?.isCollapsed) reader.turn(tap);
    };
    if (start.pointerType === 'mouse' && book.contains(event.target) && hitsText(book, event)) {
      pending = window.setTimeout(turn, DOUBLE_CLICK_MS);
    } else {
      turn();
    }
  }, options);

  window.addEventListener('blur', cancel, options);
  document.addEventListener('pointercancel', cancel, options);
  document.addEventListener('keydown', cancel, options);
  return () => {
    cancel();
    controller.abort();
  };
}
