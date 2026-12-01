// 本文件由 GitHub 首页 bundle（landing-pages-*.js）里的模板字面量原样抽取生成，
// 不要手改——shader 里的任何一个常量都会改变 Mona 的观感。
//
// 着色器出处：
//   Ce  2D simplex noise（Ashima Arts / stegu，MIT License）
//   Ci  rgb2hsv / hsv2rgb
//   Co  基础顶点着色器
//   Cs  触手（Leg）顶点着色器：沿曲线弯曲、绕轴旋转
//   Ct  瞳孔片元着色器（次表面散射 + 描边）
//   Cn  脸部片元着色器（脸颊渐变 + 菲涅尔）
//   Cr  基础片元着色器（身体纯色 / 珍珠 / 紫色渐变）

/** Ashima Arts 的 textureless GLSL 2D simplex noise */
export const MONA_NOISE = `
//
// Description : Array and textureless GLSL 2D simplex noise function.
//      Author : Ian McEwan, Ashima Arts.
//  Maintainer : stegu
//     Lastmod : 20110822 (ijm)
//     License : Copyright (C) 2011 Ashima Arts. All rights reserved.
//               Distributed under the MIT License. See LICENSE file.
//               https://github.com/ashima/webgl-noise
//               https://github.com/stegu/webgl-noise
// 

vec3 mod289(vec3 x) {
  return x - floor(x * (1.0 / 289.0)) * 289.0;
}

vec2 mod289(vec2 x) {
  return x - floor(x * (1.0 / 289.0)) * 289.0;
}

vec3 permute(vec3 x) {
  return mod289(((x*34.0)+10.0)*x);
}

float snoise(vec2 v)
  {
  const vec4 C = vec4(0.211324865405187,  // (3.0-sqrt(3.0))/6.0
                      0.366025403784439,  // 0.5*(sqrt(3.0)-1.0)
                     -0.577350269189626,  // -1.0 + 2.0 * C.x
                      0.024390243902439); // 1.0 / 41.0
// First corner
  vec2 i  = floor(v + dot(v, C.yy) );
  vec2 x0 = v -   i + dot(i, C.xx);

// Other corners
  vec2 i1;
  //i1.x = step( x0.y, x0.x ); // x0.x > x0.y ? 1.0 : 0.0
  //i1.y = 1.0 - i1.x;
  i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  // x0 = x0 - 0.0 + 0.0 * C.xx ;
  // x1 = x0 - i1 + 1.0 * C.xx ;
  // x2 = x0 - 1.0 + 2.0 * C.xx ;
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;

// Permutations
  i = mod289(i); // Avoid truncation effects in permutation
  vec3 p = permute( permute( i.y + vec3(0.0, i1.y, 1.0 ))
		+ i.x + vec3(0.0, i1.x, 1.0 ));

  vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy), dot(x12.zw,x12.zw)), 0.0);
  m = m*m ;
  m = m*m ;

// Gradients: 41 points uniformly over a line, mapped onto a diamond.
// The ring size 17*17 = 289 is close to a multiple of 41 (41*7 = 287)

  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;

// Normalise gradients implicitly by scaling m
// Approximation of: m *= inversesqrt( a0*a0 + h*h );
  m *= 1.79284291400159 - 0.85373472095314 * ( a0*a0 + h*h );

// Compute final noise value at P
  vec3 g;
  g.x  = a0.x  * x0.x  + h.x  * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}
`;

/** rgb2hsv / hsv2rgb */
export const MONA_HSV = `
vec3 rgb2hsv(vec3 c) {
    vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
    vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));

    float d = q.x - min(q.w, q.y);
    float e = 1.0e-10;
    return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
    
vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

`;

/** 通用顶点着色器 */
export const MONA_BASE_VERT = `
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vNormal2;

varying vec3 vPosition;
varying vec3 vWorldPosition;

void main(){
  vUv = uv;
  vNormal = normal;
  vNormal2 = normalize(normalMatrix * normal);
  vPosition = position;

  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vec4 screenPos = projectionMatrix * viewMatrix * worldPos;
  vWorldPosition = worldPos.xyz;

  gl_Position = screenPos;
}
`;

