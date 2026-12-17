import type { PerformanceRequest,PerformanceResponse } from "@rewind/osu-performance/protocol";
import { PerformanceWorker } from "../performance-worker";
import { LibraryNativeAdmission, LibraryNativeDrainError, LibraryNativePhase } from "./library-native-admission";
import { LibraryPerformanceSessionWorker, WARM_ENGINE_IDLE_MS, assertCompactMapRequest } from "./library-performance-session-worker";
import { LibraryWarmPerformanceEngine } from "./library-warm-performance-engine";
export { assertCompactMapRequest };

type Worker=Pick<PerformanceWorker,"calculate"|"cancel"|"disposeAndDrain">&Partial<Pick<PerformanceWorker,"hasReusableProcess">>;
/** An analysis helper's idle engine of one mode (step 2, owner 2026-12-16). */
export type LibraryWarmAnalysisEngine=LibraryWarmPerformanceEngine<Worker>;
/** One kept engine per engine mode in a Library analysis helper (step 2 fix, 17 December 2026). The engine runs full-combo
 * work in compact mode and timeline work in timeline mode, and replaces an idle engine of the other mode, so a holder
 * shared by both kinds would flip mode every job and never be reused. */
export interface LibraryAnalysisWarmEngines {readonly map:LibraryWarmAnalysisEngine;readonly timeline:LibraryWarmAnalysisEngine}
export function createLibraryAnalysisWarmEngines(native:{retireKept(phase?:LibraryNativePhase):Promise<void>}):LibraryAnalysisWarmEngines {
  return{map:new LibraryWarmPerformanceEngine<Worker>(()=>native.retireKept("map-performance")),
    timeline:new LibraryWarmPerformanceEngine<Worker>(()=>native.retireKept("timeline-performance"))};
}
/** The analysis helper's calculation: a bounded full-map request is the full-combo calculation, with the compact holder;
 * anything else is the timeline calculation, with the timeline holder. */
export function calculateLibraryAnalysis(executable:()=>string,admission:LibraryNativeAdmission,request:PerformanceRequest,signal:AbortSignal,
  warm:LibraryAnalysisWarmEngines,onSession?:(session:Pick<LibraryPerformanceSessionWorker,"setHeld">|undefined)=>void|Promise<void>,
  create?:(executable:()=>string)=>Worker):Promise<PerformanceResponse> {
  return request.calculations.every(calculation=>calculation.scope==="full-map")
    ?calculateLibraryPerformance(executable,admission,request,signal,create,warm.map)
    :calculateLibraryTimeline(executable,admission,request,signal,create,onSession,warm.timeline);
}
/** One independent library helper per compact phase. The viewer's PerformanceWorker is never touched.
 * Native permit release follows actual helper close, including on abort or malformed response. */
export async function calculateLibraryPerformance(executable:()=>string,admission:LibraryNativeAdmission,request:PerformanceRequest,
  signal?:AbortSignal,create:(executable:()=>string)=>Worker=path=>new PerformanceWorker(path,{background:true}),warm?:LibraryWarmAnalysisEngine):Promise<PerformanceResponse> {
  assertCompactMapRequest(request);
  return calculateOwned(executable,admission,"map-performance",request,signal,create,warm);
}
/** S retains every prefix. Size failure never silently downsamples away a possible peak. */
export async function calculateLibraryTimeline(executable:()=>string,admission:LibraryNativeAdmission,request:PerformanceRequest,
  signal:AbortSignal=new AbortController().signal,create?:(executable:()=>string)=>Worker,
  onSession?:(session:Pick<LibraryPerformanceSessionWorker,"setHeld">|undefined)=>void|Promise<void>,warm?:LibraryWarmAnalysisEngine):Promise<PerformanceResponse> {
  signal.throwIfAborted();
  const session=new LibraryPerformanceSessionWorker(executable,admission,request?.beatmap,signal,create,"timeline-performance",warm);
  try{
    await onSession?.(session);
    return await session.calculate(request);
  }finally{
    try{await session.close();}finally{await onSession?.(undefined);}
  }
}
const drained=async(drain:()=>Promise<void>)=>{
  try{await drain();}
  catch(error){throw new LibraryNativeDrainError(error instanceof Error?error.message:"Performance helper exit not confirmed");}
};
function calculateOwned(executable:()=>string,admission:LibraryNativeAdmission,phase:LibraryNativePhase,request:PerformanceRequest,
  signal:AbortSignal|undefined,create:(executable:()=>string)=>Worker,warm?:LibraryWarmAnalysisEngine):Promise<PerformanceResponse> {
  // With a holder the lease adopts: its grant transfers any kept engine to this lease, so every path below either keeps
  // that engine again or drains it before the lease releases.
  warm?.reserve();
  return admission.run(phase,async mapLease=>{
    if(signal?.aborted){if(warm)await drained(()=>warm.retire());signal.throwIfAborted();}
    let taken=warm?.take();
    // A kept engine that cannot take the next request exits before any replacement starts.
    if(warm&&!taken)await drained(()=>warm.retire());
    const worker=taken??=create(executable),abort=()=>worker.cancel(1);
    signal?.addEventListener("abort",abort,{once:true});let outcome:{response:PerformanceResponse}|{error:unknown};
    try {const pending=worker.calculate(1,request);if(signal?.aborted)abort();outcome={response:await pending};}
    catch(error){outcome={error};}finally {signal?.removeEventListener("abort",abort);}
    if(warm&&mapLease&&"response"in outcome&&outcome.response.ok&&!signal?.aborted&&worker.hasReusableProcess!==false){
      warm.put(worker);mapLease.keep(()=>warm.retire());warm.idle(WARM_ENGINE_IDLE_MS);
      return outcome.response;
    }
    await drained(()=>worker.disposeAndDrain());
    if("error"in outcome)throw outcome.error;
    signal?.throwIfAborted();return outcome.response;
  },signal,undefined,warm?{adopt:true}:undefined).finally(()=>warm?.unreserve());
}
