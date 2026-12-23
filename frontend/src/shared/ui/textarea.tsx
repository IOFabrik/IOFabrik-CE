import * as React from "react";
import { cn } from "../utils/misc";

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {}

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, ...props }, ref) => {
    return (
      <textarea
        className={cn(
          "flex min-h-[30px] w-full rounded-md border-0 bg-theme-muted px-3 py-2 text-sm text-theme-primary placeholder:text-theme-placeholder transition-colors",
          "focus:outline-none focus-visible:ring-1 focus-visible:ring-theme-accent",
          "disabled:cursor-not-allowed disabled:opacity-50",
          "resize-none",
          className
        )}
        ref={ref}
        {...props}
      />
    );
  }
);
Textarea.displayName = "Textarea";

export { Textarea };
