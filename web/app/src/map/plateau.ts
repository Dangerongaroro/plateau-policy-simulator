// PLATEAU 千代田区（2025 年度）の 3D Tiles と地理院タイル。URL・高さの補正・出典の文言は
// work/research-plateau.md（2026-11-07 調査）による。URL はハッシュ入りで、データ更新時に変わり得る。
export const BLDG_LOD2 = "https://assets.cms.plateau.reearth.io/assets/28/07d0a1-b6be-46ef-bd87-4f0683b5ef6e/13101_chiyoda-ku_pref_2025_citygml_1_op_bldg_3dtiles_13101_chiyoda-ku_lod2/tileset.json";
export const TRAN_LOD3 = "https://assets.cms.plateau.reearth.io/assets/c6/9e8877-46d9-45a4-aebf-aa8d6105d698/13101_chiyoda-ku_pref_2025_citygml_1_op_tran_3dtiles_lod3/tileset.json";
/** 都市設備（frn）と植生（veg：単独木・植被）の LOD3。PLATEAU のデータカタログ（https://api.plateau.reearth.io/datacatalog/plateau-datasets、2026-11-15 調査）による。
 *  角の場面で、見通しをさえぎる街路樹・植え込み・設備を見せるために読む */
export const FRN_LOD3 = "https://assets.cms.plateau.reearth.io/assets/1d/ce83e7-3781-4f35-9045-c781d4f72013/13101_chiyoda-ku_pref_2025_citygml_1_op_frn_3dtiles_lod3/tileset.json";
export const VEG_TREE_LOD3 = "https://assets.cms.plateau.reearth.io/assets/30/bfc035-aadf-458b-b713-9d8c7b7fee0b/13101_chiyoda-ku_pref_2025_citygml_1_op_veg_SolitaryVegetationObject_3dtiles_lod3/tileset.json";
export const VEG_COVER_LOD3 = "https://assets.cms.plateau.reearth.io/assets/a2/23b39e-ebf6-4b09-a957-3f9de7ec6dd8/13101_chiyoda-ku_pref_2025_citygml_1_op_veg_PlantCover_3dtiles_lod3/tileset.json";
export const GSI_PALE = "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png";

/** 3D Tiles は楕円体高（地面が約 35〜37m）。地形なしの地図面に合わせるため一律で下げる（丸の内のジオイド高の目安。要確定） */
export const GEOID_OFFSET_M = -36.7;
/** 路面の高さを道路タイルから測れるまでの仮の値（楕円体高 [m]）。下げた後の道路 LOD3 の下端は約 -0.4m（tileset.json の region から） */
export const ROAD_HEIGHT_FALLBACK_M = 1.0;
/** 主体を描く高さ（路面から [m]）。深度検査を切って常に見せる */
export const AGENT_LIFT_M = 1.0;

export const ATTRIBUTION_PLATEAU = "3D 都市モデル（Project PLATEAU）千代田区（2025 年度）（国土交通省）を加工して作成";
export const ATTRIBUTION_PLATEAU_URL = "https://www.geospatial.jp/ckan/dataset/plateau-13101-chiyoda-ku-2025";
export const ATTRIBUTION_GSI = "地理院タイル";
export const ATTRIBUTION_GSI_URL = "https://maps.gsi.go.jp/development/ichiran.html";

/** 初期視点（丸の内・大手町を南から斜めに見下ろす） */
export const HOME_VIEW = { lon: 139.7628, lat: 35.6748, height: 750, headingDeg: 8, pitchDeg: -32 };
