// SPDX-License-Identifier: MIT
using System.Text;
using Newtonsoft.Json;

namespace RewindPerformance;

/// Timeline JSON can be much larger than a compact map result. Bound a whole frame before publishing it.
internal sealed class LibraryTimelineWire(Stream input)
{
  private const int MaximumBytes = 32 * 1024 * 1024;
  private static readonly UTF8Encoding strictUtf8 = new(false, true);
  private readonly byte[] buffer = new byte[8192];
  private int position, length;

  public string? ReadRequest() => ReadLine(MaximumBytes);
  public string? ReadCommand() => ReadLine(64);

  private string? ReadLine(int maximumBytes)
  {
    using var partial = new MemoryStream();
    while (true)
    {
      if (position == length)
      {
        length = input.Read(buffer, 0, buffer.Length);
        position = 0;
        if (length == 0)
        {
          if (partial.Length == 0) return null;
          throw new InvalidDataException("Incomplete library timeline frame.");
        }
      }
      int newline = Array.IndexOf(buffer, (byte)'\n', position, length - position);
      int end = newline < 0 ? length : newline;
      var chunk = buffer.AsSpan(position, end - position);
      int contentBytes = (int)partial.Length + chunk.Length;
      // Reserve one byte for LF. Any CR preceding it counts toward the limit.
      if (contentBytes >= maximumBytes) throw new InvalidDataException("Library timeline input is too large.");
      position = newline < 0 ? end : end + 1;
      if (newline >= 0 && partial.Length == 0) return Decode(chunk);
      if (contentBytes > partial.Capacity)
        partial.Capacity = Math.Min(maximumBytes, Math.Max(contentBytes, partial.Capacity * 2));
      partial.Write(chunk);
      if (newline >= 0) return Decode(partial.GetBuffer().AsSpan(0, contentBytes));
    }
  }

  private static string Decode(ReadOnlySpan<byte> line)
  {
    if (!line.IsEmpty && line[^1] == '\r') line = line[..^1];
    try { return strictUtf8.GetString(line); }
    catch (DecoderFallbackException error) { throw new InvalidDataException("Invalid UTF-8 in library timeline frame.", error); }
  }

  private sealed class LimitedBuffer(int maximum) : MemoryStream
  {
    private void Check(int count)
    {
      if (Length + count > maximum) throw new InvalidDataException("Library timeline output is too large.");
    }

    public override void Write(byte[] bytes, int offset, int count)
    {
      Check(count);
      base.Write(bytes, offset, count);
    }

    public override void Write(ReadOnlySpan<byte> bytes)
    {
      Check(bytes.Length);
      base.Write(bytes);
    }
  }

  public static string Serialize(EngineResponse response, string newline)
  {
    using var bytes = new LimitedBuffer(MaximumBytes - Encoding.UTF8.GetByteCount(newline));
    using (var writer = new StreamWriter(bytes, new UTF8Encoding(false), 8192, leaveOpen: true))
      JsonSerializer.Create(Protocol.JsonSettings).Serialize(writer, response);
    return Encoding.UTF8.GetString(bytes.GetBuffer(), 0, (int)bytes.Length);
  }
}
