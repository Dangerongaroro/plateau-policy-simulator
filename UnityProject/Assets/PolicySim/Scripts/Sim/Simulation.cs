using System;
using System.Collections.Generic;

namespace PolicySim
{
    /// <summary>
    /// 道路1区間の歩行者・自転車・車のシミュレーション。
    /// 歩行者と自転車はソーシャルフォースモデル、車は IDM（追従モデル）で動かす。
    /// Unity に依存しないので、画面表示なしのバッチ実行でも同じ結果になる。
    /// </summary>
    public class Simulation
    {
        public readonly SimConfig Config;
        public readonly Scenario Scenario;
        public readonly List<Agent> Agents = new List<Agent>();
        public readonly Metrics Metrics = new Metrics();
        public float Time { get; private set; }
        public bool Measuring => Time >= Config.WarmUp;
        public bool Finished => Time >= Config.WarmUp + Config.Duration;

        readonly Random rng;
        readonly Zone sidewalk, bikePart, bikeLane, roadway;
        readonly float pedWallY;        // 歩行者が歩ける範囲の車道側の端
        readonly float bikeCompliantY;  // ルールどおりの自転車の走行位置
        readonly float bikeSidewalkY;   // 歩道を走る自転車の走行位置（車道寄り）
        readonly float laneWidth;

        const float BinSize = 5f;
        readonly List<Agent>[] bins;
        float[] ax, ay;

        // 同じ2者の接近を何度も数えないよう、事象ごとに最後に数えた時刻を覚えておく
        const float EventCooldown = 10f;
        readonly Dictionary<long, float> lastNearMiss = new Dictionary<long, float>();
        readonly Dictionary<long, float> lastSevere = new Dictionary<long, float>();
        readonly Dictionary<long, float> lastClosePass = new Dictionary<long, float>();
        readonly Dictionary<long, float> lastCarNearMiss = new Dictionary<long, float>();
        float densityTimer;

        public Simulation(Scenario scenario, SimConfig config, int seed)
        {
            Scenario = scenario;
            Config = config;
            rng = new Random(seed);

            sidewalk = scenario.Find(ZoneType.Sidewalk);
            bikePart = scenario.Find(ZoneType.BikePart);
            bikeLane = scenario.Find(ZoneType.BikeLane);
            roadway = scenario.Find(ZoneType.Roadway);
            if (sidewalk == null || roadway == null)
                throw new ArgumentException($"シナリオ {scenario.Id} には歩道と車道が必要です");

            pedWallY = bikePart?.YMax ?? sidewalk.YMax;
            bikeCompliantY = bikeLane?.Center ?? bikePart?.Center ?? roadway.YMin + 0.5f;
            bikeSidewalkY = sidewalk.YMax - 0.6f;
            laneWidth = roadway.Width / Math.Max(1, scenario.CarLanes);

            Metrics.StreetLength = config.StreetLength;
            int nBins = (int)Math.Ceiling(config.StreetLength / BinSize);
            bins = new List<Agent>[nBins];
            for (int i = 0; i < nBins; i++) bins[i] = new List<Agent>();

            Spawn();
        }

        public float CarLaneCenter(int lane) => roadway.YMin + laneWidth * (lane + 0.5f);

        float Uniform(float a, float b) => a + (float)rng.NextDouble() * (b - a);

        float Normal(float mean, float sd)
        {
            double u1 = 1.0 - rng.NextDouble(), u2 = rng.NextDouble();
            return mean + sd * (float)(Math.Sqrt(-2.0 * Math.Log(u1)) * Math.Cos(2 * Math.PI * u2));
        }

        static float Clamp(float v, float lo, float hi) => v < lo ? lo : v > hi ? hi : v;

