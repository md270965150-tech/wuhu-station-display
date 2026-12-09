using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Diagnostics;
using System.Threading;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using Microsoft.Win32;

internal static class B30ServiceSetup
{
    const string Host="com.b30.voice_bridge_ab";
    const string Reg="Software\\Google\\Chrome\\NativeMessagingHosts\\"+Host;
    const string Run="Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const string RunName="B30VoiceServiceAB179";
    static readonly string Target=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"B30VoiceServiceAB","1.7.9");
    static readonly string Manifest=Path.Combine(Target,Host+".json");
    static readonly string LogPath=Path.Combine(Path.GetTempPath(),"B30_AB_179_install.log");
    static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
    static readonly string[] Files={"B30ServiceSetup.exe","B30VoiceNativeHost.exe","B30VoiceBridgeRuntime.exe",
        "B30ServiceSetup.cs","B30VoiceNativeHost179.cs","B30VoiceBridgeRuntime.cs"};
    static readonly List<Process> Started=new List<Process>();
    // Keep a missing registry VALUE as null. Convert.ToString(null) is "",
    // which must not be confused with a real, present empty-string value.
    static void CheckValue(object existing,string expected,string label,StringComparison comparison){
        if(existing==null)return;
        var value=existing as string;
        if(value==null||!String.Equals(value,expected,comparison))
            throw new IOException(label+"; not overwritten.");
    }
    static void CheckRegistration(){
        using(var key=Registry.CurrentUser.OpenSubKey(Reg))
            CheckValue(key==null?null:key.GetValue("",null,RegistryValueOptions.DoNotExpandEnvironmentNames),
                Manifest,"Existing AB registration uses another path or value type",StringComparison.OrdinalIgnoreCase);
        using(var key=Registry.CurrentUser.OpenSubKey(Run))
            CheckValue(key==null?null:key.GetValue(RunName,null,RegistryValueOptions.DoNotExpandEnvironmentNames),
                "\""+Path.Combine(Target,"B30ServiceSetup.exe")+"\" --start",
                "Conflicting startup entry",StringComparison.Ordinal);
    }
    static void Log(string value){Console.WriteLine(value);File.AppendAllText(LogPath,DateTime.Now.ToString("s")+" "+value+Environment.NewLine,new UTF8Encoding(false));}
    static string Hash(string file){using(var sha=SHA256.Create())using(var stream=File.OpenRead(file))return BitConverter.ToString(sha.ComputeHash(stream));}
    static void Plain(string path){
        for(var d=new DirectoryInfo(path);d!=null;d=d.Parent)
            if(d.Exists&&(d.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException("Directory contains reparse point: "+d.FullName);
    }
    static Dictionary<string,object> Health(int port){
        var r=(HttpWebRequest)WebRequest.Create("http://127.0.0.1:"+port+"/health");r.Proxy=null;r.Timeout=900;r.ReadWriteTimeout=900;r.AllowAutoRedirect=false;
        using(var response=r.GetResponse())using(var reader=new StreamReader(response.GetResponseStream()))return Json.Deserialize<Dictionary<string,object>>(reader.ReadToEnd());
    }
    static bool Compatible(int port,string zone){
        var h=Health(port);
        return Convert.ToString(h["protocol"])=="2"&&Convert.ToString(h["zone"])==zone&&Convert.ToString(h["version"])=="1.4.1";
    }
    static void StartWorkers(){
        foreach(string zone in new[]{"A","B"}){
            int port=zone=="A"?8768:8769;bool free=false;
            var probe=new TcpListener(IPAddress.Loopback,port);
            try{probe.Start();free=true;}catch(SocketException){}finally{probe.Stop();}
            if(!free){
                if(!Compatible(port,zone))throw new IOException("Port "+port+" belongs to another/incompatible service; nothing stopped.");
                bool owned=false;
                foreach(var p in Process.GetProcessesByName("B30VoiceBridgeRuntime")){
                    try{if(String.Equals(p.MainModule.FileName,Path.Combine(Target,"B30VoiceBridgeRuntime.exe"),StringComparison.OrdinalIgnoreCase))owned=true;}catch{}finally{p.Dispose();}
                }
                if(!owned)throw new IOException("Compatible port has unrecognized owner; nothing stopped.");
                continue;
            }
            var child=Process.Start(new ProcessStartInfo(Path.Combine(Target,"B30VoiceBridgeRuntime.exe"),zone){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Target});
            Started.Add(child);var watch=Stopwatch.StartNew();bool ready=false;
            while(watch.ElapsedMilliseconds<7000&&!child.HasExited){
                try{if(Compatible(port,zone)){ready=true;break;}}catch{}
                Thread.Sleep(150);
            }
            if(!ready)throw new IOException("Worker "+zone+" did not start; check "+Path.Combine(Target,"logs"));
        }
    }
    static void NativeHealth(){
        var info=new ProcessStartInfo(Path.Combine(Target,"B30VoiceNativeHost.exe")){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true};
        using(var process=Process.Start(info))using(var data=new MemoryStream()){
            try{
                byte[] json=Encoding.UTF8.GetBytes("{\"action\":\"health\",\"protocol\":2}");
                process.StandardInput.BaseStream.Write(BitConverter.GetBytes(json.Length),0,4);
                process.StandardInput.BaseStream.Write(json,0,json.Length);process.StandardInput.BaseStream.Flush();process.StandardInput.BaseStream.Close();
                var copy=process.StandardOutput.BaseStream.CopyToAsync(data);
                if(!process.WaitForExit(6000))throw new IOException("Native health timeout");
                copy.GetAwaiter().GetResult();byte[] frame=data.ToArray();
                if(frame.Length<4||frame.Length>32768||BitConverter.ToInt32(frame,0)!=frame.Length-4)throw new IOException("Invalid Native health frame");
                var h=Json.Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(frame,4,frame.Length-4));
                if(Convert.ToString(h["ok"])!=Boolean.TrueString||Convert.ToString(h["version"])!="1.5.1"||Convert.ToString(h["protocol"])!="2")
                    throw new IOException("Native health failed");
            }finally{if(!process.HasExited)process.Kill();}
        }
    }
    public static int Main(string[] args){
        bool newReg=false,newNativeDefault=false,newRun=false;
        try{
            if(args.Length!=1||(args[0]!="--install"&&args[0]!="--start"&&args[0]!="--check"))return 2;
            Plain(Target);
            if(args[0]=="--install"||args[0]=="--check"){
                string source=AppDomain.CurrentDomain.BaseDirectory;Plain(source);
                CheckRegistration();
                foreach(string file in Files)if(!File.Exists(Path.Combine(source,file)))throw new FileNotFoundException("Incomplete package: "+file);
                if(Directory.Exists(Target)){
                    foreach(string file in Files)if(!File.Exists(Path.Combine(Target,file))||Hash(Path.Combine(source,file))!=Hash(Path.Combine(Target,file)))
                        throw new IOException("Existing 1.7.9 service differs or is incomplete; not overwritten.");
                }
                if(args[0]=="--check"){
                    Console.WriteLine("PASS: 1.7.9 R2 read-only preflight. Registration and package checks passed; no files, registry values or processes changed. Installation and worker health are NOT tested by --check.");
                    return 0;
                }
                if(!Directory.Exists(Target)){
                    Directory.CreateDirectory(Target);
                    foreach(string file in Files)File.Copy(Path.Combine(source,file),Path.Combine(Target,file),false);
                }
            }else if(!String.Equals(AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'),Target.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase))
                throw new IOException("--start must use the installed service.");
            StartWorkers();NativeHealth();
            if(args[0]=="--install"){
                string backup=Path.Combine(Target,"install-before-"+DateTime.Now.ToString("yyyyMMdd_HHmmss")+".json");
                using(var native=Registry.CurrentUser.OpenSubKey(Reg))
                using(var startup=Registry.CurrentUser.OpenSubKey(Run))
                    File.WriteAllText(backup,Json.Serialize(new{nativeKey=Reg,nativeDefault=native==null?null:native.GetValue(""),startupKey=Run,startupName=RunName,startupValue=startup==null?null:startup.GetValue(RunName)}),new UTF8Encoding(false));
                File.WriteAllText(Manifest,Json.Serialize(new{name=Host,description="B30 A/B R8-derived .NET voice service",path=Path.Combine(Target,"B30VoiceNativeHost.exe"),type="stdio",allowed_origins=new[]{"chrome-extension://ppmnbomjpgoibpklpndgpbjjcedpdcfe/"}}),new UTF8Encoding(false));
                using(var old=Registry.CurrentUser.OpenSubKey(Reg)){newReg=old==null;newNativeDefault=old==null||old.GetValue("")==null;}
                using(var key=Registry.CurrentUser.CreateSubKey(Reg))key.SetValue("",Manifest,RegistryValueKind.String);
                using(var key=Registry.CurrentUser.CreateSubKey(Run)){newRun=key.GetValue(RunName)==null;key.SetValue(RunName,"\""+Path.Combine(Target,"B30ServiceSetup.exe")+"\" --start",RegistryValueKind.String);}
                Log("Registry-before backup: "+backup);Log("Native manifest: "+Manifest);
                Log("PASS: Host 1.5.1 / Bridge 1.4.1 / protocol 2; reload Chrome extension, refresh station page, and test real online A/B synthesis.");
            }
            return 0;
        }catch(Exception e){
            foreach(var process in Started)try{if(!process.HasExited)process.Kill();}catch{}
            if(newReg)try{Registry.CurrentUser.DeleteSubKey(Reg,false);}catch{}
            else if(newNativeDefault)try{using(var key=Registry.CurrentUser.OpenSubKey(Reg,true))if(key!=null)key.DeleteValue("",false);}catch{}
            if(newRun)try{using(var key=Registry.CurrentUser.OpenSubKey(Run,true))key.DeleteValue(RunName,false);}catch{}
            try{
                string message="FAIL: "+e.GetType().Name+": "+e.Message;
                if(args.Length==1&&args[0]=="--check")Console.WriteLine(message);else Log(message);
            }catch{}
            return 1;
        }finally{foreach(var process in Started)process.Dispose();}
    }
}
