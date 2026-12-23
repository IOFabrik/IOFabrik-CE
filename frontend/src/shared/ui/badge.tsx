import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../utils/misc";

// Status badges are plain text after a small colored square.
const STATUS_MARK = "px-0 text-theme-primary before:size-1.5 before:shrink-0 before:rounded-[1px]";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium transition-colors",
  {
    variants: {
      variant: {
        default: "bg-theme-muted text-theme-primary",
        success: `${STATUS_MARK} before:bg-(--color-success)`,
        warning: `${STATUS_MARK} before:bg-(--color-warning)`,
        error: `${STATUS_MARK} before:bg-(--color-error)`,
        info: `${STATUS_MARK} before:bg-(--color-info)`,
        outline: "border border-theme-default text-theme-secondary",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant, ...props }, ref) => (
    <span
      ref={ref}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
);
Badge.displayName = "Badge";

export { Badge, badgeVariants };
