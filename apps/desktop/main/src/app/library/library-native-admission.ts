export type LibraryNativePhase="source-page"|"source-resolve"|"replay-decode"|"map-performance"|"timeline-performance"|"source-mutation";
export class LibraryNativeDrainError extends Error {readonly libraryNativeOwnershipUncertain=true;}
/** Call park only after the native map calculation is physically waiting for permission to continue. */
export interface LibraryNativeMapLease {park():Promise<void>;resume():Promise<void>;
  /** Map and timeline leases, before work returns: keep the idle engine outside any permit. The broker can ask for retire at any time. */
  keep(retire:()=>Promise<void>):void}
export interface LibraryNativeRunOptions {adopt?:true}
export interface LibraryNativeAdmission {
  run<T>(phase:LibraryNativePhase,work:(mapLease?:LibraryNativeMapLease)=>Promise<T>,signal?:AbortSignal,timelineCheckpoints?:true,options?:LibraryNativeRunOptions):Promise<T>;
  /** Retire this helper's kept engine of that phase (every kept engine when no phase is given), if any, and confirm its exit to the broker. */
  retireKept?(phase?:LibraryNativePhase):Promise<void>;
  /** True while a lease (any native process this helper owns) or a mutation span is open. */
  readonly busy?:boolean;
  runMutation?<T>(work:(signal:AbortSignal)=>Promise<T>,signal?:AbortSignal):Promise<T>;
  sourceResource?(operation:LibrarySourceResourceOperation,args:Record<string,unknown>):Promise<unknown>;
}
export type LibrarySourceResourceOperation="inspect-stable-deletion"|"prepare-stable-deletion"|"inspect-stable-stages"|"handoff-stable-stage"|"recover-stable-stages"|"discard-stable-stage"|"retire-stable-stage";
export const librarySourceResourceOperations=["inspect-stable-deletion","prepare-stable-deletion","inspect-stable-stages","handoff-stable-stage","recover-stable-stages","discard-stable-stage","retire-stable-stage"] as const;
export interface LibrarySourceMutationResources {run(operation:LibrarySourceResourceOperation,args:Record<string,unknown>,signal:AbortSignal):Promise<unknown>;close?():Promise<void>}
export interface LibrarySourceMutationAdmission {acquire(signal:AbortSignal):Promise<()=>Promise<void>>}
type Request={version:1;event:"native-request";id:number;phase:LibraryNativePhase;timelineCheckpoints?:true;adopt?:true}|
  {version:1;event:"native-retired";id:number;drained:boolean;error?:string}|{version:1;event:"native-cancel";id:number}|
  {version:1;event:"native-parked"|"native-resume";id:number;cycle:number}|
  {version:1;event:"native-resource";id:number;resourceId:number;operation:LibrarySourceResourceOperation;args:Record<string,unknown>}|
  {version:1;event:"native-release";id:number;drained:boolean;error?:string;kept?:true};
type Reply={version:1;nativeReply:number;state:"granted"|"cancelled"|"failed"|"revoked"|"resource"|"released"|"parked"|"resumed"|"retire";error?:string;ownershipUncertain?:true;resourceId?:number;data?:unknown;cycle?:number};
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
const id=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>0;
const phases=new Set(["source-page","source-resolve","replay-decode","map-performance","timeline-performance","source-mutation"]);
const sourcePhase=(phase:LibraryNativePhase)=>phase==="source-page"||phase==="source-resolve";
const checkpointPhase=(phase:LibraryNativePhase,timelineCheckpoints?:true)=>phase==="map-performance"||phase==="timeline-performance"&&timelineCheckpoints===true;
/** Phases whose engine may be kept idle and adopted later (map leases since step 1, timeline leases since step 2). */
const warmPhase=(phase:unknown)=>phase==="map-performance"||phase==="timeline-performance";
const message=(error:unknown)=>(error instanceof Error?error.message:"Native admission failed").slice(0,512);
interface Peer {send(value:Reply):void;priority:"analysis"|"artwork";held:boolean;closed:boolean;sequence:number;resourceSequence:number;retired:number;pending?:number;sourceMutation:boolean;
  /** Per phase, the lease id whose idle engine this helper keeps outside any permit: at most one engine per phase, because
   * the engine runs map and timeline work in different modes (step 2 fix, 17 December 2026). And the ids a retire request
   * was sent for. */
  kept:Map<LibraryNativePhase,number>;retireSent:Set<number>}
interface Waiting {peer:Peer;id:number;phase:LibraryNativePhase;timelineCheckpoints?:true;adopt?:true;map?:{cycle:number;state:"parked"|"resume-requested"|"running"}}
const parkedMap=(item:Waiting)=>!!item.map && item.map.state!=="running";
interface Mutation {item:Waiting;abort:AbortController;ready:boolean;granted:boolean;finishing:boolean;release?:()=>Promise<void>;resource?:Promise<void>}
export interface LibraryNativeEndpoint {receive(value:unknown):void;setHeld(value:boolean):Promise<void>;disconnected():void}