        void Spawn()
        {
            float L = Config.StreetLength;
            int id = 0;

            for (int i = 0; i < Config.Pedestrians; i++)
            {
                var a = new Agent
                {
                    Id = id++, Kind = AgentKind.Pedestrian, Radius = 0.25f,
                    Dir = rng.NextDouble() < 0.5 ? 1f : -1f,
                    DesiredSpeed = Clamp(Normal(1.34f, 0.2f), 0.8f, 1.8f),
                    Intruder = bikePart != null && rng.NextDouble() < Scenario.PedIntrusionShare,
                };
                float yMax = a.Intruder ? pedWallY : sidewalk.YMax;
                a.TargetY = Uniform(sidewalk.YMin + 0.3f, yMax - 0.3f);
                a.X = Uniform(0, L);
                a.Y = a.TargetY;
                a.VX = a.Dir * a.DesiredSpeed;
                Agents.Add(a);
            }

            for (int i = 0; i < Config.Bicycles; i++)
            {
                var a = new Agent
                {
                    Id = id++, Kind = AgentKind.Bicycle, Radius = 0.35f, Dir = 1f,
                    DesiredSpeed = Clamp(Normal(4.2f, 0.6f), 3f, 5.5f),
                    OnSidewalk = rng.NextDouble() < Scenario.BikeSidewalkShare,
                    LateralNoise = Uniform(-0.2f, 0.2f),
                };
                a.X = Uniform(0, L);
                a.Y = BikeTargetY(a);
                a.VX = a.DesiredSpeed;
                Agents.Add(a);
            }

            for (int i = 0; i < Config.Cars; i++)
            {
                int lane = i % Math.Max(1, Scenario.CarLanes);
                var a = new Agent
                {
                    Id = id++, Kind = AgentKind.Car, Radius = 0.85f, Length = 4.5f, Dir = 1f,
                    DesiredSpeed = Clamp(Normal(11f, 1f), 8f, 14f),
                };
                a.X = L * i / Math.Max(1, Config.Cars);
                a.TargetY = CarLaneCenter(lane);
                a.Y = a.TargetY;
                a.VX = a.DesiredSpeed;
                Agents.Add(a);
            }

            ax = new float[Agents.Count];
            ay = new float[Agents.Count];
        }

        /// <summary>自転車が追い越しのためによけてよい横方向の範囲。歩道⇔車道はまたがない。</summary>
        void BikeRange(Agent b, out float lo, out float hi)
        {
            if (b.OnSidewalk) { lo = sidewalk.YMin + b.Radius; hi = sidewalk.YMax - b.Radius; }
            else if (bikePart != null) { lo = bikePart.YMin + b.Radius; hi = bikePart.YMax - b.Radius; }
            else if (bikeLane != null) { lo = bikeLane.YMin + b.Radius; hi = bikeLane.YMax - b.Radius; }
            else { lo = roadway.YMin + b.Radius; hi = roadway.YMax - b.Radius; }
        }

        float BikeTargetY(Agent b) => (b.OnSidewalk ? bikeSidewalkY : bikeCompliantY) + b.LateralNoise;

        float WrapDx(float dx)
        {
            float half = Config.StreetLength * 0.5f;
            if (dx > half) dx -= Config.StreetLength;
            else if (dx < -half) dx += Config.StreetLength;
            return dx;
        }

        /// <summary>a から b（車なら車体の最も近い点）へのベクトル。</summary>
        void Delta(Agent a, Agent b, out float dx, out float dy)
        {
            dx = WrapDx(b.X - a.X);
            dy = b.Y - a.Y;
            if (b.Kind == AgentKind.Car)
            {
                float h = b.Length * 0.5f;
                dx = dx > h ? dx - h : dx < -h ? dx + h : 0f;
            }
            else if (a.Kind == AgentKind.Car)
            {
                float h = a.Length * 0.5f;
                dx = dx > h ? dx - h : dx < -h ? dx + h : 0f;
            }
        }

        int BinOf(float x)
        {
            int n = bins.Length;
            int b = (int)(x / BinSize);
            return ((b % n) + n) % n;
        }

        void RebuildBins()
        {
            foreach (var b in bins) b.Clear();
            foreach (var a in Agents) bins[BinOf(a.X)].Add(a);
        }

        IEnumerable<Agent> Neighbors(Agent a, int range = 1)
        {
            int c = BinOf(a.X), n = bins.Length;
            for (int k = -range; k <= range; k++)
            {
                var list = bins[((c + k) % n + n) % n];
                for (int i = 0; i < list.Count; i++)
                    if (list[i] != a) yield return list[i];
            }
        }

