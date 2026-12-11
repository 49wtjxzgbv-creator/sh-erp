'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X, Loader2, RotateCcw, Eye } from 'lucide-react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { getTelegramWebApp } from './telegram-webapp';
import { describeCadName, identifiesAPart } from './cad-part-name';
import { assignPartHues, shouldTintParts } from './part-colors';
import { MIN_EXTENT, cameraFraming, explodeTravel } from './model-framing';
import { useMatchModelParts } from './use-sourcing-app';
import { PriceChips } from './price-chips';
import { formatWeightKg, formatQty } from './format-weight';

/**
 * "вироби коли відкриваємо 3д розкладати на деталі і при натисканні на
 * деталь щоб підсвічувалось та показувало зі складу виробу що саме це за
 * деталь" (2026-12-08).
 *
 * WHY THIS IS NOT `Model3DViewer`. That one is `<model-viewer>`, which
 * presents a model as a single object: it has no per-node picking and no
 * per-node material control, so neither "highlight the part I tapped" nor
 * "move each part outward" is expressible in it. three.js is already a
 * dependency here (the truck-load visualiser and the STEP viewer both use
 * it), and with it both are ordinary: a Raycaster for picking, and a
 * per-node translation for the explode.
 *
 * WHAT MAKES IT USEFUL AT ALL — measured on a real production model
 * (456066, a 3.7 m conveyor) before any of this was written: the converted
 * GLB carries 227 nodes, every one of them named, because
 * `step-convert-child.js` passes OCCT's own per-solid name straight into
 * `doc.createNode(mesh.name)`. 48 of those names are distinct, ~30 carry a
 * catalogue article, and 29 of those 30 resolve to a real product. That is
 * what this screen turns into "tap a bolt, learn which bolt".
 *
 * The node names are read HERE, in the browser. The model is already
 * downloaded for rendering, so walking its scene graph is free; re-parsing
 * a 5 MB mesh server-side per request would not be.
 */

/**
 * How a part's explode DIRECTION is chosen (the distance lives in
 * model-framing.ts). Took three attempts, each failure visible only by
 * looking at a real 3.7 m conveyor (2026-12-08 — "воно нормально не
 * розбирає"):
 *
 *  1. Fixed distance along a normalised direction: every part, the
 *     full-length rail and an M8 washer alike, flew the same metre
 *     outward. A cloud; the machine's shape destroyed.
 *  2. Distance proportional to each part's own offset from the centre:
 *     better, but on a shape 25× longer than it is thick, the offset is
 *     almost entirely lengthwise — so the assembly stretched like an
 *     accordion and the layers never came apart.
 *  3. This one. The offset is normalised PER AXIS against the model's own
 *     half-extent, so a part at the far end of the rail and a roller
 *     sitting just above the frame contribute comparably. The result opens
 *     the machine up across its narrow axes, which is where the joints
 *     are, instead of pulling it along the axis where nothing is hidden.
 */

/** Below this share of identifiable names the model is treated as nameless as a whole — there is no point offering tap-to-identify when almost nothing can answer. */
const USABLE_NAME_SHARE = 0.3;

/** Picked part's colour. Deliberately not the Telegram accent: this is a state of the 3D scene, not UI chrome, and it must stay legible against both the grey model and either app theme. */
const HIGHLIGHT_COLOR = 0x0a84ff;

/** Resting glow of the picked part, and how far the arrival pulse lifts it. */
const HIGHLIGHT_EMISSIVE = 0.45;
const PULSE_DEPTH = 0.75;
const PULSE_DURATION_MS = 2000;
const PULSE_PERIOD_MS = 700;

/** How much of the rest of the виріб survives while one part is picked — enough to keep the machine's shape as context, little enough that it cannot compete. */
const GHOST_OPACITY = 0.16;

/*
 * "вони зливаються, можна додати їм трохи контури... особливо коли
 * збираємо і потрібно розуміти що потрібно поставити чи прикрутити до
 * неї" (2026-12-09). Ghosting everything equally answers "which part is
 * this" but not "what goes next to it" — and the second question is the
 * one somebody holding a wrench is asking.
 *
 * So the ghost layer splits in two. Whatever sits against the picked part
 * stays twice as solid AND gets its silhouette drawn in its own colour,
 * so neighbours read as separate objects instead of one grey fog. The
 * rest of the machine stays faint.
 */
const NEIGHBOUR_OPACITY = 0.42;

/** How far from the picked part still counts as "bolted to it", as a fraction of that part's own size. Measured in part-sizes rather than millimetres so a washer gets a washer-sized neighbourhood and a 3 m rail gets a rail-sized one. */
const NEIGHBOUR_REACH = 0.4;

/**
 * …but never smaller than this fraction of the whole виріб's radius. Found
 * by trying it on the real conveyor: a 20 mm Nordlock washer's own reach
 * is 8 mm, which turned up ONE neighbour — and "what do I bolt this to"
 * is exactly the question a washer provokes. The floor (28 mm on that
 * model) brings in the bracket and the rail it sits against.
 */
const NEIGHBOUR_MIN_REACH = 0.015;

/** Ceiling on neighbour chips. They scroll sideways in one line, so this is about how far a thumb should have to swipe, not about height. */
const MAX_NEIGHBOUR_ROWS = 10;

/** Ceiling on outlined neighbours. Edge extraction is per-geometry work; a pathological model where everything touches everything must not stall the frame. */
const MAX_NEIGHBOUR_OUTLINES = 40;

/** Edges sharper than this (degrees) are drawn. Low enough to catch a bolt's silhouette, high enough not to draw every triangle of a curved surface. */
const OUTLINE_ANGLE = 32;

