import { memo, useState, type ReactNode } from 'react';

/** Closed routine properties retain no mounted inspector. */
export const PropertiesDisclosure = memo(function PropertiesDisclosure({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className="shrink-0 border-b border-theme-default p-3 text-xs text-theme-primary"
    open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer">Properties</summary>
    {open && children}
  </details>;
});
