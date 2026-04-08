import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatElementReference,
  insertElementReference,
  toggleInspectMode,
} from './inspect-mode.js';
import type { BrowserTabInstance, ElementInfo, ViewportPreset } from './types.js';

const RESPONSIVE: ViewportPreset = { label: 'Responsive', width: null, height: null };
const IPHONE_SE: ViewportPreset = { label: 'iPhone SE', width: 375, height: 667 };

function makeInfo(overrides: Partial<ElementInfo> = {}): ElementInfo {
  const base: ElementInfo = {
    tagName: 'button',
    id: '',
    classes: [],
    textContent: 'Save',
    selectors: [
      { type: 'id', label: 'id', value: '#save-btn' },
      { type: 'css', label: 'css', value: 'button:nth-of-type(2)' },
    ],
    activeSelector: { type: 'id', label: 'id', value: '#save-btn' },
    pageUrl: 'https://example.com/settings',
  };
  return { ...base, ...overrides };
}

describe('formatElementReference', () => {
  it('formats tag, text, selector and url for a normal element', () => {
    expect(formatElementReference(makeInfo(), RESPONSIVE)).toBe(
      '<button "Save"> (selector: `#save-btn`, at https://example.com/settings)'
    );
  });

  it('omits the text portion when the element has no text', () => {
    expect(formatElementReference(makeInfo({ textContent: '' }), RESPONSIVE)).toBe(
      '<button> (selector: `#save-btn`, at https://example.com/settings)'
    );
  });

  it('truncates text content longer than 30 characters with an ellipsis', () => {
    const longText = 'This is a very long button label that goes on';
    const ref = formatElementReference(makeInfo({ textContent: longText }), RESPONSIVE);
    expect(ref).toContain('"This is a very long button lab\u2026"');
  });

  it('appends viewport hint when a non-responsive viewport is active', () => {
    expect(formatElementReference(makeInfo(), IPHONE_SE)).toBe(
      '<button "Save"> (selector: `#save-btn`, at https://example.com/settings [375\u00D7667])'
    );
  });

  it('uses an empty selector if none are present', () => {
    const ref = formatElementReference(makeInfo({ selectors: [] }), RESPONSIVE);
    expect(ref).toContain('selector: ``');
  });

  it('always uses the first selector regardless of which is "active"', () => {
    const info = makeInfo({
      selectors: [
        { type: 'qa', label: 'data-testid', value: '[data-testid="save"]' },
        { type: 'id', label: 'id', value: '#save-btn' },
      ],
      activeSelector: { type: 'id', label: 'id', value: '#save-btn' },
    });
    expect(formatElementReference(info, RESPONSIVE)).toContain('selector: `[data-testid="save"]`');
  });
});

interface FakeTextarea {
  value: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  focus: ReturnType<typeof vi.fn>;
  setSelectionRange: (start: number, end: number) => void;
}

interface FakeNode {
  children: FakeNode[];
  className: string;
  textContent: string;
  style: { display: string };
  replaceChildren: (...nodes: FakeNode[]) => void;
  appendChild: (c: FakeNode) => FakeNode;
}

function makeFakeNode(): FakeNode {
  const node: FakeNode = {
    children: [],
    className: '',
    textContent: '',
    style: { display: '' },
    replaceChildren(...nodes: FakeNode[]) {
      node.children = nodes;
    },
    appendChild(c: FakeNode) {
      node.children.push(c);
      return c;
    },
  };
  return node;
}

function makeFakeTextarea(initial = ''): FakeTextarea {
  const ta: FakeTextarea = {
    value: initial,
    selectionStart: initial.length,
    selectionEnd: initial.length,
    focus: vi.fn(),
    setSelectionRange(start: number, end: number) {
      ta.selectionStart = start;
      ta.selectionEnd = end;
    },
  };
  return ta;
}

interface Setup {
  ta: FakeTextarea;
  chip: FakeNode;
  instance: BrowserTabInstance;
}

function setup(initialText = '', focused = true): Setup {
  const ta = makeFakeTextarea(initialText);
  const chip = makeFakeNode();
  vi.stubGlobal('document', {
    activeElement: focused ? ta : null,
    createElement: () => makeFakeNode(),
  });
  const instance = {
    instructionInput: ta as unknown as HTMLTextAreaElement,
    lastClickedChip: chip as unknown as HTMLDivElement,
    lastSelectedElement: null,
    lastCaret: { start: 0, end: 0 },
    currentViewport: RESPONSIVE,
  } as unknown as BrowserTabInstance;
  return { ta, chip, instance };
}

