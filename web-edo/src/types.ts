// numbers.json などのデータの型（Tools/edo/build_numbers.py が作る）
export type ZoneKey = "buke" | "machi" | "jisha";

export interface Metric {
  key: string;
  label: string;
  unit: string;
  how: string;
  /** 大きい側の言い方（高い・大きい・多い） */
  word: string;
  values: Record<ZoneKey, number | null>;
  range: Record<ZoneKey, [number, number] | null>;
  /** 灰色と白：9 通りで向きが同じか、その向き（+1 灰色が大きい / -1 白が大きい / 0） */
  stable: boolean;
  machiVsBuke: number;
  /** 赤と白（参考） */
  jishaStable: boolean;
  jishaVsBuke: number;
  /** 「御中間」「家来屋鋪」と書かれた灰色の区画を外したとき */
  grayExcluded: { machi: number | null; stable: boolean; machiVsBuke: number };
  borderExcluded: Record<ZoneKey, number | null>;
  noSpur: Record<ZoneKey, number | null> | null;
}

export interface Place {
  id: string;
  name: string;
  elevationM: number;
  elevMinM: number;
  elevMaxM: number;
  narrowRoadShare: number | null;
  narrowRoadShareNoSpur: number | null;
  coverage: number;
  zoneShare: Record<ZoneKey, number>;
}

export interface Precision { n: number; hit: number; value: number; ci: [number, number] }

export interface Numbers {
  zones: Record<ZoneKey, { name: string; legend: string; count: number; areaM2: number; roadCenterM: number }>;
  metrics: Metric[];
  classify: {
    n: number; accuracy: number; holdoutN: number; holdoutAccuracy: number; holdoutCi: [number, number];
    perClass: Record<string, number | null>; precision_machi?: Precision; precision_jisha?: Precision;
  };
  shiftsM: [number, number][];
  borderM: number;
  buildingsTotal: number;
  buildingsZoned: number;
  buildingsOnEdoRoad: number;
  buildingsOther: number;
  grayExcludedHa: number;
  grayExcludedBlocks: number;
  places: Place[];
  placeRadiusM: number;
  courseTotal: { narrowRoadShare: number; narrowRoadShareNoSpur: number; coverage: number; elevMinM: number; elevMaxM: number };
}

export interface Bounds { north: number; south: number; east: number; west: number }

export interface EdoMeta {
  hongo: Bounds & { width: number; height: number; file: string };
  bunkyo: Bounds & { width: number; height: number; file: string; roads: string };
  source: string;
  sheets: string[];
  roads_source: string;
}

export interface TerrainMeta extends Bounds { width: number; height: number; stepM: number; geoidM: number; minM: number; maxM: number }

export interface CoursePlace { id: string; name: string; lat: number; lon: number }
export interface Course { title: string; subtitle: string; courseName: string; radiusM: number; places: CoursePlace[] }
