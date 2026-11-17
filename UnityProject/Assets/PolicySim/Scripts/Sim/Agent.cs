namespace PolicySim
{
    public enum AgentKind { Pedestrian, Bicycle, Car }

    public class Agent
    {
        public int Id;
        public AgentKind Kind;

        // x: 道路に沿った位置[m]、y: 横方向の位置[m]（0 = ビル側）
        public float X, Y;
        public float VX, VY;

        public float Dir;            // 進行方向 +1 / -1
        public float DesiredSpeed;   // 希望速度[m/s]
        public float Radius;         // 占有半径[m]（車は幅の半分）
        public float Length;         // 車の長さ[m]
        public float TargetY;        // 歩きたい・走りたい横位置

        public bool OnSidewalk;      // 自転車：いま歩道（歩行者用部分）を走っているか
        public bool Intruder;        // 歩行者：自転車用の部分にはみ出して歩くか
        public float LateralNoise;   // 個人ごとの横位置のずれ

        public float Speed => (float)System.Math.Sqrt(VX * VX + VY * VY);
    }
}
