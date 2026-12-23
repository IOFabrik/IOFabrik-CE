import * as React from "react";
import { cn } from "../utils/misc";

export interface ProgressProps extends React.HTMLAttributes<HTMLDivElement> {
  value?: number;
  variant?: "default" | "success" | "error";
  indeterminate?: boolean;
}

const Progress = React.forwardRef<HTMLDivElement, ProgressProps>(
  ({ className, value = 0, variant = "default", indeterminate = false, ...props }, ref) => {
    const barColorClass: Record<string, string> = {
      default: "bg-(--color-accent-primary)",
      success: "bg-(--color-success)",
      error: "bg-(--color-error)",
    };

    return (
      <div
        ref={ref}
        className={cn(
          "relative h-2 w-full overflow-hidden rounded-full bg-theme-muted",
          className
        )}
        {...props}
      >
        <div
          className={cn(
            "h-full",
            indeterminate ? "animate-indeterminate" : "transition-all duration-300 ease-in-out",
            barColorClass[variant] || barColorClass.default
          )}
          style={indeterminate ? undefined : { width: `${Math.min(100, Math.max(0, value))}%` }}
        />
      </div>
    );
  }
);
Progress.displayName = "Progress";

export { Progress };
