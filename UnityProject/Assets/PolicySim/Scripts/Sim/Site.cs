using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;

namespace PolicySim
{
    /// <summary>シミュレーションの対象にする道路の片側。幅は PLATEAU の交通（道路）モデルから取り出す。</summary>
    [Serializable]
    public class Site
    {
        public string Id;
        public string Name;
        public string Source;
        public double Lat, Lon;
        public float SidewalkWidth;   // 歩道の幅[m]
        public float RoadwayWidth;    // 片側の車道の幅[m]

        /// <summary>車の台数。1車線あたり 3 台（200m 区間で約 550 台/時・車線）。</summary>
        public int CarsFor(int lanes) => 3 * Math.Max(1, lanes);

        public List<Scenario> Scenarios() => Scenario.Defaults(SidewalkWidth, RoadwayWidth);

        public static Site Standard() => new Site
        {
            Id = "standard",
            Name = "標準断面（仮想）",
            Source = "仮の値",
            SidewalkWidth = 3.5f,
            RoadwayWidth = 6.5f,
        };

        /// <summary>
        /// Data/sites.csv を読む。列：id,name,source,lat,lon,sidewalk_width_m,roadway_half_width_m
        /// </summary>
        public static List<Site> Load(string path)
        {
            var sites = new List<Site>();
            var lines = File.ReadAllLines(path);
            for (int i = 1; i < lines.Length; i++)
            {
                if (string.IsNullOrWhiteSpace(lines[i])) continue;
                var c = lines[i].Split(',');
                sites.Add(new Site
                {
                    Id = c[0],
                    Name = c[1],
                    Source = c[2],
                    Lat = double.Parse(c[3], CultureInfo.InvariantCulture),
                    Lon = double.Parse(c[4], CultureInfo.InvariantCulture),
                    SidewalkWidth = float.Parse(c[5], CultureInfo.InvariantCulture),
                    RoadwayWidth = float.Parse(c[6], CultureInfo.InvariantCulture),
                });
            }
            return sites;
        }

        /// <summary>標準断面と、sites.csv があればその道路をすべて返す。</summary>
        public static List<Site> All(string sitesCsvPath)
        {
            var list = new List<Site> { Standard() };
            if (sitesCsvPath != null && File.Exists(sitesCsvPath)) list.AddRange(Load(sitesCsvPath));
            return list;
        }
    }
}
