import * as THREE from 'three';
import { tintPartsIfFlat } from '@/lib/cad/tint-parts';
import { PART_LIGHTNESS, PART_SATURATION } from './part-colors';

/**
 * Builds the shape a converted STEP model actually arrives in: a flat
 * group whose children are one node per solid, each wrapping its own
 * mesh, every mesh sharing one tone. `userData.name` is where the
 * un-mangled glTF name survives (see `buildTree`'s header), so the parts
 * are named there, the way GLTFLoader leaves them.
 */
function model(parts: { name: string; colour: number }[]): THREE.Object3D {
  const group = new THREE.Group();
  for (const part of parts) {
    const node = new THREE.Object3D();
    node.userData.name = part.name;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: part.colour }));
    node.add(mesh);
    group.add(node);
  }
  return group;
}

function colours(group: THREE.Object3D): number[] {
  const out: number[] = [];
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) out.push((o.material as THREE.MeshStandardMaterial).color.getHex());
  });
  return out;
}

const GREY = 0x9ca3af;

describe('tintPartsIfFlat', () => {
  it('paints a flat model — the 456066 case, one steel blue over every part', () => {
    const group = model([
      { name: '263853-Tragrolle D=40mm', colour: GREY },
      { name: '273690-Tragrolle D=50mm', colour: GREY },
      { name: '435951-Stirnzahnrad', colour: GREY },
    ]);
    tintPartsIfFlat(group);
    expect(new Set(colours(group)).size).toBe(3);
  });

  it('leaves a model its author coloured on purpose alone', () => {
    const group = model([
      { name: 'Rahmen', colour: 0xff0000 },
      { name: 'Welle', colour: 0x00ff00 },
      { name: 'Lager', colour: 0x0000ff },
    ]);
    tintPartsIfFlat(group);
    expect(colours(group)).toEqual([0xff0000, 0x00ff00, 0x0000ff]);
  });

  it('gives every instance of one named part the same colour', () => {
    const group = model([
      { name: 'K00207-Sicherungsring 15x1', colour: GREY },
      { name: 'K00207-Sicherungsring 15x1', colour: GREY },
      { name: '263853-Tragrolle', colour: GREY },
    ]);
    tintPartsIfFlat(group);
    const [first, second, third] = colours(group);
    expect(first).toBe(second);
    expect(third).not.toBe(first);
  });

  it('separates parts hiding behind a placeholder name', () => {
    const group = model([
      { name: 'Твердое тело1', colour: GREY },
      { name: 'Твердое тело1', colour: GREY },
      { name: 'Твердое тело1', colour: GREY },
    ]);
    tintPartsIfFlat(group);
    expect(new Set(colours(group)).size).toBe(3);
  });

  it('paints the first part exactly what the Mini App explorer would paint it', () => {
    const group = model([
      { name: '263853-Tragrolle', colour: GREY },
      { name: '273690-Tragrolle', colour: GREY },
      { name: '435951-Stirnzahnrad', colour: GREY },
    ]);
    tintPartsIfFlat(group);
    // The explorer builds its tint with this same expression, and the
    // first identifying name takes hue 0 — `assignPartHues` walks the
    // golden angle from zero. Compared as a built Color rather than read
    // back through `getHSL`, which answers in the working colour space
    // and not the one `setHSL` was given.
    const asTheExplorerWouldPaintIt = new THREE.Color().setHSL(0, PART_SATURATION, PART_LIGHTNESS);
    expect(colours(group)[0]).toBe(asTheExplorerWouldPaintIt.getHex());
  });

  it('leaves a single-part model alone — there is nothing to tell apart', () => {
    const group = model([{ name: '263853-Tragrolle', colour: GREY }]);
    tintPartsIfFlat(group);
    expect(colours(group)).toEqual([GREY]);
  });

  it('keeps DoubleSide from the material it replaces — OCCT winding is not trustworthy', () => {
    const group = new THREE.Group();
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(),
      new THREE.MeshStandardMaterial({ color: GREY, side: THREE.DoubleSide }),
    );
    mesh.userData.name = '263853-Tragrolle';
    group.add(mesh);
    tintPartsIfFlat(group);
    expect((mesh.material as THREE.MeshStandardMaterial).side).toBe(THREE.DoubleSide);
  });

  it('does nothing to an empty model', () => {
    expect(() => tintPartsIfFlat(new THREE.Group())).not.toThrow();
  });
});
