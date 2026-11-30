using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

// 由已有的 Web 宿主加载。网络任务只写独立暂存区；安装由宿主停止接收请求后串行执行。
public sealed class WebUpdate : IDisposable {
    const string Repo = "galact-byte/picture_ocr";
    static readonly string[] Programs = { "dist", "start-server.ps1", "scripts/WebUpdate.cs", "启动证据采集工具.bat" };
    readonly string root, resultPath;
    readonly int port;
    readonly object gate = new object();
    readonly Dictionary<string,string> pages = new Dictionary<string,string>();
    string current, status = "idle", message = "可检查正式发布版本。", target, hash, stage, ticket;
    long size, received;
    DateTime deadline;
    CancellationTokenSource job;
    public bool Preparing { get { return ticket != null || Restart; } }
    public bool Restart { get; private set; }
    static string Json(object value) { return new JavaScriptSerializer().Serialize(value); }
    static Dictionary<string,object> Parse(string json) { return new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(json); }
    static Version VersionOf(string s) {
        if (!Regex.IsMatch(s ?? "", @"\A(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\z")) throw new InvalidDataException("无效的发行版本。");
        return Version.Parse(s);
    }
    public WebUpdate(string directory, int listenPort) {
        root = Path.GetFullPath(directory); port = listenPort;
        current = (string)Parse(File.ReadAllText(Path.Combine(root,"dist/version.json")))["version"]; VersionOf(current);
        resultPath = Path.Combine(root,".picture-ocr-web-update-result.json");
    }
    object Snapshot() { return new {status, currentVersion=current, version=target, size, transferred=received, message}; }
    public string State() { lock(gate) return Json(Snapshot()); }
    public string Result() { return File.Exists(resultPath) ? File.ReadAllText(resultPath) : "null"; }
    void Set(string value, string text) { status=value; message=text; }
    public string Control(string action, string body, bool lan) {
        lock(gate) {
            var args=Parse(body); object idValue, ack;
            if(args==null || args.Keys.Any(k=>k!="clientId" && k!="ack") || !args.TryGetValue("clientId",out idValue) || !Regex.IsMatch(idValue as string ?? "",@"\A[a-f0-9]{32}\z")) throw new InvalidDataException("更新页面标识无效。");
            string id=(string)idValue;
            if(action=="pulse") {
                if(!pages.ContainsKey(id) && Preparing) AbortPrepare("有新页面加入，请重新安装。");
                pages[id]=args.TryGetValue("ack",out ack) ? ack as string : null;
                return Json(new {state=Snapshot(), prepare=ticket});
            }
            if(action=="leave") { pages.Remove(id); return "{}"; }
            if(!pages.ContainsKey(id)) throw new InvalidOperationException("请刷新页面后重试。");
            if(Preparing) throw new InvalidOperationException("正在准备安装。");
            switch(action) {
            case "check": if(job==null) Begin(false); break;
            case "download": if(status!="available") throw new InvalidOperationException("请先检查可用更新。"); Begin(true); break;
            case "cancel": if(job!=null){job.Cancel();job=null;} ClearStage(); target=null;size=received=0;Set("idle","已取消，可重新检查。"); break;
            case "install":
                if(status!="ready" || lan) throw new InvalidOperationException("请先结束手机采集并确认更新已准备好。");
                ticket=Guid.NewGuid().ToString("N"); deadline=DateTime.UtcNow.AddSeconds(7); break;
            default: throw new InvalidDataException("未知更新操作。");
            }
            return Json(Snapshot());
        }
    }
    void AbortPrepare(string why) { ticket=null; Restart=false; Set("ready",why); }
    public string PollInstall(bool lan) {
        lock(gate) {
            if(ticket==null) return message;
            if(lan || DateTime.UtcNow>deadline) {AbortPrepare("其他页面尚未安全就绪，或手机采集尚未结束。"); return message;}
            if(pages.Count==0 || pages.Values.Any(v=>v!=ticket)) return null;
            ticket=null;Restart=true;Set("installing","正在安装并重启本地服务…");return "";
        }
    }
    static void RemoveDirectory(string p) { if(p!=null && Directory.Exists(p)) Directory.Delete(p,true); }
    void ClearStage() { RemoveDirectory(stage); stage=null; }
    void Begin(bool download) {
        ClearStage();received=0;
        if(!download){target=null;hash=null;size=0;}
        var cts=new CancellationTokenSource();job=cts;
        var version=target;var digest=hash;var length=size;
        Set(download?"downloading":"checking",download?"正在下载并校验发行包…":"正在检查正式发布版本…");
        Task.Run(()=>{
            string dir=null;
            try {
                if(!download) {
                    var release=Parse(Text("https://api.github.com/repos/"+Repo+"/releases/latest",cts.Token));
                    if(!Object.Equals(release["draft"],false)||!Object.Equals(release["prerelease"],false)) throw new InvalidDataException("不是稳定发布。");
                    string tag=release["tag_name"] as string; if(tag==null || !tag.StartsWith("v",StringComparison.Ordinal)) throw new InvalidDataException("发行标签无效。");
                    version=tag.Substring(1); bool newer=VersionOf(version)>VersionOf(current);
                    if(newer) {
                        string file="picture-ocr-"+tag+".zip";
                        var manifest=Parse(Text(Asset(version,"picture-ocr-web-update.json"),cts.Token));
                        var assets=((System.Collections.IEnumerable)release["assets"]).Cast<Dictionary<string,object>>();
                        var asset=assets.Single(a=>Object.Equals(a["name"],file));
                        if (!assets.Any(a=>Object.Equals(a["name"],"picture-ocr-web-update.json"))) throw new InvalidDataException("正式发布缺少 Web 更新清单。");
                        digest=manifest["sha256"] as string;
                        if(!Object.Equals(manifest["schemaVersion"],1)||!Object.Equals(manifest["version"],version)||!Object.Equals(manifest["file"],file)||!(manifest["size"] is int)||!Object.Equals(asset["size"],manifest["size"])||!Regex.IsMatch(digest??"",@"\A[a-fA-F0-9]{64}\z")) throw new InvalidDataException("清单与正式发布资产不一致。");
                        length=(int)manifest["size"];
                        if(length<1||length>512L*1024*1024) throw new InvalidDataException("更新包大小超出限制。");
                    }
                    lock(gate) if(job==cts){target=newer?version:null;hash=digest;size=length;Set(newer?"available":"current",newer?"发现可用更新。":"已是最新版本。");job=null;}
                } else {
                    dir=Path.Combine(root,".picture-ocr-update-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(dir);
                    string zip=Path.Combine(dir,"update.zip");
                    using(var stream=new FileStream(zip,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None)) {
                        Transfer(Asset(version,"picture-ocr-v"+version+".zip"),stream,length,cts.Token,n=>{lock(gate) if(job==cts) received=n;});
                        VerifyPackage(stream, length, digest);
                        Extract(stream,Path.Combine(dir,"next"),version,cts.Token);
                    }
                    RemoveDirectory(Path.Combine(dir,"next"));
                    lock(gate) if(job==cts){stage=dir;dir=null;Set("ready","下载校验完成，可安全安装。");job=null;}
                }
            } catch(Exception e) {lock(gate) if(job==cts){Set("error",e.Message);job=null;}}
            finally { try {RemoveDirectory(dir);} finally {cts.Dispose();} }
        });
    }
    static void VerifyPackage(Stream stream, long length, string digest) {
        stream.Position = 0;
        using (var sha = SHA256.Create()) {
            if (stream.Length != length || !String.Equals(BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", ""), digest, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("更新包大小或 SHA-256 不符。");
        }
        stream.Position = 0;
    }
    static string Asset(string v,string file){return "https://github.com/"+Repo+"/releases/download/v"+v+"/"+file;}
    static string Text(string url,CancellationToken token){using(var b=new MemoryStream()){Transfer(url,b,2*1024*1024,token,null);return Encoding.UTF8.GetString(b.ToArray());}}
    static bool TrustedSource(Uri uri) {
        return uri.Scheme == "https" && uri.IsDefaultPort && uri.UserInfo == "" &&
            new[]{"api.github.com","github.com","release-assets.githubusercontent.com","objects.githubusercontent.com"}.Contains(uri.Host);
    }
    static void Transfer(string url,Stream output,long limit,CancellationToken token,Action<long> progress) {
        Uri uri=new Uri(url);var until=DateTime.UtcNow.AddMinutes(10);
        for(int hop=0;hop<=5;hop++) {
            token.ThrowIfCancellationRequested();
            if(!TrustedSource(uri)) throw new InvalidDataException("不可信的更新来源。");
            var req=(HttpWebRequest)WebRequest.Create(uri);req.UserAgent="Picture-OCR-Updater";req.AllowAutoRedirect=false;req.Timeout=req.ReadWriteTimeout=20000;
            using(token.Register(req.Abort)) using(var resp=(HttpWebResponse)req.GetResponse()) {
                if((int)resp.StatusCode>=300 && (int)resp.StatusCode<400){uri=new Uri(uri,resp.Headers["Location"]);continue;}
                if(resp.StatusCode!=HttpStatusCode.OK||resp.ContentLength>limit) throw new InvalidDataException("更新响应无效或超过大小限制。");
                using(var input=resp.GetResponseStream()){byte[] b=new byte[65536];long n=0;int r;while((r=input.Read(b,0,b.Length))>0){token.ThrowIfCancellationRequested();if((n+=r)>limit||DateTime.UtcNow>until) throw new IOException("更新下载超出限制。");output.Write(b,0,r);if(progress!=null) progress(n);}return;}
            }
        } throw new InvalidDataException("下载重定向过多。");
    }
    static void Extract(Stream stream,string dest,string v,CancellationToken token) {
        string prefix="picture-ocr-v"+v+"/";var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);long total=0;
        using(var archive=new ZipArchive(stream,ZipArchiveMode.Read,true)) foreach(var entry in archive.Entries) {
            token.ThrowIfCancellationRequested();string name=entry.FullName;
            if(!name.StartsWith(prefix,StringComparison.Ordinal)||!seen.Add(name)||seen.Count>20000) throw new InvalidDataException("更新包存在无效路径或重复文件。");
            if ((entry.ExternalAttributes & (int)FileAttributes.ReparsePoint) != 0 || ((entry.ExternalAttributes >> 16) & 0xf000) == 0xa000) throw new InvalidDataException("更新包不能包含链接。");
            string rel=name.Substring(prefix.Length);
            if(rel.TrimEnd('/').Split('/').Any(p=>p.Length==0||p.EndsWith(".")||p.EndsWith(" ")||p.IndexOfAny(Path.GetInvalidFileNameChars())>=0||Regex.IsMatch(p,@"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)",RegexOptions.IgnoreCase))) throw new InvalidDataException("更新包路径无效。");
            if(rel.EndsWith("/")||(!rel.StartsWith("dist/",StringComparison.Ordinal)&&!Programs.Skip(1).Contains(rel))) continue;
            if(entry.Length>256L*1024*1024||(total+=entry.Length)>1024L*1024*1024) throw new InvalidDataException("更新包解压大小超过限制。");
            string path=Path.Combine(dest,rel);Directory.CreateDirectory(Path.GetDirectoryName(path));
            using(var input=entry.Open()) using(var output=new FileStream(path,FileMode.CreateNew)){var b=new byte[65536];long remaining=entry.Length;int n;while((n=input.Read(b,0,b.Length))>0){token.ThrowIfCancellationRequested();if((remaining-=n)<0) throw new InvalidDataException("解压长度不符。");output.Write(b,0,n);}if(remaining!=0) throw new InvalidDataException("解压长度不符。");}
        }
        foreach(string file in Programs.Skip(1).Concat(new[]{"dist/index.html","dist/service-worker.js","dist/version.json"})) if(!File.Exists(Path.Combine(dest,file))) throw new InvalidDataException("缺少必要程序文件："+file);
        if(!Object.Equals(Parse(File.ReadAllText(Path.Combine(dest,"dist/version.json")))["version"],v)) throw new InvalidDataException("包内版本不符。");
    }
    static void Move(string from,string to) { Directory.CreateDirectory(Path.GetDirectoryName(to));if(Directory.Exists(from)) Directory.Move(from,to);else File.Move(from,to); }
    void StartHost() {
        string signal="Local\\PictureOCR-"+Guid.NewGuid().ToString("N");
        using(var ready=new EventWaitHandle(false,EventResetMode.ManualReset,signal)) {
            var info=new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe"),"-NoProfile -ExecutionPolicy Bypass -File \""+Path.Combine(root,"start-server.ps1")+"\" -NoBrowser -Port "+port+" -ReadyEvent "+signal){WorkingDirectory=root,UseShellExecute=false};
            using(var child=Process.Start(info)){for(int i=0;i<100;i++){if(ready.WaitOne(200))return;if(child.HasExited)break;}if(!child.HasExited){child.Kill();child.WaitForExit();}throw new IOException("新服务未在原端口就绪。");}
        }
    }
    public void ApplyAndRestart() {
        var saved=new Stack<string>();var installed=new Stack<string>();string backup=Path.Combine(stage,"previous");
        try {
            // 下载完成与用户确认可能相隔很久。以同一只读句柄重新验包并提取，替换前不信任暂存内容。
            string zip = Path.Combine(stage,"update.zip");
            using (var stream = File.OpenRead(zip)) {
                VerifyPackage(stream,size,hash);
                Extract(stream,Path.Combine(stage,"next"),target,CancellationToken.None);
            }
            File.Delete(zip);
            foreach(string name in Programs){string live=Path.Combine(root,name);if((File.GetAttributes(live)&FileAttributes.ReparsePoint)!=0||(File.GetAttributes(Path.GetDirectoryName(live))&FileAttributes.ReparsePoint)!=0) throw new IOException("程序路径为链接，未替换。");Move(live,Path.Combine(backup,name));saved.Push(name);Move(Path.Combine(stage,"next",name),live);installed.Push(name);}
            File.WriteAllText(resultPath,Json(new {success=true,time=DateTime.UtcNow.ToString("o"),message="已应用更新。",logPath=stage}));StartHost();
        } catch(Exception e) {
            foreach(string name in installed) Move(Path.Combine(root,name),Path.Combine(stage,"next",name));
            foreach(string name in saved) Move(Path.Combine(backup,name),Path.Combine(root,name));
            try{File.WriteAllText(resultPath,Json(new {success=false,time=DateTime.UtcNow.ToString("o"),message=e.Message,logPath=stage}));} finally {StartHost();}
        }
    }
    public void Dispose(){lock(gate){if(job!=null){job.Cancel();job=null;}if(!Restart)ClearStage();}}
}
