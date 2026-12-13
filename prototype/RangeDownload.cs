using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

internal static class RangeDownload
{
    private static readonly TimeSpan IdleTimeout = TimeSpan.FromSeconds(30);

    private sealed record Source(Uri Uri, long Length, EntityTagHeaderValue Tag);

    internal static async Task RunAsync(DownloadOptions options, CancellationToken cancellationToken)
    {
        if (File.Exists(options.OutputPath) || Directory.Exists(options.OutputPath))
        {
            throw new IOException($"Output path already exists: {options.OutputPath}");
        }

        var outputDirectory = Path.GetDirectoryName(options.OutputPath)!;
        if (!Directory.Exists(outputDirectory))
        {
            throw new DirectoryNotFoundException($"Output directory does not exist: {outputDirectory}");
        }

        var adapters = options.AdapterNames.Select(BoundAdapter.Find).ToArray();
        var clients = adapters.Select((adapter, index) =>
            adapter.OpenClient((options.Workers + adapters.Length - 1 - index) / adapters.Length)).ToArray();
        var temporaryPath = Path.Combine(outputDirectory, $".xdownload-{Guid.NewGuid():N}.partial");
        var bytesByAdapter = new long[adapters.Length];
        var rangesByAdapter = new long[adapters.Length];

        try
        {
            var transfer = Stopwatch.StartNew();
            var source = await ProbeAsync(clients[0], options.Uri, cancellationToken);
            var rangeCount = (source.Length - 1) / options.ChunkBytes + 1;
            if (rangeCount < adapters.Length)
            {
                throw new RangeUnavailableException("This file fits in one range. Choose a smaller --chunk-kib or one adapter.");
            }

            var workerCount = (int)Math.Min(options.Workers, rangeCount);
            var lastClaimedRange = (long)workerCount - 1;
            Console.WriteLine($"Source {source.Length:N0} bytes | {rangeCount:N0} ranges | {workerCount} workers");
            if (options.Desktop)
                DesktopTransfer.Progress(source.Length, bytesByAdapter, "Segmented");

            await using (var file = new FileStream(temporaryPath, FileMode.CreateNew, FileAccess.Write,
                FileShare.None, bufferSize: 1, FileOptions.Asynchronous | FileOptions.RandomAccess))
            {
                file.SetLength(source.Length);
                var handle = file.SafeFileHandle;
                using var workers = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                var jobs = Enumerable.Range(0, workerCount).Select(DownloadRangesAsync).ToArray();
                await Task.WhenAll(jobs);
                file.Flush(flushToDisk: true);

                async Task DownloadRangesAsync(int workerIndex)
                {
                    var adapterIndex = workerIndex % adapters.Length;
                    var buffer = new byte[64 * 1024];
                    // Reserve one range per worker so both selected adapters get work.
                    var rangeIndex = (long)workerIndex;
                    try
                    {
                        while (rangeIndex < rangeCount)
                        {
                            var start = rangeIndex * options.ChunkBytes;
                            var length = Math.Min(options.ChunkBytes, source.Length - start);
                            await FetchAsync(clients[adapterIndex], source.Uri, start, start + length - 1,
                                source, handle, buffer, workers.Token);
                            Interlocked.Add(ref bytesByAdapter[adapterIndex], length);
                            Interlocked.Increment(ref rangesByAdapter[adapterIndex]);
                            if (options.Desktop)
                                DesktopTransfer.Progress(source.Length, bytesByAdapter, "Segmented");
                            rangeIndex = Interlocked.Increment(ref lastClaimedRange);
                        }
                    }
                    catch
                    {
                        await workers.CancelAsync();
                        throw;
                    }
                }
            }

            transfer.Stop();
            cancellationToken.ThrowIfCancellationRequested();
            var checksum = await HashAsync(temporaryPath, cancellationToken);
            if (options.ExpectedSha256 is not null
                && !options.ExpectedSha256.Equals(checksum, StringComparison.OrdinalIgnoreCase))
            {
                throw new IOException($"SHA-256 mismatch. Expected {options.ExpectedSha256}, received {checksum}.");
            }

            cancellationToken.ThrowIfCancellationRequested();
            File.Move(temporaryPath, options.OutputPath);
            for (var index = 0; index < adapters.Length; index++)
            {
                Console.WriteLine($"[{adapters[index].Name}] {bytesByAdapter[index]:N0} bytes"
                    + $" | {rangesByAdapter[index]:N0} completed ranges");
            }

            var megabitsPerSecond = source.Length * 8.0 / transfer.Elapsed.TotalSeconds / 1_000_000;
            Console.WriteLine($"Transfer {transfer.Elapsed.TotalSeconds:F3} s | {megabitsPerSecond:F2} Mbps");
            Console.WriteLine($"SHA-256 {checksum}");
            Console.WriteLine($"Saved {options.OutputPath}");
        }
        finally
        {
            foreach (var client in clients)
            {
                client.Dispose();
            }

            File.Delete(temporaryPath);
        }
    }