/** Main-owned helper admission. An uncertain native exit poisons the runtime's shared latch,
 * including replacement metadata owners; utility exit alone cannot establish helper drainage. */
export class LibraryNativeBroker {
  private held=false;private closed=false;private capacity:1|2|4=1;
  private readonly active=new Map<Peer,Waiting>();private readonly queued:Waiting[]=[];
  /** Peers keeping at least one idle engine. Kept engines use no capacity, but every drain, mutation and close waits for their confirmed exit. */
  private readonly keeping=new Set<Peer>();
  private readonly waiters:{peer?:Peer;allowParked:boolean;promise:Promise<void>;resolve():void;reject(error:Error):void}[]=[];
  private mutation?:Mutation;
  constructor(private readonly latch:{error?:Error}={},private readonly maximumQueued=8,private readonly mutationAdmission?:LibrarySourceMutationAdmission,private readonly mutationResources?:LibrarySourceMutationResources){}
  status(){const parked=[...this.active.values()].filter(parkedMap).length;
    return{active:this.active.size,queued:this.queued.length,held:this.held,error:this.latch.error?.message,...(parked?{parked}:{}),...(this.keeping.size?{kept:[...this.keeping].reduce((n,peer)=>n+peer.kept.size,0)}:{}),...(this.mutation?{sourceMutation:true}:{} )};}
  /** Trusted main policy only. Shrinking preserves existing ownership and gates subsequent grants. */
  setCapacity(value:1|2|4):void {
    if(![1,2,4].includes(value))throw new Error("Invalid library native capacity");
    this.capacity=value;this.pump();
  }
  attach(send:(value:Reply)=>void,priority:"analysis"|"artwork"="analysis",sourceMutation=false):LibraryNativeEndpoint {
    if(priority!=="analysis"&&priority!=="artwork")throw new Error("Invalid native peer priority");
    if(typeof sourceMutation!=="boolean"||sourceMutation&&(!this.mutationAdmission||priority!=="analysis"))throw new Error("Source mutation peer requires its main-owned admission policy");
    const peer:Peer={send,priority,held:false,closed:false,sequence:0,resourceSequence:0,retired:0,sourceMutation,kept:new Map(),retireSent:new Set()};
    return{receive:value=>this.receive(peer,value),setHeld:value=>{peer.held=value;if(value&&this.mutation?.item.peer===peer)this.revokeMutation("Metadata source owner is held");if(value)this.askRetire(peer);this.pump();return value?this.drain(peer,true):Promise.resolve();},
      disconnected:()=>{if(peer.closed)return;peer.closed=true;
        if(this.active.has(peer)||this.mutation?.item.peer===peer||peer.kept.size>0)this.poison(new Error("Native helper exit is unconfirmed after utility disconnected"));
        this.removeQueued(peer);this.pump();}};
  }
  setViewerDemand(value:boolean):Promise<void>{this.held=value;if(value){this.revokeMutation("Viewer requires source access");for(const peer of this.keeping)this.askRetire(peer);}this.pump();return value?this.drain(undefined,true):Promise.resolve();}
  /** Shutdown waits this span before retiring metadata, preserving its actual helper-exit owner. */
  async drainMutation():Promise<void>{if(this.mutation){this.revokeMutation("Source mutation is closing");await this.drain(this.mutation.item.peer);}if(this.latch.error)throw this.latch.error;}
  private revokeMutation(reason:string):void {
    const mutation=this.mutation;if(!mutation||mutation.abort.signal.aborted)return;
    mutation.abort.abort(new Error(reason));
    if(mutation.granted)this.send(mutation.item.peer,{version:1,nativeReply:mutation.item.id,state:"revoked",error:reason});
    else if(mutation.ready)void this.finishMutation(mutation,new Error(reason));
  }
  private send(peer:Peer,value:Reply){if(peer.closed)return;try{peer.send(value);}catch(error){this.poison(new Error("Native admission transport failed: "+message(error)));}}
  private poison(error:Error){
    const first=!this.latch.error;this.latch.error??=error;
    if(first){
      for(const item of this.active.values())if(checkpointPhase(item.phase,item.timelineCheckpoints))
        this.send(item.peer,{version:1,nativeReply:item.id,state:"failed",error:message(this.latch.error),ownershipUncertain:true});
    }
    for(const item of this.queued.splice(0))this.reject(item,this.latch.error);this.acknowledge();
  }
  private reject(item:Waiting,error:Error){item.peer.pending=undefined;item.peer.retired=item.id;this.send(item.peer,{version:1,nativeReply:item.id,state:"failed",error:message(error),
    ...(this.latch.error?{ownershipUncertain:true as const}:{})});}
  private removeQueued(peer:Peer){for(let index=this.queued.length-1;index>=0;index--)if(this.queued[index].peer===peer){this.queued.splice(index,1);peer.pending=undefined;}}
  private receive(peer:Peer,value:unknown):void {
    if(peer.closed)return;
    if(record(value)&&value.event==="native-resource"){this.resource(peer,value);return;}
    if(record(value)&&(value.event==="native-parked"||value.event==="native-resume")){this.mapTransition(peer,value);return;}
    if(record(value)&&value.event==="native-retired"){this.retired(peer,value);return;}
    if(!record(value)||value.version!==1||!id(value.id)||!Object.keys(value).every(key=>["version","event","id","phase","drained","error","timelineCheckpoints","adopt","kept"].includes(key))||
      ("adopt" in value&&(value.adopt!==true||value.event!=="native-request"||!warmPhase(value.phase)))||
      ("kept" in value&&(value.kept!==true||value.event!=="native-release"||value.drained!==true))||
      ("timelineCheckpoints" in value&&(value.timelineCheckpoints!==true||value.event!=="native-request"||value.phase!=="timeline-performance"))||
      !["native-request","native-cancel","native-release"].includes(String(value.event))){this.poison(new Error("Invalid native admission event"));return;}
    const request=value as Exclude<Request,{event:"native-resource"}|{cycle:number}>;
    if(request.event==="native-request"){
      if(!phases.has(request.phase)||request.id!==peer.sequence+1||peer.pending!==undefined){this.poison(new Error("Invalid native acquisition sequence"));return;}
      peer.sequence=request.id;peer.pending=request.id;const item:Waiting={peer,id:request.id,phase:request.phase,timelineCheckpoints:request.timelineCheckpoints,...(request.adopt?{adopt:true as const}:{})};
      if(request.phase==="source-mutation"&&(!peer.sourceMutation||!this.mutationAdmission||this.held||peer.held)){
        this.reject(item,new Error("Source mutation admission is unavailable or viewer-owned"));return;
      }
      if(this.latch.error||this.closed||this.queued.length>=this.maximumQueued){this.reject(item,this.latch.error??new Error(this.closed?"Native admission closed":"Native admission queue is busy"));return;}
      this.queued.push(item);this.pump();return;
    }
    if(request.id===peer.retired)return;
    if(request.id!==peer.pending){this.poison(new Error("Stale native lease transition"));return;}
    const mutation=this.mutation;
    if(mutation?.item.peer===peer&&mutation.item.id===request.id){
      if(request.event==="native-cancel"){
        if(mutation.resource){this.poison(new Error("Source mutation cancelled before resource worker drainage"));return;}
        mutation.abort.abort(new Error("Source mutation acquisition cancelled"));
        if(mutation.ready)void this.finishMutation(mutation,mutation.abort.signal.reason);return;
      }
      if(request.event!=="native-release"||!mutation.granted||typeof request.drained!=="boolean"){
        this.poison(new Error("Invalid source mutation lease release"));return;
      }
      if(!request.drained){this.poison(new Error("Source mutation helper drainage unconfirmed: "+String(request.error??"unknown failure").slice(0,512)));return;}
      if(mutation.resource){this.poison(new Error("Source mutation released before resource worker drainage"));return;}
      void this.finishMutation(mutation);return;
    }
    if(request.event==="native-release"){
      const owned=this.active.get(peer);
      if(owned?.id!==request.id||typeof request.drained!=="boolean"||request.kept&&(!warmPhase(owned.phase)||peer.kept.has(owned.phase))){
        this.poison(new Error("Invalid native lease release"));return;}
      if(!request.drained){this.poison(new Error("Native helper drainage unconfirmed: "+String(request.error??"unknown failure").slice(0,512)));return;}
    }
    if(request.event==="native-cancel"&&this.active.get(peer)?.map){this.poison(new Error("Cannot cancel an owned native map lease before actual release"));return;}
    // Cancel is sent only while the utility still awaits its grant. Ordered messages ensure a
    // grant/cancel race cannot start a helper; a late duplicate unused release is harmless.
    const releasedPhase=this.active.get(peer)?.phase;
    this.removeQueued(peer);this.active.delete(peer);peer.pending=undefined;peer.retired=request.id;
    if(request.event==="native-release"&&request.kept&&releasedPhase){
      peer.kept.set(releasedPhase,request.id);this.keeping.add(peer);
      // A hold, mutation or close that began while the lease ran must still retire the engine it kept.
      if(this.held||peer.held||this.closed||this.mutation||this.queued.some(item=>item.phase==="source-mutation"))this.askRetire(peer);
    }
    if(request.event==="native-cancel")this.send(peer,{version:1,nativeReply:request.id,state:"cancelled"});
    this.acknowledge();this.pump();
  }
  private retired(peer:Peer,value:Record<string,unknown>):void {
    if(value.version!==1||!id(value.id)||typeof value.drained!=="boolean"||value.error!==undefined&&typeof value.error!=="string"||
      !Object.keys(value).every(key=>["version","event","id","drained","error"].includes(key))){this.poison(new Error("Invalid native engine retirement"));return;}
    if(!value.drained){this.poison(new Error("Native helper drainage unconfirmed: "+String(value.error??"unknown failure").slice(0,512)));return;}
    // A retirement that crossed an adopting grant names an engine that is already accounted for.
    // An outstanding retire request is answered either way, so a stale one can never hold back an adopting grant.
    peer.retireSent.delete(value.id);
    const phase=[...peer.kept].find(([,kept])=>kept===value.id)?.[0];if(phase===undefined)return;
    peer.kept.delete(phase);if(!peer.kept.size)this.keeping.delete(peer);this.acknowledge();this.pump();
  }
  private askRetire(peer:Peer):void {
    if(peer.closed)return;
    for(const kept of peer.kept.values())if(!peer.retireSent.has(kept)){peer.retireSent.add(kept);this.send(peer,{version:1,nativeReply:kept,state:"retire"});}
  }
  private mapTransition(peer:Peer,value:Record<string,unknown>):void {
    if(value.version!==1||!id(value.id)||!id(value.cycle)||!Object.keys(value).every(key=>["version","event","id","cycle"].includes(key))){
      this.poison(new Error("Invalid native map transition"));return;
    }
    if(value.id<=peer.retired)return;
    const item=this.active.get(peer);
    if(!item||!checkpointPhase(item.phase,item.timelineCheckpoints)||item.id!==value.id){this.poison(new Error("Native map transition requires its active map lease"));return;}
    const cycle=value.cycle,prior=item.map;
    if(prior&&cycle<prior.cycle)return;
    if(this.latch.error||this.closed){
      this.send(peer,{version:1,nativeReply:item.id,state:"failed",cycle,error:this.latch.error?.message??"Native admission closed",...(this.latch.error?{ownershipUncertain:true}:{})});return;
    }
    if(value.event==="native-parked"&&cycle===(prior?.cycle??0)+1){
      item.map={cycle,state:"parked"};
      this.send(peer,{version:1,nativeReply:item.id,state:"parked",cycle});
      this.acknowledge();this.pump();return;
    }
    if(!prior||cycle!==prior.cycle){this.poison(new Error("Invalid native map park cycle"));return;}
    if(value.event==="native-resume"&&prior.state==="parked"){prior.state="resume-requested";this.pump();}
  }
  private resource(peer:Peer,value:Record<string,unknown>):void {
    const mutation=this.mutation;
    if(value.version!==1||!id(value.id)||!id(value.resourceId)||!record(value.args)||
      !Object.keys(value).every(key=>["version","event","id","resourceId","operation","args"].includes(key))||Buffer.byteLength(JSON.stringify(value))>256*1024||
      !(librarySourceResourceOperations as readonly string[]).includes(String(value.operation))||!peer.sourceMutation||!this.mutationResources||
      !mutation?.granted||mutation.item.peer!==peer||mutation.item.id!==value.id||mutation.resource||value.resourceId!==peer.resourceSequence+1){
      this.poison(new Error("Invalid source mutation resource request"));return;
    }
    peer.resourceSequence=Number(value.resourceId);
    const respond=(data?:unknown,error?:unknown)=>{
      mutation.resource=undefined;
      const uncertain=error instanceof LibraryNativeDrainError;if(uncertain)this.poison(error);
      this.send(peer,{version:1,nativeReply:mutation.item.id,state:"resource",resourceId:peer.resourceSequence,
        ...(error?{error:message(error),...(uncertain?{ownershipUncertain:true as const}:{})}:{data})});
    };
    mutation.resource=Promise.resolve().then(()=>{
      mutation.abort.signal.throwIfAborted();
      return this.mutationResources?.run(value.operation as LibrarySourceResourceOperation,value.args as Record<string,unknown>,mutation.abort.signal);
    }).then(data=>{if(Buffer.byteLength(JSON.stringify(data)??"null")>1024*1024)throw new Error("Source resource reply exceeds its limit");respond(data);},error=>respond(undefined,error)).catch(error=>respond(undefined,error));
  }
  private pump(){
    if(this.mutation){
      const mutation=this.mutation;
      for(const peer of this.keeping)this.askRetire(peer);
      if(mutation.ready&&!mutation.granted&&!mutation.finishing&&!mutation.abort.signal.aborted&&!mutation.item.peer.held&&!this.closed&&!this.held&&!this.latch.error&&this.active.size===0&&this.keeping.size===0){
        mutation.granted=true;this.active.set(mutation.item.peer,mutation.item);
        this.send(mutation.item.peer,{version:1,nativeReply:mutation.item.id,state:"granted"});
      }
      return;
    }
    if(!this.closed&&!this.held&&!this.latch.error){
      const index=this.queued.findIndex(item=>item.phase==="source-mutation"&&!item.peer.held&&!item.peer.closed);
      if(index>=0){this.beginMutation(this.queued.splice(index,1)[0]);return;}
      // Parked processes still own their physical slots. A reduced capacity
      // also limits how many already-owned maps may return to execution.
      let running=this.active.size-[...this.active.values()].filter(parkedMap).length;
      for(const item of this.active.values()){
        if(running>=this.capacity)break;
        if(item.map?.state!=="resume-requested"||item.peer.held||item.peer.closed)continue;
        item.map.state="running";running++;
        this.send(item.peer,{version:1,nativeReply:item.id,state:"resumed",cycle:item.map.cycle});
        if(this.closed||this.held||this.latch.error||this.mutation)return;
      }
    }
    while(!this.closed&&!this.held&&!this.latch.error&&this.active.size<this.capacity){
      // Keep source/Realm readers serialized; pipe-only decode/calculation helpers may overlap.
      const sourceActive=[...this.active.values()].some(item=>sourcePhase(item.phase));
      // An adopting request waits for an outstanding retire, so a retire and a grant never cross.
      const eligible=(item:Waiting)=>!item.peer.held&&!item.peer.closed&&!(sourceActive&&sourcePhase(item.phase))&&!(item.adopt&&item.peer.retireSent.size>0);
      // Main-owned passive peers may use the next free slot; active ownership and
      // all viewer/source/capacity gates remain unchanged. FIFO within each class.
      let index=this.queued.findIndex(item=>eligible(item)&&item.peer.priority==="artwork");
      if(index<0)index=this.queued.findIndex(eligible);if(index<0)return;
      const item=this.queued.splice(index,1)[0];this.active.set(item.peer,item);
      // An adopting grant takes only the kept engine of its own phase; an engine of the other mode stays kept.
      if(item.adopt&&item.peer.kept.has(item.phase)){item.peer.kept.delete(item.phase);if(!item.peer.kept.size)this.keeping.delete(item.peer);}
      this.send(item.peer,{version:1,nativeReply:item.id,state:"granted"});
    }
  }
  private beginMutation(item:Waiting):void {
    const mutation:Mutation={item,abort:new AbortController(),ready:false,granted:false,finishing:false};this.mutation=mutation;
    // Admission's synchronous prefix fences foreground/background starts before any await.
    let acquired:Promise<()=>Promise<void>>;
    try{if(!this.mutationAdmission)throw new Error("Source mutation admission is unavailable");acquired=this.mutationAdmission.acquire(mutation.abort.signal);}catch(error){acquired=Promise.reject(error);}
    void acquired.then(release=>{
      mutation.release=release;
      if(mutation.abort.signal.aborted||this.closed||this.held||this.latch.error||item.peer.closed)
        return this.finishMutation(mutation,mutation.abort.signal.reason??this.latch.error??new Error("Source mutation acquisition retired"));
      mutation.ready=true;this.pump();return undefined;
    }).catch(error=>{if(error instanceof LibraryNativeDrainError)this.poison(error);return this.finishMutation(mutation,error);});
  }
  private async finishMutation(mutation:Mutation,error?:unknown):Promise<void> {
    if(mutation.finishing||this.mutation!==mutation)return;mutation.finishing=true;
    try{await this.mutationResources?.close?.();await mutation.release?.();}
    catch(failure){const error=new LibraryNativeDrainError("Source mutation owner did not release: "+message(failure));this.poison(error);
      this.send(mutation.item.peer,{version:1,nativeReply:mutation.item.id,state:"failed",error:error.message,ownershipUncertain:true});return;}
    const {item}=mutation;this.active.delete(item.peer);item.peer.pending=undefined;item.peer.retired=item.id;this.mutation=undefined;
    if(!mutation.granted)this.send(item.peer,{version:1,nativeReply:item.id,state:mutation.abort.signal.aborted?"cancelled":"failed",error:message(error)});
    else this.send(item.peer,{version:1,nativeReply:item.id,state:"released"});
    this.acknowledge();this.pump();
  }
  private drained(peer:Peer|undefined,allowParked:boolean):boolean {
    const owned=[...this.active.values()].some(item=>(!peer||item.peer===peer)&&(!allowParked||!parkedMap(item)))||
      [...this.keeping].some(keeper=>!peer||keeper===peer);
    return !owned&&(!this.mutation||peer!==undefined&&this.mutation.item.peer!==peer);
  }
  private drain(peer?:Peer,allowParked=false):Promise<void>{
    if(this.latch.error)return Promise.reject(this.latch.error);
    if(this.drained(peer,allowParked))return Promise.resolve();
    const existing=this.waiters.find(waiter=>waiter.peer===peer&&waiter.allowParked===allowParked);if(existing)return existing.promise;
    if(this.waiters.length>=32)return Promise.reject(new Error("Native drain acknowledgements are busy"));
    let resolve!:()=>void,reject!:(error:Error)=>void;
    const promise=new Promise<void>((done,fail)=>{resolve=done;reject=fail;});this.waiters.push({peer,allowParked,promise,resolve,reject});return promise;
  }
  private acknowledge(){for(let index=this.waiters.length-1;index>=0;index--){const waiter=this.waiters[index];
    if(this.latch.error||this.drained(waiter.peer,waiter.allowParked)){this.waiters.splice(index,1);if(this.latch.error)waiter.reject(this.latch.error);else waiter.resolve();}}}
  close():Promise<void>{
    this.closed=true;
    const error=new Error("Native admission closed");
    for(const item of this.active.values())if(item.map?.state==="resume-requested")
      this.send(item.peer,{version:1,nativeReply:item.id,state:"failed",cycle:item.map.cycle,error:error.message});
    this.revokeMutation(error.message);
    for(const item of this.queued.splice(0))this.reject(item,error);
    for(const peer of this.keeping)this.askRetire(peer);
    return this.drain();
  }
}

