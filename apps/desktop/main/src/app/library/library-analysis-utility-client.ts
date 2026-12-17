import type { LibraryAnalysisWorkerPort } from "../../../../frontend/src/app/services/library/library-analysis-client";
import { LibraryAnalysisShutdownError } from "../../../../frontend/src/app/services/library/library-analysis-client";
import type { LibraryNativeBroker } from "./library-native-admission";
import { validateLibraryErrorStrip } from "../../../../shared/library-error-strip";

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
const keys=(value:Record<string,unknown>,allowed:string[])=>Object.keys(value).every(key=>allowed.includes(key));
const token=(value:unknown,max=128)=>typeof value==="string"&&value.length>0&&value.length<=max&&/^[a-zA-Z0-9_.:/+-]+$/.test(value);
/** Metric scalars admit 16Ki UTF-16 units (up to48Ki UTF-8 bytes), plus a64Ki ASCII
 * strip. A closed ticket/envelope fits the remaining16Ki of this128Ki transport cap. */
function boundedMetricResponse(value:Record<string,unknown>):boolean {
  if(value.version!==1||value.requestId!==1)return false;
  const ticket=value.ticket;
  if(!record(ticket)||!keys(ticket,["replayId","slot","stage","inputKey","producerVersion","generation","attempt"])||
    !token(ticket.replayId)||typeof ticket.slot!=="string"||!["numerical","timeline-pp","fc-pp"].includes(ticket.slot)||ticket.stage!=="S"||
    !token(ticket.inputKey,512)||!token(ticket.producerVersion)||!token(ticket.attempt)||
    !Number.isSafeInteger(ticket.generation)||(ticket.generation as number)<=0)return false;
  let metrics:unknown;
  if(value.type==="result"&&value.status==="complete"&&keys(value,["version","type","requestId","ticket","status","metrics"])||
    value.type==="numerical"&&keys(value,["version","type","requestId","ticket","metrics"]))metrics=value.metrics;
  else if((value.type==="timeline"||value.type==="fc")&&keys(value,["version","type","requestId","ticket","outcome"])&&
    record(value.outcome)&&keys(value.outcome,["metrics"]))metrics=value.outcome.metrics;
  else return false;
  if(!record(metrics)||!keys(metrics,["fields","provenance","errorStrip"])||!record(metrics.fields)||!record(metrics.provenance)||
    Object.keys(metrics.fields).length>32||Object.keys(metrics.provenance).length>24||
    JSON.stringify({fields:metrics.fields,provenance:metrics.provenance}).length>16384)return false;
  const scalar=(entry:unknown)=>typeof entry==="string"||typeof entry==="boolean"||typeof entry==="number"&&Number.isFinite(entry);
  if(!Object.values(metrics.provenance).every(entry=>entry===null||scalar(entry))||!Object.values(metrics.fields).every(entry=>
    record(entry)&&(entry.state==="known"?keys(entry,["state","value"])&&scalar(entry.value):
      typeof entry.state==="string"&&["unknown","not-applicable","error"].includes(entry.state)&&keys(entry,["state","reason"])&&typeof entry.reason==="string")))return false;
  if(metrics.errorStrip!==undefined)try{validateLibraryErrorStrip(metrics.errorStrip);}catch{return false;}
  return true;
}

interface Child {
  postMessage(value:unknown):void;
  on(event:"message",listener:(value:unknown)=>void):unknown;
  on(event:"exit",listener:(code:number)=>void):unknown;
  kill():boolean;
}
type Peer=ReturnType<LibraryNativeBroker["attach"]>;
interface Job {message(value:Record<string,unknown>):void;terminal():void;stopped(code:number):void;error(message:string):void}
/** One analysis utility process and its broker peer. A pooled helper serves jobs one after another (warm engines step 2,
 * owner 2026-12-16): the process, peer, one-time native configuration and exit belong here, everything per job to its port. */
