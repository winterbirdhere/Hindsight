import { distinctUntilChanged, EMPTY, map } from "rxjs";
import { useObservable } from "rxjs-hooks";
import { useAnalysisApp } from "../../providers/TheaterProvider";

export function usePrimaryCauseOnly(): boolean {
  const store = useAnalysisApp().replayDisplaySettingsStore;
  return useObservable(
    () => store?.settings$?.pipe(map((value) => value.primaryCauseOnly), distinctUntilChanged()) ?? EMPTY,
    store?.settings?.primaryCauseOnly ?? false,
  );
}
