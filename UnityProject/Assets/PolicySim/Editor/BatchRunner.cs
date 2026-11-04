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
    /// 全シナリオを画面表示なしで実行し、結果をリポジトリ直下の Results/ に出力する。
    /// コマンドラインからは -executeMethod PolicySim.Editor.BatchRunner.RunAll で実行できる。
    /// </summary>
    public static class BatchRunner
    {
        const int Seeds = 5;

        static string ResultsDir => Path.GetFullPath(Path.Combine(Application.dataPath, "..", "..", "Results"));

        [MenuItem("PolicySim/全シナリオを実行して結果を出力")]
        public static void RunAll()
        {
            var config = new SimConfig();
            var scenarios = Scenario.Defaults();
            var keys = new Metrics().Summary().Keys.ToList();
            var means = new List<(Scenario sc, Dictionary<string, double> mean, Dictionary<string, double> sd)>();

            var raw = new StringBuilder();
            raw.AppendLine("scenario,seed," + string.Join(",", keys));

            foreach (var sc in scenarios)
            {
                var runs = new List<Dictionary<string, double>>();
                for (int seed = 1; seed <= Seeds; seed++)
                {
                    var summary = new Simulation(sc, config, seed).RunToEnd().Summary();
                    runs.Add(summary);
                    raw.AppendLine($"{sc.Id},{seed}," + string.Join(",", keys.Select(k => Metrics.Format(summary[k]))));
                }

                var mean = keys.ToDictionary(k => k, k => runs.Average(r => r[k]));
                var sd = keys.ToDictionary(k => k, k =>
                    Math.Sqrt(runs.Sum(r => (r[k] - mean[k]) * (r[k] - mean[k])) / Math.Max(1, runs.Count - 1)));
                means.Add((sc, mean, sd));
                Debug.Log($"[PolicySim] {sc.Name} 完了");
            }

            Directory.CreateDirectory(ResultsDir);
            File.WriteAllText(Path.Combine(ResultsDir, "runs.csv"), raw.ToString(), new UTF8Encoding(true));

            var summaryCsv = new StringBuilder();
            summaryCsv.AppendLine("scenario,name," + string.Join(",", keys.SelectMany(k => new[] { k, k + "_sd" })));
            foreach (var (sc, mean, sd) in means)
                summaryCsv.AppendLine($"{sc.Id},{sc.Name}," +
                    string.Join(",", keys.SelectMany(k => new[] { Metrics.Format(mean[k]), Metrics.Format(sd[k]) })));
            File.WriteAllText(Path.Combine(ResultsDir, "summary.csv"), summaryCsv.ToString(), new UTF8Encoding(true));

            var md = new StringBuilder();
            md.AppendLine("# シナリオ比較結果");
            md.AppendLine();
            md.AppendLine($"対象区間 {config.StreetLength:0}m、歩行者 {config.Pedestrians} 人・自転車 {config.Bicycles} 台・車 {config.Cars} 台、" +
                          $"{config.Duration:0} 秒間を集計、乱数シード {Seeds} 通りの平均（±は標準偏差）。");
            md.AppendLine();
            md.AppendLine("| 指標 | " + string.Join(" | ", means.Select(m => m.sc.Name)) + " |");
            md.AppendLine("|---|" + string.Concat(means.Select(_ => "---:|")));
            foreach (var k in keys)
                md.AppendLine($"| {Metrics.Labels[k]} | " +
                    string.Join(" | ", means.Select(m => $"{m.mean[k].ToString("0.##", CultureInfo.InvariantCulture)} ±{m.sd[k].ToString("0.##", CultureInfo.InvariantCulture)}")) + " |");
            md.AppendLine();
            md.AppendLine("## シナリオ");
            foreach (var (sc, _, _) in means)
                md.AppendLine($"- **{sc.Name}**：{sc.Description}（自転車の歩道走行割合 {sc.BikeSidewalkShare:0%}）");
            File.WriteAllText(Path.Combine(ResultsDir, "summary.md"), md.ToString(), new UTF8Encoding(false));

            Debug.Log("[PolicySim] 結果を出力しました: " + ResultsDir + "\n" + md);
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
