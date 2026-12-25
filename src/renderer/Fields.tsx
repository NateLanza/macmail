import { type ReactNode, useId } from 'react';

interface SwitchProps {
  label: string;
  isOn: boolean;
  /** What stands below, in soft letters. */
  children?: ReactNode;
  onChange(isOn: boolean): void;
}

export function Switch({ label, isOn, children, onChange }: SwitchProps) {
  const id = useId();
  return (
    <div className="setting">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-checked={isOn}
        aria-describedby={children ? `${id}-note` : undefined}
        checked={isOn}
        onChange={({ target }) => onChange(target.checked)}
      />
      {children && (
        <p id={`${id}-note`} className="note">
          {children}
        </p>
      )}
    </div>
  );
}

interface TimeProps {
  label: string;
  /** In seconds. */
  value: number;
  choices: readonly number[];
  children: ReactNode;
  onChange(value: number): void;
}

const timeText = (seconds: number) => {
  if (seconds === 0) return 'Off';
  if (seconds % 60 !== 0) return `${seconds} seconds`;
  return seconds === 60 ? '1 minute' : `${seconds / 60} minutes`;
};

export function Time({ value, choices, onChange, ...others }: TimeProps) {
  // Another value can be in the file, and is shown as it is.
  const all = [...new Set([...choices, value])].sort((a, b) => a - b);
  return (
    <Choice
      {...others}
      value={String(value)}
      choices={all.map((one) => [String(one), timeText(one)])}
      onChange={(chosen) => onChange(Number(chosen))}
    />
  );
}

interface ChoiceProps<T extends string> {
  label: string;
  value: T;
  /** Each with what it is called. */
  choices: readonly (readonly [value: T, text: string])[];
  children: ReactNode;
  onChange(value: T): void;
}

export function Choice<T extends string>(props: ChoiceProps<T>) {
  const { label, value, choices, children, onChange } = props;
  const id = useId();
  return (
    <div className="setting">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        aria-describedby={`${id}-note`}
        value={value}
        onChange={({ target }) => {
          const chosen = choices.find(([one]) => one === target.value);
          if (chosen) onChange(chosen[0]);
        }}
      >
        {choices.map(([one, text]) => (
          <option key={one} value={one}>
            {text}
          </option>
        ))}
      </select>
      <p id={`${id}-note`} className="note">
        {children}
      </p>
    </div>
  );
}
