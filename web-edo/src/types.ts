// numbers.json などのデータの型（Tools/edo/build_numbers.py が作る）
export type ZoneKey = "buke" | "machi" | "jisha";

export interface Metric {
  key: string;
  label: string;
  unit: string;
  how: string;
  values: Record<ZoneKey, number | null>;
  range: Record<ZoneKey, [number, number] | null>;
  stable: boolean;
  machiVsBuke: string;
  borderExcluded: Record<ZoneKey, number | null>;
}

export interface Place {
  id: string;
  name: string;
  elevationM: number;
  elevMinM: number;
  elevMaxM: number;
  narrowRoadShare: number | null;
  coverage: number;
  zoneShare: Record<ZoneKey, number>;
}

export interface Numbers {
  zones: Record<ZoneKey, { name: string; count: number; areaM2: number; roadCenterM: number }>;
  metrics: Metric[];
  classify: { n: number; accuracy: number; holdoutN: number; holdoutAccuracy: number; perClass: Record<string, number | null> };
  shiftsM: [number, number][];
  borderM: number;
  buildingsTotal: number;
  places: Place[];
  placeRadiusM: number;
  courseTotal: { narrowRoadShare: number; coverage: number };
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
