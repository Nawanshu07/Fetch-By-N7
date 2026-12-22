using System.Globalization;
using System.Net.NetworkInformation;

return await RunAsync(args);

static async Task<int> RunAsync(string[] args)
{
    if (args.Length == 0 || args is ["--help"] or ["-h"])
    {
        PrintUsage();
        return 0;
    }

    if (!OperatingSystem.IsWindows())
    {
        Console.Error.WriteLine("This prototype requires Windows.");
        return 1;
    }

    using var cancellation = new CancellationTokenSource();
    ConsoleCancelEventHandler cancel = (_, eventArgs) =>
    {
        eventArgs.Cancel = true;
        cancellation.Cancel();
    };
    Console.CancelKeyPress += cancel;

    try
    {
        if (args is ["browser-links"])
        {
            BoundAdapter.PrintBrowserLinks();
            return 0;
        }
        if (args is ["adapters"])
        {
            BoundAdapter.PrintAvailable();
            return 0;
        }

        var options = ParseDownload(args);
        if (options.Desktop)
        {
            _ = Task.Run(async () =>
            {
                await Console.In.ReadLineAsync();
                await cancellation.CancelAsync();
            });
        }
        try
        {
            await RangeDownload.RunAsync(options, cancellation.Token);
        }
        catch (RangeUnavailableException) when (options.Desktop)
        {
            await DesktopTransfer.SingleAsync(options, cancellation.Token);
        }
        return 0;
    }
    catch (ArgumentException exception)
    {
        Console.Error.WriteLine(exception.Message);
        PrintUsage();
        return 2;
    }
    catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
    {
        Console.Error.WriteLine("Download canceled.");
        return 130;
    }
    catch (Exception exception) when (exception is IOException or HttpRequestException
        or UnauthorizedAccessException or NetworkInformationException or TimeoutException)
    {
        Console.Error.WriteLine(exception.Message);
        return 1;
    }
    finally
    {
        Console.CancelKeyPress -= cancel;
    }
}

static DownloadOptions ParseDownload(string[] args)
{
    if (args.Length < 3 || args[0] != "download"
        || !Uri.TryCreate(args[1], UriKind.Absolute, out var uri)
        || uri.Scheme is not ("http" or "https") || uri.UserInfo.Length != 0)
    {
        throw new ArgumentException("Provide an HTTP(S) URL and an output path.");
    }

    var adapterNames = new List<string>();
    var workers = 4;
    var chunkKib = 4096;
    string? checksum = null;
    bool desktop = false;

    for (var index = 3; index < args.Length; index += 2)
    {
        var option = args[index];
        if (index + 1 >= args.Length)
        {
            throw new ArgumentException($"Missing value for {option}.");
        }

        var value = args[index + 1];
        switch (option)
        {
            case "--desktop" when value == "1":
                desktop = true;
                break;
            case "--adapter":
                adapterNames.Add(value);
                break;
            case "--workers":
                workers = ParseCount(value, 16, option);
                break;
            case "--chunk-kib":
                chunkKib = ParseCount(value, 65536, option);
                break;
            case "--sha256" when value.Length == 64 && value.All(char.IsAsciiHexDigit):
                checksum = value;
                break;
            case "--sha256":
                throw new ArgumentException("--sha256 requires 64 hexadecimal characters.");
            default:
                throw new ArgumentException($"Unknown option {option}.");
        }
    }

    if (adapterNames.Count is < 1 or > 2
        || adapterNames.Distinct(StringComparer.OrdinalIgnoreCase).Count() != adapterNames.Count)
    {
        throw new ArgumentException("Select one or two distinct adapters by name.");
    }

    if (workers < adapterNames.Count)
    {
        throw new ArgumentException("Set at least one worker per selected adapter.");
    }

    return new DownloadOptions(uri, Path.GetFullPath(args[2]), adapterNames, workers,
        chunkKib * 1024, checksum, desktop);
}

static int ParseCount(string value, int maximum, string option)
{
    if (!int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var number)
        || number < 1 || number > maximum)
    {
        throw new ArgumentException($"{option} requires a whole number from 1 to {maximum}.");
    }

    return number;
}

static void PrintUsage()
{
    Console.WriteLine("""
        Fetch by N7 Windows networking prototype

        adapters
        download URL OUTPUT --adapter NAME [--adapter NAME]
            [--workers 4] [--chunk-kib 4096] [--sha256 HEX]
        """);
}

internal sealed record DownloadOptions(
    Uri Uri, string OutputPath, IReadOnlyList<string> AdapterNames, int Workers,
    int ChunkBytes, string? ExpectedSha256, bool Desktop);
