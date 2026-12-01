import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  MONA_BASE_FRAG,
  MONA_BASE_VERT,
  MONA_FACE_FRAG,
  MONA_LEG_VERT,
  MONA_PUPIL_FRAG,
} from "./shaders";

/**
 * GitHub 首页那只 Mona 猫头的 three.js 实现。
 *
 * 这份代码是照着 GitHub 首页打包产物（landing-pages-*.js）里的 Mona 场景移植的，
 * 目标是「和 GitHub 首页上那只一模一样」：
 *
 *   - 几何：官方 mona-smile-*.glb（10 个 mesh，模型本身不带材质和贴图）
 *   - 材质：运行时用自定义 ShaderMaterial 生成（见 createMaterial）
 *   - 着色器：从 bundle 的模板字面量里原样抽出来的（见 ./shaders.ts）
 *   - 交互：face 模式 —— 指针相对画布中心的偏移量驱动偏航/俯仰
 *
 * 和 GitHub 的差异只有一处是故意的：取景。
 * GitHub 用 "contain" 把整只 Mona（含 5 条触手）塞进整个画布，
 * 而这里只需要一颗猫头，所以改成按头部包围盒取景，触手被裁到画面外。
 */

// ── GitHub 里的原始常量，别乱改 ────────────────────────────────
const MODEL_URL = "/mona/mona-smile.glb";
const MODEL_SCALE = 0.015;
const CAMERA_FOV = 10;
const CAMERA_Z = 2;
/** 静止时头部前倾的角度（弧度，负数 = 略微后仰） */
const RESTING_PITCH = -0.2;
/** 俯仰方向上的「侧倾」强度，传给腿部着色器 */
const VERTICAL_TILT_STRENGTH = 2;
/** 偏航上限 30°、俯仰上限 15° */
const YAW_LIMIT = THREE.MathUtils.degToRad(30);
const PITCH_LIMIT = THREE.MathUtils.degToRad(15);
/** 指针不在作用范围内时，头部回到这个俯仰角 */
const FACE_RESTING_PITCH = THREE.MathUtils.degToRad(-8);

// ── GitHub 用的配色（都是 sRGB 十六进制） ──────────────────────
const COLOR_BODY = 0x181c27;
const COLOR_EYE = 0xdfd4ee;
const COLOR_EYELASH = 3875406;
const COLOR_PUPIL = 721951;
const COLOR_PUPIL_HIGHLIGHT = 0xffffff;
const COLOR_LEG_1 = 9461755;
const COLOR_LEG_2 = 1576487;
const COLOR_OUTLINE = 3350645;
const COLOR_FACE_1 = 0xffafc6;
const COLOR_FACE_2 = 0xe99e89;
const COLOR_FACE_3 = 0xe979a1;
const COLOR_FACE_4 = 0xf88580;

const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);

/**
 * sRGB → 线性色。
 * GitHub 那边是自己写的 Cc()，手动做这一步转换（而不是用 three 的色彩管理），
 * 因为它后面的 shader 会再手动做一次 pow(1/2.2) 的伽马编码，两边必须对齐。
 */
function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearColor(hex: number): THREE.Color {
  return new THREE.Color().setRGB(
    srgbToLinear(((hex >> 16) & 255) / 255),
    srgbToLinear(((hex >> 8) & 255) / 255),
    srgbToLinear((hex & 255) / 255),
    THREE.LinearSRGBColorSpace,
  );
}

/**
 * 1×1 的纯黑贴图，占住 shader 里的 uOutlineTexture。
 *
 * GitHub 的代码声明了这个采样器但从来没给它赋过值，实际采样结果是 0，
 * 也就是「瞳孔不描边」。这里显式给一张黑图，既保证 three 不会因为
 * uniform 缺失而报错，观感也和 GitHub 一致。
 */
