import type { BrowserTabInstance, ElementInfo, ViewportPreset } from './types.js';

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '\u2026' : text;
}

export function formatElementReference(info: ElementInfo, viewport: ViewportPreset): string {
  const truncated = truncate(info.textContent.trim(), 30);
  const tagWithText = truncated ? `<${info.tagName} "${truncated}">` : `<${info.tagName}>`;
  const selector = info.selectors[0]?.value ?? '';
  const vp = viewport.width !== null ? ` [${viewport.width}\u00D7${viewport.height}]` : '';
  return `${tagWithText} (selector: \`${selector}\`, at ${info.pageUrl}${vp})`;
}

export function toggleInspectMode(instance: BrowserTabInstance): void {
  instance.inspectMode = !instance.inspectMode;
  instance.inspectBtn.classList.toggle('active', instance.inspectMode);
  instance.recordBtn.disabled = instance.inspectMode;
  if (instance.inspectMode) {
    instance.webview.send('enter-inspect-mode');
    instance.inspectPanel.style.display = 'flex';
    instance.instructionInput.focus();
  } else {
    instance.webview.send('exit-inspect-mode');
    // Preserve the panel (and any in-progress draft) so toggling the button
    // off doesn't destroy work the user already typed. Only hide the panel
    // when there's nothing to preserve.
    if (!instance.instructionInput.value && !instance.lastSelectedElement) {
      instance.inspectPanel.style.display = 'none';
    }
  }
}

function renderLastClickedChip(instance: BrowserTabInstance): void {
  const info = instance.lastSelectedElement;
  const chip = instance.lastClickedChip;
  chip.replaceChildren();
  if (!info) {
    chip.style.display = 'none';
    return;
  }
  chip.style.display = 'flex';

  const tagSpan = document.createElement('span');
  tagSpan.className = 'inspect-chip-tag';
  tagSpan.textContent = `<${info.tagName}>`;
  chip.appendChild(tagSpan);

  const text = truncate(info.textContent.trim(), 40);
  if (text) {
    const textSpan = document.createElement('span');
    textSpan.className = 'inspect-chip-text';
    textSpan.textContent = `"${text}"`;
    chip.appendChild(textSpan);
  }

  const sel = info.selectors[0];
  if (sel) {
    const badge = document.createElement('span');
    badge.className = `selector-badge selector-badge-${sel.type}`;
    badge.textContent = sel.type;
    chip.appendChild(badge);
  }
}

export function insertElementReference(instance: BrowserTabInstance, info: ElementInfo): void {
  const input = instance.instructionInput;
  const reference = formatElementReference(info, instance.currentViewport);

  // The textarea loses focus the moment the user clicks inside the webview,
  // so we read its caret from the blur-captured `lastCaret` in that case.
  const useLive = document.activeElement === input;
  let start: number;
  let end: number;
  if (useLive) {
    start = input.selectionStart ?? input.value.length;
    end = input.selectionEnd ?? input.value.length;
  } else {
    start = instance.lastCaret.start;
    end = instance.lastCaret.end;
  }

  const before = input.value.slice(0, start);
  const after = input.value.slice(end);
  input.value = before + reference + after;

  const caretAfter = start + reference.length;
  input.focus();
  input.setSelectionRange(caretAfter, caretAfter);
  instance.lastCaret = { start: caretAfter, end: caretAfter };

  instance.lastSelectedElement = info;
  renderLastClickedChip(instance);
}

export function buildPrompt(instance: BrowserTabInstance): string | null {
  const value = instance.instructionInput.value.trim();
  return value || null;
}

export function dismissInspect(instance: BrowserTabInstance): void {
  instance.instructionInput.value = '';
  instance.lastSelectedElement = null;
  instance.lastCaret = { start: 0, end: 0 };
  instance.lastClickedChip.replaceChildren();
  instance.lastClickedChip.style.display = 'none';
  instance.inspectPanel.style.display = 'none';
  if (instance.inspectMode) {
    toggleInspectMode(instance);
  }
}
