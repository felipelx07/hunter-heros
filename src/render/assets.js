/**
 * assets.js — carrega o AssetBundle do manifesto gerado por tools/build-assets.mjs.
 *
 * Regra: asset público vive em /assets (v2/public/assets). Se o manifesto não
 * existir ou vier vazio, devolvemos placeholders (cápsulas) e registramos aviso:
 * o M1 nunca trava por falta de GLB.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { CLIPS, CLASSES } from '../core/params.js';
import { CLASS_COLORS } from '../core/gameState.js';

const BASE = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL) || './';

function assetUrl(file) {
  if (/^https?:/i.test(file)) return file;
  const base = BASE.endsWith('/') ? BASE.slice(0, -1) : BASE;
  return `${base}${file.startsWith('/') ? file : `/${file}`}`;
}

const FAUNA_COLORS = Object.freeze({
  wolf: 0x9ca3af,
  lizard: 0x84cc16,
  tiger: 0xf59e0b,
  bear: 0x92400e,
  dragon: 0xa855f7,
});

function placeholderChampion(classId) {
  const group = new THREE.Group();
  group.name = `placeholder-${classId}`;
  const color = CLASS_COLORS[classId] ?? 0xffffff;
  const body = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.34, 0.9, 6, 12),
    new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.15 }),
  );
  body.position.y = 0.8;
  body.castShadow = true;
  group.add(body);

  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.24, 12, 10),
    new THREE.MeshStandardMaterial({ color: 0xf3d3b5, roughness: 0.8 }),
  );
  head.position.y = 1.55;
  head.castShadow = true;
  group.add(head);

  const base = new THREE.Mesh(
    new THREE.RingGeometry(0.45, 0.6, 20),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
  );
  base.rotation.x = -Math.PI / 2;
  base.position.y = 0.03;
  group.add(base);

  group.userData.placeholder = true;
  group.userData.classId = classId;
  group.userData.heightMeters = 1.8;
  return group;
}

function placeholderFauna(species) {
  const group = new THREE.Group();
  group.name = `placeholder-${species}`;
  const color = FAUNA_COLORS[species] ?? 0x9ca3af;
  const body = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.35, 0.8, 6, 10),
    new THREE.MeshStandardMaterial({ color, roughness: 0.9 }),
  );
  body.rotation.z = Math.PI / 2;
  body.position.y = 0.55;
  body.castShadow = true;
  group.add(body);
  group.userData.placeholder = true;
  group.userData.species = species;
  return group;
}

/** Agrupa AnimationClips por nome (PascalCase, ASSETS.md). */
function groupClips(animations) {
  const clips = {};
  for (const clip of animations ?? []) {
    const name = clip.name;
    const target = CLIPS.includes(name) ? name : null;
    if (target) {
      clips[target] = clips[target] ?? [];
      clips[target].push(clip);
    }
  }
  // Fauna usa um único clipe de caminhada.
  if (Object.keys(clips).length === 0 && animations?.length) clips.Walk = [animations[0]];
  return clips;
}