        public void Step()
        {
            float dt = Config.Dt;
            RebuildBins();

            foreach (var a in Agents)
            {
                if (a.Kind != AgentKind.Bicycle) continue;
                if (rng.NextDouble() < Scenario.BikeModeSwitchRate * dt)
                    a.OnSidewalk = rng.NextDouble() < Scenario.BikeSidewalkShare;
            }

            for (int i = 0; i < Agents.Count; i++)
            {
                var a = Agents[i];
                switch (a.Kind)
                {
                    case AgentKind.Pedestrian: PedForce(a, out ax[i], out ay[i]); break;
                    case AgentKind.Bicycle: BikeForce(a, out ax[i], out ay[i]); break;
                    default: CarForce(a, out ax[i], out ay[i]); break;
                }
            }

            for (int i = 0; i < Agents.Count; i++)
            {
                var a = Agents[i];
                float prevY = a.Y;
                a.VX += ax[i] * dt;
                a.VY += ay[i] * dt;

                float vmax = a.Kind == AgentKind.Car ? a.DesiredSpeed * 1.1f : a.DesiredSpeed * 1.3f;
                float s = a.Speed;
                if (s > vmax) { a.VX *= vmax / s; a.VY *= vmax / s; }
                if (a.Kind == AgentKind.Car && a.VX < 0) a.VX = 0;

                a.X += a.VX * dt;
                a.Y += a.VY * dt;
                a.X = ((a.X % Config.StreetLength) + Config.StreetLength) % Config.StreetLength;

                float yMin = a.Radius, yMax = roadway.YMax - a.Radius;
                if (a.Kind == AgentKind.Pedestrian) yMax = pedWallY - a.Radius;
                if (a.Y < yMin) { a.Y = yMin; if (a.VY < 0) a.VY = 0; }
                if (a.Y > yMax) { a.Y = yMax; if (a.VY > 0) a.VY = 0; }

                if (a.Kind == AgentKind.Bicycle && Measuring &&
                    (prevY - sidewalk.YMax) * (a.Y - sidewalk.YMax) < 0)
                    Metrics.CurbCrossings++;
            }

            Time += dt;
            if (Measuring) Measure(dt);
        }

        void SocialForce(Agent a, Agent b, float strength, float range, float lambda, ref float fx, ref float fy)
        {
            Delta(a, b, out float dx, out float dy);
            float d = (float)Math.Sqrt(dx * dx + dy * dy);
            if (d < 1e-4f || d > 6f) return;
            float nx = -dx / d, ny = -dy / d;   // b から a へ向かう単位ベクトル
            float cosPhi = -nx * a.Dir;          // b が進行方向の前にいるほど大きい
            float w = lambda + (1 - lambda) * (1 + cosPhi) * 0.5f;
            float f = strength * (float)Math.Exp((a.Radius + b.Radius - d) / range) * w;
            fx += f * nx;
            fy += f * ny;
        }

        void PedForce(Agent a, out float fx, out float fy)
        {
            const float tau = 0.5f;
            float vyDes = Clamp(1.0f * (a.TargetY - a.Y), -0.5f, 0.5f);
            fx = (a.Dir * a.DesiredSpeed - a.VX) / tau;
            fy = (vyDes - a.VY) / tau;

            foreach (var b in Neighbors(a))
            {
                if (b.Kind == AgentKind.Pedestrian) SocialForce(a, b, 2.0f, 0.3f, 0.3f, ref fx, ref fy);
                else if (b.Kind == AgentKind.Bicycle) SocialForce(a, b, 4.0f, 0.6f, 0.3f, ref fx, ref fy);
            }

            fy += 2f * (float)Math.Exp((a.Radius - a.Y) / 0.2f);
            fy -= 2f * (float)Math.Exp((a.Radius - (pedWallY - a.Y)) / 0.2f);
        }

