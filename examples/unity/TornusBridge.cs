#if UNITY_EDITOR
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using UnityEditor;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Tornus.Editor
{
    /// <summary>
    /// Drop this file into any Unity project under <c>Assets/Editor/TornusBridge.cs</c> to connect
    /// the Unity Editor to Tornus Mode 3 (<c>tornus connect</c>) over local loopback (127.0.0.1:8765).
    ///
    /// Endpoints exposed strictly on localhost (never reachable from the internet):
    ///   - GET  /state  : live scene, camera, hierarchy, compile status, and recent Console errors
    ///   - POST /reload : runs AssetDatabase.Refresh() so Unity recompiles edited scripts/shaders
    ///   - POST /probe  : optional viewport PNG snapshot for Tornus Look-Dev visual refinement
    /// </summary>
    [InitializeOnLoad]
    public static class TornusBridge
    {
        private const string Prefix = "http://127.0.0.1:8765/";
        private static HttpListener _listener;
        private static Thread _thread;
        private static volatile bool _running;

        private static readonly ConcurrentQueue<Action> MainThreadQueue = new ConcurrentQueue<Action>();
        private static readonly object LogLock = new object();
        private static readonly List<string> RecentErrors = new List<string>();

        static TornusBridge()
        {
            Application.logMessageReceivedThreaded -= OnLog;
            Application.logMessageReceivedThreaded += OnLog;
            EditorApplication.update -= PumpMainThread;
            EditorApplication.update += PumpMainThread;
            AssemblyReloadEvents.beforeAssemblyReload -= Stop;
            AssemblyReloadEvents.beforeAssemblyReload += Stop;
            EditorApplication.quitting -= Stop;
            EditorApplication.quitting += Stop;

            Start();
        }

        [MenuItem("Tools/Tornus/Restart Local Bridge (127.0.0.1:8765)")]
        public static void RestartMenu()
        {
            Stop();
            Start();
        }

        [MenuItem("Tools/Tornus/Stop Local Bridge")]
        public static void StopMenu()
        {
            Stop();
            Debug.Log("[Tornus] Local bridge stopped.");
        }

        private static void OnLog(string condition, string stackTrace, LogType type)
        {
            if (type != LogType.Error && type != LogType.Exception && type != LogType.Assert) return;
            lock (LogLock)
            {
                RecentErrors.Add($"[{type}] {condition}");
                if (RecentErrors.Count > 20) RecentErrors.RemoveAt(0);
            }
        }

        private static void Start()
        {
            if (_running) return;
            try
            {
                _listener = new HttpListener();
                _listener.Prefixes.Add(Prefix);
                _listener.Start();
                _running = true;
                _thread = new Thread(ListenLoop) { IsBackground = true, Name = "TornusBridge" };
                _thread.Start();
                Debug.Log($"[Tornus] Unity Editor bridge listening on {Prefix} (GET /state, POST /reload, POST /probe)");
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Tornus] Could not bind {Prefix}: {ex.Message}");
                Stop();
            }
        }

        private static void Stop()
        {
            _running = false;
            try { _listener?.Stop(); } catch { }
            try { _listener?.Close(); } catch { }
            _listener = null;
        }

        private static void PumpMainThread()
        {
            int budget = 16;
            while (budget-- > 0 && MainThreadQueue.TryDequeue(out var action))
            {
                try { action(); }
                catch (Exception ex) { Debug.LogError($"[Tornus] Main-thread handler error: {ex.Message}"); }
            }
        }

        private static T RunOnMainThread<T>(Func<T> fn, int timeoutMs = 15000)
        {
            T result = default;
            Exception error = null;
            using (var done = new ManualResetEventSlim(false))
            {
                MainThreadQueue.Enqueue(() =>
                {
                    try { result = fn(); }
                    catch (Exception ex) { error = ex; }
                    finally { done.Set(); }
                });
                if (!done.Wait(timeoutMs))
                {
                    throw new TimeoutException("Unity main thread did not respond within timeout (is the Editor modal busy?).");
                }
            }
            if (error != null) throw error;
            return result;
        }

        private static void ListenLoop()
        {
            while (_running && _listener != null)
            {
                HttpListenerContext ctx = null;
                try
                {
                    ctx = _listener.GetContext();
                    HandleRequest(ctx);
                }
                catch (HttpListenerException)
                {
                    if (!_running) break;
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    try
                    {
                        if (ctx != null) WriteJson(ctx.Response, 500, $"{{\"ok\":false,\"error\":\"{EscapeJson(ex.Message)}\"}}");
                    }
                    catch { }
                }
            }
        }

        private static void HandleRequest(HttpListenerContext ctx)
        {
            var path = (ctx.Request.Url?.AbsolutePath ?? "/").TrimEnd('/');
            var method = ctx.Request.HttpMethod.ToUpperInvariant();

            if (method == "GET" && (path == "/state" || path == ""))
            {
                var json = RunOnMainThread(BuildStateJson);
                WriteJson(ctx.Response, 200, json);
                return;
            }

            if (method == "POST" && path == "/reload")
            {
                string body = "";
                using (var reader = new StreamReader(ctx.Request.InputStream, Encoding.UTF8))
                    body = reader.ReadToEnd();

                var json = RunOnMainThread(() =>
                {
                    lock (LogLock) { RecentErrors.Clear(); }
                    AssetDatabase.Refresh(ImportAssetOptions.ForceUpdate);
                    SceneView.RepaintAll();
                    return $"{{\"ok\":true,\"reloaded\":true,\"isCompiling\":{(EditorApplication.isCompiling ? "true" : "false")},\"isPlaying\":{(EditorApplication.isPlaying ? "true" : "false")}}}";
                });
                WriteJson(ctx.Response, 200, json);
                return;
            }

            if (method == "POST" && path == "/probe")
            {
                var json = RunOnMainThread(() => CaptureProbeJson(960, 540));
                WriteJson(ctx.Response, 200, json);
                return;
            }

            WriteJson(ctx.Response, 404, "{\"ok\":false,\"error\":\"Use GET /state, POST /reload, or POST /probe.\"}");
        }

        private static string BuildStateJson()
        {
            var scene = SceneManager.GetActiveScene();
            var roots = scene.IsValid() ? scene.GetRootGameObjects() : Array.Empty<GameObject>();
            var rootNames = new List<string>();
            for (int i = 0; i < Math.Min(roots.Length, 40); i++)
            {
                rootNames.Add($"\"{EscapeJson(roots[i].name)}\"");
            }

            Camera cam = Camera.main;
            if (cam == null && SceneView.lastActiveSceneView != null)
            {
                cam = SceneView.lastActiveSceneView.camera;
            }
            var camPos = cam != null ? cam.transform.position : Vector3.zero;
            var camFwd = cam != null ? cam.transform.forward : Vector3.forward;

            string errorsJson;
            lock (LogLock)
            {
                var escaped = new List<string>(RecentErrors.Count);
                foreach (var e in RecentErrors) escaped.Add($"\"{EscapeJson(e)}\"");
                errorsJson = "[" + string.Join(",", escaped) + "]";
            }

            return "{"
                + $"\"engine\":\"unity\","
                + $"\"unityVersion\":\"{EscapeJson(Application.unityVersion)}\","
                + $"\"sceneName\":\"{EscapeJson(scene.name)}\","
                + $"\"scenePath\":\"{EscapeJson(scene.path)}\","
                + $"\"isPlaying\":{(EditorApplication.isPlaying ? "true" : "false")},"
                + $"\"isCompiling\":{(EditorApplication.isCompiling ? "true" : "false")},"
                + $"\"rootObjectCount\":{roots.Length},"
                + $"\"rootObjects\":[{string.Join(",", rootNames)}],"
                + $"\"camera\":{{\"x\":{camPos.x:F2},\"y\":{camPos.y:F2},\"z\":{camPos.z:F2},\"fx\":{camFwd.x:F3},\"fy\":{camFwd.y:F3},\"fz\":{camFwd.z:F3}}},"
                + $"\"recentErrors\":{errorsJson}"
                + "}";
        }

        private static string CaptureProbeJson(int width, int height)
        {
            Camera cam = Camera.main;
            if (cam == null && SceneView.lastActiveSceneView != null)
            {
                cam = SceneView.lastActiveSceneView.camera;
            }
            if (cam == null)
            {
                return "{\"ok\":false,\"error\":\"No active Main Camera or SceneView camera available for probe capture.\"}";
            }

            var rt = new RenderTexture(width, height, 24, RenderTextureFormat.ARGB32);
            var tex = new Texture2D(width, height, TextureFormat.RGB24, false);
            var prevTarget = cam.targetTexture;
            var prevActive = RenderTexture.active;
            try
            {
                cam.targetTexture = rt;
                cam.Render();
                RenderTexture.active = rt;
                tex.ReadPixels(new Rect(0, 0, width, height), 0, 0);
                tex.Apply();
                byte[] png = tex.EncodeToPNG();
                string b64 = Convert.ToBase64String(png);
                return $"{{\"ok\":true,\"width\":{width},\"height\":{height},\"mimeType\":\"image/png\",\"imageBase64\":\"{b64}\"}}";
            }
            finally
            {
                cam.targetTexture = prevTarget;
                RenderTexture.active = prevActive;
                UnityEngine.Object.DestroyImmediate(rt);
                UnityEngine.Object.DestroyImmediate(tex);
            }
        }

        private static void WriteJson(HttpListenerResponse resp, int status, string json)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            resp.StatusCode = status;
            resp.ContentType = "application/json; charset=utf-8";
            resp.ContentLength64 = bytes.Length;
            resp.OutputStream.Write(bytes, 0, bytes.Length);
            resp.OutputStream.Close();
        }

        private static string EscapeJson(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n").Replace("\t", "\\t");
        }
    }
}
#endif
