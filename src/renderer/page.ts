/** What the pages with the look of the app begin with. */
export const isMac = navigator.userAgent.includes('Macintosh');

/** The page's style cannot ask for the system's accent color: Chromium keeps it to itself. */
export function followAccentColor(read: () => Promise<string>): void {
  const { classList, style } = document.documentElement;
  const apply = async () => {
    const color = await read().catch(() => '');
    if (color) style.setProperty('--system-accent', color);
  };
  classList.toggle('is-mac', isMac);
  void apply();
  // It is changed in the System Settings, and then the user comes back.
  addEventListener('focus', () => void apply());
}

export function rootOf(page: Document): HTMLElement {
  const root = page.getElementById('root');
  if (!root) throw new Error('The page has no #root');
  return root;
}
