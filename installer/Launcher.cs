using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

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
            MessageBox.Show(error.Message, "XDownload Manager", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
