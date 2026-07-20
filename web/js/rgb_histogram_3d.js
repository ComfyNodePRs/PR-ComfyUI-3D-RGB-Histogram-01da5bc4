import { app } from '../../../scripts/app.js';

// Resolve the bundled Three.js asset path from the currently executing script,
// so vendored assets work regardless of the custom node folder name.
const LOCAL_THREE_URL = new URL('../lib/three.min.js', import.meta.url).href;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

// Load Three.js if it is not already present in the window. The extension is
// intentionally bundled for fully offline use, so it only loads the vendored
// copy shipped with this node. A shared promise is cached on window so
// multiple node instances created at the same time don't race and inject the
// <script> tag more than once.
function loadThree() {
  if (window.THREE) return Promise.resolve();
  if (!window.__histogram3dThreeLoading) {
    window.__histogram3dThreeLoading = loadScript(LOCAL_THREE_URL).catch((err) => {
      window.__histogram3dThreeLoading = null;
      throw new Error('RGBHistogram3D: bundled three.min.js is required for offline use');
    });
  }
  return window.__histogram3dThreeLoading;
}

app.registerExtension({
  name: 'Comfy.RGBHistogram3D',
  async beforeRegisterNodeDef(nodeType, nodeData, app) {
    if (nodeData.name !== 'RGBHistogram3DNode') return;

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      if (onNodeCreated) onNodeCreated.apply(this, arguments);

      // Set the default node size, but don't shrink a size the user (or a
      // loaded workflow) already set larger than the default
      if (!this.size || this.size[0] < 270 || this.size[1] < 580) {
        this.size = [270, 580];
      }

      const self = this;
      this.currentImg = null;
      this.dragging = false;
      this.lastX = 0;
      this.lastY = 0;
      this.rotX = 0.42;
      this.rotY = 0.62;
      this.camDist = 3.9;

      // Create an HTML container for the 3D scene
      const container = document.createElement('div');
      container.className = 'histogram-3d-container';
      container.style.width = '100%';
      container.style.height = '320px';
      container.style.position = 'relative';
      container.style.backgroundColor = '#050505';
      container.style.borderRadius = '8px';
      container.style.overflow = 'hidden';
      container.style.border = '1px solid rgba(255,255,255,0.08)';

      const canvas = document.createElement('canvas');
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      canvas.style.cursor = 'grab';
      container.appendChild(canvas);

      // Overlay panel for statistics
      const statsOverlay = document.createElement('div');
      statsOverlay.style.position = 'absolute';
      statsOverlay.style.bottom = '8px';
      statsOverlay.style.left = '8px';
      statsOverlay.style.pointerEvents = 'none';
      statsOverlay.style.fontFamily = 'monospace';
      statsOverlay.style.fontSize = '10px';
      statsOverlay.style.color = '#aaa';
      statsOverlay.style.background = 'rgba(0,0,0,0.75)';
      statsOverlay.style.padding = '6px 8px';
      statsOverlay.style.borderRadius = '4px';
      statsOverlay.style.border = '1px solid rgba(255,255,255,0.1)';
      statsOverlay.innerHTML = `
                <div>Unique: <span class="stat-unique">-</span></div>
                <div>Pixels: <span class="stat-pixels">-</span></div>
                <div>Peak color: <span class="stat-max">-</span></div>
            `;
      container.appendChild(statsOverlay);

      // Add the widget to the node
      this.addDOMWidget('histogram_viewport', 'HTML', container);

      // Initialize the Three.js scene
      loadThree().then(() => {
        self.initThree(canvas, container);
      });

      // Capture mouse dragging to prevent moving the whole ComfyUI canvas
      canvas.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        self.dragging = true;
        self.lastX = e.clientX;
        self.lastY = e.clientY;
        canvas.style.cursor = 'grabbing';
      });

      canvas.addEventListener('mousemove', (e) => {
        if (!self.dragging) return;
        e.stopPropagation();
        self.rotY += (e.clientX - self.lastX) * 0.008;
        self.rotX += (e.clientY - self.lastY) * 0.008;
        self.rotX = Math.max(-1.4, Math.min(1.4, self.rotX));
        self.lastX = e.clientX;
        self.lastY = e.clientY;
      });

      const onWindowMouseUp = () => {
        self.dragging = false;
        canvas.style.cursor = 'grab';
      };
      window.addEventListener('mouseup', onWindowMouseUp);
      this.onWindowMouseUp = onWindowMouseUp;

      canvas.addEventListener(
        'wheel',
        (e) => {
          e.stopPropagation();
          e.preventDefault();
          self.camDist = Math.max(1.6, Math.min(8, self.camDist + e.deltaY * 0.002));
        },
        { passive: false },
      );

      // Pause the render loop while the node is scrolled out of view or the
      // ComfyUI tab isn't visible, so idle nodes don't keep burning GPU/CPU.
      this.isVisible = true;
      const intersectionObserver = new IntersectionObserver((entries) => {
        self.isVisible = entries[entries.length - 1].isIntersecting;
      });
      intersectionObserver.observe(container);
      this.intersectionObserver = intersectionObserver;

      // Watch node size for proper resize rendering
      const resizeObserver = new ResizeObserver(() => {
        if (self.renderer && self.camera) {
          const rect = container.getBoundingClientRect();
          self.camera.aspect = rect.width / rect.height;
          self.camera.updateProjectionMatrix();
          self.renderer.setSize(rect.width, rect.height, false);
        }
      });
      resizeObserver.observe(container);
      this.resizeObserver = resizeObserver;

      // Connect ComfyUI widget changes to redraw in real time
      setTimeout(() => {
        const widgetNames = [
          'bins',
          'point_size',
          'cube_scale',
          'brightness',
          'color_mode',
          'auto_rotate',
          'show_axes',
          'show_box',
          'show_floor',
        ];
        widgetNames.forEach((name) => {
          const w = self.widgets.find((x) => x.name === name);
          if (w) {
            const originalCallback = w.callback;
            w.callback = (value, ...args) => {
              if (originalCallback) originalCallback.apply(w, [value, ...args]);
              self.updateFromWidgets();
            };
          }
        });
        self.updateFromWidgets();
      }, 150);
    };

    // Initialization method for the Three.js scene
    nodeType.prototype.initThree = function (canvas, container) {
      const rect = container.getBoundingClientRect();
      // If the container isn't laid out yet (e.g. the node was created
      // while hidden or off-screen), width/height can be 0. Falling back to
      // 1px avoids a NaN aspect ratio, which would otherwise leave the
      // camera permanently broken until something else triggers a resize.
      const initialWidth = rect.width || 1;
      const initialHeight = rect.height || 1;

      this.scene = new THREE.Scene();

      this.camera = new THREE.PerspectiveCamera(42, initialWidth / initialHeight, 0.1, 100);
      this.camera.position.set(0, 0, this.camDist);

      this.renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true });
      this.renderer.setSize(initialWidth, initialHeight, false);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

      this.ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
      this.scene.add(this.ambientLight);

      this.pointLight1 = new THREE.PointLight(0x6a8fff, 0.6, 20);
      this.pointLight1.position.set(3, 3, 3);
      this.scene.add(this.pointLight1);

      this.pointLight2 = new THREE.PointLight(0xff6a9a, 0.4, 20);
      this.pointLight2.position.set(-3, -2, -3);
      this.scene.add(this.pointLight2);

      this.targetGroup = new THREE.Group();
      this.scene.add(this.targetGroup);

      this.boxEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(2, 2, 2)),
        new THREE.LineBasicMaterial({ color: 0x505050, transparent: true, opacity: 0.5 }),
      );
      this.targetGroup.add(this.boxEdges);

      this.floorGrid = new THREE.GridHelper(2, 10, 0x333344, 0x1c1c26);
      this.floorGrid.position.y = -1;
      this.floorGrid.material.transparent = true;
      this.floorGrid.material.opacity = 0.5;
      this.targetGroup.add(this.floorGrid);

      this.axesGroup = new THREE.Group();
      const axisSpecs = [
        { color: 0xff3b3b, dir: [1, -1, -1] }, // R
        { color: 0x3bff7a, dir: [-1, 1, -1] }, // G
        { color: 0x3b9bff, dir: [-1, -1, 1] }, // B
      ];
      axisSpecs.forEach(({ color, dir }) => {
        const geo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-1, -1, -1),
          new THREE.Vector3(dir[0], dir[1], dir[2]),
        ]);
        const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 });
        this.axesGroup.add(new THREE.Line(geo, mat));

        const coneGeo = new THREE.ConeGeometry(0.03, 0.09, 10);
        const coneMat = new THREE.MeshBasicMaterial({ color });
        const cone = new THREE.Mesh(coneGeo, coneMat);
        cone.position.set(dir[0], dir[1], dir[2]);
        const dirVec = new THREE.Vector3(dir[0] - -1, dir[1] - -1, dir[2] - -1).normalize();
        cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dirVec);
        this.axesGroup.add(cone);
      });
      this.targetGroup.add(this.axesGroup);

      const self = this;
      function animate() {
        if (self.isRemoved) return;
        self.animationFrameId = requestAnimationFrame(animate);

        if (!self.isVisible) return;

        const autoRotate = self.getWidgetValue('auto_rotate');
        if (autoRotate && !self.dragging) self.rotY += 0.0016;

        self.targetGroup.rotation.x = self.rotX;
        self.targetGroup.rotation.y = self.rotY;
        self.camera.position.z = self.camDist;

        const t = Date.now() * 0.0003;
        self.pointLight1.position.set(Math.sin(t) * 3, 2, Math.cos(t) * 3);
        self.renderer.render(self.scene, self.camera);
      }
      animate();

      // If the node already executed and has an image waiting (loaded before
      // Three.js finished downloading from the CDN), build the points now.
      if (this.currentImg) {
        this.buildPoints();
      } else {
        this.updateFromWidgets();
      }
    };

    // Clean up memory when the node is removed
    nodeType.prototype.onRemoved = function () {
      this.isRemoved = true;
      if (this.animationFrameId) cancelAnimationFrame(this.animationFrameId);

      if (this.onWindowMouseUp) {
        window.removeEventListener('mouseup', this.onWindowMouseUp);
      }
      if (this.resizeObserver) {
        this.resizeObserver.disconnect();
      }
      if (this.intersectionObserver) {
        this.intersectionObserver.disconnect();
      }

      // Dispose every geometry/material this node created, not just `points`
      const disposeObject = (obj) => {
        if (!obj) return;
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      };

      if (this.points) disposeObject(this.points);
      if (this.boxEdges) disposeObject(this.boxEdges);
      if (this.floorGrid) disposeObject(this.floorGrid);
      if (this.axesGroup) {
        this.axesGroup.children.forEach(disposeObject);
      }

      if (this.renderer) this.renderer.dispose();
    };

    // Safely get a widget value
    nodeType.prototype.getWidgetValue = function (name) {
      const w = this.widgets.find((x) => x.name === name);
      return w ? w.value : null;
    };

    // Update scene settings from the widget values
    nodeType.prototype.updateFromWidgets = function () {
      if (!this.renderer) return;

      if (this.axesGroup) this.axesGroup.visible = this.getWidgetValue('show_axes');
      if (this.boxEdges) this.boxEdges.visible = this.getWidgetValue('show_box');
      if (this.floorGrid) this.floorGrid.visible = this.getWidgetValue('show_floor');

      const scale = (this.getWidgetValue('cube_scale') || 100) / 100;
      if (this.targetGroup) this.targetGroup.scale.set(scale, scale, scale);

      const brightness = (this.getWidgetValue('brightness') || 100) / 100;
      if (this.ambientLight) this.ambientLight.intensity = 0.5 * brightness;
      if (this.pointLight1) this.pointLight1.intensity = 0.6 * brightness;
      if (this.pointLight2) this.pointLight2.intensity = 0.4 * brightness;

      const bins = this.getWidgetValue('bins') || 24;
      const colorMode = (this.getWidgetValue('color_mode') || 'RGB').toLowerCase();
      const pointSize = this.getWidgetValue('point_size') || 14;

      if (this.points && this.points.material) {
        this.points.material.size = pointSize / 100;
      }

      if (this.lastBins !== bins || this.lastColorMode !== colorMode) {
        this.lastBins = bins;
        this.lastColorMode = colorMode;
        this.buildPoints();
      }
    };

    // Compute color density
    function densityColor(t) {
      const stops = [
        [0.05, 0.05, 0.2],
        [0.15, 0.35, 0.75],
        [0.2, 0.85, 0.7],
        [0.95, 0.85, 0.2],
        [0.95, 0.25, 0.25],
      ];
      const n = stops.length - 1;
      const scaled = Math.max(0, Math.min(1, t)) * n;
      const idx = Math.min(n - 1, Math.floor(scaled));
      const frac = scaled - idx;
      const a = stops[idx],
        b = stops[idx + 1];
      return [
        a[0] + (b[0] - a[0]) * frac,
        a[1] + (b[1] - a[1]) * frac,
        a[2] + (b[2] - a[2]) * frac,
      ];
    }

    // Build the 3D histogram points from the loaded image
    nodeType.prototype.buildPoints = function () {
      if (this.isRemoved || !this.currentImg || !this.renderer) return;

      const img = this.currentImg;
      const bins = this.getWidgetValue('bins') || 24;
      const colorMode = (this.getWidgetValue('color_mode') || 'RGB').toLowerCase();
      const pointSize = this.getWidgetValue('point_size') || 14;

      const sample = document.createElement('canvas');
      const targetSamplePx = Math.min(500, Math.max(260, bins * 5));
      const sw = targetSamplePx;
      const sh = Math.round((targetSamplePx * img.height) / img.width);
      sample.width = sw;
      sample.height = sh;
      const sctx = sample.getContext('2d');
      sctx.drawImage(img, 0, 0, sw, sh);
      const data = sctx.getImageData(0, 0, sw, sh).data;

      const counts = new Map();
      let totalPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = Math.min(bins - 1, Math.floor((data[i] / 256) * bins));
        const g = Math.min(bins - 1, Math.floor((data[i + 1] / 256) * bins));
        const b = Math.min(bins - 1, Math.floor((data[i + 2] / 256) * bins));
        const key = r * bins * bins + g * bins + b;
        counts.set(key, (counts.get(key) || 0) + 1);
        totalPixels++;
      }

      if (this.points) {
        this.targetGroup.remove(this.points);
        this.points.geometry.dispose();
        this.points.material.dispose();
      }

      let max = 0,
        maxKey = null;
      counts.forEach((v, k) => {
        if (v > max) {
          max = v;
          maxKey = k;
        }
      });

      const positions = [],
        colors = [];
      counts.forEach((count, key) => {
        const r = Math.floor(key / (bins * bins));
        const g = Math.floor((key % (bins * bins)) / bins);
        const b = key % bins;
        const x = (r / (bins - 1)) * 2 - 1;
        const y = (g / (bins - 1)) * 2 - 1;
        const z = (b / (bins - 1)) * 2 - 1;
        positions.push(x, y, z);

        if (colorMode === 'rgb') {
          colors.push(r / (bins - 1), g / (bins - 1), b / (bins - 1));
        } else {
          const t = Math.pow(count / max, 0.4);
          const [cr, cg, cb] = densityColor(t);
          colors.push(cr, cg, cb);
        }
      });

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));

      const mat = new THREE.PointsMaterial({
        size: pointSize / 100,
        vertexColors: true,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.92,
      });

      this.points = new THREE.Points(geo, mat);
      this.targetGroup.add(this.points);

      // Update the text statistics in the overlay
      const dom = this.widgets.find((w) => w.name === 'histogram_viewport').element;
      if (dom) {
        dom.querySelector('.stat-unique').textContent = counts.size.toLocaleString();
        dom.querySelector('.stat-pixels').textContent = totalPixels.toLocaleString();
        if (maxKey !== null) {
          const r = Math.floor(maxKey / (bins * bins));
          const g = Math.floor((maxKey % (bins * bins)) / bins);
          const b = maxKey % bins;
          const R = Math.round((r / (bins - 1)) * 255);
          const G = Math.round((g / (bins - 1)) * 255);
          const B = Math.round((b / (bins - 1)) * 255);
          dom.querySelector('.stat-max').textContent = `rgb(${R},${G},${B})`;
        }
      }
    };

    // Capture node execution and load a new image from the backend
    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      // Call the original method so the standard ComfyUI flow runs
      if (onExecuted) onExecuted.apply(this, arguments);

      // Here we read our custom key, 'histogram_data', instead of 'images'
      if (message?.histogram_data) {
        const imgInfo = message.histogram_data[0];
        const url = `/view?filename=${encodeURIComponent(imgInfo.filename)}&type=${imgInfo.type}&t=${Date.now()}`;

        const img = new Image();
        const self = this;
        img.onload = () => {
          // The node may have been deleted while this image was still
          // loading. Bail out so we don't build new THREE.js geometry into
          // a scene that onRemoved has already torn down (that geometry
          // would never get disposed, leaking GPU memory).
          if (self.isRemoved) return;
          self.currentImg = img;
          self.buildPoints();
        };
        img.onerror = () => {
          console.error('RGBHistogram3D: failed to load preview image', url);
        };
        img.src = url;
      }
    };
  },
});
