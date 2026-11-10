using System.Collections.Generic;
using System.IO;
using UnityEngine;

namespace PolicySim
{
    /// <summary>
    /// シミュレーションを Unity の画面に表示する。
    /// シミュレーションの x を Unity の X、y を Unity の Z に対応させる。
    /// </summary>
    public class SimulationView : MonoBehaviour
    {
        public int siteIndex;
        public int scenarioIndex;
        public int seed = 1;
        [Range(0.1f, 10f)] public float timeScale = 1f;
        public SimConfig config = new SimConfig();

        Simulation sim;
        List<Site> sites;
        List<Scenario> scenarios;
        readonly List<Transform> visuals = new List<Transform>();
        readonly List<Renderer> renderers = new List<Renderer>();
        Transform roadRoot;
        float accumulator;

        Material pedMat, bikeMat, bikeSidewalkMat, carMat;
        static readonly Dictionary<ZoneType, Color> ZoneColors = new Dictionary<ZoneType, Color>
        {
            [ZoneType.Sidewalk] = new Color(0.78f, 0.76f, 0.72f),
            [ZoneType.BikePart] = new Color(0.35f, 0.55f, 0.85f),
            [ZoneType.BikeLane] = new Color(0.25f, 0.45f, 0.85f),
            [ZoneType.Roadway] = new Color(0.25f, 0.25f, 0.27f),
        };

        void Start()
        {
            sites = Site.All(Path.Combine(Application.dataPath, "..", "..", "Data", "sites.csv"));
            pedMat = MakeMaterial(new Color(0.95f, 0.65f, 0.2f));
            bikeMat = MakeMaterial(new Color(0.2f, 0.75f, 0.35f));
            bikeSidewalkMat = MakeMaterial(new Color(0.9f, 0.2f, 0.2f));
            carMat = MakeMaterial(new Color(0.85f, 0.85f, 0.9f));
            Restart();
        }

        static Material MakeMaterial(Color c)
        {
            var shader = Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("Standard");
            return new Material(shader) { color = c };
        }

        public void Restart()
        {
            siteIndex = Mathf.Clamp(siteIndex, 0, sites.Count - 1);
            scenarios = sites[siteIndex].Scenarios();
            config.Cars = sites[siteIndex].CarsFor(scenarios[0].CarLanes);
            scenarioIndex = Mathf.Clamp(scenarioIndex, 0, scenarios.Count - 1);
            sim = new Simulation(scenarios[scenarioIndex], config, seed);
            accumulator = 0f;
            BuildRoad();
            BuildAgents();
        }

        void BuildRoad()
        {
            if (roadRoot != null) Destroy(roadRoot.gameObject);
            roadRoot = new GameObject("Road").transform;
            roadRoot.SetParent(transform, false);

            float L = config.StreetLength;
            foreach (var z in sim.Scenario.Zones)
            {
                var q = GameObject.CreatePrimitive(PrimitiveType.Cube);
                Destroy(q.GetComponent<Collider>());
                q.name = z.Type.ToString();
                q.transform.SetParent(roadRoot, false);
                float h = z.Type == ZoneType.Roadway || z.Type == ZoneType.BikeLane ? 0.0f : 0.15f;
                q.transform.localPosition = new Vector3(L * 0.5f, h * 0.5f - 0.05f, z.Center);
                q.transform.localScale = new Vector3(L, h + 0.1f, z.Width);
                q.GetComponent<Renderer>().sharedMaterial = MakeMaterial(ZoneColors[z.Type]);
            }
        }

        void BuildAgents()
        {
            foreach (var v in visuals) if (v != null) Destroy(v.gameObject);
            visuals.Clear();
            renderers.Clear();

            foreach (var a in sim.Agents)
            {
                GameObject go;
                switch (a.Kind)
                {
                    case AgentKind.Pedestrian:
                        go = GameObject.CreatePrimitive(PrimitiveType.Capsule);
                        go.transform.localScale = new Vector3(0.5f, 0.85f, 0.5f);
                        go.GetComponent<Renderer>().sharedMaterial = pedMat;
                        break;
                    case AgentKind.Bicycle:
                        go = GameObject.CreatePrimitive(PrimitiveType.Cube);
                        go.transform.localScale = new Vector3(1.8f, 1.1f, 0.6f);
                        break;
                    default:
                        go = GameObject.CreatePrimitive(PrimitiveType.Cube);
                        go.transform.localScale = new Vector3(a.Length, 1.5f, a.Radius * 2f);
                        go.GetComponent<Renderer>().sharedMaterial = carMat;
                        break;
                }
                Destroy(go.GetComponent<Collider>());
                go.name = $"{a.Kind}_{a.Id}";
                go.transform.SetParent(transform, false);
                visuals.Add(go.transform);
                renderers.Add(go.GetComponent<Renderer>());
            }
            SyncVisuals();
        }

        void Update()
        {
            if (sim == null) return;
            accumulator += Time.deltaTime * timeScale;
            int guard = 0;
            while (accumulator >= config.Dt && guard++ < 500)
            {
                sim.Step();
                accumulator -= config.Dt;
            }
            SyncVisuals();
        }

        void SyncVisuals()
        {
            for (int i = 0; i < sim.Agents.Count; i++)
            {
                var a = sim.Agents[i];
                float height = visuals[i].localScale.y * (a.Kind == AgentKind.Pedestrian ? 1f : 0.5f);
                visuals[i].localPosition = new Vector3(a.X, height + 0.1f, a.Y);
                if (a.Kind == AgentKind.Bicycle)
                    renderers[i].sharedMaterial = a.OnSidewalk ? bikeSidewalkMat : bikeMat;
            }
        }

        void OnGUI()
        {
            if (sim == null) return;
            GUILayout.BeginArea(new Rect(10, 10, 420, Screen.height - 20), GUI.skin.box);
            GUILayout.Label("自転車の通行空間 政策シミュレーション");
            GUILayout.Label("地点");
            for (int i = 0; i < sites.Count; i++)
            {
                if (GUILayout.Toggle(i == siteIndex, sites[i].Name, "Button") && i != siteIndex)
                {
                    siteIndex = i;
                    Restart();
                }
            }
            GUILayout.Label($"歩道 {sites[siteIndex].SidewalkWidth:0.0}m・片側の車道 {sites[siteIndex].RoadwayWidth:0.0}m");
            GUILayout.Label("シナリオ");
            for (int i = 0; i < scenarios.Count; i++)
            {
                if (GUILayout.Toggle(i == scenarioIndex, scenarios[i].Name, "Button") && i != scenarioIndex)
                {
                    scenarioIndex = i;
                    Restart();
                }
            }
            GUILayout.Label(sim.Scenario.Description);
            GUILayout.Label($"経過 {sim.Time:0} 秒（{config.WarmUp:0} 秒以降を集計）");
            GUILayout.Label("速度");
            timeScale = GUILayout.HorizontalSlider(timeScale, 0.1f, 10f);
            GUILayout.Space(8);
            GUILayout.Label("凡例：橙=歩行者 緑=自転車 赤=歩道を走る自転車 白=車");
            if (sim.Measuring) GUILayout.Label(sim.Metrics.ToText());
            GUILayout.EndArea();
        }
    }
}
