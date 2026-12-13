using System;
using System.Diagnostics;
using System.IO;
using System.Threading.Tasks;

internal static class NativeHost
{
    private static int Main()
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string script = Path.GetFullPath(Path.Combine(root, "..", "..", "..", "native_host.py"));
        string python = Path.GetFullPath(Path.Combine(root,
            File.ReadAllText(Path.Combine(root, "python-path.txt")).Trim()));
        var info = new ProcessStartInfo(python, "-E -s -u \"" + script + "\"");
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardInput = true;
        info.RedirectStandardOutput = true;
        using (var child = Process.Start(info))
        {
            Task.Run(delegate
            {
                try { Relay(Console.OpenStandardInput(), child.StandardInput.BaseStream); }
                catch (IOException) { }
                finally { child.StandardInput.Close(); }
            });
            Relay(child.StandardOutput.BaseStream, Console.OpenStandardOutput());
            child.WaitForExit();
            return child.ExitCode;
        }
    }

    private static void Relay(Stream source, Stream destination)
    {
        byte[] buffer = new byte[8192];
        int count;
        while ((count = source.Read(buffer, 0, buffer.Length)) > 0)
        {
            destination.Write(buffer, 0, count);
            destination.Flush();
        }
    }
}
