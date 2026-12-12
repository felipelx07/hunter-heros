#!/usr/bin/env node
/** Build game GLBs from the readonly source tree, via Blender 5.3+. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';

const v2 = fileURLToPath(new URL('../', import.meta.url));
const root = dirname(v2.replace(/[\\/]$/, ''));
const out = join(v2, 'public', 'assets');
const stage = join(out, '.asset-build');
const cli = '@gltf-transform/cli@4.5.1';
const draco = 'KHR_draco_mesh_compression';
const win = process.platform === 'win32';
const championClips = ['Attack', 'Death', 'Hit', 'Idle', 'Run', 'Walk'];
// Tres niveis por campeao (tarefa 12). Decisao 0028: nao existe teto de triangulos;
// o numero aqui e piso. hero = jogador e primeiro plano; mid = distancia media; far = cauda.
const CHAMPION_LODS = {
  hero: { min: 90_000, texture: 1024 },
  mid: { min: 20_000, texture: 512 },
  far: { min: 5_000, texture: 1024 },
};
const decoders = ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js'];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: stage, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} terminou com ${result.status ?? result.signal}`);
}

function readGlb(file) {
  const buf = readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'glTF' || buf.readUInt32LE(4) !== 2 ||
      buf.readUInt32LE(8) !== buf.length || buf.toString('ascii', 16, 20) !== 'JSON') {
    throw new Error(`GLB inválido: ${file}`);
  }
  const end = 20 + buf.readUInt32LE(12);
  return { doc: JSON.parse(buf.toString('utf8', 20, end)), bin: buf.subarray(end + 8), bytes: buf.length };
}

function stats({ doc, bytes }) {
  const tris = doc.meshes.flatMap(m => m.primitives).reduce((n, p) => {
    if ((p.mode ?? 4) !== 4) throw new Error('Primitivo fora do modo TRIANGLES');
    return n + doc.accessors[p.indices ?? p.attributes.POSITION].count / 3;
  }, 0);
  return {
    bytes, kb: Math.round(bytes / 1024), tris, materials: doc.materials?.length ?? 0,
    bones: (doc.skins ?? []).reduce((n, s) => n + s.joints.length, 0),
    clips: (doc.animations ?? []).map(a => a.name).sort(),
  };
}

function textureSize(data, mime) {
  if (mime === 'image/png' && data.toString('ascii', 12, 16) === 'IHDR') {
    return [data.readUInt32BE(16), data.readUInt32BE(20)];
  }
  if (mime === 'image/jpeg' && data.readUInt16BE(0) === 0xffd8) {
    let i = 2;
    while (i + 9 < data.length && data[i] === 0xff) {
      const marker = data[i + 1];
      if ([0xc0, 0xc1, 0xc2].includes(marker)) return [data.readUInt16BE(i + 7), data.readUInt16BE(i + 5)];
      const size = data.readUInt16BE(i + 2);
      if (size < 2 || marker === 0xda) break;
      i += size + 2;
    }
  }
  throw new Error(`Formato de imagem embutida não suportado: ${mime}`);
}

function ground(doc) {
  const bounds = new Box3();
  function visit(i, parent) {
    const node = doc.nodes[i];
    const local = node.matrix ? new Matrix4().fromArray(node.matrix) : new Matrix4().compose(
      new Vector3(...(node.translation ?? [0, 0, 0])), new Quaternion(...(node.rotation ?? [0, 0, 0, 1])),
      new Vector3(...(node.scale ?? [1, 1, 1])),
    );
    const world = parent.clone().multiply(local);
    if (node.mesh !== undefined) {
      for (const primitive of doc.meshes[node.mesh].primitives) {
        const { min, max } = doc.accessors[primitive.attributes.POSITION];
        const box = new Box3(new Vector3(...min), new Vector3(...max));
        // Blender writes skin vertices in the bind coordinate space with the
        // scene transform already baked; glTF ignores the skinned mesh node transform.
        bounds.union(node.skin === undefined ? box.applyMatrix4(world) : box);
      }
    }
    for (const child of node.children ?? []) visit(child, world);
  }
  for (const i of doc.scenes[doc.scene ?? 0].nodes) visit(i, new Matrix4());
  return bounds.min.y;
}

function validate(job, data) {
  const { group, name, lod = 'far' } = job;
  const textureLimit = job.textureLimit ?? CHAMPION_LODS[lod]?.texture;
  const s = stats(data);
  const { doc, bin } = data;
  const fail = message => { throw new Error(`${group}/${name}${lod ? ` (${lod})` : ''}: ${message}`); };
  const champion = group === 'champions';
  const animal = group === 'fauna' && name !== 'plant';
  const expected = champion ? championClips : animal ? ['Walk'] : [];
  if (s.clips.join() !== expected.join() || !!s.bones !== !!expected.length) fail('clipes ou skin incorretos');
  if (expected.length && doc.animations.some(a => !a.channels.some(c => c.target.path === 'rotation' &&
    doc.accessors[a.samplers[c.sampler].input].count > 2))) fail('clipe sem rotação animada');
  if (expected.length && doc.extensionsUsed?.includes(draco)) fail('Draco em malha animada');
  if (champion) {
    const floor = CHAMPION_LODS[lod];
    if (!floor) fail(`LOD desconhecido: ${lod}`);
    if (s.tris < floor.min) fail(`piso de campeão ${lod}: ${s.tris} tris (mínimo ${floor.min})`);
    if (s.materials > 2) fail('materiais de campeão');
    // o far é o GLB legado de 5 k com 11 ossos; só hero e mid precisam da armadura UAL
    if (lod !== 'far') {
      if (s.bones < 60) fail(`esqueleto curto: ${s.bones} juntas`);
      const names = doc.nodes.map(n => n.name);
      for (const bone of ['foot_l', 'foot_r', 'ball_l', 'ball_r', 'hand_l', 'hand_r']) {
        if (!names.includes(bone)) fail(`osso ausente: ${bone}`);
      }
    }
  }
  // Decisao 0028: piso de 20 k por animal. A origem Tripo entrega 19,2–19,7 k; o piso de
  // validacao fica em 19 k para nao reprovar a densidade nativa do modelo.
  if (animal && s.tris < 19_000) fail(`piso de fauna: ${s.tris} tris (mínimo 19.000)`);
  // Decisao 0028: props saem na densidade da origem `optimized-20k` (20.000 tris), sem
  // decimar. A origem tem 19.997–20.000 em alguns modelos, então o piso e 19.900.
  if (group === 'props' && (s.tris < 19_900 || s.materials !== 1)) {
    fail(`piso de prop: ${s.tris} tris / ${s.materials} materiais (mínimo 19.900 e 1 material)`);
  }
  // Planta venenosa: unica excecao ao piso. A origem tem 2.304 tris e nao existe versao
  // de alta densidade; subdividir nao acrescenta detalhe. Registrada no relatorio.
  if (name === 'plant' && (s.tris < 2_000 || s.materials !== 2)) fail('planta: geometria/materiais inesperados');
  if (group === 'vegetation' && s.tris < 19_000) fail(`piso de vegetação: ${s.tris} tris (mínimo 19.000)`);
  const y = ground(doc);
  if (!Number.isFinite(y) || Math.abs(y) > .001) fail(`base não está em y=0 (${y} m)`);
  const textures = (doc.images ?? []).map(img => {
    const view = doc.bufferViews?.[img.bufferView];
    if (!view || view.buffer !== 0) fail('textura não embutida');
    const offset = view.byteOffset ?? 0;
    const [width, height] = textureSize(bin.subarray(offset, offset + view.byteLength), img.mimeType);
    if (Math.max(width, height) > textureLimit) fail(`textura ${width}x${height} passa de ${textureLimit}`);
    return { width, height };
  });
  if ((champion || animal || group === 'props') && !textures.length) fail('textura ausente');
  return { ...s, textures, compression: doc.extensionsUsed?.includes(draco) ? 'draco' : 'none' };
}

function publish() {
  const jobs = JSON.parse(readFileSync(join(stage, 'jobs.json'), 'utf8'));
  const manifest = {
    note: 'Gerado por tools/build-assets.mjs',
    dracoDecoderPath: '/assets/draco/',
    champions: {}, fauna: {}, plant: null, props: [], vegetation: [],
  };
  const pending = [];
  for (const job of jobs) {
    const { group, name, source, textureLimit } = job;
    if (!['champions', 'fauna', 'props', 'vegetation'].includes(group) || !/^[a-z0-9_]+$/.test(name)) {
      throw new Error(`Destino GLB inválido: ${group}/${name}`);
    }
    const rel = `${group}/${name}.glb`;
    if (group === 'champions') {
      // Tarefa 12: tres LODs por campeao. Decisao 0028: `file` aponta para o hero (o LOD0
      // que o jogo carrega); mid e far ficam em `lods` para a rodada de performance.
      const lods = {};
      for (const lod of Object.keys(CHAMPION_LODS)) {
        const staged = lod === 'far' ? rel : `${group}/${name}_${lod}.glb`;
        const destRel = lod === 'hero' ? `${group}/${name}.glb` : `${group}/${name}_${lod}.glb`;
        const lodJob = { group, name, lod, source, textureLimit: CHAMPION_LODS[lod].texture };
        if (!existsSync(join(stage, staged))) {
          // Fallback: mantém o LOD já publicado em vez de degradar o manifesto. Rodar o
          // publish com `--skip-champions` (ou depois de um lote só de vegetação) não pode
          // trocar o hero de 100k pelo far de 5k.
          const published = join(out, destRel);
          if (lod !== 'far' && existsSync(published)) {
            const kept = validate(lodJob, readGlb(published));
            lods[lod] = { file: `/assets/${destRel}`, ...kept };
            console.warn(`[assets] ${destRel}: mantido do publish anterior (${kept.tris} tris)`);
            continue;
          }
          if (lod === 'far') throw new Error(`${group}/${name}: ${staged} ausente no stage`);
          console.warn(`[assets] ${name}: LOD ${lod} ausente no stage (rode tools/blender/champions.py)`);
          continue;
        }
        const result = validate(lodJob, readGlb(join(stage, staged)));
        lods[lod] = { file: `/assets/${destRel}`, ...result };
        pending.push([staged, destRel]);
        console.log(`[assets] ${destRel}: ${result.kb} KB, ${result.tris} tris, ${result.bones} juntas (${lod})`);
      }
      if (!lods.far) throw new Error(`${group}/${name}: sem LOD far`);
      const primary = lods.hero ?? lods.mid ?? lods.far;
      manifest.champions[name] = { ...primary, source: `/${source}`, rigged: !!primary.bones, lods };
      continue;
    }
    const raw = readGlb(join(stage, rel));
    const plain = validate(job, raw);
    let result = plain;
    let candidate = rel;
    if (!plain.bones && !plain.clips.length) {
      const packed = `${group}/${name}.draco.glb`;
      const args = ['-y', cli, 'draco', rel, packed];
      if (win) run(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'npx', ...args]);
      else run('npx', args);
      const compressed = validate(job, readGlb(join(stage, packed)));
      if (compressed.tris !== plain.tris || compressed.materials !== plain.materials || compressed.compression !== 'draco') {
        throw new Error(`Draco alterou a geometria ou os materiais de ${rel}`);
      }
      if (compressed.bytes < plain.bytes) {
        result = compressed;
        candidate = packed;
      }
    }
    const before = stats(readGlb(join(root, source)));
    const entry = { file: `/assets/${rel}`, source: `/${source}`, textureLimit, ...result, before };
    if (name === 'plant') manifest.plant = entry;
    else if (group === 'fauna') manifest.fauna[name] = entry;
    else manifest[group].push({ name, ...entry });
    pending.push([candidate, rel]);
    console.log(`[assets] ${rel}: ${before.kb} -> ${result.kb} KB, ${before.tris} -> ${result.tris} tris (${result.compression})`);
  }
  // Publicar um grupo só não pode apagar os outros do manifest: o stage é limpo a cada
  // publish, então o inventário dos grupos ausentes vem do manifest já publicado.
  const previousPath = join(out, 'manifest.json');
  if (existsSync(previousPath)) {
    const previous = JSON.parse(readFileSync(previousPath, 'utf8'));
    if (!Object.keys(manifest.champions).length) manifest.champions = previous.champions ?? {};
    if (!Object.keys(manifest.fauna).length) manifest.fauna = previous.fauna ?? {};
    if (!manifest.plant) manifest.plant = previous.plant ?? null;
    if (!manifest.props.length) manifest.props = previous.props ?? [];
    if (!manifest.vegetation.length) manifest.vegetation = previous.vegetation ?? [];
  }
  validateCounts(manifest);
  for (const [candidate, rel] of pending) {
    const dest = join(out, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(stage, candidate), dest);
  }
  mkdirSync(join(out, 'draco'), { recursive: true });
  for (const file of decoders) {
    copyFileSync(join(v2, 'node_modules/three/examples/jsm/libs/draco/gltf', file), join(out, 'draco', file));
  }
  const tmp = join(stage, 'manifest.json');
  writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(tmp, join(out, 'manifest.json'));
  rmSync(stage, { recursive: true });
  console.log(`[assets] manifest.json: ${pending.length} GLBs validados e publicados`);
}

function validateCounts(m) {
  const checkKeys = (entries, keys) => Object.keys(entries).sort().join() === keys.sort().join();
  if (!checkKeys(m.champions, ['vanguarda', 'cacadora', 'batedor', 'arcanista', 'lanceiro', 'assassino']) ||
      !checkKeys(m.fauna, ['wolf', 'lizard', 'tiger', 'bear', 'dragon']) ||
      !m.plant || m.props.length !== 14 || m.vegetation.length !== 17) {
    throw new Error('Contagem/IDs incompatíveis com o inventário do jogo');
  }
}

function check() {
  const m = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
  validateCounts(m);
  const entries = [...Object.values(m.champions), ...Object.values(m.fauna), m.plant, ...m.props, ...m.vegetation];
  const files = [];
  for (const entry of entries) {
    files.push([entry, entry.lod ?? null]);
    for (const [lod, sub] of Object.entries(entry.lods ?? {})) files.push([sub, lod]);
  }
  for (const [entry, lod] of files) {
    const [, , group, filename] = entry.file.split('/');
    const name = filename.slice(0, -4).replace(/_(hero|mid|far)$/, '');
    const { bytes } = validate({ group, name, lod: lod ?? (group === 'champions' ? 'far' : undefined) },
      readGlb(join(out, group, filename)));
    if (bytes !== entry.bytes) throw new Error(`${entry.file}: tamanho diverge do manifesto`);
  }
  if (decoders.some(file => !statSync(join(out, 'draco', file)).size)) throw new Error('Decoder Draco ausente');
  console.log(`[assets] ${files.length} GLBs e decoder Draco conferidos`);
}

try {
  if (process.argv.includes('--check')) check();
  else {
    if (!process.argv.includes('--from-blender')) {
      const windowsDefault = 'C:/Program Files/Blender Foundation/Blender 5.3/blender.exe';
      const blender = process.env.BLENDER_BIN || (win && existsSync(windowsDefault) ? windowsDefault : 'blender');
      run(blender, ['--background', '--threads', '2', '--python-exit-code', '1', '--python',
        join(v2, 'tools/blender/pipeline.py'), '--', '--stage-only'], { cwd: root });
      // LODs dos campeoes (hero 100k + mid 24k) com o esqueleto da UAL: passo separado
      // porque a malha full da Tripo (982k) tem outro caminho (solda, decimacao, skin).
      if (!process.argv.includes('--skip-champions')) {
        run(blender, ['--background', '--threads', '2', '--python-exit-code', '1', '--python',
          join(v2, 'tools/blender/champions.py'), '--', '--source', 'high', '--out', stage], { cwd: root });
      }
    }
    publish();
  }
} catch (err) {
  console.error(`[assets] ${err.message}`);
  process.exitCode = 1;
}