/**
 * Saturation and lightness every part shares, so only HUE separates them
 * (see part-colors.ts for how hues are handed out).
 *
 * Kept well off full saturation on purpose: the point is to find the seam
 * between two parts, not to turn a machine into a toy, and the picked part
 * has to stay obvious — HIGHLIGHT_COLOR is a fully saturated blue with
 * emissive on top, which only reads as "selected" if nothing else in the
 * scene shouts as loudly.
 */
const PART_SATURATION = 0.42;
const PART_LIGHTNESS = 0.56;

interface ScenePart {
  /** The raw CAD node name — the grouping key, since one name covers every instance of that part. */
  nodeName: string;
  meshes: THREE.Mesh[];
  /** Explode direction per mesh: from the model's centre toward that mesh's own centre. Precomputed once; recomputing per frame is what makes naive explode sliders stutter. */
  offsets: THREE.Vector3[];
  count: number;
}

/**
 * How far the model opens up when a part is focused FROM the parts list
 * (2026-12-09 — the reverse of tap-a-part-learn-its-name). A part sitting
 * inside the frame cannot be seen highlighted while the assembly is shut,
 * so focusing it opens the machine part-way first.
 */
const FOCUS_EXPLODE = 0.35;

/** Focus frames a sphere this many times the part's own radius, so the part arrives centred but still surrounded by what it bolts to. Framing it alone would answer "what does it look like" — the question here is "where does it sit". */
const FOCUS_CONTEXT = 3;

/** How long the orbit pivot takes to travel to a newly picked part. Long enough to be followed by eye, short enough not to feel like waiting. */
const PIVOT_MS = 420;

