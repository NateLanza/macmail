import type { Scope } from 'squire-rte/dist/squire-raw.mjs';

/**
 * A stand-in for a class of nodes. The text is in a frame, whose nodes are of other classes than
 * those of the page, and a node that was moved into it keeps the class that it had. So this asks
 * the node itself.
 */
const nodes = (isOne: (node: Node) => boolean) => ({
  [Symbol.hasInstance]: (value: unknown) =>
    typeof value === 'object' && value !== null && 'nodeType' in value && isOne(value as Node),
});

const elements = (name?: string) =>
  nodes(({ nodeType, nodeName }) => nodeType === 1 && (!name || nodeName === name));

/** What Squire takes from the page that it runs in, for the document of a frame. */
export function scopeOf(document: Document): Scope {
  return {
    document,
    window: document.defaultView,
    Element: elements(),
    HTMLElement: elements(),
    HTMLAnchorElement: elements('A'),
    HTMLDivElement: elements('DIV'),
    HTMLInputElement: elements('INPUT'),
    HTMLLIElement: elements('LI'),
    HTMLOListElement: elements('OL'),
    CharacterData: nodes(({ nodeType }) => nodeType === 3 || nodeType === 8),
    Text: nodes(({ nodeType }) => nodeType === 3),
    DocumentFragment: nodes(({ nodeType }) => nodeType === 11),
    Event: {
      [Symbol.hasInstance]: (value: unknown) =>
        typeof value === 'object' && value !== null && 'preventDefault' in value,
    },
  };
}
