'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X, Loader2 } from 'lucide-react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { getTelegramWebApp } from './telegram-webapp';
import { describeCadName } from './cad-part-name';
import { useMatchModelParts } from './use-sourcing-app';
import { PriceChips } from './price-chips';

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

/** Distance each part travels outward at full explode, as a fraction of the model's own bounding-sphere radius. 0.6 pulls a conveyor apart enough to see inside without throwing small parts off-screen. */
const EXPLODE_DISTANCE = 0.6;

/** Picked part's colour. Deliberately not the Telegram accent: this is a state of the 3D scene, not UI chrome, and it must stay legible against both the grey model and either app theme. */
const HIGHLIGHT_COLOR = 0x0a84ff;

interface ScenePart {
  /** The raw CAD node name — the grouping key, since one name covers every instance of that part. */
  nodeName: string;
  meshes: THREE.Mesh[];
  /** Explode direction per mesh: from the model's centre toward that mesh's own centre. Precomputed once; recomputing per frame is what makes naive explode sliders stutter. */
  offsets: THREE.Vector3[];
  count: number;
}

export function Assembly3DExplorer({ src, onClose, onOpenProduct }: { src: string; onClose: () => void; onOpenProduct?: (productId: string) => void }) {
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

  // Resolved once the scene is parsed: every part name in the model,
  // matched in ONE request rather than one per tap.
  const { data: matched } = useMatchModelParts(partNames);
  const product = selected ? matched?.items.find((m) => m.rawName === selected.nodeName)?.product ?? null : null;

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

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, mount.clientWidth / mount.clientHeight, 0.1, 10000);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    // Capped at 2: a 3x device pixel ratio on a phone triples the fragment
    // work for a difference nobody can see on a 6" screen, and these models
    // run to hundreds of thousands of triangles.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    mount.appendChild(renderer.domElement);

    scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(1, 2, 1.5);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.45);
    fill.position.set(-1, -0.5, -1);
    scene.add(fill);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;

    let frame = 0;
    let disposed = false;
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const highlighted = new Set<THREE.Mesh>();
    const originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
    const highlightMaterial = new THREE.MeshStandardMaterial({ color: HIGHLIGHT_COLOR, emissive: HIGHLIGHT_COLOR, emissiveIntensity: 0.35, metalness: 0.1, roughness: 0.5 });

    function clearHighlight() {
      for (const mesh of highlighted) {
        const original = originalMaterials.get(mesh);
        if (original) mesh.material = original;
      }
      highlighted.clear();
    }

    function highlight(part: ScenePart) {
      clearHighlight();
      for (const mesh of part.meshes) {
        if (!originalMaterials.has(mesh)) originalMaterials.set(mesh, mesh.material);
        mesh.material = highlightMaterial;
        highlighted.add(mesh);
      }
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
        const radius = box.getSize(new THREE.Vector3()).length() / 2 || 1;

        partsRef.current = [...byName.entries()].map(([nodeName, meshes]) => ({
          nodeName,
          meshes,
          count: meshes.length,
          offsets: meshes.map((mesh) => {
            const meshCentre = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
            const direction = meshCentre.sub(centre);
            // A part sitting exactly at the centre has no direction to move
            // in; pushing it up keeps it from staying buried inside the
            // exploded shell.
            if (direction.lengthSq() < 1e-6) direction.set(0, 1, 0);
            return direction.normalize().multiplyScalar(radius * EXPLODE_DISTANCE);
          }),
        }));

        setPartNames(partsRef.current.map((p) => p.nodeName));

        camera.position.set(centre.x + radius * 2.2, centre.y + radius * 1.3, centre.z + radius * 2.2);
        controls.target.copy(centre);
        controls.update();
        setLoading(false);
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
        return;
      }
      const part = partsRef.current.find((p) => p.meshes.includes(hit.object as THREE.Mesh));
      if (!part) return;
      highlight(part);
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
      controls.update();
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
      renderer.dispose();
      mount.removeChild(renderer.domElement);
      partsRef.current = [];
    };
  }, [src, mount]);

  useEffect(() => {
    applyExplode(explode);
  }, [explode, applyExplode]);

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
            <p className="sa-micro">Торкніться деталі</p>
            <DialogPrimitive.Close
              className="sa-press flex h-8 w-8 items-center justify-center rounded-full"
              style={{ background: 'var(--sa-fill-strong)', color: 'var(--tg-hint)' }}
            >
              <X className="h-4 w-4" strokeWidth={2.5} />
              <span className="sr-only">Закрити</span>
            </DialogPrimitive.Close>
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

            {selected ? (
              <button
                type="button"
                disabled={!product || !onOpenProduct}
                onClick={() => product && onOpenProduct?.(product.id)}
                className="sa-card sa-press w-full p-3.5 text-left disabled:cursor-default"
              >
                {product ? (
                  <>
                    <div className="sa-micro">{product.article}</div>
                    <p className="text-[16px] font-semibold leading-[21px] tracking-[-0.2px]">{product.name}</p>
                    {product.nameUk && (
                      <p className="sa-footnote mt-0.5" style={{ color: 'var(--sa-ink-muted)' }}>{product.nameUk}</p>
                    )}
                    <div className="mt-2 flex items-end justify-between gap-3">
                      <PriceChips prices={product.prices} />
                      <span className="sa-footnote shrink-0" style={{ color: 'var(--tg-hint)' }}>
                        <span className="sa-num">{selected.count}</span> шт у моделі
                      </span>
                    </div>
                  </>
                ) : (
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
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