interface Helper {
  readonly child:Child;readonly peer?:Peer;readonly nativeExecutable?:string;readonly exit:Promise<void>;
  exited:boolean;exitCode:number|"unknown";configured:boolean;killFailure?:unknown;
  job?:Job;recycleReply?:(ok:boolean)=>void;onExit?:()=>void;
  kill():void;
}
function createHelper(spawn:()=>Child,options?:{nativeBroker:LibraryNativeBroker;nativeExecutable:string}):Helper {
  const child=spawn();let finished!:()=>void;
  // eslint-disable-next-line prefer-const -- assigned once below; the peer's sender reads it later
  let helper!:Helper;
  const peer=options?.nativeBroker.attach(value=>{if(!helper.exited)child.postMessage(value);});
  helper={child,peer,nativeExecutable:options?.nativeExecutable,exit:new Promise<void>(resolve=>{finished=resolve;}),exited:false,exitCode:"unknown",configured:false,
    kill:()=>{if(!helper.exited)try{if(!child.kill())helper.killFailure=new Error("Library analysis termination was not accepted");}catch(failure){helper.killFailure=failure;}}};
  child.on("message",value=>{
    if(helper.exited)return;
    try {
      if(!record(value))throw new Error("Invalid library analysis utility response");
      const bytes=Buffer.byteLength(JSON.stringify(value));
      if(bytes>24*1024&&(bytes>128*1024||!boundedMetricResponse(value)))throw new Error("Invalid library analysis utility response");
      // Broker messages route even with no job attached: an idle pooled helper still answers retire requests.
      if(peer&&typeof value.event==="string"&&value.event.startsWith("native-")){peer.receive(value);return;}
      if(value.version===1&&value.type==="recycled"&&typeof value.ok==="boolean"&&keys(value,["version","type","ok"])){
        const reply=helper.recycleReply;helper.recycleReply=undefined;reply?.(value.ok);return;
      }
      helper.job?.message(value);
    }catch(failure){
      const message=failure instanceof Error?failure.message:"Invalid library analysis utility response";
      // An idle helper has nobody to report to: an invalid message closes it, and its exit leaves the pool.
      if(helper.job)helper.job.error(message);else helper.kill();
    }
  });
  child.on("exit",code=>{
    helper.exited=true;helper.exitCode=Number.isSafeInteger(code)?code:"unknown";peer?.disconnected();
    const reply=helper.recycleReply;helper.recycleReply=undefined;reply?.(false);
    helper.job?.terminal();finished();helper.job?.stopped(code);helper.onExit?.();
  });
  return helper;
}
/** Hosts the existing numerical worker protocol outside renderer lifetimes. No SQLite, source
 * paths or viewer managers enter this utility; bounded prepared bytes arrive on its owned port.
 * recycle, when given, may return the helper to its pool instead of closing it. */
