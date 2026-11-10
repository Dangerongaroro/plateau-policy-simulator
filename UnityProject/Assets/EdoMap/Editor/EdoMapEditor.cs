using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace EdoMap.Editor
{
    /// <summary>江戸地図の画像の読み込み設定と、シーンの作成。</summary>
    public class EdoMapEditor : AssetPostprocessor
    {
        const string ResourcesDir = "Assets/EdoMap/Resources/";

        void OnPreprocessTexture()
        {
            if (!assetPath.StartsWith(ResourcesDir)) return;
            var ti = (TextureImporter)assetImporter;
            ti.textureType = TextureImporterType.Default;
            ti.maxTextureSize = 8192;         // 画像は 6144x6400 px。縮めると文字が読めなくなる
            ti.alphaIsTransparency = true;
            ti.wrapMode = TextureWrapMode.Clamp;
            ti.mipmapEnabled = true;
            ti.textureCompression = TextureImporterCompression.CompressedHQ;
            ti.anisoLevel = 8;
        }

        [MenuItem("PolicySim/江戸地図シーンを作成")]
        public static void CreateScene()
        {
            var scene = EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects, NewSceneMode.Single);
            new GameObject("EdoMap").AddComponent<EdoMapView>();

            Directory.CreateDirectory(Path.Combine(Application.dataPath, "EdoMap", "Scenes"));
            const string path = "Assets/EdoMap/Scenes/EdoOverlay.unity";
            EditorSceneManager.SaveScene(scene, path);

            var scenes = new System.Collections.Generic.List<EditorBuildSettingsScene>(EditorBuildSettings.scenes);
            if (!scenes.Exists(s => s.path == path)) scenes.Add(new EditorBuildSettingsScene(path, true));
            EditorBuildSettings.scenes = scenes.ToArray();
            Debug.Log("[EdoMap] シーンを作成しました: " + path);
        }

        /// <summary>
        /// コマンドライン用：シーンを作り、確認用の画像を Results/edo_*.png に書き出す。
        /// -executeMethod EdoMap.Editor.EdoMapEditor.CreateSceneAndCapture（-nographics は付けない）
        /// </summary>
        public static void CreateSceneAndCapture()
        {
            AssetDatabase.Refresh();
            CreateScene();

            var view = Object.FindFirstObjectByType<EdoMapView>();
            view.Build();
            var outDir = Path.GetFullPath(Path.Combine(Application.dataPath, "..", "..", "Results"));
            Directory.CreateDirectory(outDir);

            view.SetView(Vector3.zero, 4300f, 0f, 89f);
            Capture(Path.Combine(outDir, "edo_overview.png"));
            // 文京区 都道437号（本郷・湯島あたり）の付近を斜めから
            view.SetView(view.ToWorld(35.7105, 139.7640), 1100f, 20f, 50f);
            Capture(Path.Combine(outDir, "edo_closeup.png"));

            // 組み立てた地図はシーンに保存しない（再生時に作り直す）
            EditorSceneManager.OpenScene("Assets/EdoMap/Scenes/EdoOverlay.unity");
        }

        static void Capture(string path)
        {
            var cam = Camera.main;
            var rt = new RenderTexture(1600, 1200, 24);
            cam.targetTexture = rt;
            cam.Render();
            RenderTexture.active = rt;
            var tex = new Texture2D(rt.width, rt.height, TextureFormat.RGB24, false);
            tex.ReadPixels(new Rect(0, 0, rt.width, rt.height), 0, 0);
            tex.Apply();
            File.WriteAllBytes(path, tex.EncodeToPNG());
            cam.targetTexture = null;
            RenderTexture.active = null;
            Debug.Log("[EdoMap] 画像を書き出しました: " + path);
        }
    }
}
