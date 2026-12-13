using System.Diagnostics;
using System.Net;
using System.Text.Json;

internal sealed class RangeUnavailableException(string message) : IOException(message);

internal static class DesktopTransfer
{
    internal static void Progress(long total, long[] bytes, string mode)
    {
        lock (bytes)
            Console.WriteLine("@progress " + JsonSerializer.Serialize(new { total, bytes, mode }));
    }

    internal static async Task SingleAsync(DownloadOptions options, CancellationToken cancellationToken)
    {
        var adapter = BoundAdapter.Find(options.AdapterNames[0]);
        using var client = adapter.OpenClient(1);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var idle = TimeSpan.FromSeconds(30);
        deadline.CancelAfter(idle);
        using var response = await client.GetAsync(options.Uri, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
        response.EnsureSuccessStatusCode();
        if (response.StatusCode != HttpStatusCode.OK)
            throw new IOException($"Expected a full download, received HTTP {(int)response.StatusCode}.");
        var total = response.Content.Headers.ContentLength;
        var bytes = new long[options.AdapterNames.Count];
        const string mode = "Single stream on first adapter";
        Progress(total ?? 0, bytes, mode);
        var temporary = Path.Combine(Path.GetDirectoryName(options.OutputPath)!, $".xdownload-{Guid.NewGuid():N}.partial");
        try
        {
            await using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                await using var input = await response.Content.ReadAsStreamAsync(deadline.Token);
                var buffer = new byte[128 * 1024];
                var report = Stopwatch.StartNew();
                while (true)
                {
                    deadline.CancelAfter(idle);
                    var count = await input.ReadAsync(buffer, deadline.Token);
                    if (count == 0) break;
                    await output.WriteAsync(buffer.AsMemory(0, count), deadline.Token);
                    bytes[0] += count;
                    if (report.ElapsedMilliseconds >= 250)
                    {
                        Progress(total ?? 0, bytes, mode);
                        report.Restart();
                    }
                }
                output.Flush(true);
            }
            if (total.HasValue && total.Value != bytes[0])
                throw new IOException("The connection ended before the complete file arrived.");
            if (options.ExpectedSha256 is not null)
            {
                await using var file = File.OpenRead(temporary);
                var hash = await System.Security.Cryptography.SHA256.HashDataAsync(file, cancellationToken);
                if (!Convert.ToHexString(hash).Equals(options.ExpectedSha256, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("SHA-256 mismatch.");
            }
            cancellationToken.ThrowIfCancellationRequested();
            File.Move(temporary, options.OutputPath);
            Progress(bytes[0], bytes, mode);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new TimeoutException("The server stopped sending data.");
        }
        finally
        {
            File.Delete(temporary);
        }
    }
}
