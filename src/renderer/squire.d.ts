/** What the app uses of Squire, as scripts/build.ts wraps it: made for the document of a frame. */
declare module 'squire-rte/dist/squire-raw.mjs' {
  export interface Tag {
    tag: string;
    attributes?: Record<string, string>;
  }

  export interface Options {
    addLinks: boolean;
    undo: { documentSizeThreshold: number; undoLimit: number };
    tagAttributes: Record<string, Record<string, string>>;
    sanitizeToDOMFragment(html: string): DocumentFragment;
    didError(error: unknown): void;
  }

  export class Squire {
    constructor(root: HTMLElement, options: Options);
    protected _root: HTMLElement;
    protected _mayHaveZWS: boolean;
    protected _ignoreChange: boolean;
    protected _undoStack: string[];
    protected _undoStackLength: number;
    protected _undoIndex: number;
    protected _isInUndoState: boolean;
    protected _imageResizer: { destroy(): void };
    protected _getRawHTML(): string;
    protected _setRawHTML(html: string): this;
    protected _removeZWS(): void;
    protected _updatePath(range: Range, isForced?: boolean): void;
    addEventListener(type: string, listener: (event: Event) => void): this;
    removeEventListener(type: string, listener?: (event: Event) => void): this;
    setKeyHandler(
      key: string,
      handler: (editor: Squire, event: KeyboardEvent, range: Range) => void,
    ): this;
    focus(): this;
    getSelection(): Range;
    setSelection(range: Range): this;
    createDefaultBlock(children?: Node[]): HTMLElement;
    saveUndoState(range?: Range): this;
    undo(): this;
    redo(): this;
    insertHTML(html: string, isPaste?: boolean): this;
    hasFormat(tag: string, attributes?: Record<string, string> | null, range?: Range): boolean;
    getFontInfo(
      range?: Range,
    ): Partial<Record<'color' | 'backgroundColor' | 'fontFamily' | 'fontSize', string>>;
    changeFormat(add: Tag | null, remove: Tag | null, range?: Range, isPartial?: boolean): this;
    makeLink(address: string): this;
    removeLink(): this;
    forEachBlock(work: (block: HTMLElement) => unknown, isChange: boolean, range?: Range): this;
    setTextAlignment(alignment: string): this;
    makeUnorderedList(): this;
    makeOrderedList(): this;
    removeList(): this;
    increaseListLevel(range?: Range): this;
    decreaseListLevel(range?: Range): this;
    increaseQuoteLevel(range?: Range): this;
    decreaseQuoteLevel(range?: Range): this;
    removeAllFormatting(range?: Range): this;
  }

  /** What Squire takes from the page that it runs in. */
  export type Scope = Record<string, unknown>;

  export default function make(scope: Scope): {
    Squire: typeof Squire;
    removeZWS(root: Node): void;
  };
}
