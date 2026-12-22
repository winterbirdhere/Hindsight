import { createContext, useContext } from "react";

/** The Compare panel's open state, which the analyzer owns and the dock's counter toggles. */
export interface ComparePanelState {
  open: boolean;
  setOpen(open: boolean): void;
}

export const ComparePanelContext = createContext<ComparePanelState | null>(null);

/** Null outside the analyzer, where the counter is plain text. */
export function useComparePanel(): ComparePanelState | null {
  return useContext(ComparePanelContext);
}
