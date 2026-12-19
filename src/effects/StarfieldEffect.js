import * as THREE from 'three';
import { CONFIG } from '../config.js';

/**
 * 夜空稀疏细小星点 + 常驻流星（每 8–12 秒随机一颗，从极光方向划过，持续 0.8 秒）
 */
export class StarfieldEffect {
  constructor(initialQuality = 'high') {
    const maxCount = CONFIG.quality.tiers.high.starCount;
    const positions = new Float32Array(maxCount * 3);
    const sizes = new Float32Array(maxCount);
    const phases = new Float32Array(maxCount);
    const tints = new Float32Array(maxCount);

    for (let i = 0; i < maxCount; i += 1) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(0.06 + Math.random() * 0.94);
      const radius = 62 + Math.random() * 24;

      positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = radius * Math.cos(phi) - 3;
      positions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);

      sizes[i] = 0.4 + Math.random() * 0.72;
      phases[i] = Math.random() * Math.PI * 2;
      tints[i] = Math.random();
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geometry.setAttribute('aTint', new THREE.BufferAttribute(tints, 1));

    this.uniforms = {
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax) }
    };

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aPhase;
        attribute float aTint;
        uniform float uTime;
        uniform float uPixelRatio;
        varying float vAlpha;
        varying float vTint;

        void main() {
          vTint = aTint;
          float twinkle = 0.5 + 0.5 * sin(uTime * 1.2 + aPhase);
          vAlpha = 0.08 + 0.2 * twinkle;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * uPixelRatio * (80.0 / max(1.0, -mvPosition.z)), 0.7, 1.8);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        varying float vTint;

        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float core = smoothstep(0.5, 0.0, d);
          vec3 col = mix(vec3(0.92, 0.93, 1.0), vec3(1.0, 0.85, 0.92), vTint);
          gl_FragColor = vec4(col, core * core * vAlpha);
        }
      `
    });

    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
    this.points.renderOrder = -60;

    // 屏幕空间常驻流星（挂在 points 下，renderOrder = -47 位于极光前方、山脉与圣诞树后方）
    this._meteorUniforms = {
      uStart: { value: new THREE.Vector2(0.22, 0.14) },
      uEnd: { value: new THREE.Vector2(0.46, 0.28) },
      uProgress: { value: -1.0 },
      uAspect: { value: window.innerWidth / Math.max(1, window.innerHeight) }
    };
    this._meteorMesh = this._createMeteorMesh();
    this.points.add(this._meteorMesh);

    this._lastTime = 0;
    this._meteorDuration = 0.8;
    this._meteorElapsed = -1;
    // 首颗流星在 5–8 秒后轻盈划过，此后每 8–12 秒随机触发
    this._nextMeteorCooldown = 5.5 + Math.random() * 2.5;
    this._meteorsEnabled = false;

    this.setQuality(initialQuality);
  }

  _createMeteorMesh() {
    const geom = new THREE.PlaneGeometry(2, 2, 1, 1);
    const mat = new THREE.ShaderMaterial({
      uniforms: this._meteorUniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying vec2 vScreenUv;
        void main() {
          // vScreenUv: (0,0) 左上角 -> (1,1) 右下角
          vScreenUv = vec2(position.x * 0.5 + 0.5, 0.5 - position.y * 0.5);
          gl_Position = vec4(position.xy, 0.99945, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec2 uStart;
        uniform vec2 uEnd;
        uniform float uProgress;
        uniform float uAspect;
        varying vec2 vScreenUv;

        void main() {
          if (uProgress < 0.0 || uProgress > 1.0) discard;

          vec2 aspectScale = vec2(uAspect, 1.0);
          vec2 head = mix(uStart, uEnd, uProgress);
          vec2 dir = uEnd - uStart;
          float totalLen = max(0.001, length(dir * aspectScale));
          vec2 dirN = (dir * aspectScale) / totalLen;

          vec2 rel = (vScreenUv - head) * aspectScale;
          float along = dot(rel, dirN); // 0 为流星头，负值沿尾迹向后延伸
          float perp = abs(rel.x * (-dirN.y) + rel.y * dirN.x);

          float tailLen = 0.145 * smoothstep(0.0, 0.22, uProgress) * (1.0 - 0.35 * uProgress);
          if (along > 0.012 || along < -tailLen || perp > 0.022) discard;

          float env = smoothstep(0.0, 0.12, uProgress) * smoothstep(1.0, 0.68, uProgress);
          float tailT = clamp(-along / max(0.001, tailLen), 0.0, 1.0);
          float width = mix(0.0022, 0.0005, tailT);
          float streak = exp(-(perp * perp) / max(0.0000001, width * width)) * pow(1.0 - tailT, 1.85) * smoothstep(0.005, -0.002, along);

          float headDist = length(rel);
          float headCore = exp(-(headDist * headDist) / 0.000014);
          float headHalo = exp(-(headDist * headDist) / 0.00009) * 0.42;

          vec3 headCol = vec3(1.0, 0.98, 0.99);
          vec3 tailCol = mix(vec3(0.97, 0.89, 0.71), vec3(1.0, 0.70, 0.81), tailT);
          vec3 col = headCol * (headCore * 1.15 + headHalo) + tailCol * streak * 0.92;
          float alpha = clamp((headCore + headHalo + streak) * env, 0.0, 1.0);
          if (alpha < 0.002) discard;

          gl_FragColor = vec4(col * env, alpha);
        }
      `
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = -47;
    return mesh;
  }

  setMeteorsEnabled(enabled) {
    this._meteorsEnabled = Boolean(enabled);
    if (!this._meteorsEnabled) {
      this._meteorElapsed = -1;
      this._meteorUniforms.uProgress.value = -1.0;
      this._meteorMesh.visible = false;
    }
  }

  _spawnMeteor() {
    // 从极光区域（屏幕上方 6%–22%）向斜下方划过，左右侧随机起飞避开正中遮挡感
    const fromLeft = Math.random() < 0.5;
    const sx = fromLeft ? 0.08 + Math.random() * 0.34 : 0.58 + Math.random() * 0.34;
    const sy = 0.06 + Math.random() * 0.16;
    const dx = (fromLeft ? 1 : -1) * (0.18 + Math.random() * 0.12);
    const dy = 0.09 + Math.random() * 0.08;

    this._meteorUniforms.uStart.value.set(sx, sy);
    this._meteorUniforms.uEnd.value.set(sx + dx, sy + dy);
    this._meteorUniforms.uProgress.value = 0.0;
    this._meteorElapsed = 0.0;
    this._meteorMesh.visible = true;
  }

  resize(width, height) {
    this._meteorUniforms.uAspect.value = Math.max(1, width) / Math.max(1, height);
  }

  setQuality(tier) {
    const cfg = CONFIG.quality.tiers[tier] || CONFIG.quality.tiers.medium;
    this.activeCount = cfg.starCount;
    this.points.geometry.setDrawRange(0, this.activeCount);
  }

  update(time) {
    const dt = this._lastTime > 0 ? Math.min(0.1, Math.max(0, time - this._lastTime)) : 0;
    this._lastTime = time;
    this.uniforms.uTime.value = time;

    if (!this._meteorsEnabled || dt <= 0) return;

    if (this._meteorElapsed >= 0) {
      this._meteorElapsed += dt;
      const p = this._meteorElapsed / this._meteorDuration;
      if (p >= 1.0) {
        this._meteorElapsed = -1;
        this._meteorUniforms.uProgress.value = -1.0;
        this._meteorMesh.visible = false;
        this._nextMeteorCooldown = 8.0 + Math.random() * 4.0;
      } else {
        // 缓出疾掠质感
        this._meteorUniforms.uProgress.value = 1 - Math.pow(1 - p, 1.55);
      }
    } else {
      this._nextMeteorCooldown -= dt;
      if (this._nextMeteorCooldown <= 0) {
        this._spawnMeteor();
      }
    }
  }

  dispose() {
    this.points.geometry.dispose();
    this.points.material.dispose();
    this._meteorMesh.geometry.dispose();
    this._meteorMesh.material.dispose();
  }
}