/** 触手（Leg）顶点着色器 */
export const MONA_LEG_VERT = `
uniform float uTime;
uniform float uRandomScalar;
uniform float uMouseMovementAmount;
uniform float uVerticalTilt;
uniform bool uIsFront;
uniform float uIndex;

varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vNormal2;

varying vec3 vPosition;
varying vec3 vWorldPosition;

const float PI = 3.141592653589793;

mat2 rotate2D (float angle) {
  float s = sin(angle);
  float c = cos(angle);
  return mat2(c, -s, s, c);
}


vec3 center = vec3(0.0);
vec3 globalCenter = vec3(0.0);


float easeInCirc(float t) {
  return 1.0 - sqrt(1.0 - t * t);
}

float getLegProgress(float y) {
  float progress = smoothstep(0.0, 2.0, -y);
  return uIndex == 0.0 ? progress : progress * progress;
}

vec3 getCenter(float y, vec3 _center, float legProgress) {
  float phase = y * 2.0 - uTime * 2.5;

  float waveI = (uIsFront) ? 0.1 : 0.13;
  float waveI2 = waveI;

  waveI *= 1.2;

  waveI *= mix(1.0, 2.0, uMouseMovementAmount);
  waveI2 *= mix(0.0, 2.0, smoothstep(0.0, 0.2, uMouseMovementAmount));

  float waveF_z = 2.0;

  float circIndencity = 3.0;

  return _center + vec3(
    sin(-phase * 2.0) * 0.2 * waveI2 * legProgress,
    y,
    cos(phase * waveF_z) * waveI * legProgress
    -easeInCirc(y * 0.4) * waveI2 * circIndencity
  );
}

vec3 getWholeCenter(float y, float intensity) {
  return globalCenter + vec3(
    0.0,
    y,
    -easeInCirc(y * 0.6) * intensity
  );
}

float getWholeInverseSpeed(float y, float intensity) {
  float slope = intensity * y * 0.25 / sqrt(1.0 - y * y * 0.36);
  return inversesqrt(1.0 + slope * slope);
}

float getWholeCurveY(float signedLength, float intensity) {
  // Integrate dy/ds so the original Y distance becomes distance along the curve.
  const int arcLengthSteps = 32;
  float stepLength = signedLength / float(arcLengthSteps);
  float y = 0.0;
  for (int i = 0; i < arcLengthSteps; i++) {
    float midpointY = y + 0.5 * stepLength * getWholeInverseSpeed(y, intensity);
    y += stepLength * getWholeInverseSpeed(midpointY, intensity);
  }
  return y;
}

vec3 bendWhole(vec3 worldCenter, vec3 crossSectionOffset) {
  float intensity = 8.0;
  intensity *= mix(0.0, 0.8, smoothstep(0.0, 0.1, uMouseMovementAmount)) * uVerticalTilt;

  if (intensity == 0.0) return worldCenter + crossSectionOffset;

  float y = getWholeCurveY(worldCenter.y - globalCenter.y, intensity);

  vec3 distanceFromCenter = vec3(
    worldCenter.x - globalCenter.x,
    0.0,
    worldCenter.z - globalCenter.z
  );

  vec3 currentCenter = getWholeCenter(y, intensity);

  vec3 T = normalize(vec3(0.0, sqrt(1.0 - y * y * 0.25), -intensity * y * 0.25));
  vec3 B = normalize(cross(vec3(1.0, 0.0, 0.0), T));
  vec3 N = normalize(cross(T, B));

  return currentCenter
    + N * (distanceFromCenter.x + crossSectionOffset.x)
    + B * (distanceFromCenter.z + crossSectionOffset.z)
    + T * crossSectionOffset.y;
}


void main(){
  vUv = uv;
  vNormal = normal;
  vNormal2 = normalize(normalMatrix * normal);
  vPosition = position;
  vec3 pos = position;

  pos.y *= mix(1.0, 0.9, uMouseMovementAmount);

  float legProgress = getLegProgress(pos.y);

  // Offset from the original centerline
  vec3 distanceFromCenter = vec3(
    pos.x - center.x,
    0.0,
    pos.z - center.z
  );

  float eps = 0.05;

  // Deformed centerline
  vec3 prevCenter = getCenter(pos.y - eps, center, getLegProgress(pos.y - eps));
  vec3 currentCenter = getCenter(pos.y, center, legProgress);
  vec3 nextCenter = getCenter(pos.y + eps, center, getLegProgress(pos.y + eps));

  // Tangent
  vec3 T = normalize(nextCenter - prevCenter);

  // Local coordinate frame
  vec3 B = normalize(cross(vec3(1.0, 0.0, 0.0), T));
  vec3 N = normalize(cross(T, B));

  // Reconstruct the tube
  vec3 transformed = currentCenter
    + N * distanceFromCenter.x
    + B * distanceFromCenter.z;

  pos = transformed;

  pos.zy = rotate2D(0.05) * pos.zy;
  pos.xz = rotate2D(((uIndex) / 5.0) * 2.0 * PI) * pos.xz;

  currentCenter.zy = rotate2D(0.05) * currentCenter.zy;
  currentCenter.xz = rotate2D(((uIndex) / 5.0) * 2.0 * PI) * currentCenter.xz;



  // Bend the centerline, then rotate the whole cross-section without remapping its vertices individually.
  pos = bendWhole(currentCenter, pos - currentCenter);

  vec4 worldPos = modelMatrix * vec4(pos, 1.0);
  vec4 screenPos = projectionMatrix * viewMatrix * worldPos;
  vWorldPosition = worldPos.xyz;

  gl_Position = screenPos;
}
`;

