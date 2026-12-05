import type * as THREE from 'three';
import type { Race } from '../race/Race';

/**
 * 作り込んだコース（京都・インテルラゴス）の施設。コースごとのモジュールが作る。
 * main.ts はどのコースでも同じ形で扱う（ワールドの大きさ・地面を描く範囲・毎フレームの更新・ビジョン視点）
 */

/** 敷地の形（ワールドを作る前に決める） */
export interface VenueLayout {
  /** 地面を描くマスか（false のマスは空白） */
  keep(s: number, lateral: number, x: number, z: number): boolean;
  /** ワールドの大きさを決める点（コースの形に加えて含める所） */
  footprint: { x: number; z: number }[];
  /** コースの外側に取る余白（ブロック。中心線の範囲から） */
  margin: number;
  /** 地面を芝生でなく舗装にする（都市型の競馬場） */
  paved?: boolean;
}

export interface Venue {
  group: THREE.Group;
  /** 大型スクリーンの画面の中心（観戦モードの「ビジョン」視点で見る所） */
  screenCenter: THREE.Vector3;
  /**
   * 毎フレーム：大型スクリーン（先頭の馬を追う中継映像・順位表示）や水面などの動き
   * @param live レース中（ベッティング・タイトル中は false）
   */
  update(dt: number, renderer: THREE.WebGLRenderer, scene: THREE.Scene, viewer: THREE.Camera, race: Race, live: boolean): void;
  /** 中継映像に映したくない物（画面上のラベルなど） */
  hideInVideo: THREE.Object3D[];
}