        void BikeForce(Agent a, out float fx, out float fy)
        {
            const float tau = 0.6f;
            float v0 = a.OnSidewalk ? a.DesiredSpeed * 0.75f : a.DesiredSpeed;

            // 前が詰まっていたら減速する
            float gap = float.MaxValue, blockerDy = 0f;
            foreach (var b in Neighbors(a, 2))
            {
                Delta(a, b, out float dx, out float dy);
                float ahead = dx * a.Dir;
                if (ahead <= 0 || ahead > 8f) continue;
                if (Math.Abs(dy) > a.Radius + b.Radius + 0.3f) continue;
                float g = ahead - a.Radius - (b.Kind == AgentKind.Car ? 0 : b.Radius);
                if (g < gap) { gap = g; blockerDy = dy; }
            }
            float vDes = Math.Min(v0, Math.Max(0.5f, gap / 1.0f));

            // 前がふさがっていたら、すき間のある側へよけて追い越す
            float targetY = BikeTargetY(a);
            if (gap < 4f)
            {
                BikeRange(a, out float lo, out float hi);
                float side = blockerDy > 0 ? -1f : 1f;
                if (a.Y + side * 0.8f > hi) side = -1f;
                if (a.Y + side * 0.8f < lo) side = 1f;
                targetY = Clamp(a.Y + side * 0.8f, lo, hi);
            }
            float vyDes = Clamp(1.5f * (targetY - a.Y), -1f, 1f);
            fx = (a.Dir * vDes - a.VX) / tau;
            fy = (vyDes - a.VY) / tau;

            foreach (var b in Neighbors(a))
            {
                if (b.Kind == AgentKind.Car) SocialForce(a, b, 3.0f, 0.5f, 0.2f, ref fx, ref fy);
                else SocialForce(a, b, 1.5f, 0.4f, 0.2f, ref fx, ref fy);
            }

            fy += 2f * (float)Math.Exp((a.Radius - a.Y) / 0.2f);
        }

        void CarForce(Agent a, out float fx, out float fy)
        {
            const float aMax = 1.5f, bComf = 2.0f, s0 = 2f, T = 1.2f;
            float laneCenter = a.TargetY;
            float v = a.VX;

            float gap = float.MaxValue, vLead = 0f, vCap = a.DesiredSpeed, dodge = 0f;
            foreach (var b in Agents)
            {
                if (b == a || b.Kind == AgentKind.Pedestrian) continue;
                float dx = WrapDx(b.X - a.X);
                float clearance = Math.Abs(b.Y - a.Y) - a.Radius - b.Radius;
                float rear = b.Kind == AgentKind.Car ? b.Length * 0.5f : b.Radius;

                if (dx > 0 && dx < 80f && clearance < 0.3f)
                {
                    float g = dx - a.Length * 0.5f - rear;
                    if (g < gap) { gap = g; vLead = b.VX; }
                }

                // 自転車の横を通るときは、自分の車線の中で右に寄り、近ければ減速する
                if (b.Kind == AgentKind.Bicycle && dx > -6f && dx < 12f && b.Y < a.Y)
                {
                    float sideGap = (a.Y - b.Y) - a.Radius - b.Radius;
                    dodge = Math.Max(dodge, 1.0f - sideGap);
                    if (sideGap >= 0.3f && sideGap < 1.5f)
                        vCap = Math.Min(vCap, Math.Max(b.VX + 1f, 3f + 8f * sideGap));
                }
            }

            float accel = aMax * (1 - (float)Math.Pow(v / a.DesiredSpeed, 4));
            if (gap < float.MaxValue)
            {
                float sStar = s0 + Math.Max(0, v * T + v * (v - vLead) / (2 * (float)Math.Sqrt(aMax * bComf)));
                accel -= aMax * (sStar / Math.Max(gap, 0.1f)) * (sStar / Math.Max(gap, 0.1f));
            }
            if (v > vCap) accel = Math.Min(accel, (vCap - v) / 1.0f);
            fx = Math.Max(accel, -8f);

            float maxShift = Math.Max(0, laneWidth * 0.5f - a.Radius - 0.1f);
            float yDes = laneCenter + Math.Min(Math.Max(0, dodge), maxShift);
            float vyDes = Clamp(1.0f * (yDes - a.Y), -0.8f, 0.8f);
            fy = (vyDes - a.VY) / 0.5f;
        }

