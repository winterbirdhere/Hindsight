/** The one idle compact engine a Library resource helper keeps between pp sessions (warm engines, owner 2026-12-16).
 * The broker counts a kept engine as owned but not against capacity: every drain, source mutation and close waits for
 * its confirmed exit, and the broker asks for it back on viewer demand, a hold, a mutation or close. */
export class LibraryWarmPerformanceEngine<W extends {readonly hasReusableProcess?:boolean;disposeAndDrain():Promise<void>}> {
  private worker?:W;
  private retiring?:Promise<void>;
  private reserved=false;
  private idleMs?:number;
  private timer?:ReturnType<typeof setTimeout>;
  /** retireKept asks the helper's native bridge to retire the kept engine and report its exit to the broker. */
  constructor(private readonly retireKept:()=>Promise<void>){}
  has():boolean{return!!this.worker;}
  /** A session is requesting an adopting lease: the idle timer must not retire the engine meanwhile. */
  reserve():void{this.reserved=true;this.disarm();}
  unreserve():void{this.reserved=false;this.arm();}
  /** The kept worker, if its process can take the next request. A worker that cannot, or that is already retiring,
   * stays here for retire() to drain before any replacement starts. */
  take():W|undefined{
    this.reserved=false;this.disarm();
    const worker=this.worker;
    if(!worker||this.retiring||worker.hasReusableProcess===false)return undefined;
    this.worker=undefined;return worker;
  }
  put(worker:W):void{
    if(this.worker&&this.worker!==worker)throw new Error("A warm performance engine is already kept");
    this.worker=worker;
  }
  /** Drain the kept worker and confirm its exit. Concurrent callers share one drain. */
  retire():Promise<void>{
    this.disarm();this.idleMs=undefined;
    if(this.retiring)return this.retiring;
    const worker=this.worker;if(!worker)return Promise.resolve();
    const retiring=this.retiring=worker.disposeAndDrain().finally(()=>{
      if(this.worker===worker)this.worker=undefined;
      if(this.retiring===retiring)this.retiring=undefined;
    });
    return retiring;
  }
  /** Retire the kept engine after ms without a session taking it. */
  idle(ms:number):void{this.idleMs=ms;this.arm();}
  private arm():void{
    this.disarm();
    if(this.reserved||!this.worker||this.idleMs===undefined)return;
    // retireKept reports its own failures to the broker, which poisons the latch.
    this.timer=setTimeout(()=>{this.timer=undefined;void this.retireKept().catch(()=>undefined);},this.idleMs);
    this.timer.unref?.();
  }
  private disarm():void{clearTimeout(this.timer);this.timer=undefined;}
}
