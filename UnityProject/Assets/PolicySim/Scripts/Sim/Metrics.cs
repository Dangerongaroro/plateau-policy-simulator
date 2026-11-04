using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace PolicySim
{
    /// <summary>集計期間中の指標。1時間・100mあたりに換算して出す。</summary>
    public class Metrics
    {
        public float Time;              // 集計した時間[s]
        public float StreetLength;

        public int PedBikeNearMiss;     // 歩行者と自転車のヒヤリハット
        public int PedBikeContact;      // 歩行者と自転車の重大な接近（接触に近いもの）
        public int BikeCarClosePass;    // 車が自転車の横を 1m 未満で通過
        public int BikeCarNearMiss;     // 自転車と車のヒヤリハット（50cm 未満）
        public int CurbCrossings;       // 自転車が歩道⇔車道を行き来した回数

        double pedSpeedRatioSum; long pedSamples;
        double bikeSpeedSum; long bikeSamples;
        double carSpeedSum; long carSamples;
        double bikeOnSidewalkSum;
        double pedDensitySum; long densitySamples;
        double maxPedDensity;

        public void SamplePedestrian(float speedRatio) { pedSpeedRatioSum += speedRatio; pedSamples++; }
        public void SampleBike(float speed, bool onSidewalk) { bikeSpeedSum += speed; bikeSamples++; if (onSidewalk) bikeOnSidewalkSum++; }
        public void SampleCar(float speed) { carSpeedSum += speed; carSamples++; }

        public void SampleDensity(double density, double localMax)
        {
            pedDensitySum += density; densitySamples++;
            if (localMax > maxPedDensity) maxPedDensity = localMax;
        }

        double PerHourPer100m(int count) =>
            Time <= 0 ? 0 : count / (Time / 3600.0) / (StreetLength / 100.0);

        public Dictionary<string, double> Summary() => new Dictionary<string, double>
        {
            ["ped_bike_near_miss_per_h_100m"] = PerHourPer100m(PedBikeNearMiss),
            ["ped_bike_contact_per_h_100m"] = PerHourPer100m(PedBikeContact),
            ["bike_car_close_pass_per_h_100m"] = PerHourPer100m(BikeCarClosePass),
            ["bike_car_near_miss_per_h_100m"] = PerHourPer100m(BikeCarNearMiss),
            ["curb_crossings_per_h_100m"] = PerHourPer100m(CurbCrossings),
            ["ped_speed_ratio"] = pedSamples == 0 ? 0 : pedSpeedRatioSum / pedSamples,
            ["bike_speed_kmh"] = bikeSamples == 0 ? 0 : bikeSpeedSum / bikeSamples * 3.6,
            ["car_speed_kmh"] = carSamples == 0 ? 0 : carSpeedSum / carSamples * 3.6,
            ["bike_sidewalk_share"] = bikeSamples == 0 ? 0 : bikeOnSidewalkSum / bikeSamples,
            ["ped_density_per_m2"] = densitySamples == 0 ? 0 : pedDensitySum / densitySamples,
            ["ped_density_max_per_m2"] = maxPedDensity,
        };

        /// <summary>指標の日本語名（表示・レポート用）。</summary>
        public static readonly Dictionary<string, string> Labels = new Dictionary<string, string>
        {
            ["ped_bike_near_miss_per_h_100m"] = "歩行者×自転車 ヒヤリハット（そのまま進むと1秒以内に衝突） [件/時・100m]",
            ["ped_bike_contact_per_h_100m"] = "歩行者×自転車 重大な接近（10cm 未満・速度差 2m/s 超） [件/時・100m]",
            ["bike_car_close_pass_per_h_100m"] = "車が自転車の横 1m 未満を通過 [件/時・100m]",
            ["bike_car_near_miss_per_h_100m"] = "自転車×車 ヒヤリハット（50cm 未満） [件/時・100m]",
            ["curb_crossings_per_h_100m"] = "自転車の歩道⇔車道の行き来 [回/時・100m]",
            ["ped_speed_ratio"] = "歩行者の速度（希望速度に対する割合）",
            ["bike_speed_kmh"] = "自転車の平均速度 [km/h]",
            ["car_speed_kmh"] = "車の平均速度 [km/h]",
            ["bike_sidewalk_share"] = "自転車が歩道を走る時間の割合",
            ["ped_density_per_m2"] = "歩道の平均密度 [人/m²]",
            ["ped_density_max_per_m2"] = "歩道の局所最大密度（10m 区間） [人/m²]",
        };

        public static string Format(double v) => v.ToString("0.###", CultureInfo.InvariantCulture);

        public string ToText()
        {
            var sb = new StringBuilder();
            foreach (var kv in Summary())
                sb.AppendLine($"{Labels[kv.Key]}: {Format(kv.Value)}");
            return sb.ToString();
        }
    }
}
