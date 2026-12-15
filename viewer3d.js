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
    this.renderer.toneMappingExposure = 1.22;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // Bright, even 360° studio lighting + camera-mounted soft fill so back/dark wood stay crisp
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 1.45;
    pmrem.dispose();

    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.42);
    this.scene.add(this.ambientLight);

    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0xe8eef6, 1.05);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.05);
    this.keyLight.position.set(3, 5, 4);
    this.scene.add(this.keyLight);

    this.backFill = new THREE.DirectionalLight(0xf5f8ff, 0.95);
    this.backFill.position.set(-4, 4, -4);
    this.scene.add(this.backFill);

    this.camFill = new THREE.DirectionalLight(0xffffff, 0.72);
    this.camFill.position.set(0.8, 1.2, 2.0);
    this.camera.add(this.camFill);
    this.scene.add(this.camera);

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

  async loadModel(modelMeta, { resetCamera = true, preserveTransform = false } = {}) {
    const gltf = await loadGLB(modelMeta.glb);
    this.clearModel();

    // Reset rootGroup transform before measuring sceneClone so previous model's scale never leaks into Box3!
    this.rootGroup.position.set(0, 0, 0);
    this.rootGroup.rotation.set(0, 0, 0);
    this.rootGroup.scale.setScalar(1);
    this.rootGroup.updateMatrixWorld(true);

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
        roughness: 0.62,
        metalness: 0.04,
        envMapIntensity: 0.25,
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
          if (child.material) {
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            mats.forEach((m) => {
              if (!partInfo.glass) {
                m.transparent = false;
                m.depthWrite = true;
                m.opacity = 1;
                m.alphaTest = 0;
              }
              if ('envMapIntensity' in m) m.envMapIntensity = 1.45;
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
        baseQuat: node.quaternion.clone(),
        offset: new THREE.Vector3(...(partInfo.offset || [0, 0, 0])),
        hinge: partInfo.hinge
          ? {
              pivot: new THREE.Vector3(...partInfo.hinge.pivot),
              axis: new THREE.Vector3(...partInfo.hinge.axis).normalize(),
              maxAngleRad: THREE.MathUtils.degToRad(partInfo.hinge.maxAngleDeg),
            }
          : null,
        colorMat,
        ghostMat,
        origMaterials,
      });
    }

    // Center & scale rootGroup uniformly (or lock to the base variant's transform when swapping variants)
    let center, scale;
    if (preserveTransform && this.lockedCenter && this.lockedScale) {
      center = this.lockedCenter;
      scale = this.lockedScale;
    } else {
      const box = new THREE.Box3().setFromObject(sceneClone);
      center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z) || 1;
      scale = 1.26 / maxDim;
      this.lockedCenter = center.clone();
      this.lockedScale = scale;
    }

    sceneClone.position.sub(center);
    this.rootGroup.rotation.set(0, THREE.MathUtils.degToRad(modelMeta.rotY || 0), 0);
    this.rootGroup.scale.setScalar(scale);
    this.rootGroup.position.set(0, 0, 0);

    this.isolatedIndex = -1;
    this.applyMaterials();
    this.setExplode(this.explodeAmount);

    if (resetCamera) {
      // Frame the object using its bounding sphere at ~50% explode so thin objects (e.g. SMG)
      // fill the viewport while tall exploded objects still stay comfortably inside.
      const prevExplode = this.explodeAmount;
      this.setExplode(0.5);
      const fitBox = new THREE.Box3().setFromObject(this.rootGroup);
      const fitCenter = fitBox.getCenter(new THREE.Vector3());
      const fitSphere = fitBox.getBoundingSphere(new THREE.Sphere());
      this.setExplode(prevExplode);

      const r = Math.max(fitSphere.radius, 0.32);
      const vFov = THREE.MathUtils.degToRad(this.camera.fov);
      const hFov = 2 * Math.atan(Math.tan(vFov / 2) * (this.camera.aspect || 1.5));
      const minFov = Math.min(vFov, hFov);
      const dist = THREE.MathUtils.clamp((r / Math.sin(minFov / 2)) * 0.92, 1.35, 3.15);

      const yawDeg = modelMeta.view?.yaw ?? 215;
      const pitchDeg = Math.max(10, Math.min(35, (modelMeta.view?.pitch ?? 14) + 10));
      const az = THREE.MathUtils.degToRad(yawDeg - 180);
      const el = THREE.MathUtils.degToRad(pitchDeg);

      this.defaultTarget.copy(fitCenter);
      this.defaultCamPos.set(
        fitCenter.x + dist * Math.cos(el) * Math.sin(az),
        fitCenter.y + dist * Math.sin(el),
        fitCenter.z + dist * Math.cos(el) * Math.cos(az)
      );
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
      if (p.hinge) {
        const angle = p.hinge.maxAngleRad * t;
        const q = new THREE.Quaternion().setFromAxisAngle(p.hinge.axis, angle);
        const rel = p.basePos.clone().sub(p.hinge.pivot).applyQuaternion(q);
        p.node.position.copy(p.hinge.pivot).add(rel);
        p.node.quaternion.copy(q).multiply(p.baseQuat);
      } else {
        p.node.position.copy(p.basePos).addScaledVector(p.offset, t);
        if (p.baseQuat) p.node.quaternion.copy(p.baseQuat);
      }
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

    // Separate lighting presets: rich studio clay shading for Part Colors vs. bright 360° fill for Textured PBR
    if (useColorMat) {
      this.renderer.toneMappingExposure = 0.96;
      this.ambientLight.intensity = 0.14;
      this.hemiLight.intensity = 0.55;
      this.keyLight.intensity = 0.95;
      this.backFill.intensity = 0.45;
      this.camFill.intensity = 0.22;
    } else {
      this.renderer.toneMappingExposure = 1.24;
      this.ambientLight.intensity = 0.42;
      this.hemiLight.intensity = 1.05;
      this.keyLight.intensity = 1.05;
      this.backFill.intensity = 0.95;
      this.camFill.intensity = 0.72;
    }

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
  let ctrlAutoExplode = true;
  let ctrlAutoPhase = -Math.PI / 2;
  let ctrlViewport = null;
  let cmpAutoExplode = true;
  let cmpAutoPhase = -Math.PI / 2;
  let cmpOursVP = null;
  let cmpBaseVP = null;
  let lastTime = performance.now();

  const explorerSlider = document.getElementById('explorer-explode');
  const explorerVal = document.getElementById('explorer-explode-val');
  const ctrlSlider = document.getElementById('ctrl-explode');
  const ctrlVal = document.getElementById('ctrl-explode-val');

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
        const v = Number(explorerSlider.value) / 100;
        expViewport.setExplode(v);
        autoPhase = Math.asin(Math.max(-1, Math.min(1, v * 2 - 1)));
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

    // Load first item lazily when Results tab is opened
    window.__loadExplorerTab = () => {
      if (!expLoaded) {
        expLoaded = true;
        selectExplorerItem(manifest.explorer[0]);
      }
      setTimeout(() => expViewport.resize(), 20);
    };
    let expLoaded = false;
  }

  /* --- 1b. Interactive 2D Control (Mask Granularity & Image Editing) --- */
  const ctrlCanvas = document.getElementById('ctrl-canvas');
  const ctrlLoader = document.getElementById('ctrl-loader');
  const ctrlVariantsEl = document.getElementById('ctrl-variants');
  const ctrlInputImg = document.getElementById('ctrl-input-img');
  const ctrlHint = document.getElementById('ctrl-hint');
  const ctrlSubtitle = document.getElementById('ctrl-subtitle');
  const ctrlIsoBadge = document.getElementById('ctrl-isolate-pill');
  const ctrlIsoReset = document.getElementById('ctrl-show-all');
  const ctrlAutoBtn = document.getElementById('ctrl-auto-btn');
  const ctrlResetBtn = document.getElementById('ctrl-reset-cam');

  if (ctrlCanvas && manifest.control) {
    ctrlViewport = new PartViewport(ctrlCanvas, {
      onPartSelect: (idx, total) => {
        if (!ctrlIsoBadge) return;
        if (idx === -1) {
          ctrlIsoBadge.hidden = true;
        } else {
          ctrlIsoBadge.hidden = false;
          ctrlIsoBadge.querySelector('span').textContent = `Isolating Part ${idx + 1} of ${total}`;
        }
      },
    });
    ctrlViewport.controls.autoRotate = ctrlAutoExplode;
    viewports.push(ctrlViewport);

    let activeCtrlTab = 'masks';

    const selectControlVariant = async (variant, { resetCamera = false, preserveTransform = false } = {}) => {
      ctrlVariantsEl.querySelectorAll('.ctrl-card').forEach((c) => {
        c.classList.toggle('is-active', c.dataset.variant === variant.id);
      });
      if (ctrlIsoBadge) ctrlIsoBadge.hidden = true;
      if (ctrlLoader) ctrlLoader.hidden = false;
      try {
        await ctrlViewport.loadModel(variant.model, { resetCamera, preserveTransform });
        ctrlViewport.setExplode(Number(ctrlSlider?.value || 0) / 100);
      } finally {
        if (ctrlLoader) ctrlLoader.hidden = true;
      }
    };

    const selectControlTab = async (tabKey) => {
      const cfg = manifest.control[tabKey];
      if (!cfg) return;
      activeCtrlTab = tabKey;

      document.querySelectorAll('[data-ctrl-tab]').forEach((b) => {
        const isActive = b.dataset.ctrlTab === tabKey;
        b.classList.toggle('is-active', isActive);
        b.setAttribute('aria-selected', String(isActive));
      });

      if (ctrlSubtitle) ctrlSubtitle.textContent = cfg.subtitle;
      if (ctrlInputImg) {
        ctrlInputImg.src = cfg.input;
        ctrlInputImg.alt = `${cfg.title} input image`;
      }
      const defaultMode = tabKey === 'masks' ? 'colored' : 'textured';
      document.querySelectorAll('[data-ctrl-mode]').forEach((b) => {
        const isActive = b.dataset.ctrlMode === defaultMode;
        b.classList.toggle('is-active', isActive);
        b.setAttribute('aria-pressed', String(isActive));
      });
      ctrlViewport.setColorMode(defaultMode);

      const ctrlLabel = document.getElementById('ctrl-explode-label');
      if (ctrlLabel) {
        ctrlLabel.textContent = tabKey === 'edits' ? 'Open Lid' : 'Explode';
      }
      if (ctrlHint) {
        ctrlHint.textContent =
          tabKey === 'masks'
            ? 'Click a 2D mask below to re-decompose the 3D robot in place.'
            : 'Click an edited 2D tray image below, then open the suitcase lid to inspect the interior.';
      }

      ctrlVariantsEl.innerHTML = '';
      cfg.variants.forEach((v) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'ctrl-card';
        card.dataset.variant = v.id;
        card.innerHTML = `
          <div class="ctrl-card-img-wrap ${tabKey === 'masks' ? 'is-dark-bg' : ''}">
            <img src="${v.thumb}" alt="${v.label}" loading="lazy" />
          </div>
          <span class="ctrl-card-label">${v.label}</span>
          <span class="ctrl-card-sub">${v.sub}</span>
        `;
        // Preserve camera, scale, and center when switching variants within the same object!
        card.addEventListener('click', () =>
          selectControlVariant(v, { resetCamera: false, preserveTransform: true })
        );
        ctrlVariantsEl.appendChild(card);
      });

      await selectControlVariant(cfg.variants[0], { resetCamera: true });
    };

    document.querySelectorAll('[data-ctrl-tab]').forEach((btn) => {
      btn.addEventListener('click', () => selectControlTab(btn.dataset.ctrlTab));
    });

    if (ctrlSlider) {
      ctrlSlider.addEventListener('input', () => {
        const v = Number(ctrlSlider.value) / 100;
        ctrlViewport.setExplode(v);
        ctrlAutoPhase = Math.asin(Math.max(-1, Math.min(1, v * 2 - 1)));
        if (ctrlVal) ctrlVal.textContent = `${ctrlSlider.value}%`;
      });
    }

    if (ctrlAutoBtn) {
      ctrlAutoBtn.addEventListener('click', () => {
        ctrlAutoExplode = !ctrlAutoExplode;
        ctrlViewport.controls.autoRotate = ctrlAutoExplode;
        ctrlAutoBtn.classList.toggle('is-active', ctrlAutoExplode);
        ctrlAutoBtn.setAttribute('aria-pressed', String(ctrlAutoExplode));
        if (ctrlAutoExplode) {
          ctrlAutoPhase = Math.asin(Math.max(-1, Math.min(1, ctrlViewport.explodeAmount * 2 - 1)));
        }
      });
    }

    document.querySelectorAll('[data-ctrl-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.ctrlMode;
        document.querySelectorAll('[data-ctrl-mode]').forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle('is-active', isActive);
          b.setAttribute('aria-pressed', String(isActive));
        });
        ctrlViewport.setColorMode(mode);
      });
    });

    if (ctrlIsoReset) {
      ctrlIsoReset.addEventListener('click', () => {
        ctrlViewport.setIsolatedPart(-1);
        if (ctrlIsoBadge) ctrlIsoBadge.hidden = true;
      });
    }

    if (ctrlResetBtn) {
      ctrlResetBtn.addEventListener('click', () => ctrlViewport.resetCamera());
    }

    window.__loadControlTab = (tabKey) => {
      selectControlTab(tabKey);
      setTimeout(() => ctrlViewport.resize(), 20);
    };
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
        const v = Number(cmpExplodeSlider.value) / 100;
        cmpOursVP.setExplode(v);
        cmpBaseVP.setExplode(v);
        cmpAutoPhase = Math.asin(Math.max(-1, Math.min(1, v * 2 - 1)));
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

    // Lazy load comparison when showcase scrolls into view
    let cmpLoaded = false;
    const showcaseSection = document.getElementById('showcase');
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
    if (showcaseSection) cmpObs.observe(showcaseSection);

    window.__resizeCmpTab = () => {
      setTimeout(() => {
        cmpOursVP.resize();
        cmpBaseVP.resize();
      }, 20);
    };
  }

  /* --- Unified Showcase Tab Switcher --- */
  const showcaseTabs = document.querySelectorAll('[data-showcase-tab]');
  const showcasePanels = document.querySelectorAll('[data-showcase-panel]');
  const showcaseSub = document.getElementById('showcase-subtitle');
  const TAB_SUBTITLES = {
    comparisons: 'Compare <strong>PartKey (Ours)</strong> against part-supervised baselines with synchronized cameras and a shared explode slider.',
    results: 'Explore <strong>PartKey</strong> outputs in 3D: orbit freely, drag <strong>Explode</strong> to inspect interiors, or <strong>click any part</strong> to isolate it.',
    masks: 'Same input image, three 2D part masks &mdash; switch levels to re-decompose the 3D robot from coarse to fine without retraining.',
    edits: 'Edit a single 2D part image to control hidden interior geometry &mdash; open the suitcase lid to see the interior change in 3D.',
  };

  showcaseTabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.showcaseTab;
      const targetPanel = tab === 'masks' || tab === 'edits' ? 'control' : tab;

      showcaseTabs.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      showcasePanels.forEach((p) => {
        p.classList.toggle('is-active', p.dataset.showcasePanel === targetPanel);
      });
      if (showcaseSub && TAB_SUBTITLES[tab]) {
        showcaseSub.innerHTML = TAB_SUBTITLES[tab];
      }

      if (tab === 'comparisons' && window.__resizeCmpTab) window.__resizeCmpTab();
      if (tab === 'results' && window.__loadExplorerTab) window.__loadExplorerTab();
      if ((tab === 'masks' || tab === 'edits') && window.__loadControlTab) window.__loadControlTab(tab);
    });
  });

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

    if (ctrlAutoExplode && ctrlViewport) {
      ctrlAutoPhase += dt * 1.15;
      const t = (Math.sin(ctrlAutoPhase) + 1) * 0.5;
      ctrlViewport.setExplode(t);
      if (ctrlSlider) ctrlSlider.value = String(Math.round(t * 100));
      if (ctrlVal) ctrlVal.textContent = `${Math.round(t * 100)}%`;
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