    private static Task<Source> ProbeAsync(HttpClient client, Uri uri, CancellationToken cancellationToken) =>
        FetchAsync(client, uri, 0, 0, null, null, new byte[2], cancellationToken);

    private static async Task<Source> FetchAsync(HttpClient client, Uri uri, long start, long end,
        Source? expected, SafeFileHandle? output, byte[] buffer, CancellationToken cancellationToken)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(IdleTimeout);
        using var request = new HttpRequestMessage(HttpMethod.Get, uri);
        request.Headers.Range = new RangeHeaderValue(start, end);
        request.Headers.AcceptEncoding.ParseAdd("identity");
        if (expected is not null)
        {
            request.Headers.IfRange = new RangeConditionHeaderValue(expected.Tag);
        }

        try
        {
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            var source = ValidateResponse(response, start, end, expected);
            await using var body = await response.Content.ReadAsStreamAsync(timeout.Token);
            var offset = start;

            while (offset <= end)
            {
                timeout.CancelAfter(IdleTimeout);
                var count = (int)Math.Min(buffer.Length, end - offset + 1);
                var read = await body.ReadAsync(buffer.AsMemory(0, count), timeout.Token);
                if (read == 0)
                {
                    throw new IOException($"Response ended before byte {end:N0}.");
                }

                if (output is not null)
                {
                    await RandomAccess.WriteAsync(output, buffer.AsMemory(0, read), offset, timeout.Token);
                }

                offset += read;
            }

            timeout.CancelAfter(IdleTimeout);
            if (await body.ReadAsync(buffer.AsMemory(0, 1), timeout.Token) != 0)
            {
                throw new IOException($"Response contains bytes beyond the requested range {start}-{end}.");
            }

            return source;
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new TimeoutException($"Timed out fetching byte range {start}-{end}.");
        }
    }

    private static Source ValidateResponse(HttpResponseMessage response, long start, long end, Source? expected)
    {
        if (response.StatusCode != HttpStatusCode.PartialContent)
        {
            if (expected is null && response.StatusCode is HttpStatusCode.OK or HttpStatusCode.RequestedRangeNotSatisfiable)
                throw new RangeUnavailableException($"Expected HTTP 206 for byte range {start}-{end}, received {(int)response.StatusCode}.");
            throw new IOException($"Expected HTTP 206 for byte range {start}-{end},"
                + $" received {(int)response.StatusCode}. Range support and a stable file are required.");
        }

        var headers = response.Content.Headers;
        var range = headers.ContentRange;
        if (range is null || !range.Unit.Equals("bytes", StringComparison.OrdinalIgnoreCase)
            || range.From != start || range.To != end || range.Length is not long total || total <= end
            || (headers.ContentLength is long length && length != end - start + 1)
            || headers.ContentEncoding.Any(encoding => !encoding.Equals("identity", StringComparison.OrdinalIgnoreCase)))
        {
            throw new IOException($"Invalid range response for bytes {start}-{end}.");
        }

        var tag = response.Headers.ETag;
        if (tag is null || tag.IsWeak || tag.Tag == "*")
        {
            throw new RangeUnavailableException("Range responses must supply a strong ETag.");
        }

        var finalUri = response.RequestMessage!.RequestUri!;
        if (expected is not null && (total != expected.Length || !tag.Equals(expected.Tag) || finalUri != expected.Uri))
        {
            throw new IOException("The file version, length, or final URL changed during the download.");
        }

        return expected ?? new Source(finalUri, total, tag);
    }

    private static async Task<string> HashAsync(string path, CancellationToken cancellationToken)
    {
        await using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read,
            bufferSize: 64 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);
        return Convert.ToHexStringLower(await SHA256.HashDataAsync(file, cancellationToken));
    }
}