function blackTexture(): THREE.DataTexture {
  const data = new Uint8Array([0, 0, 0, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

/**
 * 把只有左半边的几何体镜像一份再合并，得到左右对称的完整形状。
 * GitHub 里叫 CC()。
 */
function mirrorMerge(
  geometry: THREE.BufferGeometry,
  name: string,
): THREE.BufferGeometry {
  const mirrored = geometry.clone();
  mirrored.scale(-1, 1, 1);
  const merged = mergeGeometries([geometry, mirrored], false);
  mirrored.dispose();
  if (!merged) throw new Error(`Unable to merge geometry for ${name}`);
  return merged;
}

/** Mona 模型（GitHub 里叫 Cf）：负责把 GLB 拆成头 / 触手，并给每块网格配材质 */
class MonaModel {
  group = new THREE.Group();
  group2 = new THREE.Group();
  monaHeadGroup = new THREE.Group();
  faceAnchor = new THREE.Group();
  tentaclesGroup = new THREE.Group();

  commonUniforms: {
    uResolution: { value: THREE.Vector2 };
    uTime: { value: number };
  } = {
    uResolution: { value: new THREE.Vector2() },
    uTime: { value: 0 },
  };

  /** 5 条触手各自的时间相位 */
  legRandomScalarUniforms = [0, 0.2, 0.4, 0.6, 0.8].map((v) => ({ value: v }));

  mouseMovementUniform = { value: 0 };
  legAnimationSpeed = 0;
  verticalTiltUniform = { value: 0 };

  facingQuaternion = new THREE.Quaternion();
  verticalTiltQuaternion = new THREE.Quaternion();
  horizontalTiltQuaternion = new THREE.Quaternion();

  restingPitch = RESTING_PITCH;
  verticalTiltStrength = VERTICAL_TILT_STRENGTH;

  constructor() {
    this.group.add(this.group2);
    this.group2.add(this.monaHeadGroup);
    this.group2.add(this.tentaclesGroup);
  }

  setResolution(width: number, height: number) {
    this.commonUniforms.uResolution.value.set(width, height);
  }

  /** 按 GitHub 的规则给每个网格生成材质 */
  createMaterial(
    name: string,
    randomScalar = this.legRandomScalarUniforms[0]!,
    index = 0,
  ): THREE.ShaderMaterial {
    const defines: Record<string, number> = { MONA_COLOR_BLACK: 1 };
    if (name === "Head" || name === "Leg_2") defines.IS_BODY_COLOR = 1;

    const uniforms: Record<string, { value: unknown }> = {
      uBaseColor: { value: linearColor(COLOR_BODY) },
      uLightDirection: { value: new THREE.Vector3(0.1, 1, 1).normalize() },
      uResolution: this.commonUniforms.uResolution,
      uTime: this.commonUniforms.uTime,
    };

    switch (name) {
      case "Eye":
        uniforms.uBaseColor!.value = linearColor(COLOR_EYE);
        break;
      case "Eyelash":
        uniforms.uBaseColor!.value = linearColor(COLOR_EYELASH);
        break;
      case "Pupil_Highlight":
        uniforms.uBaseColor!.value = linearColor(COLOR_PUPIL_HIGHLIGHT);
        break;
      case "Leg_1":
        uniforms.uBaseColor!.value = linearColor(COLOR_LEG_1);
        break;
      case "Leg_2":
        uniforms.uBaseColor!.value = linearColor(COLOR_LEG_2);
        break;
      default:
        break;
    }

    switch (name) {
      case "Pupil":
        uniforms.uBaseColor!.value = linearColor(COLOR_PUPIL);
        return new THREE.ShaderMaterial({
          vertexShader: MONA_BASE_VERT,
          fragmentShader: MONA_PUPIL_FRAG,
          transparent: true,
          side: THREE.DoubleSide,
          uniforms: {
            ...uniforms,
            uOutlineColor: { value: linearColor(COLOR_OUTLINE) },
            uOutlineTexture: { value: blackTexture() },
          },
          defines,
        });
      case "Face":
      case "FaceSmile":
      case "FaceSmile2":
        return new THREE.ShaderMaterial({
          vertexShader: MONA_BASE_VERT,
          fragmentShader: MONA_FACE_FRAG,
          transparent: true,
          side: THREE.DoubleSide,
          uniforms: {
            ...uniforms,
            uColor1: { value: linearColor(COLOR_FACE_1) },
            uColor2: { value: linearColor(COLOR_FACE_2) },
            uColor3: { value: linearColor(COLOR_FACE_3) },
            uColor4: { value: linearColor(COLOR_FACE_4) },
          },
          defines,
        });
      case "Leg_1":
      case "Leg_2":
        return new THREE.ShaderMaterial({
          vertexShader: MONA_LEG_VERT,
          fragmentShader: MONA_BASE_FRAG,
          transparent: true,
          side: THREE.DoubleSide,
          uniforms: {
            ...uniforms,
            uRandomScalar: randomScalar,
            uMouseMovementAmount: this.mouseMovementUniform,
            uVerticalTilt: this.verticalTiltUniform,
            uIsFront: { value: index === 2 || index === 3 },
            uIndex: { value: index },
          },
          defines,
        });
      default:
        return new THREE.ShaderMaterial({
          vertexShader: MONA_BASE_VERT,
          fragmentShader: MONA_BASE_FRAG,
          transparent: true,
          side: THREE.DoubleSide,
          uniforms,
          defines,
        });
    }
  }

  /** 把 GLB 里的网格重新组织成「头 + 触手」两坨 */
  create(root: THREE.Object3D) {
    const eyeGroup = new THREE.Group();
    eyeGroup.name = "EyeGroup";
    this.monaHeadGroup.add(eyeGroup);

    const tentacleRoot = new THREE.Group();
    tentacleRoot.userData.isFront = false;
    this.tentaclesGroup.add(tentacleRoot);

    root.traverse((obj) => {
      if (obj.name === "MonaHead") {
        this.monaHeadGroup.position.copy(obj.position);
      }
      if (!(obj instanceof THREE.Mesh)) return;

      const geometry = obj.geometry;
      const material = this.createMaterial(
        obj.name,
        this.legRandomScalarUniforms[0]!,
      );
      let mesh: THREE.Mesh | undefined;

      switch (obj.name) {
        case "Pupil_Highlight": {
          mesh = new THREE.Mesh(geometry, material);
          mesh.position.copy(obj.position);
          mesh.rotation.copy(obj.rotation);
          this.monaHeadGroup.add(mesh);
          break;
        }
        case "Eye":
        case "Eyelash":
        case "Pupil": {
          mesh = new THREE.Mesh(geometry, material);
          mesh.position.copy(obj.position);
          mesh.rotation.copy(obj.rotation);
          mesh.name = obj.name;
          eyeGroup.add(mesh);
          break;
        }
        case "Nose":
        case "Mouth":
        case "Head":
        case "Face":
        case "FaceSmile":
        case "FaceSmile2": {
          const merged = mirrorMerge(geometry, obj.name);
          mesh = new THREE.Mesh(merged, material);
          mesh.position.copy(obj.position);
          mesh.rotation.copy(obj.rotation);
          mesh.name = obj.name;
          this.monaHeadGroup.add(mesh);
          if (
            obj.name === "Face" ||
            obj.name === "FaceSmile" ||
            obj.name === "FaceSmile2"
          ) {
            // 脸的正中心，作为「视线起点」的锚点
            merged.computeBoundingBox();
            if (!merged.boundingBox) {
              throw new Error(`Unable to measure geometry for ${obj.name}`);
            }
            merged.boundingBox.getCenter(this.faceAnchor.position);
            mesh.add(this.faceAnchor);
          }
          break;
        }
        case "Leg_1":
        case "Leg_2": {
          const merged = mirrorMerge(geometry, obj.name);
          mesh = new THREE.Mesh(merged, material);
          mesh.position.copy(obj.position);
          mesh.rotation.copy(obj.rotation);
          mesh.name = obj.name;
          mesh.userData.isFront = false;
          tentacleRoot.add(mesh);
          break;
        }
        default:
          // Body 等没有专属材质的网格，GitHub 那边也是直接丢弃
          break;
      }
    });

    // 整组眼睛镜像一份，得到另一只眼
    const mirroredEyes = eyeGroup.clone(true);
    mirroredEyes.name = "EyeGroup_mirrored";
    mirroredEyes.scale.set(-1, 1, 1);
    this.monaHeadGroup.add(mirroredEyes);

    // 5 条触手：第 2、3 条在前面
    for (let i = 1; i < 5; i++) {
      const clone = tentacleRoot.clone(true);
      const isFront = i === 2 || i === 3;
      const scalar = this.legRandomScalarUniforms[i]!;
      clone.userData.isFront = isFront;
      clone.traverse((child) => {
        child.userData.isFront = isFront;
        if (child instanceof THREE.Mesh) {
          child.material = this.createMaterial(child.name, scalar, i);
        }
      });
      this.tentaclesGroup.add(clone);
    }
  }

  applyRotation() {
    this.group.quaternion
      .copy(this.horizontalTiltQuaternion)
      .multiply(this.verticalTiltQuaternion)
      .multiply(this.facingQuaternion);
  }

  /** 走动动画的时间轴（face 模式下鼠标不动，所以触是不动的） */
  updateMovement(mouseAmount: number, dt: number) {
    this.mouseMovementUniform.value = mouseAmount;
    const target =
      1 - Math.pow(1 - THREE.MathUtils.clamp(mouseAmount / 0.1, 0, 1), 3);
    const k =
      1 - Math.exp(-dt * (target > this.legAnimationSpeed ? 8 : 4));
    this.legAnimationSpeed = THREE.MathUtils.lerp(
      this.legAnimationSpeed,
      target,
      k,
    );
    if (target === 0 && this.legAnimationSpeed < 0.001) {
      this.legAnimationSpeed = 0;
    }
    this.commonUniforms.uTime.value += dt * this.legAnimationSpeed;
    this.tentaclesGroup.rotation.x = 1;
  }
}

export interface MonaStageOptions {
  canvas: HTMLCanvasElement;
  /** 模型地址，默认 /mona/mona-smile.glb */
  modelUrl?: string;
  /** 指针作用半径（像素），超出后猫头回正 */
  pointerRadius?: number;
  /** 指针偏离多少像素算「完全转过去」 */
  pointerFullScale?: number;
  /**
   * 偏航/俯仰的跟随速度（指数阻尼系数，越大越跟手）。
   * GitHub 用的是 3，这里用 7 —— 3 在这个 100px 出头的小猫头上会明显发飘，
   * 偏航/俯仰的角度范围则完全沿用 GitHub 的 ±30° / ±15°。
   */
  damping?: number;
}

export class MonaStage {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private model = new MonaModel();
  private monaGroup = new THREE.Group();

  private width = 0;
  private height = 0;

  /** 当前朝向与目标朝向（0 = 正对屏幕） */
  private facingPos = new THREE.Vector2();
  private facingPosTarget = new THREE.Vector2();
  private facePitchOffset = 0;
  private hasFacePointer = false;

  private pointerRadius: number;
  private pointerFullScale: number;
  private damping: number;

  private rafId = 0;
  private lastTime = 0;
  private disposed = false;

  constructor(private options: MonaStageOptions) {
    const canvas = options.canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
    });
    this.renderer.setClearColor(0xffffff, 0);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));

    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 100);
    this.camera.position.set(0, 0, CAMERA_Z);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();

    this.monaGroup.scale.setScalar(MODEL_SCALE);
    this.monaGroup.add(this.model.group);
    this.scene.add(this.monaGroup);

    this.pointerRadius = options.pointerRadius ?? 720;
    this.pointerFullScale = options.pointerFullScale ?? 200;
    this.damping = options.damping ?? 7;
  }

  /** 加载 GLB 并把模型摆好 */
  async load(): Promise<void> {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(this.options.modelUrl ?? MODEL_URL);
    if (this.disposed) return;
    this.model.create(gltf.scene);
    this.resize();
  }

  /** 画布尺寸变化时重新取景 */
  resize() {
    const canvas = this.options.canvas;
    const width = canvas.clientWidth || 221;
    const height = canvas.clientHeight || 88;
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.setSize(width, height, false);
    this.model.setResolution(canvas.width, canvas.height);
    this.fit();
  }

  /**
   * 取景：按头部包围盒来定，让猫头正好占满画布高度。
   * 画布底部超出的一截由外层的 overflow 裁掉，就做出「躲在色条后面」的效果。
   */
  private fit() {
    // 关键：包围盒要按世界坐标算，而模型挂在缩放过的 monaGroup 下面。
    // setFromObject 默认不会往上更新父级的 matrixWorld，不先刷新就会拿到
    // 「没缩放的模型坐标」，导致相机取景差一个数量级。
    this.monaGroup.updateWorldMatrix(true, true);
    const head = new THREE.Box3().setFromObject(this.model.monaHeadGroup);
    if (head.isEmpty() || this.width === 0) return;

    const size = head.getSize(new THREE.Vector3());
    const center = head.getCenter(new THREE.Vector3());
    const distance = this.camera.position.z - center.z;

    this.camera.aspect = this.width / this.height;
    // 头部世界高度 == 视口高度
    const visibleHeight = size.y;
    this.camera.zoom =
      (2 *
        Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) *
        distance) /
      visibleHeight;
    // 让头部底边贴着画布底边
    this.camera.position.y = head.min.y + visibleHeight / 2;
    this.camera.lookAt(0, this.camera.position.y, 0);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  /** 指针移动：换算成「猫头该看哪儿」 */
  handlePointerMove(clientX: number, clientY: number) {
    const rect = this.options.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dx = clientX - (rect.left + rect.width / 2);
    const dy = clientY - (rect.top + rect.height / 2);

    if (this.pointerRadius > 0 && Math.hypot(dx, dy) > this.pointerRadius) {
      // 指针离太远就回正
      this.facingPosTarget.set(0, 0);
      this.hasFacePointer = false;
      return;
    }

    // GitHub 的映射方式：偏移量归一化到 ±0.5，偏航/俯仰再乘以 2 倍上限
    const scale = this.pointerFullScale * 2;
    this.facingPosTarget.set(
      THREE.MathUtils.clamp(dx / scale, -0.5, 0.5),
      THREE.MathUtils.clamp(-dy / scale, -0.5, 0.5),
    );
    this.hasFacePointer = true;
  }

  /** 一帧：阻尼追赶目标朝向，然后按 GitHub 的公式转脖子 */
  private update(dt: number) {
    const k = 1 - Math.exp(-this.damping * dt);
    this.facingPos.lerp(this.facingPosTarget, k);

    // 指针不在范围内时，头部回到 GitHub 的待机俯仰角
    const targetPitch = this.hasFacePointer ? 0 : FACE_RESTING_PITCH;
    this.facePitchOffset = THREE.MathUtils.lerp(
      this.facePitchOffset,
      targetPitch,
      k,
    );

    const yaw = THREE.MathUtils.clamp(
      this.facingPos.x * YAW_LIMIT * 2,
      -YAW_LIMIT,
      YAW_LIMIT,
    );
    const pitch = THREE.MathUtils.clamp(
      -this.facingPos.y * PITCH_LIMIT * 2,
      -PITCH_LIMIT,
      PITCH_LIMIT,
    );

    this.model.facingQuaternion.setFromAxisAngle(AXIS_Y, yaw);
    this.model.verticalTiltQuaternion.setFromAxisAngle(
      AXIS_X,
      this.model.restingPitch + pitch + this.facePitchOffset,
    );
    this.model.horizontalTiltQuaternion.identity();
    this.model.verticalTiltUniform.value = THREE.MathUtils.clamp(
      -this.facingPos.y * this.model.verticalTiltStrength,
      -0.1,
      0,
    );
    this.model.applyRotation();
    this.model.updateMovement(0, dt);
  }

  start() {
    if (this.rafId) return;
    this.lastTime = performance.now();
    const tick = (now: number) => {
      if (this.disposed) return;
      const dt = Math.min((now - this.lastTime) / 1000, 0.05);
      this.lastTime = now;
      this.update(dt);
      this.renderer.render(this.scene, this.camera);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    if (!this.rafId) return;
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        const materials = Array.isArray(obj.material)
          ? obj.material
          : [obj.material];
        for (const material of materials) material.dispose();
      }
    });
    this.renderer.dispose();
  }
}