        static long PairKey(Agent a, Agent b) =>
            a.Id < b.Id ? ((long)a.Id << 32) | (uint)b.Id : ((long)b.Id << 32) | (uint)a.Id;

        bool CountOnce(Dictionary<long, float> last, long key)
        {
            if (last.TryGetValue(key, out float t) && Time - t < EventCooldown) return false;
            last[key] = Time;
            return true;
        }

        void Measure(float dt)
        {
            Metrics.Time += dt;

            foreach (var a in Agents)
            {
                switch (a.Kind)
                {
                    case AgentKind.Pedestrian:
                        Metrics.SamplePedestrian(a.VX * a.Dir / a.DesiredSpeed);
                        break;
                    case AgentKind.Car:
                        Metrics.SampleCar(a.VX);
                        break;
                    case AgentKind.Bicycle:
                        Metrics.SampleBike(a.Speed, a.Y < sidewalk.YMax);
                        foreach (var b in Neighbors(a))
                        {
                            Delta(a, b, out float dx, out float dy);
                            float dist = (float)Math.Sqrt(dx * dx + dy * dy);
                            float clearance = dist - a.Radius - b.Radius;
                            float rvx = a.VX - b.VX, rvy = a.VY - b.VY;
                            float relV = (float)Math.Sqrt(rvx * rvx + rvy * rvy);
                            long key = PairKey(a, b);

                            if (b.Kind == AgentKind.Pedestrian)
                            {
                                // ヒヤリハット：今の速度のまま進むと 1 秒以内にぶつかる
                                // （最接近までの時間 t* と、そのときの間隔 dMin で判定する）
                                float w2 = rvx * rvx + rvy * rvy;
                                float tStar = w2 > 1e-4f ? (rvx * dx + rvy * dy) / w2 : -1f;
                                if (tStar > 0f && tStar < 1f && relV > 1f)
                                {
                                    float mx = dx - rvx * tStar, my = dy - rvy * tStar;
                                    float dMin = (float)Math.Sqrt(mx * mx + my * my) - a.Radius - b.Radius;
                                    if (dMin < 0f && CountOnce(lastNearMiss, key)) Metrics.PedBikeNearMiss++;
                                }
                                // 重大な接近：10cm 以内を 2m/s 以上の速度差ですれ違う
                                if (clearance < 0.1f && relV > 2f && CountOnce(lastSevere, key))
                                    Metrics.PedBikeContact++;
                            }
                            else if (b.Kind == AgentKind.Car && relV > 2f && a.Y > pedWallY)
                            {
                                // 車道上の自転車だけが対象。追い越し時の側方間隔 1m 未満を「近接」、50cm 未満を「ヒヤリハット」とする
                                if (clearance < 1.0f && CountOnce(lastClosePass, key)) Metrics.BikeCarClosePass++;
                                if (clearance < 0.5f && CountOnce(lastCarNearMiss, key)) Metrics.BikeCarNearMiss++;
                            }
                        }
                        break;
                }
            }

            densityTimer += dt;
            if (densityTimer >= 1f)
            {
                densityTimer = 0f;
                SampleDensity();
            }
        }

        void SampleDensity()
        {
            const float segment = 10f;
            int nSeg = (int)Math.Ceiling(Config.StreetLength / segment);
            var counts = new int[nSeg];
            int total = 0;
            foreach (var a in Agents)
            {
                if (a.Kind != AgentKind.Pedestrian) continue;
                counts[Math.Min(nSeg - 1, (int)(a.X / segment))]++;
                total++;
            }
            float width = sidewalk.Width;
            int max = 0;
            foreach (var c in counts) max = Math.Max(max, c);
            Metrics.SampleDensity(total / (Config.StreetLength * width), max / (segment * width));
        }

        /// <summary>集計期間が終わるまで進める。</summary>
        public Metrics RunToEnd()
        {
            while (!Finished) Step();
            return Metrics;
        }
    }
}
