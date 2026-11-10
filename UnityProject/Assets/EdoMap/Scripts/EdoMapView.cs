using System;
using System.Collections.Generic;
using System.IO;
using PolicySim;
using UnityEngine;

namespace EdoMap
{
    /// <summary>
    /// 江戸切絵図（尾張屋版）と、PLATEAU の現代の道路を重ねて表示する。
    /// 画像は Tools/build_edo_overlay.py で作る（Web メルカトルのタイル座標で描いてあるので 2 枚はぴったり重なる）。
    /// Unity の X が東、Z が北、1 単位 = 1m。原点は画像の中心。
    /// </summary>
    public class EdoMapView : MonoBehaviour
    {
        [Serializable]
        class OverlayInfo
        {
            public double north, south, east, west;
            public int zoom, width, height;
            public string edo_source;
            public string[] edo_sheets;
            public string roads_source;
        }

        [Range(0f, 1f)] public float edoOpacity = 1f;
        [Range(0f, 1f)] public float roadOpacity = 0.55f;
        public Color roadColor = new Color(0.9f, 0.1f, 0.1f);
        public bool showSites = true;

        OverlayInfo info;
        double tileX0, tileY0, metersPerTile;
        float widthM, heightM;
        Material edoMat, roadMat;
        readonly List<(string name, Vector3 pos)> sites = new List<(string, Vector3)>();
        GameObject siteRoot;
        Camera cam;
        GUIStyle labelStyle;

        // カメラ操作
        Vector3 focus;
        float distance = 4500f, yaw, pitch = 89f;
        Vector3 lastMouse;

        void Start() => Build();

        static void Kill(UnityEngine.Object o)
        {
            if (Application.isPlaying) Destroy(o); else DestroyImmediate(o);
        }

        /// <summary>画像を読み込んで地図を組み立てる（エディタからも呼べる）。</summary>
        public void Build()
        {
            var json = Resources.Load<TextAsset>("edo_overlay");
            var edoTex = Resources.Load<Texture2D>("edo_bunkyo");
            var roadTex = Resources.Load<Texture2D>("roads_bunkyo");
            if (json == null || edoTex == null || roadTex == null)
            {
                Debug.LogError("[EdoMap] 画像がありません。Tools/build_edo_overlay.py を実行してください。");
                enabled = false;
                return;
            }
            info = JsonUtility.FromJson<OverlayInfo>(json.text);

            // Web メルカトル：タイル 1 枚の実距離は緯度でほぼ一定（範囲が 6km 程度なので中心の緯度で代表させる）
            double latC = (info.north + info.south) / 2;
            metersPerTile = 40075016.686 * Math.Cos(latC * Math.PI / 180) / (1 << info.zoom);
            TileXY(info.north, info.west, out tileX0, out tileY0);
            widthM = (float)(info.width / 256.0 * metersPerTile);
            heightM = (float)(info.height / 256.0 * metersPerTile);

            edoMat = MakeQuad("江戸切絵図", edoTex, 0f, Color.white);
            roadMat = MakeQuad("現代の道路（PLATEAU）", roadTex, 0.5f, roadColor);
            LoadSites();
            ApplyOpacity();

            cam = Camera.main;
            if (cam != null)
            {
                cam.clearFlags = CameraClearFlags.SolidColor;
                cam.backgroundColor = new Color(0.16f, 0.16f, 0.17f);
                cam.farClipPlane = 50000f;
                cam.nearClipPlane = 1f;
                PlaceCamera();
            }
        }

        /// <summary>注視点・距離・向き・傾きを指定してカメラを置く。</summary>
        public void SetView(Vector3 focusPoint, float dist, float yawDeg, float pitchDeg)
        {
            focus = focusPoint; distance = dist; yaw = yawDeg; pitch = pitchDeg;
            PlaceCamera();
        }

        void PlaceCamera()
        {
            if (cam == null) return;
            var rot = Quaternion.Euler(pitch, yaw, 0);
            cam.transform.SetPositionAndRotation(focus - rot * Vector3.forward * distance, rot);
        }

        void TileXY(double lat, double lon, out double x, out double y)
        {
            double n = 1 << info.zoom;
            x = (lon + 180) / 360 * n;
            double r = lat * Math.PI / 180;
            y = (1 - Math.Log(Math.Tan(r) + 1 / Math.Cos(r)) / Math.PI) / 2 * n;
        }

        /// <summary>緯度経度 → Unity の位置[m]。</summary>
        public Vector3 ToWorld(double lat, double lon)
        {
            TileXY(lat, lon, out double x, out double y);
            float px = (float)((x - tileX0) * metersPerTile) - widthM / 2;
            float pz = heightM / 2 - (float)((y - tileY0) * metersPerTile);
            return new Vector3(px, 0, pz);
        }