export function Assembly3DExplorer({
  src,
  onClose,
  onOpenProduct,
  focusProductId,
}: {
  src: string;
  onClose: () => void;
  onOpenProduct?: (productId: string) => void;
  /** "показати цю деталь у виробі" — a catalogue product id to find, highlight and fly to as soon as the scene and the name matching are both ready. */
  focusProductId?: string | null;
}) {
  /*
   * The canvas host is held in STATE via a callback ref, not a plain ref
   * (2026-12-08, found by opening this on a real model and watching the
   * spinner never stop). `DialogPrimitive.Content` mounts its children
   * through Radix's `Presence`, which renders nothing on the first pass —
   * so an effect reading `ref.current` here runs BEFORE the div exists,
   * bails out, and never re-runs because its dependencies never change.
   * A callback ref re-renders when the node actually appears, which is the
   * signal the effect needs. Exactly the same mistake, and the same fix,
   * as the shell's own collapsing-title scroll listener.
   */
  const [mount, setMount] = useState<HTMLDivElement | null>(null);
  const partsRef = useRef<ScenePart[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [explode, setExplode] = useState(0);
  const [selected, setSelected] = useState<ScenePart | null>(null);
  const [partNames, setPartNames] = useState<string[]>([]);
  /** True when the loaded model carries no usable part names at all — see GENERIC_NAME. */
  const [nameless, setNameless] = useState(false);
  /** Set once the scene is built; `partsRef` is a ref, so nothing else would tell the focus effect below that there is anything to search. */
  const [sceneReady, setSceneReady] = useState(false);
  /** The requested part was asked for but is not in this model — said out loud rather than leaving the viewer looking like it ignored the tap. */
  const [focusMissing, setFocusMissing] = useState(false);
  /** CAD names of the parts touching the picked one — the outlined ones, listed below the card so "what do I bolt this to" has an answer in words too. */
  const [neighbourNames, setNeighbourNames] = useState<string[]>([]);
  /** "лише вузол": everything that is not the picked part or its neighbours is hidden outright. */
  const [isolated, setIsolated] = useState(false);
  /** Assigned inside the scene effect, because highlighting and moving the camera both need objects that only exist in that closure. */
  const focusPartRef = useRef<((part: ScenePart) => void) | null>(null);
  /** Restores the opening view — see its assignment in the load handler. */
  const resetViewRef = useRef<(() => void) | null>(null);
  /** Highlights a part WITHOUT flying the camera — see its assignment in the load handler. */
  const selectPartRef = useRef<((part: ScenePart) => void) | null>(null);
  /** Hides or restores everything that is not the picked part or its neighbours. */
  const isolateRef = useRef<((on: boolean) => void) | null>(null);
  /** The whole model's centre, so deselecting can hand the pivot back to it. */
  const modelCentreRef = useRef<THREE.Vector3 | null>(null);

  // Resolved once the scene is parsed: every part name in the model,
  // matched in ONE request rather than one per tap.
  const { data: matched } = useMatchModelParts(partNames);
  // `items?` and not `items.`: an unexpected response shape must leave the
  // viewer usable, not blank the whole screen. Caught locally 2026-12-08
  // when a stale fixture answered this route with `{}` and the optional
  // chain stopped one level too early.
  const product = selected ? matched?.items?.find((m) => m.rawName === selected.nodeName)?.product ?? null : null;
  /**
   * Tapping a neighbour chip moves the SELECTION, not the screen. Opening
   * the product card from here was the first attempt and the user threw
   * it out: the card closes the viewer, so every tap cost the camera
   * angle, the zoom and the explode. Now a chip walks you across the
   * joint and the card stays one deliberate tap away on the part itself.
   */
  const selectByNodeName = useCallback((nodeName: string) => {
    const part = partsRef.current.find((p) => p.nodeName === nodeName);
    if (!part) return;
    selectPartRef.current?.(part);
    setSelected(part);
    getTelegramWebApp()?.HapticFeedback.impactOccurred('light');
  }, []);

  /** The outlined neighbours resolved to catalogue rows, capped so the list stays a glance rather than a second specification. */
  const neighbours = neighbourNames
    .slice(0, MAX_NEIGHBOUR_ROWS)
    .map((nodeName) => ({ nodeName, product: matched?.items?.find((m) => m.rawName === nodeName)?.product ?? null }));

  /** Applied from both the slider and the load path, so the two can never disagree about where a part should sit. */
  const applyExplode = useCallback((amount: number) => {
    for (const part of partsRef.current) {
      part.meshes.forEach((mesh, i) => {
        const offset = part.offsets[i];
        mesh.position.set(offset.x * amount, offset.y * amount, offset.z * amount);
      });
    }
  }, []);

  useEffect(() => {
    if (!mount) return;
    setSceneReady(false);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, mount.clientWidth / mount.clientHeight, 0.1, 10000);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    // Capped at 2: a 3x device pixel ratio on a phone triples the fragment
    // work for a difference nobody can see on a 6" screen, and these models
    // run to hundreds of thousands of triangles.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    mount.appendChild(renderer.domElement);

    /*
     * Three lights and filmic tone mapping instead of two flat ones. A
     * CAD model has no textures and no shadows — everything it reads as
     * comes from shading alone, and with a key and a fill the faces
     * pointing away from both went uniformly dark, which is where parts
     * started merging into one silhouette. The rim light separates them;
     * ACES tone mapping keeps the bright faces from clipping to white now
     * that the parts carry colour.
     */
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.05);
    key.position.set(1, 2, 1.5);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.4);
    fill.position.set(-1, -0.5, -1);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffffff, 0.55);
    rim.position.set(-0.6, 0.8, -1.4);
    scene.add(rim);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    /*
     * "крутимо то буває що модель зникає ховається з поля зору"
     * (2026-12-09). OrbitControls out of the box lets two fingers PAN the
     * target sideways — which on a phone is easy to do by accident while
     * meaning to rotate, and slides the виріб straight off the screen with
     * no way back. Nothing here needs panning: the model is the only
     * object in the scene and orbit plus zoom reaches every side of it. So
     * two fingers now only zoom, and the distance is clamped (below, once
     * the model's size is known) so a pinch cannot push the camera inside
     * the machine or out past the far clipping plane — the other two ways
     * for it to vanish.
     */
    controls.enablePan = false;
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_ROTATE };

    let frame = 0;
    let disposed = false;
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const highlighted = new Set<THREE.Mesh>();
    const originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
    const highlightMaterial = new THREE.MeshStandardMaterial({ color: HIGHLIGHT_COLOR, emissive: HIGHLIGHT_COLOR, emissiveIntensity: HIGHLIGHT_EMISSIVE, metalness: 0.1, roughness: 0.5 });
    /*
     * "хотілося б щоб ця деталь підсвічувалась помітніше бо зараз не дуже
     * видно" (2026-12-09). Making the blue brighter was not the answer:
     * until a day earlier every part was the same grey, so blue was the
     * only colour on screen — once the parts got their own hues, blue
     * became just one more of them. So the rest of the виріб steps back
     * instead: one shared ghost material, nearly transparent, with
     * `depthWrite` off so the picked part reads through whatever is in
     * front of it. The part that was asked about is then the only solid,
     * saturated thing in the scene.
     */
    const ghostMaterial = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, transparent: true, opacity: GHOST_OPACITY, depthWrite: false, metalness: 0, roughness: 1 });
    /** The near-ghost: same idea, but for what the picked part actually touches. */
    const neighbourMaterial = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, transparent: true, opacity: NEIGHBOUR_OPACITY, depthWrite: false, metalness: 0, roughness: 1 });
    /** Every mesh currently wearing a ghost material, so `clearHighlight` can put the real ones back. */
    const ghosted = new Set<THREE.Mesh>();
    /** Silhouettes drawn over the neighbours — parented to their mesh, so they follow the explode, and thrown away on the next pick. */
    const outlines: THREE.LineSegments[] = [];
    /** The meshes touching the picked part. Kept so "лише вибране" can hide everything else outright rather than merely fading it. */
    const neighbourMeshes = new Set<THREE.Mesh>();
    /** Whether far parts are hidden entirely. Lives here, not in React state, because the render loop and `highlight` both read it. */
    let isolating = false;

    function applyIsolation() {
      for (const mesh of ghosted) mesh.visible = !isolating || neighbourMeshes.has(mesh);
    }

    function clearOutlines() {
      for (const outline of outlines) {
        outline.removeFromParent();
        outline.geometry.dispose();
        (outline.material as THREE.Material).dispose();
      }
      outlines.length = 0;
    }

    /** The colour this mesh wears when nothing is picked — its own hue, so an outline identifies the part rather than just marking "something is here". */
    function restingColour(mesh: THREE.Mesh): THREE.Color {
      const original = originalMaterials.get(mesh) ?? mesh.material;
      const material = Array.isArray(original) ? original[0] : original;
      const colour = (material as THREE.MeshStandardMaterial).color;
      return colour ? colour.clone() : new THREE.Color(0x5b6470);
    }
    /** When the current highlight started, for the arrival pulse in the render loop. */
    let highlightedAt = 0;
    /** Set once the model is measured; gives `highlight` a sense of scale for its neighbourhood floor. */
    let modelRadius = 0;
    /*
     * "коли виділяємо якийсь обєкт то хотілося б крутитись довкола нього"
     * (2026-12-09). OrbitControls always spins around `controls.target`,
     * which until now stayed at the model's centre for the whole session —
     * so picking a roller at the far end of a 3.7 m conveyor and dragging
     * swung it around the machine instead of turning it in place.
     *
     * Moving the target instantly would teleport the view, so it is eased
     * over PIVOT_MS, and the camera moves by the SAME delta each frame:
     * the viewing direction and the zoom are untouched, the picked part
     * just slides to the middle of the screen and stays there.
     */
    let pivotFrom: THREE.Vector3 | null = null;
    let pivotTo: THREE.Vector3 | null = null;
    let pivotStartedAt = 0;

    function orbitAround(point: THREE.Vector3) {
      pivotFrom = controls.target.clone();
      pivotTo = point.clone();
      pivotStartedAt = performance.now();
    }

    function cancelPivot() {
      pivotFrom = null;
      pivotTo = null;
    }
    /** The per-part tints created on load, and the materials they displaced — see the colouring block in the load handler. */
    const partMaterials = new Set<THREE.Material>();
    const replacedMaterials = new Set<THREE.Material>();

    function restore(mesh: THREE.Mesh) {
      const original = originalMaterials.get(mesh);
      if (original) mesh.material = original;
    }

    function clearHighlight() {
      clearOutlines();
      setNeighbourNames([]);
      for (const mesh of highlighted) restore(mesh);
      highlighted.clear();
      for (const mesh of ghosted) {
        restore(mesh);
        // Nothing stays hidden once there is no selection to isolate.
        mesh.visible = true;
      }
      ghosted.clear();
      neighbourMeshes.clear();
    }

    /**
     * `anchor` is the COPY the user is looking at — the one under the
     * finger, or the one the camera flew to. Adjacency has to be measured
     * from it and not from the part as a whole: 18 identical rollers
     * spread over a conveyor have a combined box the size of the machine,
     * which would make every part a neighbour of every other.
     */
    function highlight(part: ScenePart, anchor?: THREE.Mesh) {
      clearHighlight();
      const picked = new Set(part.meshes);
      const anchorMesh = anchor && picked.has(anchor) ? anchor : part.meshes[0];
      const anchorBox = new THREE.Box3().setFromObject(anchorMesh);
      const reach = Math.max(anchorBox.getSize(new THREE.Vector3()).length() * NEIGHBOUR_REACH, modelRadius * NEIGHBOUR_MIN_REACH);
      const neighbourhood = anchorBox.clone().expandByScalar(reach);

      let outlined = 0;
      const neighbours = new Set<string>();
      for (const other of partsRef.current) {
        for (const mesh of other.meshes) {
          if (picked.has(mesh)) continue;
          if (!originalMaterials.has(mesh)) originalMaterials.set(mesh, mesh.material);
          const adjacent = neighbourhood.intersectsBox(new THREE.Box3().setFromObject(mesh));
          mesh.material = adjacent ? neighbourMaterial : ghostMaterial;
          ghosted.add(mesh);
          // Deduped by NAME: two bolts of the same kind against the same
          // bracket are one line in the list, not two.
          if (adjacent) neighbourMeshes.add(mesh);
          if (adjacent && identifiesAPart(other.nodeName)) neighbours.add(other.nodeName);
          if (adjacent && outlined < MAX_NEIGHBOUR_OUTLINES) {
            const outline = new THREE.LineSegments(
              new THREE.EdgesGeometry(mesh.geometry, OUTLINE_ANGLE),
              new THREE.LineBasicMaterial({ color: restingColour(mesh), transparent: true, opacity: 0.85, depthWrite: false }),
            );
            mesh.add(outline);
            outlines.push(outline);
            outlined++;
          }
        }
      }

      for (const mesh of part.meshes) {
        if (!originalMaterials.has(mesh)) originalMaterials.set(mesh, mesh.material);
        mesh.material = highlightMaterial;
        highlighted.add(mesh);
      }
      setNeighbourNames([...neighbours]);
      applyIsolation();
      highlightedAt = performance.now();
    }

    new GLTFLoader().load(
      src,
      (gltf) => {
        if (disposed) return;
        scene.add(gltf.scene);

        // Group every mesh by its node name: one catalogue part can appear
        // 26 times in an assembly (the real model has exactly that for a
        // Nordlock washer), and tapping any one of them should select the
        // part, not that single instance.
        //
        // Names come from the glTF JSON via `parser.associations`, NOT from
        // `child.name` (fixed 2026-12-08). three.js sanitises node names on
        // load — spaces become underscores and duplicates gain a `_1`
        // suffix — so "004400-SK Schraube M8x16 DIN933" arrives as
        // "004400-SK_Schraube_M8x16_DIN933_3". The backend matches these
        // against real catalogue names by substring, and a mangled name
        // matches nothing.
        //
        const json = gltf.parser.json as { nodes?: Array<{ name?: string }>; meshes?: Array<{ name?: string }> };
        const originalName = (mesh: THREE.Mesh): string => {
          const association = gltf.parser.associations.get(mesh) as { nodes?: number; meshes?: number } | undefined;
          return (
            (association?.nodes !== undefined ? json.nodes?.[association.nodes]?.name : undefined) ??
            (association?.meshes !== undefined ? json.meshes?.[association.meshes]?.name : undefined) ??
            mesh.name ??
            'деталь'
          );
        };

        const byName = new Map<string, THREE.Mesh[]>();
        gltf.scene.traverse((child) => {
          if (!(child instanceof THREE.Mesh)) return;
          const name = originalName(child);
          byName.set(name, [...(byName.get(name) ?? []), child]);
        });

        const box = new THREE.Box3().setFromObject(gltf.scene);
        const centre = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const half = new THREE.Vector3(Math.max(size.x / 2, MIN_EXTENT), Math.max(size.y / 2, MIN_EXTENT), Math.max(size.z / 2, MIN_EXTENT));
        const travel = explodeTravel(half.x, half.y, half.z);

        partsRef.current = [...byName.entries()].map(([nodeName, meshes]) => ({
          nodeName,
          meshes,
          count: meshes.length,
          offsets: meshes.map((mesh) => {
            const meshCentre = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
            const offset = meshCentre.sub(centre);
            // Each axis expressed as a fraction of the model's own extent
            // along it, so the long axis stops dominating the direction.
            const unit = new THREE.Vector3(offset.x / half.x, offset.y / half.y, offset.z / half.z);
            if (unit.lengthSq() < 1e-8) {
              // A part sitting exactly at the centroid has no direction to
              // go; up keeps it from staying buried under everything else.
              return new THREE.Vector3(0, travel, 0);
            }
            return unit.multiplyScalar(travel);
          }),
        }));

        /*
         * Paint the parts, unless the model already paints them itself
         * (2026-12-08 — "вона вся однокольорова і все зливається бо всі
         * деталі одного кольору"). 456066 carries 227 materials for its
         * 227 parts and every one of them is the same steel blue, so the
         * count of materials says nothing: only the count of distinct
         * COLOURS can tell a coloured model from a flat one.
         *
         * Both the material being replaced and the one put in its place
         * are remembered: they hold GPU buffers that the scene teardown
         * below cannot reach once a mesh has been swapped to the highlight
         * material.
         */
        const allMeshMaterials = partsRef.current.flatMap((part) => part.meshes.flatMap((mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material])));
        const distinctColours = new Set(allMeshMaterials.map((material) => ('color' in material ? (material as THREE.MeshStandardMaterial).color.getHex() : -1)));
        if (shouldTintParts(distinctColours.size, allMeshMaterials.length)) {
          const hues = assignPartHues(partsRef.current.map((part) => ({ nodeName: part.nodeName, meshCount: part.meshes.length })));
          partsRef.current.forEach((part, partIndex) => {
            part.meshes.forEach((mesh, meshIndex) => {
              for (const previous of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) replacedMaterials.add(previous);
              const tint = new THREE.MeshStandardMaterial({
                color: new THREE.Color().setHSL(hues[partIndex][meshIndex] / 360, PART_SATURATION, PART_LIGHTNESS),
                metalness: 0.15,
                roughness: 0.55,
              });
              partMaterials.add(tint);
              mesh.material = tint;
            });
          });
        }

        const named = partsRef.current.filter((p) => identifiesAPart(p.nodeName));
        const namedShare = partsRef.current.length > 0 ? named.length / partsRef.current.length : 0;
        setNameless(namedShare < USABLE_NAME_SHARE);
        // Only ask about names that could possibly match — sending 1332
        // empty strings would be a pointless round trip.
        setPartNames(named.map((p) => p.nodeName));

        // The radius includes `travel`, because an exploded assembly is
        // bigger than an assembled one and the parts must not escape the
        // frame the moment the slider moves. Everything else about the
        // framing — and WHY the clipping planes are computed rather than
        // constants — lives in model-framing.ts, with its tests.
        const radius = (size.length() / 2 || 1) + travel;
        modelRadius = radius;
        const { distance, near, far } = cameraFraming(radius, camera.fov, camera.aspect);
        const direction = new THREE.Vector3(1, 0.55, 1).normalize();
        camera.position.copy(centre).addScaledVector(direction, distance);
        camera.near = near;
        camera.far = far;
        camera.updateProjectionMatrix();
        controls.target.copy(centre);
        modelCentreRef.current = centre.clone();
        // Close enough to read a washer, far enough to still see the whole
        // machine — and both inside the clipping planes set just above.
        controls.minDistance = radius * 0.04;
        controls.maxDistance = distance * 2.5;
        controls.update();

        /** Puts the camera back where it started. The one control that can always undo whatever the fingers did. */
        resetViewRef.current = () => {
          cancelPivot();
          clearHighlight();
          camera.position.copy(centre).addScaledVector(direction, distance);
          controls.target.copy(centre);
          controls.update();
        };

        /*
         * "не треба щоб картка деталі відкривалась при натисканні, а треба
         * щоб підсвічувалось у 3д моделі, бо відкривається картка товару і
         * весь 3д перегляд збивається" (2026-12-09). Picking a neighbour
         * keeps the camera exactly where it is — same angle, same zoom —
         * and only moves the pivot onto the new part. That is what makes
         * it possible to walk an assembly joint by joint instead of
         * leaving the viewer and coming back to a reset view.
         */
        selectPartRef.current = (part) => {
          const anchor = part.meshes.reduce<{ mesh: THREE.Mesh; distance: number } | null>((best, mesh) => {
            const distance = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()).distanceTo(controls.target);
            return !best || distance < best.distance ? { mesh, distance } : best;
          }, null);
          if (!anchor) return;
          highlight(part, anchor.mesh);
          orbitAround(new THREE.Box3().setFromObject(anchor.mesh).getCenter(new THREE.Vector3()));
        };

        isolateRef.current = (on) => {
          isolating = on;
          applyIsolation();
        };

        focusPartRef.current = (part) => {
          cancelPivot();
          /*
           * Frame ONE copy, not the union of all of them — caught by
           * running this on the real conveyor before shipping it. A part
           * repeated along a 3.7 m machine (the drive gear sits at both
           * ends; the carrying roller appears 18 times) has a combined
           * bounding box the size of the whole viріб, so "frame the part"
           * framed the entire model and the focus did nothing visible.
           * The copy nearest to where the user is already looking is the
           * one that moves the camera least.
           */
          const nearest = part.meshes.reduce<{ mesh: THREE.Mesh; distance: number } | null>((best, mesh) => {
            const distance = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()).distanceTo(controls.target);
            return !best || distance < best.distance ? { mesh, distance } : best;
          }, null);
          if (!nearest) return;
          // Highlighted only now, with the copy being flown to as the
          // anchor — neighbour detection needs to know which one.
          highlight(part, nearest.mesh);
          const bounds = new THREE.Box3().setFromObject(nearest.mesh);
          const partCentre = bounds.getCenter(new THREE.Vector3());
          const partRadius = Math.max(bounds.getSize(new THREE.Vector3()).length() / 2, MIN_EXTENT);
          const framing = cameraFraming(partRadius * FOCUS_CONTEXT, camera.fov, camera.aspect);
          /*
           * Let the camera come closer than the whole-model floor set at
           * load. That floor is sized for the виріб (202 mm on 417925) and
           * would be FARTHER than a small part's own framing distance —
           * OrbitControls would then shove the camera straight back out on
           * the next frame and quietly undo the focus. Caught by checking
           * the clamps against a real model rather than only reading them.
           */
          controls.minDistance = Math.min(controls.minDistance, framing.distance * 0.6);
          // Keep whatever direction the user is already looking from —
          // flying to a fixed angle would throw away their orientation.
          const heading = camera.position.clone().sub(controls.target).normalize();
          camera.position.copy(partCentre).addScaledVector(heading, framing.distance);
          camera.near = framing.near;
          camera.far = framing.far;
          camera.updateProjectionMatrix();
          controls.target.copy(partCentre);
          controls.update();
        };

        setLoading(false);
        setSceneReady(true);
      },
      undefined,
      () => {
        if (!disposed) {
          setError('Не вдалося завантажити 3D-модель.');
          setLoading(false);
        }
      },
    );

    // A tap selects; a drag orbits. Without the distance check every
    // rotation would also re-select whatever happened to be under the
    // finger when it lifted.
    let downAt: { x: number; y: number } | null = null;
    const onPointerDown = (e: PointerEvent) => {
      downAt = { x: e.clientX, y: e.clientY };
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!downAt) return;
      const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
      downAt = null;
      if (moved > 8) return;

      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(scene.children, true).find((i) => i.object instanceof THREE.Mesh);
      if (!hit) {
        clearHighlight();
        setSelected(null);
        setIsolated(false);
        // Nothing picked means nothing to spin around — back to the виріб
        // as a whole, so the pivot never strands itself on a part the user
        // has already dismissed.
        if (modelCentreRef.current) orbitAround(modelCentreRef.current);
        return;
      }
      const part = partsRef.current.find((p) => p.meshes.includes(hit.object as THREE.Mesh));
      if (!part) return;
      highlight(part, hit.object as THREE.Mesh);
      // The copy under the finger, not the part's average position: with
      // 18 identical rollers along a conveyor, the average is empty air.
      orbitAround(new THREE.Box3().setFromObject(hit.object).getCenter(new THREE.Vector3()));
      setSelected(part);
      getTelegramWebApp()?.HapticFeedback.impactOccurred('light');
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const onResize = () => {
      if (!mount.clientWidth || !mount.clientHeight) return;
      camera.aspect = mount.clientWidth / mount.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    const observer = new ResizeObserver(onResize);
    observer.observe(mount);

    const animate = () => {
      frame = requestAnimationFrame(animate);

      if (pivotFrom && pivotTo) {
        const progress = Math.min((performance.now() - pivotStartedAt) / PIVOT_MS, 1);
        // Smoothstep: starts and ends still, so the move reads as the
        // view settling rather than the model being yanked.
        const eased = progress * progress * (3 - 2 * progress);
        const next = pivotFrom.clone().lerp(pivotTo, eased);
        const offset = camera.position.clone().sub(controls.target);
        controls.target.copy(next);
        camera.position.copy(next).add(offset);
        if (progress === 1) cancelPivot();
      }

      controls.update();
      // A short pulse when a part is first picked. Two seconds, then it
      // settles — a permanently throbbing part would be noise, but the
      // moment of arrival is exactly when the eye needs pointing, and the
      // camera is usually still moving then.
      if (highlightedAt > 0) {
        const elapsed = performance.now() - highlightedAt;
        if (elapsed < PULSE_DURATION_MS) {
          highlightMaterial.emissiveIntensity = HIGHLIGHT_EMISSIVE + PULSE_DEPTH * (0.5 + 0.5 * Math.sin((elapsed / PULSE_PERIOD_MS) * Math.PI * 2));
        } else {
          highlightMaterial.emissiveIntensity = HIGHLIGHT_EMISSIVE;
          highlightedAt = 0;
        }
      }
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.dispose();
      focusPartRef.current = null;
      selectPartRef.current = null;
      isolateRef.current = null;
      resetViewRef.current = null;
      // Geometries and materials are not garbage-collected with the scene —
      // they hold GPU buffers. A Mini App that opens several models in one
      // session leaks a model's worth of VRAM per open without this.
      scene.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.geometry.dispose();
          for (const material of Array.isArray(child.material) ? child.material : [child.material]) material.dispose();
        }
      });
      highlightMaterial.dispose();
      ghostMaterial.dispose();
      neighbourMaterial.dispose();
      clearOutlines();
      // The traverse above only reaches each mesh's CURRENT material, so it
      // misses both the per-part tints of a mesh left on the highlight
      // material and every material those tints replaced. Disposing a
      // material twice is a no-op, so the overlap with the traverse is free.
      for (const material of partMaterials) material.dispose();
      for (const material of replacedMaterials) material.dispose();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
      partsRef.current = [];
    };
  }, [src, mount]);

  useEffect(() => {
    applyExplode(explode);
  }, [explode, applyExplode]);

  /*
   * "показати цю деталь у виробі" (2026-12-09). Runs when the scene AND
   * the catalogue matching are both in — the matching is a network round
   * trip, so on a cold open this effect fires twice: once with nothing to
   * match against, once for real. That is also why `focusMissing` is only
   * raised after `matched` has actually arrived; raising it on the first
   * pass would flash "not in this model" at every single focus.
   */
  useEffect(() => {
    if (!focusProductId || !sceneReady) return;
    const names = matched?.items?.filter((item) => item.product?.id === focusProductId).map((item) => item.rawName) ?? [];
    const part = names.length > 0 ? partsRef.current.find((p) => names.includes(p.nodeName)) : undefined;
    if (!part) {
      if (matched) setFocusMissing(true);
      return;
    }
    setFocusMissing(false);
    // Applied directly as well as through state: the explode effect above
    // runs on the NEXT commit, and focusing must measure a part that has
    // already moved to its exploded position.
    applyExplode(FOCUS_EXPLODE);
    setExplode(FOCUS_EXPLODE);
    setSelected(part);
    focusPartRef.current?.(part);
    getTelegramWebApp()?.HapticFeedback.impactOccurred('light');
  }, [focusProductId, sceneReady, matched, applyExplode]);

  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[60] bg-black/70" />
        <DialogPrimitive.Content
          data-sourcing-app
          className="fixed inset-0 z-[60] flex flex-col"
          style={{ background: 'var(--sa-grouped)', color: 'var(--tg-text)' }}
        >
          <DialogPrimitive.Title className="sr-only">Розбір виробу на деталі</DialogPrimitive.Title>

          <div className="flex shrink-0 items-center justify-between px-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
            <p className="sa-micro">{nameless ? 'Модель без назв деталей' : 'Торкніться деталі'}</p>
            <div className="flex items-center gap-2">
              {/* The way back from any view, however the fingers got there — including the part-focused one, which is deliberately not the opening shot. */}
              {/*
                A buried part stays buried even behind ghosts: on a dense
                assembly the faint layers still pile up into fog. One tap
                takes everything but the part and what it touches off the
                screen entirely — the view a fitter wants.
              */}
              {selected && (
                <button
                  type="button"
                  onClick={() => {
                    const next = !isolated;
                    setIsolated(next);
                    isolateRef.current?.(next);
                    getTelegramWebApp()?.HapticFeedback.impactOccurred('light');
                  }}
                  aria-pressed={isolated}
                  className="sa-press flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-semibold"
                  style={
                    isolated
                      ? { background: 'var(--tg-button)', color: 'var(--tg-button-text)' }
                      : { background: 'var(--sa-fill-strong)', color: 'var(--tg-hint)' }
                  }
                >
                  <Eye className="h-3 w-3" strokeWidth={2.25} aria-hidden />
                  Лише вузол
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setIsolated(false);
                  isolateRef.current?.(false);
                  resetViewRef.current?.();
                  setSelected(null);
                  setFocusMissing(false);
                  setExplode(0);
                  getTelegramWebApp()?.HapticFeedback.impactOccurred('light');
                }}
                disabled={loading}
                className="sa-press flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-semibold disabled:opacity-40"
                style={{ background: 'var(--sa-fill-strong)', color: 'var(--tg-hint)' }}
              >
                <RotateCcw className="h-3 w-3" strokeWidth={2.25} aria-hidden />
                Спочатку
              </button>
              <DialogPrimitive.Close
                className="sa-press flex h-8 w-8 items-center justify-center rounded-full"
                style={{ background: 'var(--sa-fill-strong)', color: 'var(--tg-hint)' }}
              >
                <X className="h-4 w-4" strokeWidth={2.5} />
                <span className="sr-only">Закрити</span>
              </DialogPrimitive.Close>
            </div>
          </div>

          <div ref={setMount} className="relative min-h-0 flex-1">
            {loading && (
              <div className="absolute inset-0 flex items-center justify-center">
                <Loader2 className="h-7 w-7 animate-spin" style={{ color: 'var(--tg-hint)' }} />
              </div>
            )}
            {error && (
              <div className="absolute inset-0 flex items-center justify-center px-8 text-center">
                <p className="sa-subhead" style={{ color: 'var(--tg-hint)' }}>{error}</p>
              </div>
            )}
          </div>

          <div className="shrink-0 space-y-3 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
            <label className="block">
              <span className="sa-micro">Розібрати</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(explode * 100)}
                onChange={(e) => setExplode(Number(e.target.value) / 100)}
                className="mt-1.5 w-full"
                style={{ accentColor: 'var(--sa-ink)' }}
                disabled={loading || Boolean(error)}
              />
            </label>

            {/*
              A model whose parts carry no names cannot answer "what is
              this" for ANY tap, so it says that once, plainly, instead of
              letting the user discover it one disappointing tap at a time.
              The viewer still earns its place: rotating and exploding a
              machine is useful on its own, and the parts list the screen
              behind this one already shows is the real answer to "з чого
              складений виріб".
            */}
            {/*
              Asked to show a part that this model does not contain —
              normal, not an error: the ERP specification is maintained by
              hand and can list a part the CAD model never had (or the
              model is an older revision). Saying which is impossible, so
              it says only what is certain.
            */}
            {focusMissing && !selected && (
              <div className="sa-card p-3.5">
                <p className="sa-subhead font-semibold">Цієї деталі немає в моделі</p>
                <p className="sa-footnote mt-1" style={{ color: 'var(--tg-hint)' }}>
                  У специфікації вона є, а в 3D-файлі — ні. Таке буває, коли модель старішої редакції, ніж специфікація.
                </p>
              </div>
            )}
            {nameless ? (
              <div className="sa-card p-3.5">
                <p className="sa-subhead font-semibold">Ця модель збережена без назв деталей</p>
                <p className="sa-footnote mt-1" style={{ color: 'var(--tg-hint)' }}>
                  Її завантажили як готовий .glb, і CAD, що його експортував, не зберіг назви — тому назвати окрему
                  деталь дотиком неможливо. Крутити й розбирати модель можна; склад виробу — у специфікації на
                  попередньому екрані.
                </p>
                {/*
                  Not advice, a measurement (2026-12-08): on the one виріб
                  that has BOTH files, the uploaded .glb names 0 of its 130
                  parts while the GLB the ERP converts from the same STEP
                  names all 227. So adding the STEP in the ERP genuinely
                  does fix this screen — the app then prefers that model.
                */}
                <p className="sa-footnote mt-2" style={{ color: 'var(--tg-hint)' }}>
                  Щоб назви зʼявились: додайте до цього виробу в ERP файл STEP — ERP сам зробить із нього модель, у
                  якій підписана кожна деталь, і застосунок візьме саме її.
                </p>
              </div>
            ) : selected ? (
              <button
                type="button"
                disabled={!product || !onOpenProduct}
                onClick={() => product && onOpenProduct?.(product.id)}
                className="sa-card sa-press w-full p-3.5 text-left disabled:cursor-default"
              >
                {product ? (
                  <>
                    {/*
                      "артикул деталі був трохи більшим бо не читається"
                      (2026-12-09). It was wearing `sa-micro` — 10 px,
                      uppercase, wide-tracked: that style is for LABELS
                      ("деталь без назви"), and an article is not a label.
                      It is the string somebody reads off the screen and
                      types into an order, often at arm's length over a
                      machine, so it gets real size, real weight, and
                      tracking that does not spread digits apart.
                    */}
                    <div className="sa-num text-[15px] font-bold leading-[19px] tracking-[0.01em]" style={{ color: 'var(--sa-ink)' }}>
                      {product.article}
                    </div>
                    <p className="text-[16px] font-semibold leading-[21px] tracking-[-0.2px]">{product.name}</p>
                    {product.nameUk && (
                      <p className="sa-footnote mt-0.5" style={{ color: 'var(--sa-ink-muted)' }}>{product.nameUk}</p>
                    )}
                    <div className="mt-2 flex items-end justify-between gap-3">
                      <PriceChips prices={product.prices} />
                      <span className="sa-footnote shrink-0 text-right" style={{ color: 'var(--tg-hint)' }}>
                        <span className="sa-num">{selected.count}</span> шт у моделі
                        {/* "також щоб показувало вагу деталі" (2026-12-09) — per piece, and the total for the copies in this виріб when there is more than one, which is the number that matters when somebody has to lift or ship it. */}
                        {product.weightKg != null && (
                          <>
                            <br />
                            <span className="sa-num">{formatWeightKg(product.weightKg)}</span>
                            {selected.count > 1 && <> · разом <span className="sa-num">{formatWeightKg(product.weightKg * selected.count)}</span></>}
                          </>
                        )}
                        {/* "кількість яка є на складі" (2026-12-11) — next to the count in the model, because the pair is the question: this виріб needs 18, we have 6. */}
                        <br />
                        {product.stockQty > 0 ? (
                          <>на складі <span className="sa-num">{formatQty(product.stockQty)}</span>{product.unit ? ` ${product.unit}` : ''}</>
                        ) : (
                          'немає на складі'
                        )}
                      </span>
                    </div>
                  </>
                ) : identifiesAPart(selected.nodeName) ? (
                  <>
                    {/* An honest dead end. The name is still shown — it is
                        what the designer called the part, and it is enough
                        to find the right standard fastener by hand — but
                        nothing here pretends to be a catalogue article. */}
                    <div className="sa-micro">немає в каталозі</div>
                    <p className="text-[16px] font-semibold leading-[21px] tracking-[-0.2px]">{describeCadName(selected.nodeName)}</p>
                    <p className="sa-footnote mt-1" style={{ color: 'var(--tg-hint)' }}>
                      Ця деталь із CAD не зіставилась із жодною позицією каталогу.
                      {' '}
                      <span className="sa-num">{selected.count}</span> шт у моделі.
                    </p>
                  </>
                ) : (
                  <>
                    {/* The part carries a placeholder like "Твердое тело1"
                        — the modelling tool's own default, not a name.
                        Echoing it back reads as a bug; saying what is
                        actually true does not. Measured on the live
                        conveyor: the twelve BIGGEST parts are all
                        placeholders, so this is the branch a finger lands
                        on most often. */}
                    <div className="sa-micro">деталь без назви</div>
                    <p className="text-[16px] font-semibold leading-[21px] tracking-[-0.2px]">Назву не задано в CAD</p>
                    <p className="sa-footnote mt-1" style={{ color: 'var(--tg-hint)' }}>
                      Конструктор не назвав цю деталь у моделі — там стоїть службова заглушка
                      («{selected.nodeName.trim() || '—'}»), тож упізнати її за моделлю неможливо.
                      {' '}
                      <span className="sa-num">{selected.count}</span> шт у виробі.
                    </p>
                  </>
                )}
              </button>
            ) : (
              !loading &&
              !error && (
                <p className="sa-footnote px-1 pb-1" style={{ color: 'var(--tg-hint)' }}>
                  {partsRef.current.length > 0
                    ? `${partsRef.current.length} різних деталей у моделі.`
                    : 'Модель завантажено.'}
                </p>
              )
            )}

            {/*
              "особливо коли збираємо і потрібно розуміти що потрібно
              поставити чи прикрутити до неї" (2026-12-09) — the outlined
              neighbours, in words. The colours answer "which ones"; this
              answers "which parts are they", with an article to order by,
              a weight, and a tap to open the card. The names come from
              the match already done for the whole model at load, so the
              list costs no extra request.
            */}
            {selected && neighbours.length > 0 && (
              /*
               * ONE LINE, scrolling sideways — not a list.
               *
               * The first version was eight stacked rows, and the user
               * threw it straight out: "займає дуже багато місця і 3д
               * модель майже не видно... це не на компютері і екрани не
               * великі". Correct — the model is the screen's whole point
               * and the panel under it was eating ~300 px of a phone for
               * context nobody asked to read in full. A chip carries the
               * article, which is the orderable identity, and opens the
               * full card on tap; the rest stays in the outlines, where it
               * costs no height at all.
               */
              <div className="flex items-center gap-2 overflow-x-auto pb-0.5" style={{ scrollbarWidth: 'none' }}>
                <span className="sa-micro shrink-0">Поруч</span>
                {neighbours.map(({ nodeName, product: neighbour }) => (
                  <button
                    key={nodeName}
                    type="button"
                    onClick={() => selectByNodeName(nodeName)}
                    className="sa-press shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[12.5px] font-semibold"
                    style={{ background: 'var(--sa-fill-strong)', color: 'var(--tg-text)' }}
                  >
                    <span className="sa-num">{neighbour ? neighbour.article : describeCadName(nodeName).slice(0, 14)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
