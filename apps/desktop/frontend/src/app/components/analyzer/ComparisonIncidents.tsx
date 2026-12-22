import { Box, ButtonBase } from "@mui/material";
import { useEffect, useMemo, type ReactNode } from "react";
import { useObservable } from "rxjs-hooks";
import { map, of, switchMap } from "rxjs";
import { useAnalysisApp } from "../../providers/TheaterProvider";
import { useComparisonInspection, type ComparisonInspection } from "../../hooks/comparison-inspection";
import { useGameClockControls } from "../../hooks/game-clock";
import { useErrorNavigation } from "../../hooks/error-navigation";
import { createErrorAnalysisLookups } from "../../services/analysis/error-analysis-lookups";
import { groupIncidents, incidentIndexOf } from "../../services/analysis/incidents";
import { REWIND_COLORS } from "../../styles/tokens";
import { preventPointerFocus } from "../../utils/focus";
import { selectedErrorCauses } from "./error-cause";
import { presentCause } from "./error-cause-presentation";
import { errorTypeLabel, quietTextButton, splitErrorTime } from "./incident-format";
import { IncidentMembers } from "./IncidentMembers";
import { IncidentsList } from "./IncidentsList";
import { localErrorFact } from "./local-error-fact";
import { usePrimaryCauseOnly } from "./use-primary-cause-only";

type Ready = ComparisonInspection["pair"];
const EMPTY = { status: "empty" } as const;

export function ComparisonIncidents({ state }: { state: Ready }) {
  const inspection = useComparisonInspection(state);
  if (!inspection || !state.result.compatibility.canCompare) return <IncidentsList side="A" />;
  const selector = (
    <Box component="span" role="group" aria-label="Inspect incidents" sx={{ display: "inline-flex",
      gap: "2px", p: "2px", borderRadius: "6px", bgcolor: REWIND_COLORS.inset, alignSelf: "center" }}>
      {(["A", "B"] as const).map(side => {
        const play = side === "A" ? state.primary : state.secondary;
        const selected = inspection.side === side;
        return <ButtonBase key={side} aria-label={`Inspect ${side} incidents`} aria-pressed={selected}
          title={`${side} · ${play.label}`} onMouseDown={preventPointerFocus} onClick={() => inspection.show(side)}
          sx={{ ...quietTextButton, width: 24, height: 22, fontWeight: 600, px: 0,
            bgcolor: selected ? REWIND_COLORS.controlActive : undefined,
            color: selected ? REWIND_COLORS.textPrimary : REWIND_COLORS.textTertiary }}>{side}</ButtonBase>;
      })}
    </Box>
  );
  return inspection.side === "B" ? <RecordingIncidents inspection={inspection} selector={selector} /> :
    <IncidentsList side="A" selector={selector} />;
}

/** B's renderer simulator is reused. A replacement must never inherit the previous session. */
function RecordingIncidents({ inspection, selector }: { inspection: ComparisonInspection; selector: ReactNode }) {
  const { pair, errors, bIndex, selectB, scroll, reveal } = inspection;
  const { gameSimulator } = useAnalysisApp();
  const { baseRate } = useGameClockControls();
  const { displayMode } = useErrorNavigation();
  const primaryOnly = usePrimaryCauseOnly();
  const lanes = gameSimulator.comparisonReadout$;
  const ruleset = pair.result.secondaryRuleset;
  const update = useObservable(() => lanes.pipe(switchMap(lane =>
    lane?.kind === "replay" && lane.simulator ? lane.simulator.missExplanations$.pipe(
      map(session => ({ lane, session }))) : of(null))), null);
  const simulator = update?.lane.simulator;
  const current = update && simulator && lanes.value === update.lane && update.lane.result === pair.result &&
    pair.playback?.replay && simulator.getPrimaryReplay() === pair.playback.replay &&
    simulator.rulesetFocus$.value === ruleset && simulator.missExplanations$.value === update.session;
  const session = current ? update.session : undefined;
  useEffect(() => {
    if (errors.length && simulator && session?.status === "not-captured" && simulator.hasReplayForMissAnalysis() &&
        gameSimulator.replayComparison$.value === pair && lanes.value === update?.lane &&
        simulator.getPrimaryReplay() === pair.playback?.replay && simulator.rulesetFocus$.value === ruleset) {
      void simulator.analyzeMisses();
    }
  }, [errors, simulator, session, gameSimulator, pair, ruleset, lanes, update]);

  const evidence = session && (session.status === "ready" || session.status === "partial") &&
    session.identity.analysisProfileId === ruleset ? session : EMPTY;
  const events = current && simulator ? simulator.replayEvents$.value : pair.secondary.events;
  const { causes, incidents } = useMemo(() => {
    const lookups = createErrorAnalysisLookups(events, ruleset, evidence);
    return {
      causes: new Map(errors.map(error => [error.id, selectedErrorCauses(error, events, ruleset, evidence, lookups)])),
      incidents: groupIncidents(errors, events, ruleset, evidence, lookups),
    };
  }, [events, errors, ruleset, evidence]);
  const selected = errors[bIndex];
  const incident = selected && incidents[incidentIndexOf(incidents, bIndex)];
  const rate = pair.secondary.baseRate;
  const building = session?.status === "building" || session?.status === "not-captured";
  const available = evidence.status !== "empty";
  const fact = selected && available && !presentCause(causes.get(selected.id) ?? [], displayMode)
    ? localErrorFact(selected, events, ruleset, evidence) : undefined;
  const detail = selected && incident && (
    <Box sx={{ px: "18px", pb: "8px", fontSize: 12, color: REWIND_COLORS.textSecondary }}>
      <Box role="status" aria-label="B error details">
        {errorTypeLabel(selected)} · Map {splitErrorTime(selected.time).join("")}
        {rate > 0 && rate !== baseRate && <> · B {rate}× {splitErrorTime(selected.time / rate).join("")}</>}
        {fact && <Box>Reconstructed result · {fact.text}</Box>}
      </Box>
      {incident.errorIndices.length > 1 && <IncidentMembers incident={incident} errors={errors} causes={causes}
        displayMode={displayMode} primaryOnly={primaryOnly} selectedIndex={bIndex} announce baseRate={baseRate}
        onSelect={selectB} />}
    </Box>
  );
  return <IncidentsList side="B" selector={selector} detail={detail}
    status={!errors.length ? undefined : building ? "Analyzing B’s errors…" :
      !available ? "Showing B’s replay events" : session?.status === "partial" ? "Partial analysis for B" : undefined}
    source={{ errors, incidents, selectedIndex: bIndex, causes, displayMode, listScrollTop: scroll, revealToken: reveal,
      selectIncident: index => {
        if (incidents[index]) selectB(incidents[index].leadIndex);
      } }} />;
}
