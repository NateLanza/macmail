import { expect, test } from 'vitest';
import { paneWidths, readLayout, saveLayout, usualLayout } from './layout.ts';

const storageWith = (text: string | null) => ({ getItem: () => text });

test('the panes are as wide as the user made them, when the window has the room', () => {
  const wide = { ...usualLayout, sidebar: 300, list: 500 };
  expect(paneWidths(wide, 2_000)).toEqual({ sidebar: 300, list: 500 });
  expect(paneWidths({ ...wide, sidebar: 9_000, list: 9_000 }, 2_000)).toEqual({
    sidebar: 400,
    list: 640,
  });
  expect(paneWidths({ ...wide, sidebar: 1, list: 1 }, 2_000)).toEqual({ sidebar: 160, list: 230 });
});

test('the smallest window has room for all three', () => {
  for (const layout of [usualLayout, { ...usualLayout, sidebar: 400, list: 640 }]) {
    const { sidebar, list } = paneWidths(layout, 700);
    expect(sidebar).toBeGreaterThanOrEqual(160);
    expect(list).toBeGreaterThanOrEqual(230);
    expect(700 - sidebar - list).toBeGreaterThanOrEqual(290);
  }
  expect(paneWidths({ ...usualLayout, isSidebarShown: false }, 700).sidebar).toBe(0);
});

test('the layout is remembered, and a damaged one does no harm', () => {
  const layout = {
    ...{ sidebar: 250, list: 400, isSidebarShown: false, isByConversation: false },
    openFolders: ['a\nWork'],
  };
  let saved = '';
  saveLayout(
    {
      setItem: (_key, value) => {
        saved = value;
      },
    },
    layout,
  );
  expect(readLayout(storageWith(saved))).toEqual(layout);
  for (const text of [null, '', '{', 'null', '[]', '{"sidebar":"wide"}', '{"openFolders":7}']) {
    expect(readLayout(storageWith(text))).toEqual(usualLayout);
  }
});
