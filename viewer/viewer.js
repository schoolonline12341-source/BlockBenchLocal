// Offline Three.js Bedrock Mob Viewer (BlockBench_MCP_Guide Section 20)
// Renders Minecraft Bedrock 1.12.0 .geo.json + Box-UV PNG + 1.8.0 .animation.json
// with accurate ZYX bone pivots, nearest-neighbor pixel art filtering, orbit camera,
// animation playback, and drag-and-drop .bbmodel previewing.
(function () {
  const DEG2RAD = Math.PI / 180;

  function applyBoxUvToGeometry(boxGeo, u0, v0, w, h, d, texW, texH, mirror) {
    // Three.js BoxGeometry face order: +x (west/left), -x (east/right), +y (up), -y (down), +z (south/back), -z (north/front)
    const uvAttr = boxGeo.attributes.uv;
    const rect = (x1, y1, x2, y2, flipX) => {
      let ua = x1 / texW, ub = x2 / texW;
      if (flipX) [ua, ub] = [ub, ua];
      const va = 1 - y1 / texH;
      const vb = 1 - y2 / texH;
      return [
        [ua, va],
        [ub, va],
        [ua, vb],
        [ub, vb],
      ];
    };

    const faces = [
      rect(u0 + d + w, v0 + d, u0 + 2 * d + w, v0 + d + h, mirror), // +X
      rect(u0, v0 + d, u0 + d, v0 + d + h, mirror),                 // -X
      rect(u0 + d + w, v0 + d, u0 + d, v0, mirror),                 // +Y (up)
      rect(u0 + d + 2 * w, v0, u0 + d + w, v0 + d, mirror),         // -Y (down)
      rect(u0 + 2 * d + w, v0 + d, u0 + 2 * d + 2 * w, v0 + d + h, mirror), // +Z (south)
      rect(u0 + d, v0 + d, u0 + d + w, v0 + d + h, mirror),         // -Z (north / front)
    ];

    faces.forEach((pts, faceIdx) => {
      const base = faceIdx * 4;
      for (let i = 0; i < 4; i++) {
        uvAttr.setXY(base + i, pts[i][0], pts[i][1]);
      }
    });
    uvAttr.needsUpdate = true;
  }

  function setBedrockEuler(obj, rx, ry, rz) {
    // Bedrock degrees -> Three.js right-handed radians (ZYX intrinsic)
    obj.rotation.order = 'ZYX';
    obj.rotation.set(-rx * DEG2RAD, -ry * DEG2RAD, rz * DEG2RAD);
  }

  function sampleChannel(channelObj, t, animLen, loop) {
    if (!channelObj) return [0, 0, 0];
    if (Array.isArray(channelObj)) return channelObj.map((v) => Number(v) || 0);
    const keys = Object.keys(channelObj)
      .map((k) => ({ t: parseFloat(k), v: channelObj[k] }))
      .filter((k) => !Number.isNaN(k.t))
      .sort((a, b) => a.t - b.t);
    if (!keys.length) return [0, 0, 0];
    const getVec = (entry) => {
      const raw = Array.isArray(entry) ? entry : (entry?.post || entry?.pre || [0, 0, 0]);
      return raw.map((x) => Number(x) || 0);
    };
    const localT = loop && animLen > 0 ? (t % animLen) : Math.min(t, animLen || t);
    if (localT <= keys[0].t) return getVec(keys[0].v);
    if (localT >= keys[keys.length - 1].t) return getVec(keys[keys.length - 1].v);
    for (let i = 0; i < keys.length - 1; i++) {
      const a = keys[i], b = keys[i + 1];
      if (localT >= a.t && localT <= b.t) {
        const alpha = b.t === a.t ? 0 : (localT - a.t) / (b.t - a.t);
        const va = getVec(a.v), vb = getVec(b.v);
        return [
          va[0] + (vb[0] - va[0]) * alpha,
          va[1] + (vb[1] - va[1]) * alpha,
          va[2] + (vb[2] - va[2]) * alpha,
        ];
      }
    }
    return [0, 0, 0];
  }

  window.initBlockBenchMobViewer = function initBlockBenchMobViewer(container, mobsCatalog) {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x111622);

    const camera = new THREE.PerspectiveCamera(42, container.clientWidth / Math.max(1, container.clientHeight), 0.1, 1000);
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(renderer.domElement);

    const ambient = new THREE.AmbientLight(0xffffff, 0.72);
    scene.add(ambient);
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.68);
    keyLight.position.set(35, 65, -45);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x88ccff, 0.28);
    rimLight.position.set(-40, 25, 45);
    scene.add(rimLight);

    const grid = new THREE.GridHelper(64, 16, 0x3b4d6b, 0x222c3d);
    scene.add(grid);

    // Lightweight orbit controls (zero external OrbitControls script required!)
    let yaw = 0.55, pitch = 0.35, radius = 56;
    const target = new THREE.Vector3(0, 14, 0);
    let dragging = false, lastX = 0, lastY = 0;

    function updateCamera() {
      pitch = Math.max(-1.4, Math.min(1.4, pitch));
      radius = Math.max(12, Math.min(220, radius));
      camera.position.set(
        target.x + radius * Math.cos(pitch) * Math.sin(yaw),
        target.y + radius * Math.sin(pitch),
        target.z - radius * Math.cos(pitch) * Math.cos(yaw),
      );
      camera.lookAt(target);
    }
    updateCamera();

    renderer.domElement.addEventListener('pointerdown', (e) => {
      dragging = true; lastX = e.clientX; lastY = e.clientY;
      renderer.domElement.setPointerCapture(e.pointerId);
    });
    renderer.domElement.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      yaw += (e.clientX - lastX) * 0.01;
      pitch += (e.clientY - lastY) * 0.01;
      lastX = e.clientX; lastY = e.clientY;
      updateCamera();
    });
    renderer.domElement.addEventListener('pointerup', () => { dragging = false; });
    renderer.domElement.addEventListener('wheel', (e) => {
      e.preventDefault();
      radius *= e.deltaY > 0 ? 1.08 : 0.92;
      updateCamera();
    }, { passive: false });

    window.addEventListener('resize', () => {
      camera.aspect = container.clientWidth / Math.max(1, container.clientHeight);
      camera.updateProjectionMatrix();
      renderer.setSize(container.clientWidth, container.clientHeight);
    });

    let activeRoot = null;
    let activeBones = {};
    let activeAnimations = {};
    let currentClipName = '';
    let playing = true;
    let autoSpin = false;
    let wireframe = false;
    let speed = 1.0;
    let clockTime = 0;
    let lastFrameTs = performance.now();

    function loadMobEntry(entry) {
      if (activeRoot) {
        scene.remove(activeRoot);
        activeRoot = null;
      }
      activeBones = {};
      activeAnimations = entry.animation?.animations || {};
      currentClipName = Object.keys(activeAnimations)[0] || '';
      clockTime = 0;

      const geoEntry = entry.geo['minecraft:geometry'][0];
      const texW = geoEntry.description.texture_width || 64;
      const texH = geoEntry.description.texture_height || 64;

      const img = new Image();
      img.src = entry.textureDataUrl;
      const tex = new THREE.Texture(img);
      img.onload = () => { tex.needsUpdate = true; };
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;

      const material = new THREE.MeshLambertMaterial({
        map: tex,
        transparent: true,
        alphaTest: 0.05,
        wireframe,
      });

      const modelRoot = new THREE.Group();
      const boneMap = {};

      for (const bone of geoEntry.bones || []) {
        const pivot = bone.pivot || [0, 0, 0];
        const pivotGroup = new THREE.Group();
        pivotGroup.name = bone.name;
        const restRot = bone.rotation || [0, 0, 0];
        boneMap[bone.name] = {
          spec: bone,
          group: pivotGroup,
          pivot: pivot.slice(),
          restRot: restRot.slice(),
          material,
        };
      }

      // Parent bone hierarchy with accurate relative pivot offsets
      for (const bone of geoEntry.bones || []) {
        const item = boneMap[bone.name];
        const parentItem = bone.parent && boneMap[bone.parent];
        if (parentItem) {
          item.group.position.set(
            item.pivot[0] - parentItem.pivot[0],
            item.pivot[1] - parentItem.pivot[1],
            item.pivot[2] - parentItem.pivot[2],
          );
          parentItem.group.add(item.group);
        } else {
          item.group.position.set(item.pivot[0], item.pivot[1], item.pivot[2]);
          modelRoot.add(item.group);
        }
        item.restPos = item.group.position.clone();
        setBedrockEuler(item.group, item.restRot[0], item.restRot[1], item.restRot[2]);

        for (const cube of bone.cubes || []) {
          const origin = cube.origin || [0, 0, 0];
          const size = cube.size || [1, 1, 1];
          const inf = cube.inflate || 0;
          const gw = Math.max(0.001, size[0] + inf * 2);
          const gh = Math.max(0.001, size[1] + inf * 2);
          const gd = Math.max(0.001, size[2] + inf * 2);

          const boxGeo = new THREE.BoxGeometry(gw, gh, gd);
          const uv = Array.isArray(cube.uv) ? cube.uv : [0, 0];
          applyBoxUvToGeometry(
            boxGeo,
            uv[0],
            uv[1],
            Math.max(1, Math.round(size[0])),
            Math.max(1, Math.round(size[1])),
            Math.max(1, Math.round(size[2])),
            texW,
            texH,
            !!cube.mirror || !!bone.mirror,
          );

          const mesh = new THREE.Mesh(boxGeo, material);
          const center = [
            origin[0] + size[0] / 2,
            origin[1] + size[1] / 2,
            origin[2] + size[2] / 2,
          ];

          if (cube.rotation) {
            const cPivot = cube.pivot || center;
            const cGroup = new THREE.Group();
            cGroup.position.set(
              cPivot[0] - item.pivot[0],
              cPivot[1] - item.pivot[1],
              cPivot[2] - item.pivot[2],
            );
            setBedrockEuler(cGroup, cube.rotation[0], cube.rotation[1], cube.rotation[2]);
            mesh.position.set(center[0] - cPivot[0], center[1] - cPivot[1], center[2] - cPivot[2]);
            cGroup.add(mesh);
            item.group.add(cGroup);
          } else {
            mesh.position.set(
              center[0] - item.pivot[0],
              center[1] - item.pivot[1],
              center[2] - item.pivot[2],
            );
            item.group.add(mesh);
          }
        }
      }

      activeRoot = modelRoot;
      activeBones = boneMap;
      scene.add(modelRoot);

      const h = (geoEntry.description.visible_bounds_height || 2) * 8;
      target.set(0, Math.max(8, Math.min(24, h * 0.65)), 0);
      updateCamera();
      return Object.keys(activeAnimations);
    }

    function applyAnimationFrame(t) {
      const clip = activeAnimations[currentClipName];
      for (const bname of Object.keys(activeBones)) {
        const b = activeBones[bname];
        const bAnim = clip?.bones?.[bname];
        const len = clip?.animation_length || 1.0;
        const loop = clip?.loop !== false;
        const dRot = bAnim?.rotation ? sampleChannel(bAnim.rotation, t, len, loop) : [0, 0, 0];
        const dPos = bAnim?.position ? sampleChannel(bAnim.position, t, len, loop) : [0, 0, 0];
        const dScale = bAnim?.scale ? sampleChannel(bAnim.scale, t, len, loop) : [1, 1, 1];

        setBedrockEuler(b.group, b.restRot[0] + dRot[0], b.restRot[1] + dRot[1], b.restRot[2] + dRot[2]);
        b.group.position.set(b.restPos.x + dPos[0], b.restPos.y + dPos[1], b.restPos.z + dPos[2]);
        b.group.scale.set(dScale[0], dScale[1], dScale[2]);
      }
    }

    function tick(now) {
      const dt = Math.min(0.1, (now - lastFrameTs) / 1000);
      lastFrameTs = now;
      if (playing) {
        clockTime += dt * speed;
        applyAnimationFrame(clockTime);
      }
      if (autoSpin) {
        yaw += dt * 0.65;
        updateCamera();
      }
      renderer.render(scene, camera);
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);

    return {
      mobsCatalog,
      loadMobById(id) {
        const found = mobsCatalog.find((m) => m.id === id) || mobsCatalog[0];
        return found ? loadMobEntry(found) : [];
      },
      loadCustomEntry: loadMobEntry,
      setClip(name) { currentClipName = name; clockTime = 0; applyAnimationFrame(0); },
      setPlaying(v) { playing = !!v; },
      setSpeed(v) { speed = Number(v) || 1.0; },
      setAutoSpin(v) { autoSpin = !!v; },
      setGrid(v) { grid.visible = !!v; },
      setWireframe(v) {
        wireframe = !!v;
        Object.values(activeBones).forEach((b) => { if (b.material) b.material.wireframe = wireframe; });
      },
    };
  };
})();
