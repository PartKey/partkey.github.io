import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const DRACO_DECODER_PATH = 'https://www.gstatic.com/draco/versioned/decoders/1.5.7/';

const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath(DRACO_DECODER_PATH);

const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(dracoLoader);

const glbCache = new Map();

function loadGLB(url) {
  if (!glbCache.has(url)) {
    glbCache.set(
      url,
      new Promise((resolve, reject) => {
        gltfLoader.load(url, resolve, undefined, reject);
      })
    );
  }
  return glbCache.get(url);
}

/**
 * Reusable studio Three.js viewport for a multi-part PartKey/baseline model.
 */
class PartViewport {
  constructor(canvas, { onCameraChange, onPartSelect } = {}) {
    this.canvas = canvas;
    this.onCameraChange = onCameraChange || null;
    this.onPartSelect = onPartSelect || null;
    this.isSyncing = false;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf6f8fb);

    this.camera = new THREE.PerspectiveCamera(36, 1, 0.05, 50);
    this.camera.position.set(1.9, 1.0, 1.9);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // Soft studio environment + balanced key/fill lights
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const hemi = new THREE.HemisphereLight(0xffffff, 0xdbe4f0, 0.7);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
    keyLight.position.set(3, 5, 4);
    this.scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xe0ecff, 0.45);
    fillLight.position.set(-4, 2, -3);
    this.scene.add(fillLight);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 0.9;
    this.controls.maxDistance = 6.5;
    this.controls.autoRotate = false;
    this.controls.autoRotateSpeed = 1.6;

    this.controls.addEventListener('change', () => {
      if (!this.isSyncing && this.onCameraChange) {
        this.onCameraChange(this);
      }
    });

    this.rootGroup = new THREE.Group();
    this.scene.add(this.rootGroup);

    this.parts = []; // { name, node, basePos, offset, colorMat, origMaterials, ghostMat }
    this.explodeAmount = 0;
    this.colorMode = 'textured'; // 'textured' | 'colored'
    this.modelTextured = true;
    this.isolatedIndex = -1;
    this.defaultCamPos = new THREE.Vector3(1.9, 1.0, 1.9);
    this.defaultTarget = new THREE.Vector3(0, 0, 0);

    // Click-to-isolate raycasting (distinguish click from drag)
    if (this.onPartSelect) {
      this.raycaster = new THREE.Raycaster();
      this.pointerDown = { x: 0, y: 0 };
      this.canvas.addEventListener('pointerdown', (e) => {
        this.pointerDown = { x: e.clientX, y: e.clientY };
      });
      this.canvas.addEventListener('pointerup', (e) => {
        const dist = Math.hypot(e.clientX - this.pointerDown.x, e.clientY - this.pointerDown.y);
        if (dist > 5) return;
        this._handleClick(e);
      });
    }

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(this.canvas.parentElement);
    this.resize();
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = parent.clientWidth || 400;
    const h = parent.clientHeight || 360;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  _handleClick(e) {
    if (!this.parts.length) return;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.rootGroup.children, true);
    if (!hits.length) {
      if (this.isolatedIndex !== -1) {
        this.setIsolatedPart(-1);
        this.onPartSelect(-1, this.parts.length);
      }
      return;
    }

    let obj = hits[0].object;
    let foundIdx = -1;
    while (obj && obj !== this.rootGroup) {
      const idx = this.parts.findIndex((p) => p.node === obj);
      if (idx !== -1) {
        foundIdx = idx;
        break;
      }
      obj = obj.parent;
    }

    const nextIdx = foundIdx === this.isolatedIndex ? -1 : foundIdx;
    this.setIsolatedPart(nextIdx);
    this.onPartSelect(nextIdx, this.parts.length);
  }

  async loadModel(modelMeta, { resetCamera = true } = {}) {
    const gltf = await loadGLB(modelMeta.glb);
    this.clearModel();

    // Clone scene so Explorer & Comparison can share cached GLBs safely
    const sceneClone = gltf.scene.clone(true);
    this.rootGroup.add(sceneClone);

    this.modelTextured = Boolean(modelMeta.textured);
    this.parts = [];

    for (const partInfo of modelMeta.parts) {
      const node = sceneClone.getObjectByName(partInfo.name);
      if (!node) continue;

      const rgb = partInfo.color || [180, 185, 195];
      const partColor = new THREE.Color().setRGB(
        rgb[0] / 255,
        rgb[1] / 255,
        rgb[2] / 255,
        THREE.SRGBColorSpace
      );
      const colorMat = new THREE.MeshStandardMaterial({
        color: partColor,
        roughness: 0.48,
        metalness: 0.06,
        side: THREE.DoubleSide,
      });
      const ghostMat = new THREE.MeshStandardMaterial({
        color: 0xcbd5e1,
        roughness: 0.7,
        metalness: 0.0,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

      const origMaterials = new Map();
      node.traverse((child) => {
        if (child.isMesh) {
          if (child.geometry && !child.geometry.attributes.normal) {
            child.geometry.computeVertexNormals();
          }
          // Fix alphaMode='BLEND' depth-sorting see-through artifacts on solid (non-glass) parts
          if (!partInfo.glass && child.material) {
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            mats.forEach((m) => {
              m.transparent = false;
              m.depthWrite = true;
              m.opacity = 1;
              m.alphaTest = 0;
              m.needsUpdate = true;
            });
          }
          origMaterials.set(child, child.material);
        }
      });

      this.parts.push({
        name: partInfo.name,
        node,
        basePos: node.position.clone(),
        offset: new THREE.Vector3(...(partInfo.offset || [0, 0, 0])),
        colorMat,
        ghostMat,
        origMaterials,
      });
    }

    // Center & scale rootGroup uniformly to a pleasant unit radius
    const box = new THREE.Box3().setFromObject(sceneClone);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const scale = 1.26 / maxDim;

    sceneClone.position.sub(center);
    this.rootGroup.rotation.set(0, THREE.MathUtils.degToRad(modelMeta.rotY || 0), 0);
    this.rootGroup.scale.setScalar(scale);
    this.rootGroup.position.set(0, 0, 0);

    this.isolatedIndex = -1;
    this.applyMaterials();
    this.setExplode(this.explodeAmount);

    if (resetCamera) {
      const yawDeg = modelMeta.view?.yaw ?? 215;
      const pitchDeg = Math.max(10, Math.min(35, (modelMeta.view?.pitch ?? 14) + 10));
      const az = THREE.MathUtils.degToRad(yawDeg - 180);
      const el = THREE.MathUtils.degToRad(pitchDeg);
      const dist = 2.95;
      this.defaultCamPos.set(
        dist * Math.cos(el) * Math.sin(az),
        dist * Math.sin(el),
        dist * Math.cos(el) * Math.cos(az)
      );
      this.defaultTarget.set(0, 0, 0);
      this.resetCamera();
    }
  }

  clearModel() {
    for (const p of this.parts) {
      p.colorMat.dispose();
      p.ghostMat.dispose();
    }
    this.parts = [];
    while (this.rootGroup.children.length) {
      this.rootGroup.remove(this.rootGroup.children[0]);
    }
  }

  resetCamera() {
    this.isSyncing = true;
    this.camera.position.copy(this.defaultCamPos);
    this.controls.target.copy(this.defaultTarget);
    this.controls.update();
    this.isSyncing = false;
  }

  copyCameraFrom(other) {
    this.isSyncing = true;
    this.camera.position.copy(other.camera.position);
    this.controls.target.copy(other.controls.target);
    this.controls.update();
    this.isSyncing = false;
  }

  setExplode(t) {
    this.explodeAmount = t;
    for (const p of this.parts) {
      p.node.position.copy(p.basePos).addScaledVector(p.offset, t);
    }
  }

  setColorMode(mode) {
    this.colorMode = mode;
    this.applyMaterials();
  }

  setIsolatedPart(index) {
    this.isolatedIndex = index;
    this.applyMaterials();
  }

  applyMaterials() {
    const useColorMat = this.colorMode === 'colored' || !this.modelTextured;
    this.parts.forEach((p, idx) => {
      const isGhost = this.isolatedIndex !== -1 && idx !== this.isolatedIndex;
      p.node.traverse((child) => {
        if (!child.isMesh) return;
        if (isGhost) {
          child.material = p.ghostMat;
        } else if (useColorMat) {
          child.material = p.colorMat;
        } else {
          child.material = p.origMaterials.get(child) || p.colorMat;
        }
      });
    });
  }

  render() {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}

/* ==========================================================================
   Initialize Explorer & Synced Comparison when scrolled into view
   ========================================================================== */

async function init3DSections() {
  const manifestRes = await fetch('assets/models/manifest.json');
  if (!manifestRes.ok) return;
  const manifest = await manifestRes.json();

  const viewports = [];
  let autoExplode = true;
  let autoPhase = -Math.PI / 2;
  let cmpAutoExplode = true;
  let cmpAutoPhase = -Math.PI / 2;
  let cmpOursVP = null;
  let cmpBaseVP = null;
  let lastTime = performance.now();

  const explorerSlider = document.getElementById('explorer-explode');
  const explorerVal = document.getElementById('explorer-explode-val');

  /* --- 1. Interactive 3D Part Explorer --- */
  const expCanvas = document.getElementById('explorer-canvas');
  const expLoader = document.getElementById('explorer-loader');
  const expThumbs = document.getElementById('explorer-thumbs');
  const expInputImg = document.getElementById('explorer-input-img');
  const expPartCount = document.getElementById('explorer-part-count');
  const expIsoBadge = document.getElementById('explorer-isolate-pill');
  const expIsoReset = document.getElementById('explorer-show-all');
  const expAutoBtn = document.getElementById('explorer-auto-btn');
  const expResetBtn = document.getElementById('explorer-reset-cam');

  let expViewport = null;
  let currentExpItem = null;
  let expInputMode = 'input'; // 'input' | 'masks'

  if (expCanvas && manifest.explorer?.length) {
    expViewport = new PartViewport(expCanvas, {
      onPartSelect: (idx, total) => {
        if (!expIsoBadge) return;
        if (idx === -1) {
          expIsoBadge.hidden = true;
        } else {
          expIsoBadge.hidden = false;
          expIsoBadge.querySelector('span').textContent = `Isolating Part ${idx + 1} of ${total}`;
        }
      },
    });
    expViewport.controls.autoRotate = autoExplode;
    expViewport.controls.addEventListener('start', () => {
      autoExplode = false;
      expViewport.controls.autoRotate = false;
      if (expAutoBtn) expAutoBtn.classList.remove('is-active');
    });
    viewports.push(expViewport);

    const selectExplorerItem = async (item) => {
      currentExpItem = item;
      expThumbs.querySelectorAll('.thumb-btn').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.id === item.id);
      });
      if (expInputImg) {
        expInputImg.src = expInputMode === 'masks' ? item.masks : item.input;
        expInputImg.alt = `${item.label} ${expInputMode}`;
      }
      if (expPartCount) {
        expPartCount.textContent = `${item.model.parts.length} parts · ${item.source}`;
      }
      if (expIsoBadge) expIsoBadge.hidden = true;
      if (expLoader) expLoader.hidden = false;

      try {
        await expViewport.loadModel(item.model, { resetCamera: true });
      } finally {
        if (expLoader) expLoader.hidden = true;
      }
    };

    // Build thumbnail strip
    manifest.explorer.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'thumb-btn';
      btn.dataset.id = item.id;
      btn.innerHTML = `
        <img src="${item.input}" alt="${item.label}" loading="lazy" />
        <span class="thumb-label">${item.label}</span>
        <span class="thumb-meta">${item.model.parts.length} parts</span>
      `;
      btn.addEventListener('click', () => selectExplorerItem(item));
      expThumbs.appendChild(btn);
    });

    // Explode slider
    if (explorerSlider) {
      explorerSlider.addEventListener('input', () => {
        autoExplode = false;
        expViewport.controls.autoRotate = false;
        if (expAutoBtn) expAutoBtn.classList.remove('is-active');
        const v = Number(explorerSlider.value) / 100;
        expViewport.setExplode(v);
        if (explorerVal) explorerVal.textContent = `${explorerSlider.value}%`;
      });
    }

    // Auto Rotate + Explode toggle
    if (expAutoBtn) {
      expAutoBtn.addEventListener('click', () => {
        autoExplode = !autoExplode;
        expViewport.controls.autoRotate = autoExplode;
        expAutoBtn.classList.toggle('is-active', autoExplode);
        if (autoExplode) {
          autoPhase = Math.asin(Math.max(-1, Math.min(1, expViewport.explodeAmount * 2 - 1)));
        }
      });
    }

    // Appearance mode toggle (Textured / Part Colors)
    document.querySelectorAll('[data-exp-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.expMode;
        document.querySelectorAll('[data-exp-mode]').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
        expViewport.setColorMode(mode);
      });
    });

    // Input / 2D Masks toggle
    document.querySelectorAll('[data-exp-input]').forEach((btn) => {
      btn.addEventListener('click', () => {
        expInputMode = btn.dataset.expInput;
        document.querySelectorAll('[data-exp-input]').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
        if (currentExpItem && expInputImg) {
          expInputImg.src = expInputMode === 'masks' ? currentExpItem.masks : currentExpItem.input;
        }
      });
    });

    if (expIsoReset) {
      expIsoReset.addEventListener('click', () => {
        expViewport.setIsolatedPart(-1);
        if (expIsoBadge) expIsoBadge.hidden = true;
      });
    }

    if (expResetBtn) {
      expResetBtn.addEventListener('click', () => expViewport.resetCamera());
    }

    // Load first item lazily when section approaches viewport
    let expLoaded = false;
    const expSection = document.getElementById('explorer');
    const expObs = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && !expLoaded) {
          expLoaded = true;
          expObs.disconnect();
          selectExplorerItem(manifest.explorer[0]);
        }
      },
      { rootMargin: '300px' }
    );
    if (expSection) expObs.observe(expSection);
  }

  /* --- 2. Synced Side-by-Side 3D Comparison --- */
  const cmpOursCanvas = document.getElementById('cmp-ours-canvas');
  const cmpBaseCanvas = document.getElementById('cmp-base-canvas');
  const cmpOursLoader = document.getElementById('cmp-ours-loader');
  const cmpBaseLoader = document.getElementById('cmp-base-loader');
  const cmpThumbs = document.getElementById('cmp-thumbs');
  const cmpBaselineBar = document.getElementById('cmp-baseline-bar');
  const cmpBaseTitle = document.getElementById('cmp-base-title');
  const cmpBaseTag = document.getElementById('cmp-base-tag');
  const cmpInputImg = document.getElementById('cmp-input-img');
  const cmpExplodeSlider = document.getElementById('cmp-explode');
  const cmpExplodeVal = document.getElementById('cmp-explode-val');
  const cmpAutoBtn = document.getElementById('cmp-auto-btn');
  const cmpResetBtn = document.getElementById('cmp-reset-cam');

  if (cmpOursCanvas && cmpBaseCanvas && manifest.comparisons?.length) {
    cmpOursVP = new PartViewport(cmpOursCanvas, {
      onCameraChange: (src) => cmpBaseVP && cmpBaseVP.copyCameraFrom(src),
    });
    cmpBaseVP = new PartViewport(cmpBaseCanvas, {
      onCameraChange: (src) => cmpOursVP && cmpOursVP.copyCameraFrom(src),
    });
    cmpOursVP.controls.autoRotate = cmpAutoExplode;
    const stopCmpAuto = () => {
      cmpAutoExplode = false;
      cmpOursVP.controls.autoRotate = false;
      if (cmpAutoBtn) {
        cmpAutoBtn.classList.remove('is-active');
        cmpAutoBtn.setAttribute('aria-pressed', 'false');
      }
    };
    cmpOursVP.controls.addEventListener('start', stopCmpAuto);
    cmpBaseVP.controls.addEventListener('start', stopCmpAuto);
    viewports.push(cmpOursVP, cmpBaseVP);

    let activeCmpItem = null;
    let activeBaselineKey = null;
    let activeCmpMode = 'textured';

    const updateBaseTag = (bMeta) => {
      if (!cmpBaseTag || !bMeta) return;
      if (activeCmpMode === 'colored') {
        cmpBaseTag.textContent = 'Part colors';
        cmpBaseTag.classList.add('tag-muted');
      } else {
        cmpBaseTag.textContent = bMeta.textured ? 'Textured' : 'Geometry only';
        cmpBaseTag.classList.toggle('tag-muted', !bMeta.textured);
      }
    };

    const loadBaseline = async (item, bKey) => {
      const bMeta = item.baselines[bKey];
      if (!bMeta) return;
      activeBaselineKey = bKey;

      cmpBaselineBar.querySelectorAll('.baseline-pill').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.baseline === bKey);
      });
      if (cmpBaseTitle) cmpBaseTitle.textContent = bMeta.label;
      updateBaseTag(bMeta);
      if (cmpBaseLoader) cmpBaseLoader.hidden = false;

      try {
        await cmpBaseVP.loadModel(bMeta, { resetCamera: false });
        cmpBaseVP.copyCameraFrom(cmpOursVP);
        cmpBaseVP.setExplode(Number(cmpExplodeSlider?.value || 0) / 100);
      } finally {
        if (cmpBaseLoader) cmpBaseLoader.hidden = true;
      }
    };

    const selectCmpItem = async (item) => {
      activeCmpItem = item;
      cmpThumbs.querySelectorAll('.thumb-btn').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.id === item.id);
      });
      if (cmpInputImg) {
        cmpInputImg.src = item.input;
        cmpInputImg.alt = `${item.label} input image`;
      }

      // Build baseline switcher pills
      cmpBaselineBar.innerHTML = '';
      const bKeys = Object.keys(item.baselines);
      bKeys.forEach((bKey) => {
        const bMeta = item.baselines[bKey];
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'baseline-pill';
        pill.dataset.baseline = bKey;
        pill.textContent = bMeta.label;
        pill.addEventListener('click', () => loadBaseline(item, bKey));
        cmpBaselineBar.appendChild(pill);
      });

      const firstBKey =
        item.defaultBaseline && item.baselines[item.defaultBaseline]
          ? item.defaultBaseline
          : bKeys[0];
      if (cmpOursLoader) cmpOursLoader.hidden = false;
      if (cmpBaseLoader) cmpBaseLoader.hidden = false;

      try {
        await cmpOursVP.loadModel(item.ours, { resetCamera: true });
        cmpOursVP.setExplode(Number(cmpExplodeSlider?.value || 0) / 100);
      } finally {
        if (cmpOursLoader) cmpOursLoader.hidden = true;
      }

      await loadBaseline(item, firstBKey);
    };

    manifest.comparisons.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'thumb-btn';
      btn.dataset.id = item.id;
      btn.innerHTML = `
        <img src="${item.input}" alt="${item.label}" loading="lazy" />
        <span class="thumb-label">${item.label}</span>
        <span class="thumb-meta">${item.source}</span>
      `;
      btn.addEventListener('click', () => selectCmpItem(item));
      cmpThumbs.appendChild(btn);
    });

    if (cmpExplodeSlider) {
      cmpExplodeSlider.addEventListener('input', () => {
        stopCmpAuto();
        const v = Number(cmpExplodeSlider.value) / 100;
        cmpOursVP.setExplode(v);
        cmpBaseVP.setExplode(v);
        if (cmpExplodeVal) cmpExplodeVal.textContent = `${cmpExplodeSlider.value}%`;
      });
    }

    if (cmpAutoBtn) {
      cmpAutoBtn.addEventListener('click', () => {
        cmpAutoExplode = !cmpAutoExplode;
        cmpOursVP.controls.autoRotate = cmpAutoExplode;
        cmpAutoBtn.classList.toggle('is-active', cmpAutoExplode);
        cmpAutoBtn.setAttribute('aria-pressed', String(cmpAutoExplode));
        if (cmpAutoExplode) {
          cmpAutoPhase = Math.asin(Math.max(-1, Math.min(1, cmpOursVP.explodeAmount * 2 - 1)));
        }
      });
    }

    document.querySelectorAll('[data-cmp-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeCmpMode = btn.dataset.cmpMode;
        document.querySelectorAll('[data-cmp-mode]').forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle('is-active', isActive);
          b.setAttribute('aria-pressed', String(isActive));
        });
        cmpOursVP.setColorMode(activeCmpMode);
        cmpBaseVP.setColorMode(activeCmpMode);
        if (activeCmpItem && activeBaselineKey) {
          updateBaseTag(activeCmpItem.baselines[activeBaselineKey]);
        }
      });
    });

    if (cmpResetBtn) {
      cmpResetBtn.addEventListener('click', () => {
        cmpOursVP.resetCamera();
        cmpBaseVP.copyCameraFrom(cmpOursVP);
      });
    }

    // Lazy load comparison when scrolled near
    let cmpLoaded = false;
    const cmpSection = document.getElementById('comparisons');
    const cmpObs = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && !cmpLoaded) {
          cmpLoaded = true;
          cmpObs.disconnect();
          selectCmpItem(manifest.comparisons[0]);
        }
      },
      { rootMargin: '300px' }
    );
    if (cmpSection) cmpObs.observe(cmpSection);
  }

  /* --- Shared Animation Loop --- */
  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    if (autoExplode && expViewport) {
      autoPhase += dt * 1.15;
      const t = (Math.sin(autoPhase) + 1) * 0.5;
      expViewport.setExplode(t);
      if (explorerSlider) explorerSlider.value = String(Math.round(t * 100));
      if (explorerVal) explorerVal.textContent = `${Math.round(t * 100)}%`;
    }

    if (cmpAutoExplode && cmpOursVP && cmpBaseVP) {
      cmpAutoPhase += dt * 1.15;
      const t = (Math.sin(cmpAutoPhase) + 1) * 0.5;
      cmpOursVP.setExplode(t);
      cmpBaseVP.setExplode(t);
      if (cmpExplodeSlider) cmpExplodeSlider.value = String(Math.round(t * 100));
      if (cmpExplodeVal) cmpExplodeVal.textContent = `${Math.round(t * 100)}%`;
    }

    for (const vp of viewports) {
      vp.render();
    }
  }
  requestAnimationFrame(animate);
}

document.addEventListener('DOMContentLoaded', () => {
  init3DSections().catch((err) => console.error('3D viewer init failed:', err));
});
