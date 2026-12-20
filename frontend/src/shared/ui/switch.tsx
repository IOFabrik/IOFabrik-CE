/**
 * Switch - A toggle switch component following shadcn patterns.
 * Used for boolean on/off settings.
 */
import * as React from "react";
import { cn } from "../utils/misc";

export interface SwitchProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
}

export function SwitchIndicator({ checked }: { checked?: boolean }) {
  return (
    <span aria-hidden className={cn(
      "pointer-events-none inline-flex h-5 w-9 shrink-0 items-center rounded-full border-2 border-transparent shadow-sm transition-colors",
      checked ? "bg-blue-600" : "bg-gray-600"
    )}>
      <span className={cn(
        "block h-4 w-4 rounded-full bg-white shadow-lg transition-transform",
        checked && "translate-x-4"
      )} />
    </span>
  );
}

const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
  ({ className, checked, onCheckedChange, disabled, ...props }, ref) => {
    const handleClick = () => {
      if (!disabled && onCheckedChange) {
        onCheckedChange(!checked);
      }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleClick();
      }
    };

    return (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        ref={ref}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        className={cn(
          "peer inline-flex shrink-0 cursor-pointer items-center rounded-full",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900",
          "disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        {...props}
      >
        <SwitchIndicator checked={checked} />
      </button>
    );
  }
);
Switch.displayName = "Switch";

export { Switch };
