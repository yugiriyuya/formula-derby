import * as THREE from 'three';

/** 作り込んだコースの施設を並べる道具（京都以外のコースで共通） */

/** 置いた物が占めるマス（スタンド・建物どうしが重ならないように） */
export class Occupancy {
  private readonly cells = new Set<number>();
  private key(x: number, z: number) {
    return Math.floor(x + 4096) * 8192 + Math.floor(z + 4096);
  }
  /** 中心 (cx, cz)・向き rot（ローカル +x の方向）・幅 w × 奥行き d の長方形のマス（pad だけ広げる） */
  private cellsOf(cx: number, cz: number, rot: number, w: number, d: number, pad: number) {
    const out: number[] = [];
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    for (let u = -w / 2 - pad; u <= w / 2 + pad; u += 0.9) {
      for (let v = -d / 2 - pad; v <= d / 2 + pad; v += 0.9) {
        out.push(this.key(cx + u * c + v * s, cz - u * s + v * c));
      }
    }
    return out;
  }
  free(cx: number, cz: number, rot: number, w: number, d: number, pad = 0.5) {
    return this.cellsOf(cx, cz, rot, w, d, pad).every((k) => !this.cells.has(k));
  }
  take(cx: number, cz: number, rot: number, w: number, d: number, pad = 0.5) {
    for (const k of this.cellsOf(cx, cz, rot, w, d, pad)) this.cells.add(k);
  }
}

/** 箱をまとめて描く（向き・傾き付き。足元ではなく中心で置く） */
export class Boxes {
  private readonly list: { p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3; color: number }[] = [];
  add(x: number, y: number, z: number, w: number, h: number, d: number, rotY: number, color: number, tiltX = 0, tiltZ = 0) {
    this.list.push({
      p: new THREE.Vector3(x, y, z),
      q: new THREE.Quaternion().setFromEuler(new THREE.Euler(tiltX, rotY, tiltZ, 'YXZ')),
      s: new THREE.Vector3(w, h, d),
      color,
    });
  }
  /** @param material 省略時は光を受ける白（色は 1 個ずつ）。夜の窓の明かりなどは MeshBasicMaterial */
  build(material: THREE.Material = new THREE.MeshLambertMaterial({ color: 0xffffff }), shadows = true): THREE.InstancedMesh | null {
    if (this.list.length === 0) return null;
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, this.list.length);
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    this.list.forEach((b, i) => {
      mesh.setMatrixAt(i, m.compose(b.p, b.q, b.s));
      mesh.setColorAt(i, c.setHex(b.color));
    });
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    return mesh;
  }
}