describe('insertElementReference', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('inserts at the live caret position when the textarea is focused', () => {
    const { ta, instance } = setup('Fix the alignment of  relative to');
    ta.selectionStart = 21; // right after "of "
    ta.selectionEnd = 21;

    insertElementReference(instance, makeInfo());

    expect(ta.value).toBe(
      'Fix the alignment of <button "Save"> (selector: `#save-btn`, at https://example.com/settings) relative to'
    );
    expect(ta.focus).toHaveBeenCalled();
    const expectedCaret =
      21 + '<button "Save"> (selector: `#save-btn`, at https://example.com/settings)'.length;
    expect(ta.selectionStart).toBe(expectedCaret);
    expect(ta.selectionEnd).toBe(expectedCaret);
    expect(instance.lastCaret).toEqual({ start: expectedCaret, end: expectedCaret });
    expect(instance.lastSelectedElement).not.toBeNull();
  });

  it('falls back to lastCaret when the textarea is not the active element', () => {
    const { ta, instance } = setup('hello world', /* focused */ false);
    instance.lastCaret = { start: 5, end: 5 }; // mid-word, before " world"

    insertElementReference(instance, makeInfo({ textContent: '' }));

    const ref = '<button> (selector: `#save-btn`, at https://example.com/settings)';
    expect(ta.value).toBe('hello' + ref + ' world');
    expect(ta.selectionStart).toBe(5 + ref.length);
  });

  it('replaces a selected range when the user has text highlighted', () => {
    const { ta, instance } = setup('replace [me] please');
    ta.selectionStart = 8;  // "["
    ta.selectionEnd = 12;   // after "]"

    insertElementReference(instance, makeInfo({ textContent: 'X' }));

    const ref = '<button "X"> (selector: `#save-btn`, at https://example.com/settings)';
    expect(ta.value).toBe('replace ' + ref + ' please');
  });

  it('renders a chip with tag, text and selector badge after insertion', () => {
    const { chip, instance } = setup();

    insertElementReference(instance, makeInfo());

    expect(chip.style.display).toBe('flex');
    expect(chip.children).toHaveLength(3); // tag, text, selector badge
    expect(chip.children[0].textContent).toBe('<button>');
    expect(chip.children[1].textContent).toBe('"Save"');
    expect(chip.children[2].textContent).toBe('id');
  });

  it('omits the text chip span when element has no text content', () => {
    const { chip, instance } = setup();

    insertElementReference(instance, makeInfo({ textContent: '' }));

    expect(chip.children).toHaveLength(2); // tag, selector badge — no text
  });

  it('multiple insertions accumulate at successive caret positions', () => {
    const { ta, instance } = setup('A  B');
    ta.selectionStart = 2;
    ta.selectionEnd = 2;

    insertElementReference(instance, makeInfo({ textContent: 'one' }));
    insertElementReference(instance, makeInfo({ textContent: 'two' }));

    const ref1 = '<button "one"> (selector: `#save-btn`, at https://example.com/settings)';
    const ref2 = '<button "two"> (selector: `#save-btn`, at https://example.com/settings)';
    expect(ta.value).toBe('A ' + ref1 + ref2 + ' B');
  });
});

describe('toggleInspectMode panel preservation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function makeToggleInstance(textValue: string, lastSelected: ElementInfo | null): {
    instance: BrowserTabInstance;
    panel: { style: { display: string } };
    btn: { classList: { toggle: ReturnType<typeof vi.fn> } };
    webview: { send: ReturnType<typeof vi.fn> };
  } {
    const panel = { style: { display: 'flex' } };
    const btn = { classList: { toggle: vi.fn() } };
    const recordBtn = { disabled: false };
    const webview = { send: vi.fn() };
    const ta = makeFakeTextarea(textValue);
    ta.focus = vi.fn();
    const instance = {
      inspectMode: true,
      inspectBtn: btn as unknown as HTMLButtonElement,
      recordBtn: recordBtn as unknown as HTMLButtonElement,
      webview: webview as unknown as BrowserTabInstance['webview'],
      inspectPanel: panel as unknown as HTMLDivElement,
      instructionInput: ta as unknown as HTMLTextAreaElement,
      lastSelectedElement: lastSelected,
    } as unknown as BrowserTabInstance;
    return { instance, panel, btn, webview };
  }

  it('keeps the panel visible when toggling off with a draft in the textarea', () => {
    const { instance, panel } = makeToggleInstance('half a thought', null);
    toggleInspectMode(instance); // exits inspect mode
    expect(instance.inspectMode).toBe(false);
    expect(panel.style.display).toBe('flex'); // preserved — draft must not be lost
  });

  it('keeps the panel visible when toggling off with a referenced element but empty draft', () => {
    const { instance, panel } = makeToggleInstance('', makeInfo());
    toggleInspectMode(instance);
    expect(panel.style.display).toBe('flex');
  });

  it('hides the panel when toggling off with no draft and no referenced element', () => {
    const { instance, panel } = makeToggleInstance('', null);
    toggleInspectMode(instance);
    expect(panel.style.display).toBe('none');
  });
});