function attachJob(helper:Helper,recycle?:(detach:()=>void)=>Promise<boolean>):LibraryAnalysisWorkerPort {
  const {child,peer}=helper;
  let terminal!:()=>void;const terminalResult=new Promise<void>(resolve=>{terminal=resolve;});
  let running=false,completed=false,retiring=false,closing:Promise<void>|undefined;
  let terminalStatus:"complete"|"error"|"cancelled"|undefined;
  const controls=new Map<number,Promise<void>>();
  const error=(message:string)=>port.onerror?.({message,preventDefault:()=>undefined} as ErrorEvent);
  const job:Job={
    message:value=>{
      const message=value as {version?:number;type?:string;requestId?:number;status?:string;sequence?:number};
      if(message.version===1&&message.type==="result"&&message.requestId===1&&["complete","error","cancelled"].includes(message.status??"")){
        terminalStatus=message.status as "complete"|"error"|"cancelled";completed=true;terminal();
      }
      if(retiring)return;
      if(peer&&message.type==="control"&&typeof message.sequence==="number"){
        const drain=controls.get(message.sequence);if(!drain)return;controls.delete(message.sequence);
        void drain.then(()=>{if(!helper.exited&&!retiring)port.onmessage?.({data:value} as MessageEvent);},failure=>error(failure instanceof Error?failure.message:"Native yielding failed"));return;
      }
      port.onmessage?.({data:value} as MessageEvent);
    },
    terminal:()=>terminal(),
    stopped:code=>{if(!retiring)error(`Library analysis utility stopped (${code}); retry explicitly`);},
    error,
  };
  helper.job=job;
  const detach=()=>{if(helper.job===job)helper.job=undefined;};
  const close=():Promise<void>=>{
    if(peer&&!helper.exited){
      // Cancel computation first; its terminal response follows native disposal. Keep routing
      // broker messages while retiring, so a legitimate release cannot be lost before exit.
      const drained=peer.setHeld(true);void drained.catch(()=>undefined);
      let nativeDrain:"pending"|"confirmed"|"rejected"="pending",cancel:"not-required"|"sent"|"failed"="not-required";
      void drained.then(()=>{nativeDrain="confirmed";},()=>{nativeDrain="rejected";});
      const observation=()=>({terminal:terminalStatus??(helper.exited?"exit-only" as const:running?"pending" as const:"not-required" as const),nativeDrain,utilityExit:helper.exitCode,cancel});
      if(running&&!completed)try{child.postMessage({version:1,type:"cancel",requestId:1});cancel="sent";}catch(failure){cancel="failed";helper.killFailure=failure;}
      return (async()=>{
        let timer:ReturnType<typeof setTimeout>|undefined,timeoutFailure:LibraryAnalysisShutdownError|undefined;
        try{await Promise.race([Promise.all([running&&!completed?terminalResult:undefined,drained]),new Promise<never>((_,reject)=>{
          timer=setTimeout(()=>{timeoutFailure=new LibraryAnalysisShutdownError(observation());reject(timeoutFailure);},5000);
        })]);}catch(failure){helper.killFailure??=failure;}
        finally{clearTimeout(timer);helper.kill();}
        await helper.exit;timeoutFailure?.observeFinal(observation());if(helper.killFailure)throw helper.killFailure;
      })();
    }
    helper.kill();
    // Do not release a worker slot on an uncertain kill. Actual exit remains the ownership fence.
    return helper.exit.then(()=>{if(helper.killFailure)throw helper.killFailure;});
  };
  const port:LibraryAnalysisWorkerPort={onmessage:null,onerror:null,onmessageerror:null,
    postMessage:value=>{
      if(helper.exited||retiring)throw new Error("Library analysis utility is closed");
      // Defer configuration until the caller owns this port and can await failed-send cleanup. A pooled helper is
      // configured once, by its first job.
      if(helper.nativeExecutable!==undefined&&!helper.configured){child.postMessage({version:1,type:"configure-native",executable:helper.nativeExecutable});helper.configured=true;}
      const message=value as {type?:string;sequence?:number;viewerDemand?:boolean;userPaused?:boolean};
      if(peer&&message.type==="control"&&typeof message.sequence==="number"){
        if(controls.size>=32)throw new Error("Library native control queue is busy");
        const drained=peer.setHeld(message.viewerDemand===true||message.userPaused===true);
        void drained.catch(()=>undefined);controls.set(message.sequence,drained);
      }
      child.postMessage(value);
      if(message.type==="run")running=true;
    },
    terminate:()=>{
      if(closing)return closing;retiring=true;
      // A pooled helper serves the next job only after a complete result with no control outstanding, and only once
      // the helper confirms nothing from this job is left. Every other ending closes it as before.
      if(recycle&&peer&&!helper.exited&&terminalStatus==="complete"&&controls.size===0&&helper.killFailure===undefined)
        return closing=recycle(detach).then(ok=>ok?undefined:close(),()=>close());
      return closing=close();
    }};
  return port;
}
export function createLibraryAnalysisUtilityPort(spawn:()=>Child,options?:{nativeBroker:LibraryNativeBroker;nativeExecutable:string}):LibraryAnalysisWorkerPort {
  return attachJob(createHelper(spawn,options));
}
/** Ask the helper to drop everything from its last job; false on refusal, exit, send failure or no answer in 5 s. */
function requestRecycle(helper:Helper):Promise<boolean>{
  if(helper.exited||helper.recycleReply)return Promise.resolve(false);
  return new Promise(resolve=>{
    const answer=(ok:boolean)=>{clearTimeout(timer);resolve(ok);};
    const timer=setTimeout(()=>{if(helper.recycleReply===answer)helper.recycleReply=undefined;resolve(false);},5000);
    helper.recycleReply=answer;
    try{helper.child.postMessage({version:1,type:"recycle"});}catch{clearTimeout(timer);helper.recycleReply=undefined;resolve(false);}
  });
}
/** Close an idle helper: hold its peer so the broker retires any kept engine and confirms its exit, then kill. */
async function closeIdle(helper:Helper):Promise<void>{
  if(helper.exited)return;
  const drained=helper.peer?helper.peer.setHeld(true):Promise.resolve();
  let timer:ReturnType<typeof setTimeout>|undefined,failure:unknown;
  try{await Promise.race([drained,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Library analysis helper did not confirm native drainage within 5 seconds")),5000);})]);}
  catch(error){failure=error;}
  finally{clearTimeout(timer);helper.kill();}
  await helper.exit;
  if(helper.killFailure)throw helper.killFailure;
  if(failure)throw failure;
}
export interface LibraryAnalysisHelperPoolLimits {maxIdle?:number;maxJobs?:number;idleMs?:number}
interface PoolEntry {helper:Helper;jobs:number;timer?:ReturnType<typeof setTimeout>}
/** Reuses Library analysis helpers between timeline jobs, so the engine each keeps stays warm (warm engines step 2,
 * owner 2026-12-16). Limits as for pp helpers: 4 idle, most recently used first, 64 jobs or 30 s idle per helper. */
export class LibraryAnalysisHelperPool {
  private readonly idle:PoolEntry[]=[];
  private closed=false;
  /** Analysis paused or on battery (step 3, 17 December 2026): nothing returns to the pool while held. */
  private held=false;
  private readonly maxIdle:number;private readonly maxJobs:number;private readonly idleMs:number;
  constructor(private readonly spawn:()=>Child,private readonly options:{nativeBroker:LibraryNativeBroker;nativeExecutable:string},limits:LibraryAnalysisHelperPoolLimits={}){
    this.maxIdle=limits.maxIdle??4;this.maxJobs=limits.maxJobs??64;this.idleMs=limits.idleMs??30_000;
  }
  size():{idle:number}{return{idle:this.idle.length};}
  /** A port on the most recently recycled helper, or on a new one. */
  port():LibraryAnalysisWorkerPort{
    if(this.closed)throw new Error("Library analysis helper pool is closed");
    const entry=this.idle.pop()??{helper:createHelper(this.spawn,this.options),jobs:0};
    clearTimeout(entry.timer);entry.timer=undefined;entry.helper.onExit=()=>this.drop(entry);
    return attachJob(entry.helper,detach=>this.recycle(entry,detach));
  }
  /** Close every idle helper; each one retires its kept engine through the broker first. */
  async retireAll():Promise<void>{
    const entries=this.idle.splice(0);
    for(const entry of entries){clearTimeout(entry.timer);entry.timer=undefined;}
    const results=await Promise.allSettled(entries.map(entry=>closeIdle(entry.helper)));
    const failure=results.find(result=>result.status==="rejected");if(failure?.status==="rejected")throw failure.reason;
  }
  /** While held, a helper whose job ends closes instead of pooling; holding closes the idle helpers now, so no kept
   * engine outlives a pause or battery hold. */
  setHeld(held:boolean):Promise<void>{this.held=held;return held?this.retireAll():Promise.resolve();}
  /** No further ports. Idle helpers close now; busy ones close when their jobs end. */
  close():Promise<void>{this.closed=true;return this.retireAll();}
  private accepts(entry:PoolEntry):boolean{return!this.closed&&!this.held&&!entry.helper.exited&&entry.jobs<this.maxJobs&&this.idle.length<this.maxIdle;}
  private async recycle(entry:PoolEntry,detach:()=>void):Promise<boolean>{
    entry.jobs++;
    if(!this.accepts(entry))return false;
    const ok=await requestRecycle(entry.helper);
    // The pool may have closed, filled or been held, or the helper exited, while the answer was pending.
    if(!ok||!this.accepts(entry))return false;
    detach();
    entry.timer=setTimeout(()=>this.expire(entry),this.idleMs);entry.timer.unref?.();
    this.idle.push(entry);return true;
  }
  private drop(entry:PoolEntry):void{
    const index=this.idle.indexOf(entry);if(index<0)return;
    this.idle.splice(index,1);clearTimeout(entry.timer);entry.timer=undefined;
  }
  private expire(entry:PoolEntry):void{
    entry.timer=undefined;const index=this.idle.indexOf(entry);if(index<0)return;
    this.idle.splice(index,1);
    // An unconfirmed engine exit reaches the broker on its own (it poisons the latch), so nothing more is owed here.
    void closeIdle(entry.helper).catch(()=>undefined);
  }
}
