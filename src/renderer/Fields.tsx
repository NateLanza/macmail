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

export function Time({ label, value, choices, children, onChange }: TimeProps) {
  const id = useId();
  // Another value can be in the file, and is shown as it is.
  const all = [...new Set([...choices, value])].sort((a, b) => a - b);
  return (
    <div className="setting">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        aria-describedby={`${id}-note`}
        value={value}
        onChange={({ target }) => onChange(Number(target.value))}
      >
        {all.map((one) => (
          <option key={one} value={one}>
            {timeText(one)}
          </option>
        ))}
      </select>
      <p id={`${id}-note`} className="note">
        {children}
      </p>
    </div>
  );
}
