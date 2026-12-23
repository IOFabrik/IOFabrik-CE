/**
 * Sonner Toaster - Toast notification component with countdown progress.
 * Wraps sonner library with custom styling that respects theme.
 */
import type { CSSProperties } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import {
  CircleCheck,
  Info,
  Loader2,
  OctagonX,
  TriangleAlert,
} from "lucide-react";
import { useLayout } from "../../context";

const TOAST_DURATION = 5000;

// Toasts share one neutral surface. The icon color shows the kind of message.
const TOAST_COLORS = {
  '--normal-bg': 'var(--color-bg-elevated)',
  '--normal-text': 'var(--color-text-primary)',
  '--normal-border': 'var(--color-shell-divider)',
} as CSSProperties;

function Toaster(props: ToasterProps) {
  const { theme } = useLayout();
  
  // Determine effective theme (resolve 'system' to actual preference)
  const effectiveTheme = theme === 'system' 
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : theme;
    
  return (
    <Sonner
      theme={effectiveTheme as "light" | "dark"}
      className="toaster group"
      style={TOAST_COLORS}
      duration={TOAST_DURATION}
      position="top-center"
      expand={false}
      closeButton
      icons={{
        success: <CircleCheck className="size-4 text-theme-success" />,
        info: <Info className="size-4 text-theme-accent" />,
        warning: <TriangleAlert className="size-4 text-theme-warning" />,
        error: <OctagonX className="size-4 text-theme-error" />,
        loading: <Loader2 className="size-4 animate-spin" />,
      }}
      toastOptions={{
        classNames: {
          toast: "group toast shadow-lg",
          description: "group-[.toast]:text-theme-secondary",
          actionButton:
            "group-[.toast]:bg-theme-action group-[.toast]:text-white",
          cancelButton:
            "group-[.toast]:bg-theme-muted group-[.toast]:text-theme-primary",
          closeButton:
            "group-[.toast]:bg-theme-muted group-[.toast]:text-theme-secondary group-[.toast]:border-theme-default",
        },
      }}
      {...props}
    />
  );
}

export { Toaster };
