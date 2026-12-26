import { useObservable } from "rxjs-hooks";
import { updates } from "../services/common/updates";

export function useUpdates() {
  const { enabled } = useObservable(() => updates.settings$, updates.settings);
  const status = useObservable(() => updates.status$, updates.status$.getValue());
  return { enabled, status, availableVersion: updates.availableVersion, unseen: updates.unseen };
}
