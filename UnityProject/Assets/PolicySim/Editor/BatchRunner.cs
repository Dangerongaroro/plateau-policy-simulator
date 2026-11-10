using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace PolicySim.Editor
{
    /// <summary>
    /// 全地点 × 全シナリオを画面表示なしで実行し、結果をリポジトリ直下の Results/ に出力する。
    /// コマンドラインからは -executeMethod PolicySim.Editor.BatchRunner.RunAll で実行できる。
    /// </summary>
    public static class BatchRunner
    {
        const int Seeds = 5;

        static string RepoRoot => Path.GetFullPath(Path.Combine(Application.dataPath, "..", ".."));
        static string ResultsDir => Path.Combine(RepoRoot, "Results");
        public static string SitesCsv => Path.Combine(RepoRoot, "Data", "sites.csv");

        static string F(double v) => v.ToString("0.##", CultureInfo.InvariantCulture);

        [MenuItem("PolicySim/全シナリオを実行して結果を出力")]
        public static void RunAll()
        {
            var sites = Site.All(SitesCsv);
            var keys = new Metrics().Summary().Keys.ToList();

            var raw = new StringBuilder();
            raw.AppendLine("site,scenario,seed," + string.Join(",", keys));
            var summaryCsv = new StringBuilder();
            summaryCsv.AppendLine("site,scenario,name,sidewalk_width_m,roadway_half_width_m,car_lanes," +
                                  string.Join(",", keys.SelectMany(k => new[] { k, k + "_sd" })));

            var md = new StringBuilder();
            md.AppendLine("# シナリオ比較結果");
            md.AppendLine();
            var c0 = new SimConfig();
            md.AppendLine($"各地点の片側 {c0.StreetLength:0}m 区間、歩行者 {c0.Pedestrians} 人・自転車 {c0.Bicycles} 台・車 1車線あたり 3 台、" +
                          $"{c0.Duration:0} 秒間を集計、乱数シード {Seeds} 通りの平均（±は標準偏差）。");
            md.AppendLine("交通量と遵守率は仮の値で、件数はシナリオ間の比較用。");

            foreach (var site in sites)
            {
                var scenarios = site.Scenarios();
                var config = new SimConfig { Cars = site.CarsFor(scenarios[0].CarLanes) };
                var results = new List<(Scenario sc, Dictionary<string, double> mean, Dictionary<string, double> sd)>();

                foreach (var sc in scenarios)
                {
                    var runs = new List<Dictionary<string, double>>();
                    for (int seed = 1; seed <= Seeds; seed++)
                    {
                        var summary = new Simulation(sc, config, seed).RunToEnd().Summary();
                        runs.Add(summary);
                        raw.AppendLine($"{site.Id},{sc.Id},{seed}," + string.Join(",", keys.Select(k => Metrics.Format(summary[k]))));
                    }
                    var mean = keys.ToDictionary(k => k, k => runs.Average(r => r[k]));
                    var sd = keys.ToDictionary(k => k, k =>
                        Math.Sqrt(runs.Sum(r => (r[k] - mean[k]) * (r[k] - mean[k])) / Math.Max(1, runs.Count - 1)));
                    results.Add((sc, mean, sd));
                    summaryCsv.AppendLine($"{site.Id},{sc.Id},{sc.Name},{F(site.SidewalkWidth)},{F(site.RoadwayWidth)},{sc.CarLanes}," +
                        string.Join(",", keys.SelectMany(k => new[] { Metrics.Format(mean[k]), Metrics.Format(sd[k]) })));
                }
                Debug.Log($"[PolicySim] {site.Name} 完了");

                md.AppendLine();
                md.AppendLine($"## {site.Name}");
                md.AppendLine();
                md.AppendLine($"歩道 {F(site.SidewalkWidth)}m・片側の車道 {F(site.RoadwayWidth)}m（{scenarios[0].CarLanes} 車線）。出典：{site.Source}" +
                              (site.Lat != 0 ? $"（{site.Lat:0.0000}, {site.Lon:0.0000}）" : ""));
                foreach (var note in Warnings(site, scenarios)) md.AppendLine($"- ⚠ {note}");
                md.AppendLine();
                md.AppendLine("| 指標 | " + string.Join(" | ", results.Select(r => r.sc.Name)) + " |");
                md.AppendLine("|---|" + string.Concat(results.Select(_ => "---:|")));
                foreach (var k in keys)
                    md.AppendLine($"| {Metrics.Labels[k]} | " + string.Join(" | ", results.Select(r => $"{F(r.mean[k])} ±{F(r.sd[k])}")) + " |");
            }

            md.AppendLine();
            md.AppendLine("## シナリオ");
            foreach (var sc in Scenario.Defaults())
                md.AppendLine($"- **{sc.Name}**：{sc.Description}（自転車の歩道走行割合 {sc.BikeSidewalkShare:0%}）");

            Directory.CreateDirectory(ResultsDir);
            File.WriteAllText(Path.Combine(ResultsDir, "runs.csv"), raw.ToString(), new UTF8Encoding(true));
            File.WriteAllText(Path.Combine(ResultsDir, "summary.csv"), summaryCsv.ToString(), new UTF8Encoding(true));
            File.WriteAllText(Path.Combine(ResultsDir, "summary.md"), md.ToString(), new UTF8Encoding(false));
            Debug.Log("[PolicySim] 結果を出力しました: " + ResultsDir);
        }

        /// <summary>道路の幅が足りず、シナリオがそのままでは実現しにくい場合の注意。</summary>
        static IEnumerable<string> Warnings(Site site, List<Scenario> scenarios)
        {
            var b = scenarios.First(s => s.Id == "B_bike_lane");
            float carLane = b.Find(ZoneType.Roadway).Width / b.CarLanes;
            if (carLane < 2.75f)
                yield return $"B・D では車線の幅が {F(carLane)}m になり、一般的な最小幅（2.75m）を下回る";
            var c = scenarios.First(s => s.Id == "C_sidewalk_part");
            float ped = c.Find(ZoneType.Sidewalk).Width;
            if (ped < 2f)
                yield return $"C では歩行者が使える歩道の幅が {F(ped)}m しか残らない";
        }

        [MenuItem("PolicySim/デモシーンを作成")]
        public static void CreateDemoScene()
        {
            var scene = EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects, NewSceneMode.Single);

            var cam = Camera.main;
            cam.transform.position = new Vector3(70f, 22f, -14f);
            cam.transform.rotation = Quaternion.Euler(45f, 0f, 0f);
            cam.backgroundColor = new Color(0.55f, 0.7f, 0.85f);

            var go = new GameObject("PolicySimulation");
            go.AddComponent<SimulationView>();

            Directory.CreateDirectory(Path.Combine(Application.dataPath, "PolicySim", "Scenes"));
            const string path = "Assets/PolicySim/Scenes/BikeLaneDemo.unity";
            EditorSceneManager.SaveScene(scene, path);
            EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene(path, true) };
            Debug.Log("[PolicySim] デモシーンを作成しました: " + path);
        }

        /// <summary>コマンドライン用：シーン作成と全シナリオ実行をまとめて行う。</summary>
        public static void SetupAndRunAll()
        {
            CreateDemoScene();
            RunAll();
        }
    }
}
