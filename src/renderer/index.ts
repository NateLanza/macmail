import type { Bridge } from '../shared/bridge.ts';
import { type CheckId, checkIds, checkLabels, statusLabels } from '../shared/selfTest.ts';

declare global {
  interface Window {
    macmail: Bridge;
  }
}

function element<T extends HTMLElement>(id: string, type: new () => T): T {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`The page has no #${id}`);
  return found;
}

const list = element('checks', HTMLUListElement);
const copy = element('copy', HTMLButtonElement);
const again = element('again', HTMLButtonElement);

function addRow(id: CheckId): (status: string, label: string, detail: string) => void {
  const row = document.createElement('li');
  const name = document.createElement('strong');
  const status = document.createElement('span');
  const detail = document.createElement('span');
  row.dataset.check = id;
  name.textContent = checkLabels[id];
  status.className = 'status';
  detail.className = 'detail';
  row.append(name, status, detail);
  list.append(row);
  return (state, label, text) => {
    row.dataset.status = state;
    status.textContent = label;
    detail.textContent = text;
  };
}

async function runAll(): Promise<void> {
  copy.disabled = true;
  again.disabled = true;
  list.replaceChildren();
  await Promise.all(
    checkIds.map(async (id) => {
      const show = addRow(id);
      show('running', 'Running', '');
      try {
        const result = await window.macmail.runCheck(id);
        show(result.status, statusLabels[result.status], result.detail);
      } catch (error) {
        show('fail', statusLabels.fail, String(error));
      }
    }),
  );
  copy.disabled = false;
  again.disabled = false;
}

copy.addEventListener('click', async () => {
  await window.macmail.copyResults();
  copy.textContent = 'Copied';
  setTimeout(() => {
    copy.textContent = 'Copy results';
  }, 1_500);
});
again.addEventListener('click', () => void runAll());

element('version', HTMLParagraphElement).textContent = await window.macmail.version();
await runAll();