function mapAcknowledgement() {
  let resolve!:()=>void,reject!:(error:Error)=>void;
  const promise=new Promise<void>((done,fail)=>{resolve=done;reject=fail;});
  return {promise,resolve,reject};
}
interface MapLeaseState {
  id:number;cycle:number;state:"running"|"parked"|"resume-requested";error?:Error;
  parkAck?:ReturnType<typeof mapAcknowledgement>;resumeAck?:ReturnType<typeof mapAcknowledgement>;
}
/** Utility-owned serial admission. Only an already held metadata mutation span may request
 * bounded Stable metadata/staging work; main rebinds its source/app authority. No DB/replay bytes. */
export class LibraryNativeBridge implements LibraryNativeAdmission {
  private sequence=0;private closed=false;private pending?:{id:number;resolve():void;reject(error:Error):void;signal?:AbortSignal;cancelled:boolean};
  private running=false;
  private map?:MapLeaseState;
  private mutation?:{id:number;abort:AbortController};
  private resourceSequence=0;private resourcePending?:{id:number;resolve(value:unknown):void;reject(error:Error):void};
  private releasePending?:{id:number;resolve():void;reject(error:Error):void};
  /** One kept engine per phase (step 2 fix, 17 December 2026). */
  private readonly keptEngines=new Map<LibraryNativePhase,{id:number;retire:()=>Promise<void>;retiring?:Promise<void>}>();
  constructor(private readonly send:(value:Request)=>void){}
  /** True while this helper keeps an idle engine outside any permit. */
  get kept():boolean{return this.keptEngines.size>0;}
  get busy():boolean{return this.running||!!this.mutation;}
  receive(value:unknown):boolean {
    if(!record(value)||!("nativeReply"in value))return false;
    if("cycle"in value||value.state==="parked"||value.state==="resumed"){this.receiveMap(value);return true;}
    if(value.state==="retire"){
      if(value.version!==1||!id(value.nativeReply)||!Object.keys(value).every(key=>["version","nativeReply","state"].includes(key)))throw new Error("Invalid native retire request");
      // Failures are reported to the broker by retireKept itself.
      const phase=[...this.keptEngines].find(([,record])=>record.id===value.nativeReply)?.[0];
      if(phase!==undefined)void this.retireKept(phase).catch(()=>undefined);
      return true;
    }
    if(value.state==="resource"){
      if(value.version!==1||value.nativeReply!==this.mutation?.id||!id(value.resourceId)||!this.resourcePending||this.resourcePending.id!==value.resourceId||
        !Object.keys(value).every(key=>["version","nativeReply","state","resourceId","data","error","ownershipUncertain"].includes(key))||
        value.error!==undefined&&typeof value.error!=="string"||value.ownershipUncertain!==undefined&&(value.ownershipUncertain!==true||typeof value.error!=="string")||
        Buffer.byteLength(JSON.stringify(value))>1024*1024+2048)throw new Error("Invalid source resource reply");
      const pending=this.resourcePending;this.resourcePending=undefined;
      if(value.error!==undefined)pending.reject(value.ownershipUncertain?new LibraryNativeDrainError(String(value.error)):new Error(String(value.error)));else pending.resolve(value.data);return true;
    }
    if(value.version!==1||!id(value.nativeReply)||!["granted","cancelled","failed","revoked","released"].includes(String(value.state))||
      (value.ownershipUncertain!==undefined&&(value.ownershipUncertain!==true||value.state!=="failed"))||
      !Object.keys(value).every(key=>["version","nativeReply","state","error","ownershipUncertain"].includes(key)))throw new Error("Invalid native admission reply");
    if(value.state==="failed"&&value.ownershipUncertain&&this.map?.id===value.nativeReply){
      this.failMap(this.map,new LibraryNativeDrainError(String(value.error??"Native map ownership unconfirmed")));return true;
    }
    if(value.state==="revoked"){
      if(this.mutation?.id===value.nativeReply)this.mutation.abort.abort(new Error(String(value.error??"Source mutation revoked")));
      else if(Number(value.nativeReply)>this.sequence)throw new Error("Future source mutation revocation");
      return true;
    }
    if(this.releasePending?.id===value.nativeReply){const releasing=this.releasePending;
      if(value.state!=="released"&&value.state!=="failed")throw new Error("Invalid source release acknowledgement");this.releasePending=undefined;
      if(value.state==="released")releasing.resolve();else releasing.reject(new LibraryNativeDrainError(String(value.error??"Source release unconfirmed")));return true;}
    const pending=this.pending;if(!pending||pending.id!==value.nativeReply){if(Number(value.nativeReply)<=this.sequence)return true;throw new Error("Future native admission reply");}
    this.pending=undefined;
    if(value.state==="granted"&&!pending.cancelled&&!this.closed&&!pending.signal?.aborted)pending.resolve();
    else{
      if(value.state==="granted")this.send({version:1,event:"native-release",id:pending.id,drained:true});
      const reason=String(value.error??"Native admission disconnected or cancelled");
      pending.reject(pending.signal?.reason instanceof Error?pending.signal.reason:
        value.ownershipUncertain?new LibraryNativeDrainError(reason):new Error(reason));
    }return true;
  }
  private receiveMap(value:Record<string,unknown>):void{
    if(value.version!==1||!id(value.nativeReply)||!id(value.cycle)||!["parked","resumed","failed"].includes(String(value.state))||
      !Object.keys(value).every(key=>["version","nativeReply","state","cycle","error","ownershipUncertain"].includes(key))||
      (value.state==="failed"?typeof value.error!=="string":value.error!==undefined)||
      (value.ownershipUncertain!==undefined&&(value.state!=="failed"||value.ownershipUncertain!==true)))throw new Error("Invalid native map reply");
    const map=this.map;
    if(!map||map.id!==value.nativeReply){
      if(value.nativeReply<=this.sequence)return;
      throw new Error("Future native map reply");
    }
    if(value.cycle<map.cycle||map.error)return;
    if(value.cycle!==map.cycle)throw new Error("Future native map park cycle");
    if(value.state==="failed"){
      this.failMap(map,value.ownershipUncertain?new LibraryNativeDrainError(String(value.error)):new Error(String(value.error)));return;
    }
    if(value.state==="parked"){map.parkAck?.resolve();map.parkAck=undefined;return;}
    if(map.state==="running")return;
    if(map.state!=="resume-requested"||!map.resumeAck||map.parkAck)throw new Error("Unexpected native map execution grant");
    map.state="running";map.resumeAck.resolve();map.resumeAck=undefined;
  }
  private failMap(map:MapLeaseState,error:Error):void {
    map.error??=error;
    map.parkAck?.reject(map.error);map.parkAck=undefined;
    map.resumeAck?.reject(map.error);map.resumeAck=undefined;
  }
  private mapAction(map:MapLeaseState,action:"park"|"resume"):Promise<void> {
    if(map.error||this.map!==map||this.closed)return Promise.reject(map.error??new Error("Native map lease is no longer active"));
    let ack:ReturnType<typeof mapAcknowledgement>;
    if(action==="park"){
      if(map.state==="parked")return map.parkAck?.promise??Promise.resolve();
      // The helper can still be stopped at the same physical checkpoint while
      // an old execution grant is in flight. Supersede that grant before GO.
      map.state="parked";map.cycle++;ack=map.parkAck??=mapAcknowledgement();
    }else{
      if(map.state==="running")return Promise.resolve();
      if(map.state==="resume-requested"&&map.resumeAck)return map.resumeAck.promise;
      map.state="resume-requested";ack=map.resumeAck??=mapAcknowledgement();
    }
    try{this.send({version:1,event:action==="park"?"native-parked":"native-resume",id:map.id,cycle:map.cycle});}
    catch(error){this.failMap(map,new LibraryNativeDrainError("Native map transport failed: "+message(error)));}
    return ack.promise;
  }
  /** Retire the kept engine of that phase (every kept engine when no phase is given), each once, and report its exit
   * (or the failure to confirm it) to the broker. */
  async retireKept(phase?:LibraryNativePhase):Promise<void>{
    const phases=phase===undefined?[...this.keptEngines.keys()]:[phase];
    const results=await Promise.allSettled(phases.map(each=>this.retireKeptPhase(each)));
    const failure=results.find(result=>result.status==="rejected");if(failure?.status==="rejected")throw failure.reason;
  }
  private retireKeptPhase(phase:LibraryNativePhase):Promise<void>{
    const record=this.keptEngines.get(phase);if(!record)return Promise.resolve();
    return record.retiring??=(async()=>{
      try{await record.retire();}
      catch(error){
        if(this.keptEngines.get(phase)===record)this.keptEngines.delete(phase);
        this.send({version:1,event:"native-retired",id:record.id,drained:false,error:message(error)});
        throw error instanceof LibraryNativeDrainError?error:new LibraryNativeDrainError(message(error));
      }
      if(this.keptEngines.get(phase)===record)this.keptEngines.delete(phase);
      this.send({version:1,event:"native-retired",id:record.id,drained:true});
    })();
  }
  async run<T>(phase:LibraryNativePhase,work:(mapLease?:LibraryNativeMapLease)=>Promise<T>,signal?:AbortSignal,timelineCheckpoints?:true,options?:LibraryNativeRunOptions):Promise<T>{
    if(phase==="source-mutation"&&this.mutation?.id!==this.sequence+1)throw new Error("Use the revocable source mutation span");
    if(options?.adopt&&!warmPhase(phase))throw new Error("Only calculation leases may adopt a kept engine");
    if(timelineCheckpoints&&phase!=="timeline-performance")throw new Error("Invalid timeline checkpoint ownership");
    signal?.throwIfAborted();if(this.closed||this.running)throw new Error("Native admission closed or busy");this.running=true;
    const current=++this.sequence;
    const abort=()=>{if(this.pending?.id===current&&!this.pending.cancelled){this.pending.cancelled=true;this.send({version:1,event:"native-cancel",id:current});}};
    try{
      await new Promise<void>((resolve,reject)=>{this.pending={id:current,resolve,reject,signal,cancelled:false};signal?.addEventListener("abort",abort,{once:true});
        this.send({version:1,event:"native-request",id:current,phase,...(timelineCheckpoints?{timelineCheckpoints}:{}),...(options?.adopt?{adopt:true as const}:{})});if(signal?.aborted)abort();});
      // Granted: an adopted engine now belongs to this lease (or was already retired).
      if(options?.adopt)this.keptEngines.delete(phase);
      let uncertain=false,keep:(()=>Promise<void>)|undefined,succeeded=false;
      try{
        signal?.throwIfAborted();if(this.closed)throw new Error("Native admission closed");
        if(!checkpointPhase(phase,timelineCheckpoints))return await work();
        const map:MapLeaseState={id:current,cycle:0,state:"running"};this.map=map;
        const result=await work({park:()=>this.mapAction(map,"park"),resume:()=>this.mapAction(map,"resume"),keep:retire=>{
          if(!warmPhase(phase))throw new Error("Only calculation leases may keep an engine");
          // One engine per phase: a lease that did not adopt the kept one cannot keep another.
          if(this.keptEngines.has(phase))throw new Error("This helper already keeps an engine of this kind");
          keep=retire;
        }});
        succeeded=true;return result;
      }
      catch(caught){
        let error=caught;
        // A work that kept its engine and then failed still owns that engine: drain it inside this lease.
        if(keep){const retire=keep;keep=undefined;try{await retire();}catch(failure){error=failure instanceof LibraryNativeDrainError?failure:new LibraryNativeDrainError(message(failure));}}
        uncertain=error instanceof LibraryNativeDrainError;if(uncertain)this.send({version:1,event:"native-release",id:current,drained:false,error:message(error)});throw error;}
      finally{
        if(this.map?.id===current){this.failMap(this.map,new Error("Native map lease ended"));this.map=undefined;}
        if(!uncertain){
        if(phase==="source-mutation")await new Promise<void>((resolve,reject)=>{this.releasePending={id:current,resolve,reject};
          try{this.send({version:1,event:"native-release",id:current,drained:true});}catch(error){this.releasePending=undefined;reject(new LibraryNativeDrainError("Source release transport failed: "+message(error)));}});
        else if(keep&&succeeded){this.send({version:1,event:"native-release",id:current,drained:true,kept:true});this.keptEngines.set(phase,{id:current,retire:keep});}
        else this.send({version:1,event:"native-release",id:current,drained:true});}}
    }finally{signal?.removeEventListener("abort",abort);this.running=false;}
  }
  async runMutation<T>(work:(signal:AbortSignal)=>Promise<T>,signal?:AbortSignal):Promise<T>{
    if(this.closed||this.running||this.mutation)throw new Error("Native mutation admission closed or busy");
    const mutation={id:this.sequence+1,abort:new AbortController()},abort=()=>mutation.abort.abort(signal?.reason);
    this.mutation=mutation;signal?.addEventListener("abort",abort,{once:true});if(signal?.aborted)abort();
    try{return await this.run("source-mutation",()=>work(mutation.abort.signal),mutation.abort.signal);}
    finally{signal?.removeEventListener("abort",abort);if(this.mutation===mutation)this.mutation=undefined;}
  }
  sourceResource(operation:LibrarySourceResourceOperation,args:Record<string,unknown>):Promise<unknown>{
    if(this.closed||!this.running||!this.mutation||this.pending||this.resourcePending||this.releasePending||!librarySourceResourceOperations.includes(operation))
      return Promise.reject(new Error("Source resources require the held metadata mutation span"));
    const mutation=this.mutation,resourceId=++this.resourceSequence;
    return new Promise((resolve,reject)=>{this.resourcePending={id:resourceId,resolve,reject};
      try{this.send({version:1,event:"native-resource",id:mutation.id,resourceId,operation,args});}catch(error){this.resourcePending=undefined;reject(error);}});
  }
  close():void{this.closed=true;this.mutation?.abort.abort(new Error("Source mutation bridge closed"));
    if(this.map)this.failMap(this.map,new LibraryNativeDrainError("Native map transport disconnected before helper exit"));
    const releasing=this.releasePending;this.releasePending=undefined;releasing?.reject(new LibraryNativeDrainError("Source release transport disconnected before drainage"));
    const resource=this.resourcePending;this.resourcePending=undefined;resource?.reject(new LibraryNativeDrainError("Source resource transport disconnected before drainage"));
    const pending=this.pending;if(pending){pending.cancelled=true;this.send({version:1,event:"native-cancel",id:pending.id});this.pending=undefined;pending.reject(new Error("Native admission disconnected"));}}
}
