using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class PiWinFocusProbe
{
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32First(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32Next(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr hObject);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }

    static Dictionary<int, int> GetParents()
    {
        var map = new Dictionary<int, int>();
        IntPtr snap = CreateToolhelp32Snapshot(0x00000002, 0);
        if (snap == new IntPtr(-1)) return map;
        try
        {
            var e = new PROCESSENTRY32();
            e.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
            if (Process32First(snap, ref e))
            {
                do { map[(int)e.th32ProcessID] = (int)e.th32ParentProcessID; } while (Process32Next(snap, ref e));
            }
        }
        finally { CloseHandle(snap); }
        return map;
    }

    public static int Main(string[] args)
    {
        int pid;
        if (args.Length < 1 || !int.TryParse(args[0], out pid)) { Console.WriteLine("usage: windows-focus.exe <pid>"); return 2; }
        IntPtr fg = GetForegroundWindow();
        IntPtr console = GetConsoleWindow();
        uint fgPid = 0;
        if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out fgPid);
        var parents = GetParents();
        var ancestors = new HashSet<int>();
        int cur = pid;
        for (int i = 0; i < 32 && cur > 1 && !ancestors.Contains(cur); i++)
        {
            ancestors.Add(cur);
            int parent;
            if (!parents.TryGetValue(cur, out parent)) break;
            cur = parent;
        }
        bool sameConsole = fg != IntPtr.Zero && fg == console;
        bool fgAncestor = fgPid > 0 && ancestors.Contains((int)fgPid);
        bool focused = sameConsole || fgAncestor;
        Console.WriteLine(focused ? "1" : "0");
        return 0;
    }
}