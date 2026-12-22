using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("Fetch by N7 Download Manager")]
[assembly: System.Reflection.AssemblyProduct("Fetch by N7 Download Manager")]
[assembly: System.Reflection.AssemblyVersion("0.9.1.0")]

internal static class Launcher
{
    [STAThread]
    static int Main(string[] args)
    {
        string directory = AppDomain.CurrentDomain.BaseDirectory;
        try
        {
            string command = "-B \"" + Path.Combine(directory, "desktop", "engine", "app.py") + "\"";
            if (Array.IndexOf(args, "--browser-setup") >= 0)
                command += " --browser-setup";

            var start = new ProcessStartInfo(
                Path.Combine(directory, "runtime", "python", "pythonw.exe"),
                command);
            start.WorkingDirectory = directory;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            Process.Start(start);
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "Fetch by N7 Download Manager", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
