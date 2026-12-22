using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

internal sealed class BoundAdapter
{
    // Windows uses option 31 for IP_UNICAST_IF and IPV6_UNICAST_IF.
    private const SocketOptionName UnicastInterface = (SocketOptionName)31;
    private readonly NetworkInterface network;
    private readonly IPInterfaceProperties properties;
    private readonly int ipv4Index;
    private readonly int ipv6Index;

    private BoundAdapter(NetworkInterface network)
    {
        this.network = network;
        properties = network.GetIPProperties();
        if (network.Supports(NetworkInterfaceComponent.IPv4))
        {
            ipv4Index = properties.GetIPv4Properties()?.Index ?? 0;
        }

        if (network.Supports(NetworkInterfaceComponent.IPv6))
        {
            ipv6Index = properties.GetIPv6Properties()?.Index ?? 0;
        }
    }

    internal string Name => network.Name;

    internal static BoundAdapter Find(string name)
    {
        var network = NetworkInterface.GetAllNetworkInterfaces()
            .SingleOrDefault(candidate => candidate.Name.Equals(name, StringComparison.OrdinalIgnoreCase));
        if (network is null || network.OperationalStatus != OperationalStatus.Up)
        {
            throw new ArgumentException($"Adapter '{name}' is unavailable. Run 'adapters' to list names.");
        }

        var adapter = new BoundAdapter(network);
        if (!adapter.HasIpAddress)
        {
            throw new ArgumentException($"Adapter '{name}' has no usable IP configuration.");
        }

        return adapter;
    }

    internal static void PrintBrowserLinks()
    {
        var links = new List<object>();
        foreach (var network in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (network.OperationalStatus != OperationalStatus.Up) continue;
            var adapter = new BoundAdapter(network);
            var wifi = network.NetworkInterfaceType == NetworkInterfaceType.Wireless80211;
            var usb = network.NetworkInterfaceType == NetworkInterfaceType.Ethernet &&
                System.Text.RegularExpressions.Regex.IsMatch(network.Description,
                    @"Remote NDIS|RNDIS|USB (?:tether|NCM|Internet Sharing)|Apple Mobile Device Ethernet|Android.*USB",
                    System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            if ((!wifi && !usb) || !adapter.properties.GatewayAddresses.Any(g =>
                !g.Address.Equals(IPAddress.Any) && !g.Address.Equals(IPAddress.IPv6Any))) continue;
            foreach (var item in adapter.properties.UnicastAddresses)
            {
                var address = item.Address;
                if (address.IsIPv6LinkLocal || IPAddress.IsLoopback(address) ||
                    address.ToString().StartsWith("169.254.")) continue;
                var index = address.AddressFamily == AddressFamily.InterNetwork
                    ? adapter.ipv4Index : adapter.ipv6Index;
                if (index > 0) links.Add(new { name = network.Name, kind = wifi ? "wifi" : "usb",
                    address = address.ToString(), index });
            }
        }
        Console.WriteLine(System.Text.Json.JsonSerializer.Serialize(links));
    }

    internal static void PrintAvailable()
    {
        foreach (var network in NetworkInterface.GetAllNetworkInterfaces().OrderBy(item => item.Name))
        {
            var adapter = new BoundAdapter(network);
            if (!adapter.HasIpAddress)
            {
                continue;
            }

            var addresses = string.Join(", ", adapter.properties.UnicastAddresses.Select(item => item.Address));
            var gateways = string.Join(", ", adapter.properties.GatewayAddresses
                .Select(item => item.Address)
                .Where(address => !address.Equals(IPAddress.Any) && !address.Equals(IPAddress.IPv6Any)));
            Console.WriteLine($"{network.Name} | {network.OperationalStatus} | {network.NetworkInterfaceType}"
                + $" | IPv4 index {adapter.ipv4Index} | IPv6 index {adapter.ipv6Index}");
            Console.WriteLine($"  Addresses {addresses} | Gateways {gateways}");
        }
    }

    private bool HasIpAddress => (ipv4Index != 0 || ipv6Index != 0) && properties.UnicastAddresses.Count > 0;

    internal HttpClient OpenClient(int workerCount)
    {
        var handler = new SocketsHttpHandler
        {
            UseProxy = false,
            UseCookies = false,
            AutomaticDecompression = DecompressionMethods.None,
            ConnectTimeout = TimeSpan.FromSeconds(15),
            MaxConnectionsPerServer = workerCount,
            ConnectCallback = ConnectAsync
        };

        return new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
    }

    private async ValueTask<Stream> ConnectAsync(
        SocketsHttpConnectionContext context, CancellationToken cancellationToken)
    {
        var endpoint = context.DnsEndPoint;
        var addresses = await Dns.GetHostAddressesAsync(endpoint.Host, cancellationToken);
        Exception? lastFailure = null;

        foreach (var address in addresses)
        {
            var isIpv4 = address.AddressFamily == AddressFamily.InterNetwork;
            var interfaceIndex = isIpv4 ? ipv4Index : ipv6Index;
            if (interfaceIndex == 0 || !properties.UnicastAddresses.Any(
                entry => entry.Address.AddressFamily == address.AddressFamily))
            {
                continue;
            }

            using var attempt = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            attempt.CancelAfter(TimeSpan.FromSeconds(5));
            var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
            try
            {
                socket.SetSocketOption(isIpv4 ? SocketOptionLevel.IP : SocketOptionLevel.IPv6,
                    UnicastInterface, isIpv4 ? IPAddress.HostToNetworkOrder(interfaceIndex) : interfaceIndex);
                await socket.ConnectAsync(new IPEndPoint(address, endpoint.Port), attempt.Token);

                var local = (IPEndPoint)socket.LocalEndPoint!;
                var boundIndex = (int)socket.GetSocketOption(
                    isIpv4 ? SocketOptionLevel.IP : SocketOptionLevel.IPv6, UnicastInterface)!;
                if (boundIndex != interfaceIndex
                    || !properties.UnicastAddresses.Any(entry => entry.Address.Equals(local.Address)))
                {
                    throw new IOException($"Socket on '{Name}' used an unexpected local address {local.Address}.");
                }

                Console.WriteLine($"[{Name}] TCP index {boundIndex} | {local} -> {socket.RemoteEndPoint}");
                return new NetworkStream(socket, ownsSocket: true);
            }
            catch (Exception exception)
            {
                socket.Dispose();
                cancellationToken.ThrowIfCancellationRequested();
                if (exception is not (SocketException or OperationCanceledException))
                {
                    throw;
                }

                lastFailure = exception;
            }
        }

        throw new IOException($"Could not connect to {endpoint.Host}:{endpoint.Port} through '{Name}'.", lastFailure);
    }
}