        Material MakeQuad(string name, Texture2D tex, float height, Color tint)
        {
            var q = GameObject.CreatePrimitive(PrimitiveType.Quad);
            Kill(q.GetComponent<Collider>());
            q.name = name;
            q.transform.SetParent(transform, false);
            q.transform.localPosition = new Vector3(0, height, 0);
            q.transform.localRotation = Quaternion.Euler(90, 0, 0);
            q.transform.localScale = new Vector3(widthM, heightM, 1);
            var mat = new Material(Shader.Find("Sprites/Default")) { mainTexture = tex, color = tint };
            q.GetComponent<Renderer>().sharedMaterial = mat;
            return mat;
        }

        void LoadSites()
        {
            string path = Path.Combine(Application.dataPath, "..", "..", "Data", "sites.csv");
            if (!File.Exists(path)) return;
            siteRoot = new GameObject("シミュレーション地点");
            siteRoot.transform.SetParent(transform, false);
            var mat = new Material(Shader.Find("Sprites/Default")) { color = new Color(0.1f, 0.45f, 1f) };
            foreach (var s in Site.Load(path))
            {
                var p = ToWorld(s.Lat, s.Lon);
                var pin = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
                Kill(pin.GetComponent<Collider>());
                pin.name = s.Name;
                pin.transform.SetParent(siteRoot.transform, false);
                pin.transform.localPosition = p + Vector3.up * 40f;
                pin.transform.localScale = new Vector3(40f, 40f, 40f);
                pin.GetComponent<Renderer>().sharedMaterial = mat;
                sites.Add((s.Name, p + Vector3.up * 80f));
            }
        }

        void ApplyOpacity()
        {
            edoMat.color = new Color(1, 1, 1, edoOpacity);
            roadMat.color = new Color(roadColor.r, roadColor.g, roadColor.b, roadOpacity);
            if (siteRoot != null) siteRoot.SetActive(showSites);
        }

        void Update()
        {
            if (info == null || cam == null) return;

            // 左ドラッグ：移動　右ドラッグ：回転・傾き　ホイール：拡大縮小　WASD：移動
            var mouse = Input.mousePosition;
            bool overGui = mouse.x < 340 && Screen.height - mouse.y < 420;
            if (Input.GetMouseButtonDown(0) || Input.GetMouseButtonDown(1)) lastMouse = mouse;
            var d = mouse - lastMouse;
            lastMouse = mouse;
            var right = Quaternion.Euler(0, yaw, 0) * Vector3.right;
            var fwd = Quaternion.Euler(0, yaw, 0) * Vector3.forward;
            float panScale = distance / Screen.height * 1.2f;
            if (Input.GetMouseButton(0) && !overGui) focus -= (right * d.x + fwd * d.y) * panScale;
            if (Input.GetMouseButton(1))
            {
                yaw += d.x * 0.25f;
                pitch = Mathf.Clamp(pitch - d.y * 0.25f, 20f, 89f);
            }
            if (!overGui) distance = Mathf.Clamp(distance * (1f - Input.mouseScrollDelta.y * 0.1f), 150f, 9000f);
            focus += (right * Input.GetAxis("Horizontal") + fwd * Input.GetAxis("Vertical")) * distance * Time.deltaTime;
            focus.x = Mathf.Clamp(focus.x, -widthM / 2, widthM / 2);
            focus.z = Mathf.Clamp(focus.z, -heightM / 2, heightM / 2);

            PlaceCamera();
        }

        void OnGUI()
        {
            if (info == null) return;
            labelStyle ??= new GUIStyle(GUI.skin.label) { fontSize = 14, normal = { textColor = Color.white } };

            GUILayout.BeginArea(new Rect(10, 10, 320, 400), GUI.skin.box);
            GUILayout.Label("江戸と現代の文京区");
            GUILayout.Label($"江戸切絵図の濃さ {edoOpacity:0%}");
            edoOpacity = GUILayout.HorizontalSlider(edoOpacity, 0f, 1f);
            GUILayout.Label($"現代の道路の濃さ {roadOpacity:0%}");
            roadOpacity = GUILayout.HorizontalSlider(roadOpacity, 0f, 1f);
            showSites = GUILayout.Toggle(showSites, "自転車シミュレーションの地点（青）");
            if (GUILayout.Button("真上から見る")) { yaw = 0; pitch = 89f; }
            ApplyOpacity();
            GUILayout.Space(6);
            GUILayout.Label("左ドラッグ・WASD：移動　右ドラッグ：回転と傾き　ホイール：拡大");
            GUILayout.Label("古地図：" + info.edo_source);
            GUILayout.Label("道路：" + info.roads_source);
            GUILayout.EndArea();

            if (!showSites || cam == null) return;
            foreach (var (name, pos) in sites)
            {
                var sp = cam.WorldToScreenPoint(pos);
                if (sp.z <= 0) continue;
                GUI.Label(new Rect(sp.x + 8, Screen.height - sp.y - 10, 200, 24), name, labelStyle);
            }
        }
    }
}