/** 瞳孔片元着色器 */
export const MONA_PUPIL_FRAG = `${MONA_NOISE}
  uniform sampler2D uOutlineTexture;


  uniform vec3 uBaseColor;
  uniform vec3 uOutlineColor;
  varying vec2 vUv;
  varying vec3 vNormal2;

  void main() {
    vec2 uv = vec2(vUv.x, 1.0 - vUv.y);

    float n = snoise(uv * 1.5 + vec2(0.0, -0.5)) * 0.5 + 0.5;
    float outline = texture2D(uOutlineTexture, uv).r;
    vec3 color = mix(uBaseColor, uOutlineColor, n * n);
    color = mix(color, uOutlineColor, outline);

    vec3 baseColor = color;

    vec3 normal = normalize(vNormal2 * vec3(0.4, 1.0, 1.0));

    float light = max(0.0, dot(normal, normalize(vec3(0.0, 0.5, 1.0))));
    light = pow(light, 50.0);

    float light2 = max(0.0, dot(normalize((vNormal2) * vec3(1.0, 2.0, 2.0)), normalize(vec3(0.0, -0.5, 2.0))));
    light2 = pow(light2, 50.0);
    light = mix(light, light2, 0.3);

    // color = vec3(light2);
    color = mix(color, color * 6.0, light);

    color += light2 * baseColor * 4.0;


    color = pow(color, vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
  }
`;

/** 脸部片元着色器 */
export const MONA_FACE_FRAG = `${MONA_HSV}
uniform vec3 uBaseColor;
uniform vec4 uRectData;
uniform vec3 uColor1;
uniform vec3 uColor2;
uniform vec3 uColor3;
uniform vec3 uColor4;
uniform vec3 uLightDirection;

varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vNormal2;
varying vec3 vPosition;

float getFresnel(vec3 normal, float power) {
  vec3 viewDir = vec3(0.0, -0.5, 1.0);
  return 1.0 - pow(max(dot(viewDir, normal), 0.0), power);
}

vec3 highlightDirection = normalize(vec3(0.0, 1.0, 0.6));

void main(){
  vec3 color = vNormal2 * 0.5 + 0.5;
  color = uBaseColor;

  float fresnel = 1.0 - getFresnel(vNormal, 4.0);
  fresnel *= 0.5;

  float r = vUv.y;

  float cheak = smoothstep(0.2, 0.0, length(abs(vUv - vec2(0.5, 0.0)) - vec2(0.24, 0.7)));

  color = mix(uColor1, uColor2, smoothstep(0.1, 0.5, r));
  color = mix(color, uColor3, smoothstep(0.5, 1.0, r));
  color = mix(color, uColor4, cheak);

  float light = max(0.0, dot(normalize(uLightDirection), vNormal2));
  float highlight = max(0.0, dot(highlightDirection, vNormal2));
  highlight = pow(highlight, 10.0);

  vec3 hsv = rgb2hsv(color);
  hsv.g += mix(0.05, 0.0, light) + highlight * 0.1;
  hsv.b += mix(-0.1, 0.1, light) + highlight;
  color = hsv2rgb(hsv);

  color = pow(color, vec3(1.0/2.2));
  gl_FragColor = vec4(color, 1.0);
}
`;

/** 基础片元着色器 */
export const MONA_BASE_FRAG = `${MONA_HSV}
uniform vec3 uBaseColor;
uniform vec2 uResolution;
uniform float uTime;

varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vNormal2;
varying vec3 vPosition;
varying vec3 vWorldPosition;

float getFresnel(vec3 normal, float power) {
  vec3 viewDir = vec3(0.0, -0.5, 1.0);
  return 1.0 - pow(max(dot(viewDir, normal), 0.0), power);
}

void main(){
  vec3 color = vNormal2 * 0.5 + 0.5;
  vec2 fragCoord = gl_FragCoord.xy / uResolution;


  #if defined(MONA_COLOR_BLACK) || !defined(IS_BODY_COLOR)
    color = uBaseColor;
    color = pow(color, vec3(1.0/2.2));
  #endif


  #if defined(MONA_COLOR_PEARL) && defined(IS_BODY_COLOR)
    color = vec3(fragCoord, 1.0);
    float s = sin(fragCoord.x * 3.0 + fragCoord.y * 3.0) * 0.5 + 0.5;

    s *= s;

    vec3 yellow = vec3(250.0/255.0, 255.0/255.0, 171.0/255.0);

    color = mix(color, yellow,  s * 0.5);

    color = pow(color, vec3(1.0/2.2));
  #endif

  #if defined(MONA_COLOR_PURPLE) && defined(IS_BODY_COLOR)

    float topY = smoothstep(1.3, 3.0, vPosition.y);

    // #553ab6
    vec3 topColor1 = vec3(85.0/255.0, 58.0/255.0, 182.0/255.0);
    color = topColor1;
    // #8a90e1
    vec3 topColor2 = vec3(138.0/255.0, 144.0/255.0, 225.0/255.0);
    color = mix(color, topColor2, topY);


  float bottomY = smoothstep(-2.0, -0.2, vPosition.y);
    // bottom color #421782
    vec3 bottomColor = vec3(66.0/255.0, 23.0/255.0, 130.0/255.0);
    color = mix(bottomColor, color, bottomY);
  #endif

  gl_FragColor = vec4(color, 1.0);
}
`;
