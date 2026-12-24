# Connecting Tornus to a Unity Project (Mode 3)

You can connect Tornus directly to a live **Unity Editor** project on your PC (Windows, macOS, or Linux) with **no web browser and nothing exposed to the internet**. Tornus reads your project's C# scripts, shaders, and data files into SubQ Savant's prefix cache, talks to Unity strictly over local loopback (`127.0.0.1:8765`), and tells Unity to recompile whenever you ask for a change in plain English.

---

## What This Works Best For (and Honest Limits)

- **Works great for:** Editing and adding **C# scripts (`Assets/Scripts/**`)**, **HLSL / URP / HDRP shaders (`Assets/Shaders/**`)**, **JSON / GeoJSON / CSV data layers (`Assets/Data/**`)**, and GIS/camera/gameplay systems while the Unity Editor stays open.
- **How reload feels in Unity:** Unlike web apps (which hot-swap in ~0.1s), Unity runs a **C# domain reload** when `AssetDatabase.Refresh()` runs, which takes a few seconds.
- **What stays untouched:** Binary/YAML `.unity` scenes, `.prefab` files, `Library/`, `Temp/`, textures, and audio are excluded in `Layer 0` (`0` tokens), so Tornus never corrupts Unity scene assets or blows your context budget.

---

## Step-by-Step Setup (~3 Minutes)

### 1. Copy two files into your Unity project

1. Copy [`TornusBridge.cs`](TornusBridge.cs) into your Unity project at:
   ```text
   YourUnityProject/Assets/Editor/TornusBridge.cs
   ```
   *(Create the `Editor` folder inside `Assets/` if you don't already have one.)*
2. Copy [`tornus.json`](tornus.json) into the **root** of your Unity project (right beside `Assets/` and `Packages/`):
   ```text
   YourUnityProject/tornus.json
   ```

### 2. Open your project in Unity

Open `YourUnityProject` in the Unity Editor as usual. Once Unity finishes compiling `TornusBridge.cs`, you will see a line in the Unity Console:

```text
[Tornus] Unity Editor bridge listening on http://127.0.0.1:8765/ (GET /state, POST /reload, POST /probe)
```

*(You can restart or stop the local bridge anytime from Unity's top menu bar under **`Tools → Tornus`**.)*

### 3. Preview your project's token budget (free, offline)

Open a terminal (**PowerShell** on Windows, **Terminal** on Mac) inside your `tornus` folder and run:

```bash
npm run inspect -- "C:\path\to\YourUnityProject"
```

Check that `Total Packed` is well under `3.4M` tokens and that `Library/` and big binary folders were skipped cleanly in `Layer 0`.

### 4. Connect Tornus to your open Unity Editor

Make sure you have added `SUBQ_API_KEY` to `tornus/.env.local` (or ran `Start-Tornus.bat` once), then run:

```bash
npm run connect -- "C:\path\to\YourUnityProject"
```

Tornus primes your C# codebase once, confirms it can see your live Unity scene (`GET /state`), and gives you a `tornus>` prompt. Type any plain-English request, for example:

```text
Add a keyboard shortcut (keys 1-4) to switch our temporal layers between 200 AD, 1315 AD, 1890, and 2026 while keeping the camera position locked.
```

Tornus writes the C# changes, triggers `AssetDatabase.Refresh()` in Unity automatically, and reads back any Unity Console errors if a compile issue happens.

Useful commands at the `tornus>` prompt:
- `/state` — print the live scene, camera, hierarchy, and recent Console errors from Unity
- `/audit` — capture a free `$0` viewport probe from Unity's camera (`POST /probe`)
- `/lookdev 3 "warmer Welsh coastal sunlight"` — run closed-loop visual polish with automatic Undo rollback on regressions
- `/undo` — revert the last edit on disk and refresh Unity
- `/save` — checkpoint accepted edits
- `/quit` — disconnect cleanly

---

## Optional Power Features for Unity + GIS Projects

### Mount the ArcGIS Maps SDK for Unity (or other SDKs) via `SPxF`

If your Unity project uses the **ArcGIS Maps SDK for Unity** (or another large C# SDK), you can mount its C# headers/docs as a read-only standby `SPxF` bank in `YourUnityProject/tornus.json` so Savant never hallucinates SDK method names:

```json
"spxf": {
  "banks": [
    {
      "id": "arcgis_unity_sdk",
      "label": "ArcGIS Maps SDK for Unity",
      "paths": ["Packages/com.esri.arcgis-maps-sdk/SDK/API"],
      "maxTokens": 1400000
    }
  ]
}
```

### Optional C# pre-commit syntax check (`verify.command`)

If your Unity project generates `.csproj` / `.sln` files and you have the .NET SDK installed, you can add a pre-commit build check to `tornus.json` so Tornus catches C# syntax errors before Unity even refreshes:

```json
"verify": {
  "command": "dotnet build Assembly-CSharp.csproj --no-restore -nologo -v quiet",
  "timeoutMs": 30000
}
```

### Use Tornus's local Characters, Neural Voices & Snap Crowds from Unity

Pass `--api-port 5175` when connecting:

```bash
npm run connect -- "C:\path\to\YourUnityProject" --api-port 5175
```

This exposes Tornus's local HTTP APIs on `http://127.0.0.1:5175` so your Unity C# scripts can fetch rigged `.glb` characters (`/api/tornus/character/compile`), local zero-key Kokoro-82M multilingual/Latin neural TTS + visemes (`/api/npc/tts`), batched SubQ Snap crowd decisions (`/api/npc/decide-batch`), and CC0 Poly Haven/ambientCG assets (`/api/tornus/assets/*`).
