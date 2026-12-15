import * as THREE from 'three';
import { assignPartHues, shouldTintParts, PART_SATURATION, PART_LIGHTNESS } from './part-colors';

/**
 * Paint each part its own colour when the model itself does not
 * (2026-12-15 — "щоб на сайті 3д моделі виробів також були кольорові як і
 * в вебзастосунку телеграм").
 *
 * The Mini App's `Assembly3DExplorer` has done this since 2026-12-08; the
 * site kept showing the same models as one grey mass. Both now call the
 * same `shouldTintParts`/`assignPartHues` (moved to `lib/cad/part-colors`
 * for exactly this), fed the parts in the same order — `group.children`,
 * one node per solid out of the STEP converter — so one model comes out
 * the same colours on both screens. The explorer keeps its own apply
 * step: it has to remember every material it swaps for its explode/ghost
 * modes, which this caller has no equivalent of.
 *
 * `Step3DViewer` calls this AFTER `buildTree`, never before: that is
 * where glTF's shared materials get cloned per mesh, so replacing one
 * here can no longer repaint every other part using it. The clone being
 * dropped is disposed on the spot — nothing else references it by then.
 *
 * Only `color` is touched. Highlighting works through `emissive` on
 * whatever material a mesh currently has, so a tinted part still
 * highlights exactly as before.
 */
/**
 * The name a mesh's part is known by. GLTFLoader sanitises `.name`
 * (spaces to underscores, a `_1`/`_2` suffix per repeat of a name already
 * seen) but leaves the raw glTF name on `userData.name` — so two
 * instances of one part, identical in the file, only look identical
 * there. Walks up from the mesh because the converter puts the name on
 * the node and the mesh hangs under it; stops at `root` so a scene-level
 * name can never swallow every part into one.
 */
function partNameOf(mesh: THREE.Mesh, root: THREE.Object3D): string {
  for (let node: THREE.Object3D | null = mesh; node && node !== root; node = node.parent) {
    const name = node.userData.name;
    if (typeof name === 'string' && name.length > 0) return name;
  }
  return mesh.name.length > 0 ? mesh.name : 'деталь';
}

export function tintPartsIfFlat(group: THREE.Object3D): void {
  /*
   * Grouped by NAME across the whole scene, not by top-level node — the
   * same thing `Assembly3DExplorer` does, and the reason `assignPartHues`
   * can promise that all 26 Nordlock washers come out one colour. Group
   * by node instead and each instance becomes its own part, which is both
   * a different picture from the Mini App's and a worse one: the
   * repetition stops being visible.
   */
  const byName = new Map<string, THREE.Mesh[]>();
  group.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const name = partNameOf(object, group);
    byName.set(name, [...(byName.get(name) ?? []), object]);
  });
  const parts = [...byName.entries()].map(([nodeName, meshes]) => ({ nodeName, meshes }));

  const materialsOf = (mesh: THREE.Mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]);
  const allMaterials = parts.flatMap((part) => part.meshes.flatMap(materialsOf));
  const distinctColours = new Set(
    allMaterials.map((material) => ('color' in material ? (material as THREE.MeshStandardMaterial).color.getHex() : -1)),
  );
  if (!shouldTintParts(distinctColours.size, allMaterials.length)) return;

  const hues = assignPartHues(parts.map((part) => ({ nodeName: part.nodeName, meshCount: part.meshes.length })));
  parts.forEach((part, partIndex) => {
    part.meshes.forEach((mesh, meshIndex) => {
      const previous = materialsOf(mesh);
      mesh.material = new THREE.MeshStandardMaterial({
        color: new THREE.Color().setHSL(hues[partIndex][meshIndex] / 360, PART_SATURATION, PART_LIGHTNESS),
        metalness: 0.15,
        roughness: 0.55,
        // Kept from the material being replaced: the STEP path builds its
        // meshes `DoubleSide` because OCCT tessellation does not promise
        // consistent winding, and dropping that would punch holes in the
        // model that were not there a moment ago.
        side: previous[0]?.side ?? THREE.FrontSide,
      });
      for (const material of previous) material.dispose();
    });
  });
}
