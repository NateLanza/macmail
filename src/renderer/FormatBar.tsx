import type { ReactNode } from 'react';
import { shortcutLabel } from '../shared/commands.ts';
import {
  textChoices,
  type WritingCommandName,
  type WritingItem,
  writingCommands,
} from '../shared/writing.ts';
import type { Format } from './format.ts';
import { Icon, type IconName } from './icons.tsx';
import { isMac } from './page.ts';
import type { WritingWindow } from './writingWindow.ts';

type Item = WritingItem & { name: WritingCommandName };

const itemOf = (name: WritingCommandName): Item | undefined =>
  (writingCommands as readonly Item[]).find((one) => one.name === name);

/** The name of a button with its shortcut, as the menu bar shows it. */
export function hintOf(name: WritingCommandName, label: string): string {
  const shortcut = itemOf(name)?.shortcut;
  return shortcut ? `${label} (${shortcutLabel(shortcut, isMac)})` : label;
}

type Pressed = 'bold' | 'italic' | 'underline' | 'strikethrough';
type Chosen = 'font' | 'size' | 'color' | 'highlight';

/** Shows what the text is like where the cursor is, and changes it. */
export function FormatBar({ writing }: { writing: WritingWindow }) {
  const format = writing.use((state) => state.format);
  const button = (name: WritingCommandName, icon: IconName, isOn?: boolean, isOff = false) => {
    const label = name === 'undo' ? 'Undo' : name === 'redo' ? 'Redo' : plain(itemOf(name)?.label);
    return (
      <button
        type="button"
        aria-label={label}
        title={hintOf(name, label)}
        aria-pressed={isOn}
        aria-disabled={isOff}
        // As on a Mac, a click on a button leaves the keyboard where it is.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (!isOff) writing.carryOut(name);
        }}
      >
        <Icon name={icon} />
      </button>
    );
  };
  const toggle = (name: Pressed) => button(name, name, format[name]);
  const choose = (value: string, name: Chosen) => writing.carryOut(name, value);
  return (
    <div className="format" role="toolbar" aria-label="Format">
      <span className="buttons">
        <Choice name="font" format={format} onChoose={choose} />
        <Choice name="size" format={format} onChoose={choose} />
      </span>
      <span className="buttons">
        {toggle('bold')}
        {toggle('italic')}
        {toggle('underline')}
        {toggle('strikethrough')}
        <Choice name="color" format={format} onChoose={choose}>
          <Icon name="color" />
        </Choice>
        <Choice name="highlight" format={format} onChoose={choose}>
          <Icon name="highlight" />
        </Choice>
      </span>
      <span className="buttons">
        {button('align-left', 'alignLeft', format.align === 'left')}
        {button('align-center', 'alignCenter', format.align === 'center')}
        {button('align-right', 'alignRight', format.align === 'right')}
      </span>
      <span className="buttons">
        {button('bulleted', 'bulleted', format.list === 'bulleted')}
        {button('numbered', 'numbered', format.list === 'numbered')}
        {button('outdent', 'outdent')}
        {button('indent', 'indent')}
        {button('quote', 'quote', format.isQuote)}
      </span>
      <span className="buttons">
        {button('link', 'link', format.link !== '')}
        {button('picture', 'picture')}
        {button('clear', 'clear')}
      </span>
      <span className="buttons">
        {button('undo', 'undo', undefined, !format.canUndo)}
        {button('redo', 'redo', undefined, !format.canRedo)}
      </span>
    </div>
  );
}

const plain = (label = '') => label.replace('…', '');

interface ChoiceProps {
  name: Chosen;
  format: Format;
  onChoose(value: string, name: Chosen): void;
  /** Stands in place of the chosen words. */
  children?: ReactNode;
}

/** The system draws the menu, so it works by keyboard and for screen readers as others do. */
function Choice({ name, format, onChoose, children }: ChoiceProps) {
  const item = itemOf(name);
  const choices = item?.values ? textChoices[item.values] : [];
  const value = format[name];
  const label = plain(item?.label);
  const isKnown = choices.some((one) => one.value === value);
  return (
    <span className={children ? `choice-of ${name}` : `choice-of-words ${name}`}>
      {children}
      {children && (
        <span className="ink" style={{ background: value || (name === 'color' ? '#000' : '') }} />
      )}
      <select
        aria-label={label}
        title={label}
        value={value}
        onChange={({ target }) => onChoose(target.value, name)}
      >
        {choices.map((one) => (
          <option key={one.value} value={one.value}>
            {one.label}
          </option>
        ))}
        {/* It came with a paste, and is none that is offered here. */}
        {!isKnown && <option value={value}>{nameOfStyle(name, value)}</option>}
      </select>
    </span>
  );
}

function nameOfStyle(name: Chosen, value: string): string {
  if (name === 'font') return value.split(',')[0]?.replace(/["']/g, '') ?? '';
  if (name === 'size') return value.replace(/px$/, '');
  return 'Other';
}
