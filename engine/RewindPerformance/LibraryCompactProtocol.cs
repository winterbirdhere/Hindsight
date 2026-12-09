// SPDX-License-Identifier: MIT
using System.Diagnostics;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using osu.Game.Rulesets.Difficulty.Preprocessing;

namespace RewindPerformance;

/// A library child blocks its calculation thread at each advertised checkpoint. The host
/// owns the next GO, the helper process and the native lease until verified exit.
internal sealed class LibraryCompactProtocol(Func<string?> readCommand, TextWriter output, bool timeline)
{
  private sealed class Stopped : OperationCanceledException { }
  private sealed class InvalidContinuation : OperationCanceledException { }
  private static readonly TimeSpan activeBudget = TimeSpan.FromMinutes(2);
  private readonly Stopwatch active = new();
  private CancellationTokenSource? deadline;
  private long id, lastStep;
  private int sequence;
  public static void Run(TextReader input, TextWriter output) =>
    Run(input.ReadLine, input.ReadLine, output, timeline: false);

  public static void RunTimeline(Stream input, TextWriter output)
  {
    var wire = new LibraryTimelineWire(input);
    Run(wire.ReadRequest, wire.ReadCommand, output, timeline: true);
  }

  private static void Run(Func<string?> readRequest, Func<string?> readCommand, TextWriter output, bool timeline)
  {
    var protocol = new LibraryCompactProtocol(readCommand, output, timeline);
    var engine = new PerformanceEngine(protocol);
    output.WriteLine("@ready 1");
    while (true)
    {
      EngineRequest? request = null;
      JToken? checkedId = null;
      try
      {
        string? line = readRequest();
        if (line == null) return;
        request = JsonConvert.DeserializeObject<EngineRequest>(line, Protocol.JsonSettings);
        if (request?.Id?.Type != JTokenType.Integer) throw new InvalidDataException(timeline ? "Invalid timeline identity." : "Invalid compact map request.");
        if (timeline)
        {
          protocol.id = request.Id.Value<long>();
          if (protocol.id is <= 0 or > 9007199254740991) throw new InvalidDataException("Invalid timeline identity.");
          checkedId = request.Id;
          if (request.Calculations is not [{ ScopeProvided: false, States.Length: <= 100001 }])
              throw new InvalidDataException("Invalid library timeline request.");
        }
        else
        {
          if (request.Calculations.Length is < 1 or > 3 || request.Calculations.Any(c => c.Scope != "full-map" || c.States.Length > 1))
            throw new InvalidDataException("Invalid compact map request.");
          protocol.id = request.Id.Value<long>();
          if (protocol.id is <= 0 or > 9007199254740991) throw new InvalidDataException("Invalid compact map identity.");
        }
        protocol.sequence = 0;
        using var deadline = new CancellationTokenSource(activeBudget);
        protocol.deadline = deadline;
        protocol.active.Restart();
        protocol.Checkpoint("prepared");
        var response = engine.Calculate(request, deadline.Token);
        string? framed = timeline ? LibraryTimelineWire.Serialize(response, output.NewLine) : null;
        protocol.Checkpoint("calculated");
        output.WriteLine(framed ?? JsonConvert.SerializeObject(response, Protocol.JsonSettings));
      }
      catch (Stopped) { return; }
      catch (Exception error)
      {
        var response = new EngineResponse { Id = timeline ? checkedId : request?.Id, Ok = false,
          Error = error is InvalidContinuation ? (timeline ? "Invalid timeline continuation." : "Invalid compact map continuation.") :
            timeline && error.Message.Length > 1024 ? "Invalid library timeline request." : error.Message };
        output.WriteLine(JsonConvert.SerializeObject(response, Protocol.JsonSettings));
        return;
      }
      finally { protocol.deadline = null; }
    }
  }

  internal void Checkpoint(string phase, int objects = 0)
  {
    var clock = deadline ?? throw new InvalidOperationException("No active compact calculation.");
    clock.Token.ThrowIfCancellationRequested();
    active.Stop();
    var remaining = activeBudget - active.Elapsed;
    if (remaining <= TimeSpan.Zero) throw new OperationCanceledException("Compact map calculation timed out.");
    clock.CancelAfter(Timeout.InfiniteTimeSpan);
    clock.Token.ThrowIfCancellationRequested();
    int step = ++sequence;
    output.WriteLine($"@{id} {step} {phase} {objects}");
    string? command;
    try { command = readCommand(); }
    catch (InvalidDataException) when (timeline) { throw new InvalidContinuation(); }
    if (command == null) throw new Stopped();
    if (command != $"GO {id} {step}") throw new InvalidContinuation();
    active.Start();
    clock.CancelAfter(remaining);
    lastStep = Stopwatch.GetTimestamp();
  }

  // Poll each potentially expensive prefix. The host round-trip is time-gated,
  // except for the first completed prefix, which offers an early real hold point.
  internal void Slice(string phase, int count, bool first = false)
  {
    if (first || Stopwatch.GetElapsedTime(lastStep).TotalMilliseconds >= 4) Checkpoint(phase, count);
  }

  internal IEnumerable<DifficultyHitObject> Ordered(IEnumerable<DifficultyHitObject> official)
  {
    int processed = 0;
    foreach (var item in official)
    {
      // Avoid an IPC round trip per object. The original enumerator and official skills
      // stay on this stack while the parent holds progress.
      if ((processed & 63) == 0 && Stopwatch.GetElapsedTime(lastStep).TotalMilliseconds >= 4)
        Checkpoint("objects", processed);
      yield return item;
      processed++;
    }
  }
}
