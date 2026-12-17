import { LibraryAnalysisWorkerServer } from "../../../../frontend/src/app/services/library/library-analysis-worker";
import { isAbsolute } from "path";
import { LibraryNativeBridge } from "./library-native-admission";
import { calculateLibraryAnalysis,createLibraryAnalysisWarmEngines } from "./library-performance-native";
import type { LibraryPerformanceSessionWorker } from "./library-performance-session-worker";
import { LibraryAnalysisUtilityJobs } from "./library-analysis-utility-jobs";
import { setImmediate } from "timers/promises";

interface ParentPort {
  on(event:"message",listener:(message:{data:unknown})=>void):void;
  postMessage(value:unknown):void;
}
const port=(process as NodeJS.Process&{parentPort?:ParentPort}).parentPort;
if(!port)throw new Error("Library analysis requires an Electron utility process");
const diagnosticType="hindsight-library-control-trace-v1",diagnostics=process.argv.includes("--"+diagnosticType);let diagnosticCount=0;
const diagnostic=(event:string,value?:unknown,at=Date.now())=>{
  if(!diagnostics||diagnosticCount>=10000)return;
  try {
    const observed:Record<string,unknown>={version:1,type:diagnosticType,event,at};
    if(value&&typeof value==="object"){
      const input=value as Record<string,unknown>;
      for(const key of ["sequence","requestId"])if(input[key]===null||Number.isSafeInteger(input[key])&&Number(input[key])>=0)observed[key]=input[key];
      for(const key of ["viewerDemand","userPaused","fasterProcessing"])if(typeof input[key]==="boolean")observed[key]=input[key];
      if(typeof input.state==="string"&&["idle","parked","superseded","released"].includes(input.state))observed.state=input.state;
    }
    diagnosticCount++;port.postMessage(observed);
  }catch{/* Optional observation cannot affect a worker result or control. */}
};
const native=new LibraryNativeBridge(value=>port.postMessage(value));
// One idle engine per engine mode, kept for this helper's later jobs: compact for the full-combo calculation, timeline for
// the timeline calculation (warm engines step 2, owner 2026-12-16; one per mode since the 17 December fix). The broker
// accounts for both and can always ask for them back.
const warm=createLibraryAnalysisWarmEngines(native);
let executable:string|undefined,started=false;
let timelineSession:Pick<LibraryPerformanceSessionWorker,"setHeld">|undefined,timelineHeld=false;
// A fresh worker server per job: a pooled helper serves jobs one after another, each numbering its messages from 1.
const jobs=new LibraryAnalysisUtilityJobs(value=>{
  const at=diagnostics?Date.now():0;port.postMessage(value);
  if(diagnostics&&(value as {type?:unknown}).type==="control")diagnostic("control-response-sent",value,at);
},reply=>new LibraryAnalysisWorkerServer(reply,undefined,(request,signal)=>{
  const path=executable;if(!path)throw new Error("Library timeline native helper is not configured");
  return calculateLibraryAnalysis(()=>path,native,request,signal,warm,session=>{
    timelineSession=session;
    return session?.setHeld(timelineHeld);
  });
},fasterProcessing=>fasterProcessing?setImmediate():new Promise<void>(resolve=>setTimeout(resolve,0)),held=>{
  timelineHeld=held;
  return timelineSession?.setHeld(held)??Promise.resolve();
}),native,()=>{timelineSession=undefined;timelineHeld=false;});
port.on("message",({data})=>{
  try{
    if(diagnostics){const type=(data as {type?:string}|null)?.type;if(type==="control"||type==="run"||type==="cancel")diagnostic(type+"-received",data);}
    if(native.receive(data))return;
    const message=data as {version?:number;type?:string;executable?:unknown};
    if(message?.type==="configure-native"){
      if(started||executable||message.version!==1||typeof message.executable!=="string"||message.executable.length>32768||!isAbsolute(message.executable))
        throw new Error("Invalid analysis native configuration");
      executable=message.executable;return;
    }
    if(message?.type==="run")started=true;
    void jobs.receive(data).catch(()=>process.exit(1));
  }catch{process.exit(1);}
});
if(diagnostics)diagnostic("entry-ready");