async function loadManifest() {
  try {
    const res = await fetch(assetUrl('/assets/manifest.json'), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('[assets] manifesto indisponível, usando placeholders:', err.message);
    return null;
  }
}

/**
 * @param {(frac:number, label:string)=>void} [onProgress]
 * @returns {Promise<{champions:object, fauna:object, props:object, vegetation:object, plant:object|null, clips:object, manifest:object|null, usingPlaceholders:boolean}>}
 */
export async function loadAssets(onProgress = () => {}) {
  const manifest = await loadManifest();

  const bundle = {
    champions: {},
    championLods: {},
    fauna: {},
    props: {},
    vegetation: {},
    plant: null,
    clips: { champ: {}, champLod: {}, fauna: {} },
    manifest,
    usingPlaceholders: false,
  };

  if (!manifest) {
    bundle.usingPlaceholders = true;
    for (const classId of Object.keys(CLASSES)) {
      bundle.champions[classId] = placeholderChampion(classId);
      bundle.clips.champ[classId] = {};
    }
    for (const species of Object.keys(FAUNA_COLORS)) {
      bundle.fauna[species] = placeholderFauna(species);
      bundle.clips.fauna[species] = {};
    }
    console.warn('[assets] bundle vazio: 6 classes e 5 animais em cápsula.');
    onProgress(1, 'placeholders');
    return bundle;
  }

  const loader = new GLTFLoader();
  // Props e vegetação vêm comprimidos com Draco (manifesto.compression === 'draco');
  // os GLB animados de campeões e fauna não são Draco. O caminho do decoder é o
  // `dracoDecoderPath` do manifesto (por padrão /assets/draco/).
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath(assetUrl(manifest.dracoDecoderPath ?? '/assets/draco/'));
  loader.setDRACOLoader(dracoLoader);
  const jobs = [];

  for (const [classId, entry] of Object.entries(manifest.champions ?? {})) {
    if (!entry || !entry.file) {
      bundle.champions[classId] = placeholderChampion(classId);
      bundle.clips.champ[classId] = {};
      continue;
    }
    // Campeões têm três níveis (hero 100k, mid 24k, far 5k). Carregar os três e escolher
    // por distância no actorView: 24 tributos com o hero seriam 2,4 M triângulos.
    const lods = entry.lods && Object.keys(entry.lods).length ? entry.lods : { hero: { file: entry.file } };
    for (const [lod, info] of Object.entries(lods)) {
      if (info?.file) jobs.push({ kind: 'champion', id: classId, file: info.file, lod });
    }
  }
  for (const [species, entry] of Object.entries(manifest.fauna ?? {})) {
    if (!entry || !entry.file) {
      bundle.fauna[species] = placeholderFauna(species);
      bundle.clips.fauna[species] = {};
      continue;
    }
    jobs.push({ kind: 'fauna', id: species, file: entry.file });
  }
  for (const entry of manifest.props ?? []) jobs.push({ kind: 'prop', id: entry.name, file: entry.file });
  for (const entry of manifest.vegetation ?? []) jobs.push({ kind: 'vegetation', id: entry.name, file: entry.file });
  if (manifest.plant?.file) jobs.push({ kind: 'plant', id: 'plant', file: manifest.plant.file });

  let done = 0;
  const total = Math.max(1, jobs.length);
  onProgress(0, 'manifesto');

  await Promise.all(jobs.map(async (job) => {
    try {
      const gltf = await loader.loadAsync(assetUrl(job.file));
      const root = gltf.scene ?? gltf.scenes?.[0];
      if (job.kind === 'champion') {
        const lod = job.lod ?? 'hero';
        root.userData.clips = groupClips(gltf.animations);
        root.userData.classId = job.id;
        root.userData.heightMeters = 1.0;
        root.userData.lod = lod;
        bundle.championLods[job.id] = bundle.championLods[job.id] ?? {};
        bundle.championLods[job.id][lod] = root;
        bundle.clips.champLod[job.id] = bundle.clips.champLod[job.id] ?? {};
        bundle.clips.champLod[job.id][lod] = root.userData.clips;
        // `champions[id]` continua sendo o hero, para quem só conhece a API antiga.
        if (lod === 'hero' || !bundle.champions[job.id]) {
          bundle.champions[job.id] = root;
          bundle.clips.champ[job.id] = root.userData.clips;
        }
      } else if (job.kind === 'fauna') {
        root.userData.clips = groupClips(gltf.animations);
        root.userData.species = job.id;
        bundle.fauna[job.id] = root;
        bundle.clips.fauna[job.id] = root.userData.clips;
      } else if (job.kind === 'prop') {
        bundle.props[job.id] = root;
      } else if (job.kind === 'vegetation') {
        bundle.vegetation[job.id] = root;
      } else if (job.kind === 'plant') {
        bundle.plant = root;
      }
    } catch (err) {
      console.warn(`[assets] falhou ${job.kind}/${job.id}:`, err.message);
      if (job.kind === 'champion') {
        bundle.champions[job.id] = placeholderChampion(job.id);
        bundle.clips.champ[job.id] = {};
      } else if (job.kind === 'fauna') {
        bundle.fauna[job.id] = placeholderFauna(job.id);
        bundle.clips.fauna[job.id] = {};
      }
    } finally {
      done++;
      onProgress(done / total, `${job.kind}/${job.id}`);
    }
  }));

  for (const classId of Object.keys(CLASSES)) {
    if (!bundle.champions[classId]) {
      bundle.champions[classId] = placeholderChampion(classId);
      bundle.clips.champ[classId] = {};
    }
  }
  for (const species of Object.keys(FAUNA_COLORS)) {
    if (!bundle.fauna[species]) {
      bundle.fauna[species] = placeholderFauna(species);
      bundle.clips.fauna[species] = {};
    }
  }

  dracoLoader.dispose();
  onProgress(1, 'pronto');
  return bundle;
}

export default { loadAssets };
