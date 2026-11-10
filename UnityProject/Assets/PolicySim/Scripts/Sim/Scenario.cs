using System;
using System.Collections.Generic;

namespace PolicySim
{
    public enum ZoneType
    {
        Sidewalk,   // 歩道（歩行者用）
        BikePart,   // 歩道上の「普通自転車通行指定部分」
        BikeLane,   // 車道上の「自転車専用通行帯」
        Roadway,    // 車道
    }

    /// <summary>道路横断面の1区画。y はビル側（0）から車道中央へ向かう横方向の座標[m]。</summary>
    [Serializable]
    public class Zone
    {
        public ZoneType Type;
        public float YMin;
        public float YMax;

        public Zone(ZoneType type, float yMin, float yMax)
        {
            Type = type;
            YMin = yMin;
            YMax = yMax;
        }

        public float Center => (YMin + YMax) * 0.5f;
        public float Width => YMax - YMin;
    }

    /// <summary>政策シナリオ。道路の区画割りと、自転車・歩行者のルール遵守の度合いを持つ。</summary>
    [Serializable]
    public class Scenario
    {
        public string Id;
        public string Name;
        public string Description;
        public List<Zone> Zones = new List<Zone>();

        /// <summary>自転車が歩道（歩行者用部分）を走っている時間の割合。</summary>
        public float BikeSidewalkShare;

        /// <summary>自転車が走行位置（歩道⇔指定の走行位置）を切り替える頻度[回/秒]。</summary>
        public float BikeModeSwitchRate;

        /// <summary>歩行者が自転車用の部分にはみ出して歩く割合（BikePart がある場合のみ）。</summary>
        public float PedIntrusionShare;

        /// <summary>片側の車線数。シナリオを変えても車線数は変えず、車線の幅を狭める。</summary>
        public int CarLanes = 2;

        public Zone Find(ZoneType type)
        {
            foreach (var z in Zones)
                if (z.Type == type) return z;
            return null;
        }

        /// <summary>
        /// 道路の片側の横断面（歩道幅・車道幅）から 4 つのシナリオを作る。
        /// 幅は <see cref="Site"/>（PLATEAU の交通（道路）モデルから取り出した値など）で与える。
        /// </summary>
        public static List<Scenario> Defaults(float sidewalkWidth = 3.5f, float roadwayWidth = 6.5f)
        {
            float curb = sidewalkWidth;
            float edge = curb + roadwayWidth;
            const float laneWidth = 1.5f;

            int lanes = Math.Max(1, (int)(roadwayWidth / 3.25f));
            var list = new List<Scenario>
            {
                new Scenario
                {
                    Id = "A_current",
                    Name = "A 現状",
                    Description = "自転車の通行空間なし。自転車は歩道と車道端を行き来する",
                    Zones =
                    {
                        new Zone(ZoneType.Sidewalk, 0f, curb),
                        new Zone(ZoneType.Roadway, curb, edge),
                    },
                    BikeSidewalkShare = 0.6f,
                    BikeModeSwitchRate = 1f / 40f,
                },
                new Scenario
                {
                    Id = "B_bike_lane",
                    Name = "B 自転車専用通行帯",
                    Description = "車道の左端 1.5m を自転車専用通行帯にする",
                    Zones =
                    {
                        new Zone(ZoneType.Sidewalk, 0f, curb),
                        new Zone(ZoneType.BikeLane, curb, curb + laneWidth),
                        new Zone(ZoneType.Roadway, curb + laneWidth, edge),
                    },
                    BikeSidewalkShare = 0.15f,
                    BikeModeSwitchRate = 1f / 120f,
                },
                new Scenario
                {
                    Id = "C_sidewalk_part",
                    Name = "C 歩道上の通行指定部分",
                    Description = "歩道の車道側 1.5m を自転車の通行指定部分にする（物理的な分離なし）",
                    Zones =
                    {
                        new Zone(ZoneType.Sidewalk, 0f, curb - laneWidth),
                        new Zone(ZoneType.BikePart, curb - laneWidth, curb),
                        new Zone(ZoneType.Roadway, curb, edge),
                    },
                    BikeSidewalkShare = 0.2f,
                    BikeModeSwitchRate = 1f / 60f,
                    PedIntrusionShare = 0.3f,
                },
                new Scenario
                {
                    Id = "D_lane_enforced",
                    Name = "D 専用通行帯＋取り締まり強化",
                    Description = "B に加えて、歩道走行の取り締まり（青切符など）で遵守率が上がる",
                    Zones =
                    {
                        new Zone(ZoneType.Sidewalk, 0f, curb),
                        new Zone(ZoneType.BikeLane, curb, curb + laneWidth),
                        new Zone(ZoneType.Roadway, curb + laneWidth, edge),
                    },
                    BikeSidewalkShare = 0.05f,
                    BikeModeSwitchRate = 1f / 300f,
                },
            };
            foreach (var sc in list) sc.CarLanes = lanes;
            return list;
        }
    }

    /// <summary>需要（人数・台数）とシミュレーションの時間設定。</summary>
    [Serializable]
    public class SimConfig
    {
        public float StreetLength = 200f;     // 対象区間の長さ[m]（両端はつながっている）
        public int Pedestrians = 120;  // 約 2,800 人/時 に相当
        public int Bicycles = 8;      // 約 600 台/時 に相当
        public int Cars = 6;          // 約 1,100 台/時 に相当
        public float Dt = 0.1f;               // 1ステップの時間[s]
        public float WarmUp = 60f;            // 集計を始めるまでの時間[s]
        public float Duration = 600f;         // 集計する時間[s]
    }
}
