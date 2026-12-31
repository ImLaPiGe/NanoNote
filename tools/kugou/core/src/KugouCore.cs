// 酷狗概念版控制内核（ADB 通道：应用宝模拟器 / Android 手机）—— C# 单文件原生实现
// 编译: csc /nologo /target:exe /optimize+ /codepage:65001 /r:System.Web.Extensions.dll /out:KugouCore.exe KugouCore.cs
// 运行: KugouCore.exe status|play|pause|toggle|next|previous|stop|seek|lyrics|current-line|health|server
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace KugouCore
{
    // ============================================================ 配置
    internal static class Cfg
    {
        // 应用宝模拟器每次启动会挑一个空闲端口做 adb 调试口（常见 5555，被占就换别的），
        // 手机则显示为 USB 串号；所以串号不能写死：运行期由 Adb.DiscoverSerial() 动态发现，
        // 设了 KUGOU_SERIAL 则固定用它
        static readonly string EnvSerial = Environment.GetEnvironmentVariable("KUGOU_SERIAL");
        public static string Serial = string.IsNullOrEmpty(EnvSerial) ? "127.0.0.1:5555" : EnvSerial;
        public static readonly bool SerialLocked = !string.IsNullOrEmpty(EnvSerial);
        public const string Pkg = "com.kugou.android.lite";
        public const int AdbTimeoutMs = 15000;
        public const int HttpTimeoutMs = 8000;
        public const int DefaultPort = 8765;

        public static readonly string BaseDir = AppDomain.CurrentDomain.BaseDirectory;
        public static readonly string CacheDir = Path.Combine(BaseDir, "歌词缓存");
        public static readonly string CoverDir = Path.Combine(BaseDir, "封面缓存");

        public static readonly string[] StateNames = new string[] {
            "none", "stopped", "paused", "playing", "fast_forwarding", "rewinding",
            "buffering", "error", "connecting", "skipping_to_previous",
            "skipping_to_next", "skipping_to_queue_item", "repeating"
        };

        public static string StateName(int code)
        {
            if (code >= 0 && code < StateNames.Length) return StateNames[code];
            return code.ToString(CultureInfo.InvariantCulture);
        }
    }

    internal sealed class CoreException : Exception
    {
        public CoreException(string msg) : base(msg) { }
    }

    // ============================================================ ADB 快速通道（直连 adb server 5037，省掉 adb.exe 进程启动开销）
    internal static class AdbSocket
    {
        public static bool Available = true;
        const int Port = 5037;

        static TcpClient Open(int connectMs)
        {
            try
            {
                var c = new TcpClient();
                c.NoDelay = true;
                IAsyncResult ar = c.BeginConnect(IPAddress.Loopback, Port, null, null);
                if (!ar.AsyncWaitHandle.WaitOne(connectMs)) { c.Close(); return null; }
                c.EndConnect(ar);
                c.SendTimeout = 5000;
                c.ReceiveTimeout = 15000;
                return c;
            }
            catch { return null; }
        }

        static void SendPacket(NetworkStream s, string payload)
        {
            byte[] body = Encoding.ASCII.GetBytes(payload);
            byte[] head = Encoding.ASCII.GetBytes(body.Length.ToString("X4", CultureInfo.InvariantCulture));
            s.Write(head, 0, head.Length);
            s.Write(body, 0, body.Length);
            s.Flush();
        }

        static string ReadStatus(NetworkStream s)
        {
            byte[] buf = new byte[4];
            if (!ReadFull(s, buf, 4)) return null;
            return Encoding.ASCII.GetString(buf, 0, 4);
        }

        static bool ReadFull(NetworkStream s, byte[] buf, int len)
        {
            int got = 0;
            while (got < len)
            {
                int n;
                try { n = s.Read(buf, got, len - got); }
                catch { return false; }
                if (n <= 0) return false;
                got += n;
            }
            return true;
        }

        static string ReadToEnd(NetworkStream s)
        {
            var ms = new MemoryStream();
            byte[] buf = new byte[8192];
            while (true)
            {
                int n;
                try { n = s.Read(buf, 0, buf.Length); }
                catch { break; }
                if (n <= 0) break;
                ms.Write(buf, 0, n);
            }
            return Encoding.UTF8.GetString(ms.ToArray()).Replace("\r\n", "\n").TrimEnd();
        }

        /// 直连执行 adb shell；任何异常返回 null 由调用方回退到 adb.exe
        public static string Shell(string cmd, int timeoutMs)
        {
            if (!Available) return null;
            try
            {
                using (TcpClient c = Open(250))
                {
                    if (c == null) { Available = false; return null; }
                    NetworkStream s = c.GetStream();
                    SendPacket(s, "host:transport:" + Cfg.Serial);
                    string st = ReadStatus(s);
                    if (st != "OKAY") return null;
                    SendPacket(s, "shell:" + cmd);
                    string st2 = ReadStatus(s);
                    if (st2 != "OKAY") return null;
                    string outp = ReadToEnd(s);
                    if (outp.IndexOf("device offline", StringComparison.OrdinalIgnoreCase) >= 0
                        || outp.IndexOf("not found", StringComparison.OrdinalIgnoreCase) >= 0)
                        return null;
                    return outp;
                }
            }
            catch { return null; }
        }

        /// 直连查询设备列表，返回 true 表示目标设备在线
        public static bool CheckDevice()
        {
            if (!Available) return false;
            try
            {
                using (TcpClient c = Open(250))
                {
                    if (c == null) { Available = false; return false; }
                    NetworkStream s = c.GetStream();
                    SendPacket(s, "host:devices");
                    string st = ReadStatus(s);
                    if (st != "OKAY") return false;
                    byte[] lenBuf = new byte[4];
                    if (!ReadFull(s, lenBuf, 4)) return false;
                    int len = int.Parse(Encoding.ASCII.GetString(lenBuf), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                    byte[] body = new byte[len];
                    if (!ReadFull(s, body, len)) return false;
                    string text = Encoding.UTF8.GetString(body);
                    foreach (string line in text.Split('\n'))
                    {
                        string t = line.Trim();
                        if (t.StartsWith(Cfg.Serial + "\t", StringComparison.Ordinal) && t.EndsWith("device", StringComparison.Ordinal))
                            return true;
                        if (t.StartsWith(Cfg.Serial + " ", StringComparison.Ordinal) && t.IndexOf("device", StringComparison.Ordinal) >= 0
                            && t.IndexOf("offline", StringComparison.Ordinal) < 0)
                            return true;
                    }
                    return false;
                }
            }
            catch { return false; }
        }
    }

    // ============================================================ ADB 通道
    internal static class Adb
    {
        static string _adb;
        static readonly object Sync = new object();

        public static string ExePath
        {
            get
            {
                lock (Sync)
                {
                    if (_adb != null) return _adb;
                    _adb = Resolve();
                    return _adb;
                }
            }
        }

        static string Resolve()
        {
            string env = Environment.GetEnvironmentVariable("KUGOU_ADB");
            if (!string.IsNullOrEmpty(env) && File.Exists(env)) return env;

            // 手机 / 新版 Android 需要较新的 adb；有 platform-tools 时优先用它
            var preferred = new List<string>();
            try { preferred.Add(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "adb.exe")); } catch { }
            // 正在运行的 adb server 自带客户端路径最好用（例如用户已用新版 platform-tools 启动）
            try
            {
                foreach (Process ap in Process.GetProcessesByName("adb"))
                {
                    try
                    {
                        string p = ap.MainModule.FileName;
                        if (!string.IsNullOrEmpty(p) && File.Exists(p)) preferred.Add(p);
                    }
                    catch { }
                    finally { try { ap.Dispose(); } catch { } }
                }
            }
            catch { }
            try
            {
                string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                if (!string.IsNullOrEmpty(local)) preferred.Add(Path.Combine(local, @"Android\Sdk\platform-tools\adb.exe"));
            }
            catch { }
            preferred.Add(@"C:\platform-tools\adb.exe");
            preferred.Add(@"D:\platform-tools\adb.exe");
            foreach (string p in preferred)
            {
                if (File.Exists(p)) return p;
            }

            var roots = new List<string>();
            try
            {
                foreach (Process p in Process.GetProcessesByName("Androws"))
                {
                    try
                    {
                        string exe = p.MainModule.FileName;   // <root>\Application\<ver>\Androws.exe
                        DirectoryInfo d = new DirectoryInfo(Path.GetDirectoryName(exe));
                        if (d != null && d.Parent != null && d.Parent.Parent != null)
                            roots.Add(d.Parent.Parent.FullName);
                    }
                    catch { }
                    finally { try { p.Dispose(); } catch { } }
                }
            }
            catch { }
            roots.Add(@"D:\Free_APP\Androws");
            roots.Add(@"C:\Program Files\Androws");
            roots.Add(@"C:\Program Files (x86)\Androws");
            roots.Add(@"D:\Program Files\Androws");

            var hits = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string r in roots)
            {
                if (!seen.Add(r)) continue;
                string appDir = Path.Combine(r, "Application");
                if (!Directory.Exists(appDir)) continue;
                foreach (string d in Directory.GetDirectories(appDir))
                {
                    string a = Path.Combine(d, "adb.exe");
                    if (File.Exists(a)) hits.Add(a);
                }
            }
            if (hits.Count == 0)
                throw new CoreException("未找到 adb.exe：请安装应用宝电脑版，或把 platform-tools 里的 adb.exe 放到程序同目录；也可用环境变量 KUGOU_ADB 指定完整路径");
            hits.Sort(StringComparer.OrdinalIgnoreCase);
            return hits[hits.Count - 1];
        }

        public static string Run(string args, int timeoutMs)
        {
            return RunExe(ExePath, args, timeoutMs);
        }

        static string RunExe(string file, string args, int timeoutMs)
        {
            var psi = new ProcessStartInfo(file, args);
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;

            using (Process p = new Process())
            {
                p.StartInfo = psi;
                try { p.Start(); }
                catch (Exception e) { throw new CoreException("启动 adb 失败: " + e.Message); }
                string outp = p.StandardOutput.ReadToEnd();
                string err = p.StandardError.ReadToEnd();
                if (!p.WaitForExit(timeoutMs))
                {
                    try { p.Kill(); } catch { }
                    throw new CoreException("adb 命令超时: " + args);
                }
                string all = outp;
                if (err.Trim().Length > 0) all += "\n" + err;
                return all.TrimEnd();
            }
        }

        static readonly object SerialSync = new object();

        /// <summary>从 adb devices 里挑在线设备：优先应用宝模拟器 127.0.0.1:*，没有模拟器时回退到 USB 手机</summary>
        static string PickLocalDevice(string devicesOut, string prefer)
        {
            string first = null;
            string usbFirst = null;
            if (string.IsNullOrEmpty(devicesOut)) return null;
            foreach (string raw in devicesOut.Split('\n'))
            {
                string[] parts = raw.Trim().Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                if (parts.Length < 2) continue;
                if (parts[1] != "device") continue;
                bool local = parts[0].StartsWith("127.0.0.1:", StringComparison.Ordinal);
                bool usb = !parts[0].StartsWith("emulator-", StringComparison.Ordinal);
                if (!local && !usb) continue;
                if (prefer != null && parts[0] == prefer) return prefer;
                if (local && first == null) first = parts[0];
                if (usb && usbFirst == null) usbFirst = parts[0];
            }
            return first ?? usbFirst;
        }

        /// <summary>列出应用宝引擎进程（Androws / AndrowsVm）正在监听的端口——adb 调试口就在里面</summary>
        static List<string> AndrowsListenPorts()
        {
            var res = new List<string>();
            var pids = new HashSet<string>();
            foreach (string name in new[] { "Androws", "AndrowsVm" })
            {
                try
                {
                    foreach (Process p in Process.GetProcessesByName(name))
                    {
                        try { pids.Add(p.Id.ToString(CultureInfo.InvariantCulture)); }
                        finally { try { p.Dispose(); } catch { } }
                    }
                }
                catch { }
            }
            if (pids.Count == 0) return res;
            string ns;
            try { ns = RunExe("netstat.exe", "-ano -p TCP", 5000); }
            catch { return res; }
            foreach (string raw in ns.Split('\n'))
            {
                string[] part = raw.Trim().Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                if (part.Length < 5) continue;
                if (!part[0].Equals("TCP", StringComparison.OrdinalIgnoreCase)) continue;
                if (!part[3].Equals("LISTENING", StringComparison.OrdinalIgnoreCase)) continue;
                if (!pids.Contains(part[4])) continue;
                string local = part[1];
                int idx = local.LastIndexOf(':');
                if (idx < 0) continue;
                string port = local.Substring(idx + 1);
                if (!res.Contains(port)) res.Add(port);
            }
            return res;
        }

        /// <summary>
        /// 动态发现模拟器串号：先看 adb devices 里有没有 127.0.0.1:* 的在线设备；
        /// 没有就扫应用宝进程监听的端口逐个 adb connect。找到后更新 Cfg.Serial。
        /// </summary>
        public static bool DiscoverSerial()
        {
            lock (SerialSync)
            {
                if (Cfg.SerialLocked) return false;
                try
                {
                    string list = Run("devices", 6000);
                    string pick = PickLocalDevice(list, Cfg.Serial);
                    if (pick != null)
                    {
                        if (pick != Cfg.Serial) { Cfg.Serial = pick; AdbSocket.Available = true; }
                        return true;
                    }
                    int tried = 0;
                    foreach (string port in AndrowsListenPorts())
                    {
                        if (++tried > 8) break;
                        string addr = "127.0.0.1:" + port;
                        try { Run("connect " + addr, 5000); } catch { continue; }
                        try
                        {
                            string l2 = Run("devices", 6000);
                            if (PickLocalDevice(l2, addr) != null)
                            {
                                Cfg.Serial = addr;
                                AdbSocket.Available = true;
                                return true;
                            }
                        }
                        catch { }
                    }
                }
                catch { }
                return false;
            }
        }

        public static void Connect()
        {
            DiscoverSerial();
            try { Run("connect " + Cfg.Serial, 8000); } catch { }
            Thread.Sleep(500);
            try
            {
                string list = Run("devices", 6000);
                string pick = PickLocalDevice(list, Cfg.Serial);
                if (pick != null && pick != Cfg.Serial) Cfg.Serial = pick;
            }
            catch { }
        }

        public static string Shell(string cmd, int timeoutMs)
        {
            // 优先直连 adb server（省掉 adb.exe 进程启动，约省 30ms）
            string fast = AdbSocket.Shell(cmd, timeoutMs);
            if (fast != null) return fast;

            string quoted = "\"" + cmd.Replace("\"", "\\\"") + "\"";
            string outp = Run("-s " + Cfg.Serial + " shell " + quoted, timeoutMs);
            if (IsOffline(outp))
            {
                Connect();
                outp = Run("-s " + Cfg.Serial + " shell " + quoted, timeoutMs);
                if (IsOffline(outp))
                    throw new CoreException("调试通道断开: " + outp.Trim());
            }
            return outp;
        }

        static bool IsOffline(string s)
        {
            if (string.IsNullOrEmpty(s)) return false;
            return s.IndexOf("device offline", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("no devices", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("error: closed", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("not found", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        public static bool CheckTimeout()
        {
            if (AdbSocket.Available && AdbSocket.CheckDevice()) return true;
            // 串号可能过期（应用宝换端口重启过）：重新发现一次再查
            if (DiscoverSerial() && AdbSocket.Available && AdbSocket.CheckDevice()) return true;
            try
            {
                string outp = Run("devices", 6000);
                if (PickLocalDevice(outp, Cfg.Serial) != null) return true;
            }
            catch { }
            return false;
        }
    }

    // ============================================================ 媒体会话
    internal sealed class Session
    {
        public int StateCode;
        public string State = "unknown";
        public long PositionMs;
        public double Speed = 1.0;
        public long UpdatedAt;
        public long NowMs;
        public bool Active;
        public bool HasState;
        public string RawTitle = "";
        public string RawArtist = "";
        public string Album = "";
        public string Title = "";
        public string Artist = "";
        public long DurationMs;
        public string DurationSource = "";

        public long UpdatedAgeMs { get { if (!HasState) return 0; long a = NowMs - UpdatedAt; return a < 0 ? 0 : a; } }

        public long EstimatedPositionMs
        {
            get
            {
                if (!HasState) return 0;
                if (PositionMs < 0) return -1;   // 会话未上报有效进度
                long est = PositionMs;
                if (State == "playing" || State == "buffering")
                    est = PositionMs + (long)(UpdatedAgeMs * Speed);
                if (est < 0) est = 0;
                if (DurationMs > 0 && est > DurationMs) est = DurationMs;
                return est;
            }
        }

        // 注意：切歌过渡期酷狗可能上报 position=-1（未知），必须允许负号，否则整条状态解析失败
        // 兼容 Android 13（state=3）和 Android 17（state=PLAYING(3)）两种 dumpsys 输出
        public static readonly Regex ReState = new Regex(
            @"state=PlaybackState \{state=(?:[A-Za-z_]+)?\(?(-?\d+)\)?, position=(-?\d+).*?speed=([\d.]+), updated=(\d+), actions=(\d+)",
            RegexOptions.Compiled);
        public static readonly Regex ReDesc = new Regex(@"description=([^\r\n]*)", RegexOptions.Compiled);
        public static readonly Regex ReActive = new Regex(@"active=(true|false)", RegexOptions.Compiled);
        public static readonly Regex ReDuration = new Regex(@"duration=(\S+)", RegexOptions.Compiled);
        public static readonly Regex ReUptime = new Regex(@"__UP__([\d.]+)");

        public static Session Read()
        {
            string outp = Adb.Shell("dumpsys media_session; echo __UP__$(cat /proc/uptime)", Cfg.AdbTimeoutMs);
            return Parse(outp);
        }

        public static Session Parse(string dumpsys)
        {
            Session s = new Session();
            double up = 0;
            Match mu = ReUptime.Match(dumpsys);
            if (mu.Success) double.TryParse(mu.Groups[1].Value, NumberStyles.Float, CultureInfo.InvariantCulture, out up);
            s.NowMs = (long)(up * 1000);

            string block = ExtractBlock(dumpsys);
            if (block == null)
                throw new CoreException("未发现酷狗概念版的媒体会话，请先在设备（模拟器或手机）上打开酷狗概念版并播放一次歌曲");

            Match m = ReState.Match(block);
            if (m.Success)
            {
                s.HasState = true;
                s.StateCode = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
                s.State = Cfg.StateName(s.StateCode);
                s.PositionMs = long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
                double.TryParse(m.Groups[3].Value, NumberStyles.Float, CultureInfo.InvariantCulture, out s.Speed);
                s.UpdatedAt = long.Parse(m.Groups[4].Value, CultureInfo.InvariantCulture);
            }

            Match ma = ReActive.Match(block);
            if (ma.Success) s.Active = ma.Groups[1].Value == "true";

            Match md = ReDesc.Match(block);
            if (md.Success)
            {
                string desc = md.Groups[1].Value;
                string[] parts = desc.Split(',');
                s.RawTitle = parts.Length > 0 ? parts[0].Trim() : "";
                s.RawArtist = parts.Length > 1 ? parts[1].Trim() : "";
                if (parts.Length > 2)
                {
                    string[] rest = new string[parts.Length - 2];
                    Array.Copy(parts, 2, rest, 0, rest.Length);
                    s.Album = string.Join(",", rest).Trim();
                }
                SplitTitleArtist(s);
            }

            Match mdu = ReDuration.Match(block);
            if (mdu.Success) s.DurationMs = ParseDuration(mdu.Groups[1].Value);

            if (s.Title.Length == 0) s.Title = s.RawTitle;
            if (s.Artist.Length == 0) s.Artist = s.RawArtist;
            return s;
        }

        // 酷狗常把「歌手 - 歌名」整体塞进标题字段，这里拆开便于搜歌词
        static void SplitTitleArtist(Session s)
        {
            string raw = s.RawTitle == null ? "" : s.RawTitle;
            int idx = raw.LastIndexOf(" - ", StringComparison.Ordinal);
            if (idx > 0 && idx < raw.Length - 3)
            {
                s.Artist = raw.Substring(0, idx).Trim();
                s.Title = raw.Substring(idx + 3).Trim();
            }
            else
            {
                s.Title = raw.Trim();
                s.Artist = (s.RawArtist ?? "").Trim();
            }
        }

        static string ExtractBlock(string dumpsys)
        {
            if (string.IsNullOrEmpty(dumpsys)) return null;
            string[] lines = dumpsys.Replace("\r\n", "\n").Split('\n');
            int start = -1;
            for (int i = 0; i < lines.Length; i++)
            {
                if (lines[i].IndexOf("package=" + Cfg.Pkg, StringComparison.Ordinal) >= 0) { start = i; break; }
            }
            if (start < 0) return null;
            var sb = new StringBuilder();
            for (int i = start; i < lines.Length; i++)
            {
                string ln = lines[i];
                if (i > start && ln.IndexOf("package=", StringComparison.Ordinal) >= 0) break;
                if (ln.StartsWith("Audio playback", StringComparison.Ordinal)) break;
                if (ln.IndexOf("__UP__", StringComparison.Ordinal) >= 0) break;
                sb.AppendLine(ln);
            }
            return sb.ToString();
        }

        static long ParseDuration(string v)
        {
            if (string.IsNullOrEmpty(v)) return 0;
            Match m = Regex.Match(v, @"^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$");
            if (m.Success)
            {
                long h = m.Groups[1].Success ? long.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) : 0;
                double mm = double.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
                double ss = double.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture);
                return (long)((h * 3600 + mm * 60 + ss) * 1000);
            }
            long ms;
            if (long.TryParse(v, out ms)) return ms;
            return 0;
        }

        public Dictionary<string, object> ToDict()
        {
            var d = new Dictionary<string, object>();
            d["ok"] = true;
            d["package"] = Cfg.Pkg;
            d["state"] = State;
            d["state_code"] = StateCode;
            d["playing"] = State == "playing";
            d["active"] = Active;
            d["title"] = Title;
            d["artist"] = Artist;
            d["album"] = Album;
            d["raw_title"] = RawTitle;
            d["raw_artist"] = RawArtist;
            d["position_ms"] = PositionMs;
            d["estimated_position_ms"] = EstimatedPositionMs;
            d["updated_age_ms"] = UpdatedAgeMs;
            d["speed"] = Speed;
            if (DurationMs > 0)
            {
                d["duration_ms"] = DurationMs;
                if (DurationSource.Length > 0) d["duration_source"] = DurationSource;
            }
            d["timestamp"] = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalSeconds;
            return d;
        }
    }

    // ============================================================ 播放控制
    internal static class Control
    {
        public static Session Dispatch(string action) { return Dispatch(action, 110); }

        // 播/暂/停属即时动作（首次等 110ms 足够）；切歌需要等系统会话重建，首次等待给足
        public static Session Dispatch(string action, int firstWaitMs)
        {
            Adb.Shell("cmd media_session dispatch " + action, 10000);
            // 切歌/跳转后系统会话需要一小段时间才上报新状态，最多重试 4 次
            Session s = null;
            for (int i = 0; i < 4; i++)
            {
                Thread.Sleep(i == 0 ? firstWaitMs : 200);
                s = Session.Read();
                if (s.HasState && s.PositionMs >= 0 && s.State != "none" && s.State != "stopped") return s;
            }
            return s;
        }

        public static Session Play() { return Dispatch("play"); }
        public static Session Pause() { return Dispatch("pause"); }
        public static Session Stop() { return Dispatch("stop"); }
        public static Session Next() { return Dispatch("next", 250); }
        public static Session Previous() { return Dispatch("previous", 250); }
        public static Session Seek(long ms)
        {
            if (ms < 0) ms = 0;
            string outp = Adb.Shell("cmd media_session dispatch seek-to " + ms.ToString(CultureInfo.InvariantCulture), 10000);
            if (outp.IndexOf("unknown dispatch code", StringComparison.OrdinalIgnoreCase) >= 0
                || outp.IndexOf("usage: media_session", StringComparison.OrdinalIgnoreCase) >= 0)
                throw new CoreException("当前 Android 引擎不支持精确跳转（cmd media_session 只支持 play/pause/next/previous/stop 等按键指令，没有 seek-to），"
                    + "请改为操作酷狗界面的进度条");
            Thread.Sleep(300);
            return Session.Read();
        }

        public static Session Toggle()
        {
            Session s = Session.Read();
            if (s.State == "playing") return Pause();
            return Play();
        }

        public static Session PlayPause() { return Dispatch("play-pause", 200); }
        public static Session Rewind() { return Dispatch("rewind", 200); }
        public static Session FastForward() { return Dispatch("fast-forward", 200); }

        static readonly Regex ReVolume = new Regex(@"volume is (\d+) in range \[(\d+)\.\.(\d+)\]", RegexOptions.Compiled);

        public static Dictionary<string, object> Volume()
        {
            string outp = Adb.Shell("cmd media_session volume --stream 3 --get", 10000);
            Match m = ReVolume.Match(outp ?? "");
            if (!m.Success) throw new CoreException("读取音量失败（当前 Android 引擎不支持 media_session volume）");
            var d = new Dictionary<string, object>();
            d["ok"] = true;
            d["service"] = "kugou-core";
            d["stream"] = 3;
            d["volume"] = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            d["min"] = int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
            d["max"] = int.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture);
            return d;
        }

        public static Dictionary<string, object> VolumeSet(int value)
        {
            Dictionary<string, object> cur = Volume();
            int min = Convert.ToInt32(cur["min"], CultureInfo.InvariantCulture);
            int max = Convert.ToInt32(cur["max"], CultureInfo.InvariantCulture);
            if (value < min) value = min;
            if (value > max) value = max;
            Adb.Shell("cmd media_session volume --stream 3 --set " + value.ToString(CultureInfo.InvariantCulture), 10000);
            Thread.Sleep(80);
            return Volume();
        }

        public static Dictionary<string, object> VolumeAdj(string dir)
        {
            string d = (dir ?? "").Trim().ToLowerInvariant();
            if (d != "raise" && d != "lower") throw new CoreException("volume adj 只能是 raise 或 lower");
            Adb.Shell("cmd media_session volume --stream 3 --adj " + d, 10000);
            Thread.Sleep(80);
            return Volume();
        }
    }

    // ============================================================ 歌词
    internal static class Lyrics
    {
        static readonly JavaScriptSerializer Ser = new JavaScriptSerializer();
        public static readonly Regex ReMeta = new Regex(@"^\[(ti|ar|al|by|offset):(.*)\]$", RegexOptions.Compiled);
        public static readonly Regex ReStamp = new Regex(@"\[(\d+):(\d+(?:\.\d+)?)\]", RegexOptions.Compiled);

        static Lyrics()
        {
            Ser.MaxJsonLength = int.MaxValue;
            try
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)12288;
            }
            catch { }
            try { ServicePointManager.DefaultConnectionLimit = 16; } catch { }
        }

        public static string UrlEncode(string s)
        {
            if (s == null) return "";
            var sb = new StringBuilder();
            byte[] bytes = Encoding.UTF8.GetBytes(s);
            foreach (byte b in bytes)
            {
                char c = (char)b;
                if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
                    || c == '-' || c == '_' || c == '.' || c == '~')
                    sb.Append(c);
                else
                    sb.Append('%').Append(((int)b).ToString("X2", CultureInfo.InvariantCulture));
            }
            return sb.ToString();
        }

        static Dictionary<string, object> GetJson(string url)
        {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
            req.Timeout = Cfg.HttpTimeoutMs;
            req.ReadWriteTimeout = Cfg.HttpTimeoutMs;
            req.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                string text = sr.ReadToEnd();
                object o = Ser.DeserializeObject(text);
                return o as Dictionary<string, object>;
            }
        }

        static object Field(Dictionary<string, object> d, string k)
        {
            if (d == null) return null;
            object v;
            return d.TryGetValue(k, out v) ? v : null;
        }

        static string Str(object o)
        {
            if (o == null) return "";
            return Convert.ToString(o, CultureInfo.InvariantCulture) ?? "";
        }

        static long Num(object o)
        {
            if (o == null) return 0;
            long r;
            string s = Str(o);
            if (long.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out r)) return r;
            double d;
            if (double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out d)) return (long)d;
            return 0;
        }

        public static Dictionary<string, object> SearchSong(string title, string artist)
        {
            string keyword = (title + " " + (artist ?? "")).Trim();
            string url = "http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword="
                + UrlEncode(keyword) + "&page=1&pagesize=5";
            Dictionary<string, object> data = GetJson(url);
            Dictionary<string, object> d = Field(data, "data") as Dictionary<string, object>;
            object[] arr = Field(d, "info") as object[];
            if (arr == null || arr.Length == 0) return null;
            foreach (object it in arr)
            {
                var m = it as Dictionary<string, object>;
                if (m != null && Str(Field(m, "songname")) == title) return m;
            }
            return arr[0] as Dictionary<string, object>;
        }

        // 搜索结果里的 trans_param.union_cover 是模板地址：http://imge.kugou.com/stdmusic/{size}/...
        public static string FindCoverUrl(string title, string artist)
        {
            Dictionary<string, object> hit = SearchSong(title, artist);
            if (hit == null) return null;
            var tp = Field(hit, "trans_param") as Dictionary<string, object>;
            string u = Str(Field(tp, "union_cover"));
            if (u.Length == 0) return null;
            u = u.Replace("{size}", "1000");
            if (u.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
                u = "https://" + u.Substring(7);
            return u;
        }

        public static byte[] DownloadBytes(string url)
        {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
            req.Timeout = Cfg.HttpTimeoutMs;
            req.ReadWriteTimeout = Cfg.HttpTimeoutMs;
            req.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (Stream s = resp.GetResponseStream())
            using (var ms = new MemoryStream())
            {
                byte[] buf = new byte[8192];
                int n;
                while ((n = s.Read(buf, 0, buf.Length)) > 0)
                {
                    ms.Write(buf, 0, n);
                    if (ms.Length > 4 * 1024 * 1024) throw new CoreException("封面文件过大");
                }
                return ms.ToArray();
            }
        }

        public static Dictionary<string, object> Fetch(string title, string artist, bool useCache, out string cachePath)
        {
            cachePath = "";
            if (string.IsNullOrEmpty(title))
                throw new CoreException("当前没有可识别的歌曲，无法获取歌词");

            long durationMs = 0;
            if (!Directory.Exists(Cfg.CacheDir))
            {
                try { Directory.CreateDirectory(Cfg.CacheDir); } catch { }
            }
            string safe = Regex.Replace(((artist ?? "") + " - " + title).Trim(' ', '-'), "[\\\\/:*?\"<>|]", "_");
            if (safe.Length > 120) safe = safe.Substring(0, 120);
            cachePath = Path.Combine(Cfg.CacheDir, safe + ".lrc");

            string lrc = null;
            string source = "kugou";
            if (useCache && File.Exists(cachePath))
            {
                try { lrc = File.ReadAllText(cachePath, Encoding.UTF8); source = "cache"; }
                catch { lrc = null; }
            }
            if (lrc == null)
            {
                Dictionary<string, object> hit = SearchSong(title, artist);
                if (hit == null) throw new CoreException("酷狗曲库未搜到歌曲: " + title);
                string hash = Str(Field(hit, "hash"));
                string songname = Str(Field(hit, "songname"));
                string singername = Str(Field(hit, "singername"));
                if (durationMs == 0) durationMs = Num(Field(hit, "duration")) * 1000;
                if (songname.Length == 0) songname = title;
                if (singername.Length == 0) singername = artist ?? "";

                string key = singername.Length > 0 ? singername + " - " + songname : songname;
                string curl = "https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword="
                    + UrlEncode(key) + "&duration=" + durationMs.ToString(CultureInfo.InvariantCulture)
                    + "&hash=" + UrlEncode(hash);
                Dictionary<string, object> cs = GetJson(curl);
                object[] cands = Field(cs, "candidates") as object[];
                if (cands == null || cands.Length == 0) throw new CoreException("歌曲《" + title + "》暂无歌词");
                var cand = cands[0] as Dictionary<string, object>;
                string durl = "https://lyrics.kugou.com/download?ver=1&client=pc&id="
                    + Str(Field(cand, "id")) + "&accesskey=" + Str(Field(cand, "accesskey")) + "&fmt=lrc&charset=utf8";
                Dictionary<string, object> dl = GetJson(durl);
                if (Num(Field(dl, "status")) != 200 || Str(Field(dl, "content")).Length == 0)
                    throw new CoreException("歌词下载失败: " + Str(Field(dl, "errmsg")));
                byte[] raw = Convert.FromBase64String(Str(Field(dl, "content")));
                lrc = Encoding.UTF8.GetString(raw);
                try { File.WriteAllText(cachePath, lrc, new UTF8Encoding(false)); } catch { }
            }

            var meta = new Dictionary<string, object>();
            List<object> lines = ParseLrc(lrc, meta);

            var res = new Dictionary<string, object>();
            res["ok"] = true;
            res["title"] = title;
            res["artist"] = artist ?? "";
            res["source"] = source;
            res["meta"] = meta;
            res["lrc"] = lrc;
            res["lines"] = lines;
            res["cache_file"] = cachePath;
            return res;
        }

        public static List<object> ParseLrc(string lrc, Dictionary<string, object> meta)
        {
            var lines = new List<object>();
            var times = new List<long>();
            var texts = new List<string>();
            foreach (string raw in lrc.Replace("\r\n", "\n").Split('\n'))
            {
                string line = raw.Trim();
                if (line.Length == 0) continue;
                Match mm = ReMeta.Match(line);
                if (mm.Success)
                {
                    if (meta != null) meta[mm.Groups[1].Value] = mm.Groups[2].Value.Trim();
                    continue;
                }
                MatchCollection stamps = ReStamp.Matches(line);
                if (stamps.Count == 0) continue;
                string text = ReStamp.Replace(line, "").Trim();
                if (text.Length == 0) continue;
                foreach (Match st in stamps)
                {
                    long mmin = long.Parse(st.Groups[1].Value, CultureInfo.InvariantCulture);
                    double sec = double.Parse(st.Groups[2].Value, NumberStyles.Float, CultureInfo.InvariantCulture);
                    times.Add(mmin * 60000 + (long)(sec * 1000));
                    texts.Add(text);
                }
            }
            // 按时间排序（插入排序足够，歌词行数很小）
            var order = new List<int>();
            for (int i = 0; i < times.Count; i++) order.Add(i);
            order.Sort(delegate (int a, int b)
            {
                int c = times[a].CompareTo(times[b]);
                return c != 0 ? c : a.CompareTo(b);
            });
            foreach (int i in order)
            {
                var item = new Dictionary<string, object>();
                item["time_ms"] = times[i];
                item["text"] = texts[i];
                lines.Add(item);
            }
            return lines;
        }
    }

    // ============================================================ 对外接口
    internal static class Api
    {
        public static Dictionary<string, object> Status(bool full)
        {
            Session s = Session.Read();
            if (full && s.DurationMs == 0 && s.Title.Length > 0)
            {
                try
                {
                    Dictionary<string, object> hit = Lyrics.SearchSong(s.Title, s.Artist);
                    if (hit != null)
                    {
                        long dur = 0;
                        object d = null;
                        if (hit.TryGetValue("duration", out d))
                        {
                            string sv = Convert.ToString(d, CultureInfo.InvariantCulture);
                            long tmp;
                            if (long.TryParse(sv, out tmp)) dur = tmp * 1000;
                        }
                        if (dur > 0) { s.DurationMs = dur; s.DurationSource = "kugou"; }
                    }
                }
                catch { }
            }
            var sd = s.ToDict();
            sd["service"] = "kugou-core";   // 端口探测靠它认人：别的本地 HTTP 服务回的 /status 不算内核
            return sd;
        }

        public static Dictionary<string, object> LyricsOf(string title, string artist, bool useCache)
        {
            if (string.IsNullOrEmpty(title))
            {
                Session s = Session.Read();
                title = s.Title;
                artist = s.Artist;
            }
            string cachePath;
            return Lyrics.Fetch(title, artist, useCache, out cachePath);
        }

        public static byte[] CoverOf(string title, string artist, bool useCache, out string contentType)
        {
            contentType = "image/jpeg";
            if (string.IsNullOrEmpty(title))
            {
                Session s = Session.Read();
                title = s.Title;
                artist = s.Artist;
            }
            if (string.IsNullOrEmpty(title))
                throw new CoreException("当前没有可识别的歌曲，无法获取封面");

            try { if (!Directory.Exists(Cfg.CoverDir)) Directory.CreateDirectory(Cfg.CoverDir); } catch { }
            string safe = Regex.Replace(((artist ?? "") + " - " + title).Trim(' ', '-'), "[\\\\/:*?\"<>|]", "_");
            if (safe.Length > 120) safe = safe.Substring(0, 120);
            string cachePath = Path.Combine(Cfg.CoverDir, safe + "-1000.jpg");

            byte[] bytes = null;
            if (useCache && File.Exists(cachePath))
            {
                try { bytes = File.ReadAllBytes(cachePath); }
                catch { bytes = null; }
            }
            if (bytes == null)
            {
                string url = Lyrics.FindCoverUrl(title, artist);
                if (string.IsNullOrEmpty(url)) throw new CoreException("酷狗曲库未找到歌曲封面: " + title);
                bytes = Lyrics.DownloadBytes(url);
                try { File.WriteAllBytes(cachePath, bytes); } catch { }
            }
            if (bytes == null || bytes.Length < 3)
                throw new CoreException("封面数据为空: " + title);

            // 按文件头判断真实类型（酷狗绝大多数是 jpg，也兼容 png）
            if (bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E) contentType = "image/png";
            else if (bytes[0] == 0x47 && bytes[1] == 0x49 && bytes[2] == 0x46) contentType = "image/gif";
            else contentType = "image/jpeg";
            return bytes;
        }

        public static Dictionary<string, object> CurrentLine(long offsetMs, bool useCache)
        {
            Session s = Session.Read();
            string cachePath;
            Dictionary<string, object> ly = Lyrics.Fetch(s.Title, s.Artist, useCache, out cachePath);
            long pos = s.EstimatedPositionMs + offsetMs;
            var lines = (List<object>)ly["lines"];
            Dictionary<string, object> cur = null;
            int idx = -1;
            for (int i = 0; i < lines.Count; i++)
            {
                var it = (Dictionary<string, object>)lines[i];
                long t = Convert.ToInt64(it["time_ms"], CultureInfo.InvariantCulture);
                if (t <= pos) { cur = it; idx = i; }
                else break;
            }
            var res = new Dictionary<string, object>();
            res["ok"] = true;
            res["title"] = s.Title;
            res["artist"] = s.Artist;
            res["state"] = s.State;
            res["position_ms"] = pos;
            res["line"] = cur;
            res["index"] = idx;
            res["total"] = lines.Count;
            if (idx >= 0 && idx + 1 < lines.Count) res["next_line"] = lines[idx + 1];
            return res;
        }
    }

    // ============================================================ 迷你 JSON 序列化（中文不转义）
    internal static class Json
    {
        public static string Serialize(object o)
        {
            var sb = new StringBuilder();
            Write(sb, o);
            return sb.ToString();
        }

        static void Write(StringBuilder sb, object o)
        {
            if (o == null) { sb.Append("null"); return; }
            if (o is string) { WriteString(sb, (string)o); return; }
            if (o is bool) { sb.Append(((bool)o) ? "true" : "false"); return; }
            if (o is int || o is long || o is short || o is byte) { sb.Append(Convert.ToString(o, CultureInfo.InvariantCulture)); return; }
            if (o is double || o is float || o is decimal)
            {
                sb.Append(Convert.ToString(o, CultureInfo.InvariantCulture));
                return;
            }
            var dict = o as IDictionary<string, object>;
            if (dict != null)
            {
                sb.Append('{');
                bool first = true;
                foreach (KeyValuePair<string, object> kv in dict)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    WriteString(sb, kv.Key);
                    sb.Append(':');
                    Write(sb, kv.Value);
                }
                sb.Append('}');
                return;
            }
            var list = o as System.Collections.IEnumerable;
            if (list != null)
            {
                sb.Append('[');
                bool first = true;
                foreach (object it in list)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    Write(sb, it);
                }
                sb.Append(']');
                return;
            }
            WriteString(sb, o.ToString());
        }

        static void WriteString(StringBuilder sb, string s)
        {
            sb.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
        }
    }

    // ============================================================ 本地 HTTP 服务
    internal sealed class HttpServer
    {
        readonly int _port;
        readonly bool _lan;
        static string _remoteHtml;

        public HttpServer(int port, bool lan) { _port = port; _lan = lan; }

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetHandleInformation(IntPtr hObject, int dwMask, int dwFlags);

        static string RemoteHtml()
        {
            if (_remoteHtml != null) return _remoteHtml;
            var asm = typeof(HttpServer).Assembly;
            using (Stream s = asm.GetManifestResourceStream("KugouCore.remote.html"))
            {
                if (s == null) throw new CoreException("内核缺少内置遥控页面资源");
                using (var r = new StreamReader(s, Encoding.UTF8)) _remoteHtml = r.ReadToEnd();
            }
            return _remoteHtml;
        }

        static List<string> RemoteUrls(int port)
        {
            var ips = new List<string>();
            try
            {
                foreach (IPAddress ip in Dns.GetHostAddresses(Dns.GetHostName()))
                {
                    if (ip.AddressFamily != AddressFamily.InterNetwork) continue;
                    if (IPAddress.IsLoopback(ip)) continue;
                    string a = ip.ToString();
                    if (a.StartsWith("169.254.", StringComparison.Ordinal) || a == "0.0.0.0") continue;
                    if (!ips.Contains(a)) ips.Add(a);
                }
            }
            catch { }
            ips.Sort(delegate(string a, string b)
            {
                int ra = LanRank(a), rb = LanRank(b);
                return ra != rb ? ra.CompareTo(rb) : string.CompareOrdinal(a, b);
            });
            var urls = new List<string>();
            foreach (string a in ips) urls.Add("http://" + a + ":" + port.ToString(CultureInfo.InvariantCulture) + "/remote");
            return urls;
        }

        static int LanRank(string ip)
        {
            if (ip.StartsWith("192.168.", StringComparison.Ordinal)) return 0;
            if (ip.StartsWith("10.", StringComparison.Ordinal)) return 1;
            if (ip.StartsWith("172.", StringComparison.Ordinal)) return 2;
            return 3;
        }

        public void Start()
        {
            var listener = new TcpListener(_lan ? IPAddress.Any : IPAddress.Loopback, _port);
            listener.Start();
            /* 监听套接字不能被子进程继承：本内核会起 adb.exe，adb 的 fork-server 常驻后台，
             * 一旦它继承了监听句柄，内核退出后端口还会被「幽灵监听」占着（能 netstat 看到、
             * 连不上、新内核也绑不上），只能靠重启 adb 才能清掉。这里创建后立刻关掉继承标志。 */
            try { SetHandleInformation(listener.Server.Handle, 1 /* HANDLE_FLAG_INHERIT */, 0); } catch { }
            Console.WriteLine("酷狗控制内核已启动: http://127.0.0.1:" + _port + "  (Ctrl+C 退出)");
            if (_lan)
            {
                foreach (string u in RemoteUrls(_port)) Console.WriteLine("手机遥控: " + u);
            }
            while (true)
            {
                TcpClient client;
                try { client = listener.AcceptTcpClient(); }
                catch { continue; }
                ThreadPool.QueueUserWorkItem(Handle, client);
            }
        }

        void Handle(object state)
        {
            var client = (TcpClient)state;
            try
            {
                using (client)
                using (NetworkStream ns = client.GetStream())
                {
                    ns.ReadTimeout = 5000;
                    ns.WriteTimeout = 20000;
                    string head = ReadRequestHead(ns);
                    if (head == null) return;
                    string requestLine = head.Replace("\r\n", "\n").Split('\n')[0].Trim();
                    if (requestLine.Length == 0) return;
                    string[] parts = requestLine.Split(' ');
                    if (parts.Length < 2) return;
                    string method = parts[0];
                    string target = parts[1];

                    string path = target;
                    string query = "";
                    int qi = target.IndexOf('?');
                    if (qi >= 0) { path = target.Substring(0, qi); query = target.Substring(qi + 1); }
                    if (path.Length > 1 && path.EndsWith("/", StringComparison.Ordinal)) path = path.TrimEnd('/');
                    if (path.Length == 0) path = "/";

                    if (method == "OPTIONS")
                    {
                        WriteResponse(ns, 204, "application/json; charset=utf-8", new byte[0]);
                        return;
                    }

                    byte[] body;
                    string ctype = "application/json; charset=utf-8";
                    int code = 200;
                    try
                    {
                        object result = Route(path, query, ref ctype);
                        if (result is byte[]) body = (byte[])result;
                        else body = Encoding.UTF8.GetBytes(Json.Serialize(result));
                    }
                    catch (CoreException e)
                    {
                        code = 400;   // 参数/能力类错误用 400，便于调用方区分
                        var err = new Dictionary<string, object>();
                        err["ok"] = false;
                        err["service"] = "kugou-core";
                        err["error"] = e.Message;
                        body = Encoding.UTF8.GetBytes(Json.Serialize(err));
                    }
                    catch (Exception e)
                    {
                        code = 500;
                        var err = new Dictionary<string, object>();
                        err["ok"] = false;
                        err["service"] = "kugou-core";
                        err["error"] = e.GetType().Name + ": " + e.Message;
                        body = Encoding.UTF8.GetBytes(Json.Serialize(err));
                    }
                    WriteResponse(ns, code, ctype, body);
                }
            }
            catch { }
        }

        object Route(string path, string query, ref string ctype)
        {
            string p = path.ToLowerInvariant();
            if (p == "/remote")
            {
                ctype = "text/html; charset=utf-8";
                return Encoding.UTF8.GetBytes(RemoteHtml());
            }
            if (p == "/remote-info")
            {
                var d = new Dictionary<string, object>();
                d["ok"] = true;
                d["service"] = "kugou-core";
                d["lan"] = _lan;
                d["port"] = _port;
                var urls = new List<object>();
                if (_lan)
                {
                    foreach (string u in RemoteUrls(_port)) urls.Add(u);
                }
                d["urls"] = urls;
                return d;
            }
            if (p == "/" || p == "/health")
            {
                var d = new Dictionary<string, object>();
                bool ok = Adb.CheckTimeout();
                d["ok"] = ok;
                d["service"] = "kugou-core";
                d["lang"] = "csharp-native";
                d["channel"] = "adb";
                d["serial"] = Cfg.Serial;
                if (!ok) d["error"] = "调试通道未就绪，请确认模拟器或手机已通过 ADB 连接且已授权，酷狗概念版已打开并播放过歌曲";
                return d;
            }
            bool full = GetQuery(query, "full") == "1";
            if (p == "/status") return Api.Status(full);
            if (p == "/play") { var d = Control.Play().ToDict(); return d; }
            if (p == "/pause") { return Control.Pause().ToDict(); }
            if (p == "/toggle") { return Control.Toggle().ToDict(); }
            if (p == "/next") { return Control.Next().ToDict(); }
            if (p == "/previous") { return Control.Previous().ToDict(); }
            if (p == "/stop") { return Control.Stop().ToDict(); }
            if (p == "/seek")
            {
                long ms = 0;
                long.TryParse(GetQuery(query, "ms"), out ms);
                return Control.Seek(ms).ToDict();
            }
            if (p == "/play-pause") { return Control.PlayPause().ToDict(); }
            if (p == "/rewind") { return Control.Rewind().ToDict(); }
            if (p == "/forward" || p == "/fast-forward") { return Control.FastForward().ToDict(); }
            if (p == "/volume")
            {
                string set = GetQuery(query, "set");
                string adj = GetQuery(query, "adj");
                if (!string.IsNullOrEmpty(set))
                {
                    int v;
                    if (!int.TryParse(set, out v)) throw new CoreException("volume set 必须是整数");
                    return Control.VolumeSet(v);
                }
                if (!string.IsNullOrEmpty(adj)) return Control.VolumeAdj(adj);
                return Control.Volume();
            }
            if (p == "/lyrics")
            {
                var d = Api.LyricsOf(GetQuery(query, "title"), GetQuery(query, "artist"), GetQuery(query, "nocache") != "1");
                if (GetQuery(query, "plain") == "1")
                {
                    ctype = "text/plain; charset=utf-8";
                    return Encoding.UTF8.GetBytes(Convert.ToString(d["lrc"]));
                }
                return d;
            }
            if (p == "/current-line")
            {
                long off = 0;
                long.TryParse(GetQuery(query, "offset"), out off);
                return Api.CurrentLine(off, GetQuery(query, "nocache") != "1");
            }
            if (p == "/cover")
            {
                string ct;
                byte[] img = Api.CoverOf(GetQuery(query, "title"), GetQuery(query, "artist"), GetQuery(query, "nocache") != "1", out ct);
                ctype = ct;
                return img;
            }
            throw new CoreException("未知接口: " + path);
        }

        static string GetQuery(string query, string key)
        {
            if (string.IsNullOrEmpty(query)) return null;
            foreach (string pair in query.Split('&'))
            {
                int eq = pair.IndexOf('=');
                string k = eq >= 0 ? pair.Substring(0, eq) : pair;
                if (k == key) return eq >= 0 ? Uri.UnescapeDataString(pair.Substring(eq + 1).Replace("+", " ")) : "";
            }
            return null;
        }

        // 必须把请求头全部读完，否则直接关闭连接会触发 WinSock 的 RST，客户端报「连接被强制关闭」
        static string ReadRequestHead(NetworkStream ns)
        {
            var buf = new byte[1];
            var sb = new StringBuilder();
            int guard = 0;
            while (guard++ < 16384)
            {
                int n;
                try { n = ns.Read(buf, 0, 1); }
                catch { return null; }
                if (n <= 0) return null;
                sb.Append((char)buf[0]);
                int len = sb.Length;
                if (len >= 4 && sb[len - 1] == '\n' && sb[len - 2] == '\r' && sb[len - 3] == '\n' && sb[len - 4] == '\r')
                    return sb.ToString(0, len - 4);
            }
            return sb.Length == 0 ? null : sb.ToString();
        }

        static void WriteResponse(NetworkStream ns, int code, string ctype, byte[] body)
        {
            var head = new StringBuilder();
            string phrase = code == 200 ? "OK" : code == 204 ? "No Content" : code == 400 ? "Bad Request"
                          : code == 404 ? "Not Found" : code == 503 ? "Service Unavailable" : "Internal Server Error";
            head.Append("HTTP/1.1 ").Append(code).Append(' ').Append(phrase).Append("\r\n");
            head.Append("Content-Type: ").Append(ctype).Append("\r\n");
            head.Append("Content-Length: ").Append(body.Length.ToString(CultureInfo.InvariantCulture)).Append("\r\n");
            head.Append("Access-Control-Allow-Origin: *\r\n");
            head.Append("Access-Control-Allow-Methods: GET, OPTIONS\r\n");
            head.Append("Cache-Control: no-store\r\n");
            head.Append("Connection: close\r\n\r\n");
            byte[] headBytes = Encoding.ASCII.GetBytes(head.ToString());
            ns.Write(headBytes, 0, headBytes.Length);
            if (body.Length > 0) ns.Write(body, 0, body.Length);
            ns.Flush();
        }
    }

    // ============================================================ 入口
    internal static class Program
    {
        static int Main(string[] args)
        {
            try { Console.OutputEncoding = Encoding.UTF8; } catch { }

            string action = args.Length > 0 ? args[0].ToLowerInvariant() : "status";
            var opt = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 1; i < args.Length; i++)
            {
                if (args[i].StartsWith("--", StringComparison.Ordinal))
                {
                    string key = args[i].Substring(2);
                    string val = "1";
                    if (i + 1 < args.Length && !args[i + 1].StartsWith("--", StringComparison.Ordinal))
                    {
                        val = args[i + 1];
                        i++;
                    }
                    opt[key] = val;
                }
            }

            try
            {
                if (action == "server" || action == "serve")
                {
                    int port = Cfg.DefaultPort;
                    string ps;
                    if (opt.TryGetValue("port", out ps)) int.TryParse(ps, out port);
                    new HttpServer(port, opt.ContainsKey("lan")).Start();
                    return 0;
                }
                if (action == "help" || action == "-h" || action == "--help")
                {
                    PrintHelp();
                    return 0;
                }
                if (action == "health")
                {
                    bool ok = Adb.CheckTimeout();
                    var d = new Dictionary<string, object>();
                    d["ok"] = ok;
                    d["adb"] = SafeAdbPath();
                    d["serial"] = Cfg.Serial;
                    if (!ok) d["error"] = "调试通道未就绪";
                    Console.WriteLine(Json.Serialize(d));
                    return ok ? 0 : 1;
                }

                object result;
                switch (action)
                {
                    case "status":
                        result = Api.Status(opt.ContainsKey("full"));
                        break;
                    case "play": result = Control.Play().ToDict(); break;
                    case "pause": result = Control.Pause().ToDict(); break;
                    case "toggle": result = Control.Toggle().ToDict(); break;
                    case "play-pause": result = Control.PlayPause().ToDict(); break;
                    case "rewind": result = Control.Rewind().ToDict(); break;
                    case "forward":
                    case "fast-forward": result = Control.FastForward().ToDict(); break;
                    case "volume":
                    {
                        string sv, av;
                        if (opt.TryGetValue("set", out sv))
                        {
                            int v;
                            int.TryParse(sv, out v);
                            result = Control.VolumeSet(v);
                        }
                        else if (opt.TryGetValue("adj", out av)) result = Control.VolumeAdj(av);
                        else result = Control.Volume();
                        break;
                    }
                    case "next": result = Control.Next().ToDict(); break;
                    case "previous":
                    case "prev": result = Control.Previous().ToDict(); break;
                    case "stop": result = Control.Stop().ToDict(); break;
                    case "seek":
                    {
                        long ms = 0;
                        string sv;
                        if (opt.TryGetValue("ms", out sv)) long.TryParse(sv, out ms);
                        result = Control.Seek(ms).ToDict();
                        break;
                    }
                    case "lyrics":
                    {
                        string title, artist;
                        opt.TryGetValue("title", out title);
                        opt.TryGetValue("artist", out artist);
                        Dictionary<string, object> d = Api.LyricsOf(title, artist, !opt.ContainsKey("nocache"));
                        if (opt.ContainsKey("plain"))
                        {
                            Console.WriteLine(Convert.ToString(d["lrc"]));
                            return 0;
                        }
                        result = d;
                        break;
                    }
                    case "current-line":
                    {
                        long off = 0;
                        string sv;
                        if (opt.TryGetValue("offset", out sv)) long.TryParse(sv, out off);
                        result = Api.CurrentLine(off, !opt.ContainsKey("nocache"));
                        break;
                    }
                    default:
                        Console.WriteLine("{\"ok\":false,\"error\":\"未知动作: " + action + "\"}");
                        PrintHelp();
                        return 2;
                }
                Console.WriteLine(Json.Serialize(result));
                return 0;
            }
            catch (CoreException e)
            {
                Console.WriteLine("{\"ok\":false,\"error\":" + Json.Serialize(e.Message) + "}");
                return 1;
            }
            catch (Exception e)
            {
                Console.WriteLine("{\"ok\":false,\"error\":" + Json.Serialize(e.GetType().Name + ": " + e.Message) + "}");
                return 1;
            }
        }

        static string SafeAdbPath()
        {
            try { return Adb.ExePath; } catch (Exception e) { return "未找到: " + e.Message; }
        }

        static void PrintHelp()
        {
            Console.WriteLine("酷狗概念版控制内核 (C# 原生单文件)");
            Console.WriteLine("用法: KugouCore.exe <action> [--options]");
            Console.WriteLine("  status [--full]          当前歌曲与播放状态（--full 额外补全时长，需联网）");
            Console.WriteLine("  play | pause | toggle    播放 / 暂停 / 切换");
            Console.WriteLine("  play-pause               系统级播放/暂停键");
            Console.WriteLine("  next | previous          下一首 / 上一首");
            Console.WriteLine("  forward | rewind         快进 / 快退按键");
            Console.WriteLine("  volume [--set N|--adj raise|lower]   查询 / 设置媒体音量");
            Console.WriteLine("  stop                     停止");
            Console.WriteLine("  seek --ms 60000          跳转到指定毫秒");
            Console.WriteLine("  lyrics [--title T] [--artist A] [--plain] [--nocache]   获取歌词");
            Console.WriteLine("  current-line [--offset ms]   当前演唱到的歌词行");
            Console.WriteLine("  health                   通道健康检查");
            Console.WriteLine("  server [--port 8765] [--lan]   启动 HTTP 服务（--lan 额外允许局域网访问 /remote 手机遥控）");
        }
    }
}
