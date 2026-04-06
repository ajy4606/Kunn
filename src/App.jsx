import React, { useState, useEffect, useRef, useMemo, Suspense } from 'react';
import { Canvas, useThree, extend, useFrame, createPortal } from '@react-three/fiber';
import { shaderMaterial, useFBO } from '@react-three/drei';
import * as THREE from 'three';

// 🚨 주의: 기존 프로젝트에 있던 blue-noise.png 경로를 맞춰주세요.
import blueNoiseUrl from './assets/blue-noise.png';
import myArtwork from './assets/B0000220copy.jpg';

// =========================================================
// 1. 작품 설정 (이곳에서 파라미터를 조절하세요)
// =========================================================
const CONFIG = {
  // 표시할 이미지 URL (웹상의 이미지 링크 또는 로컬 경로)
  imageUrl: myArtwork,
  
  // 디더링 & 컬러 설정
  levels: 4.0,              // 포스터라이즈 레벨 (계조)
  noiseDensity: 30.0,       // 노이즈 스케일 (패턴 크기)
  noiseAmount: 0.5,         // 노이즈 강도
  superposition: 0.0,       // 0: Blue Noise(확률론적), 1: Bayer(규칙적 망점)
  color1: '#111111',        // 어두운 톤 (Shadows)
  color2: '#f2f2f0',        // 밝은 톤 (Highlights)
  
  // ✨ 컨트라스트 설정 (1.0이 원본, 1.1이면 살짝 증가)
  contrast: 1,

  // Temporal Accumulation (잔상 & 노이즈 안정화 효과)
  accumulation: 0.85,       // 과거 프레임 보존율 (0.0 ~ 0.99, 높을수록 잔상 증가)
};

// =========================================================
// 2. 최적화된 셰이더
// =========================================================
const vertexShader = `
  out vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// 핵심 디더링 셰이더 (불필요한 효과 모두 제거)
const fragmentShader = `
  precision highp float;
  in vec2 vUv;
  
  uniform sampler2D uTexture;
  uniform sampler2D uBlueNoise;
  uniform float uTime;
  uniform int   uFrame;
  
  uniform float uLevels;
  uniform float uNoiseDensity;
  uniform float uNoiseAmount;
  uniform float uSuperposition;
  uniform float uContrast; // ✨ 컨트라스트 유니폼 추가
  uniform vec3  uColor1;
  uniform vec3  uColor2;
  uniform vec2  uTexelSize;

  vec2 hash2(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(p) * 43758.5453);
  }

  float getBayer(vec2 p) {
    p = floor(p);
    float b = mod(p.x, 2.0) * 8.0 + mod(p.y, 2.0) * 4.0;
    p = floor(p / 2.0);
    b += mod(p.x, 2.0) * 2.0 + mod(p.y, 2.0) * 1.0;
    return b / 16.0;
  }

  void main() {
    vec3 rawRgb = texture(uTexture, vUv).rgb;
    float luma = dot(rawRgb, vec3(0.299, 0.587, 0.114));

    // ✨ 컨트라스트 적용 로직 (0.5를 기준으로 대비 증감)
    luma = (luma - 0.5) * uContrast + 0.5;
    luma = clamp(luma, 0.0, 1.0);

    // 애니메이션을 위한 시간/프레임 기반 노이즈 오프셋
    vec2 nOff = hash2(vec2(float(uFrame) * 0.137, float(uFrame) * 0.619));
    vec2 pixelCoord = vUv / max(uTexelSize, vec2(0.00001));
    float noiseScale = uNoiseDensity * 0.1;
    vec2 bnUvBase = pixelCoord * noiseScale / 256.0;

    // Blue Noise와 Bayer Noise 혼합
    float texNoise = texture(uBlueNoise, bnUvBase + nOff).r;
    float bayerNoise = getBayer(pixelCoord * noiseScale);
    float noiseBase = mix(texNoise, bayerNoise, uSuperposition);

    // 디더링 계산
    float noisyLuma = luma + (noiseBase - 0.5) * uNoiseAmount;
    float lS = clamp(noisyLuma, 0.0, 1.0) * max(uLevels - 1.0, 1.0);
    float d = smoothstep(0.4, 0.6, fract(lS)); // Edge Softness 고정
    
    vec3 finalColor = mix(uColor1, uColor2, clamp((floor(lS) + d) / max(uLevels - 1.0, 1.0), 0.0, 1.0));

    gl_FragColor = vec4(clamp(finalColor, 0.0, 1.0), 1.0);
  }
`;

// 프레임 누적 셰이더 (TAA 로직)
const blendFragmentShader = `
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uCurrentFrame;
  uniform sampler2D uPreviousFrame;
  uniform float     uAccumulation;
  uniform bool      uIsFinalOutput;
  
  void main() {
    vec4 current  = texture(uCurrentFrame, vUv);
    vec4 previous = texture(uPreviousFrame, vUv);
    
    if (isnan(previous.r)) previous = current;
    if (isnan(current.r)) current = vec4(0.0);

    vec4 blended  = mix(current, previous, uAccumulation);
    
    // sRGB 변환 출력 (Linear to sRGB)
    if (uIsFinalOutput) {
      gl_FragColor = vec4(pow(clamp(blended.rgb, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
    } else {
      gl_FragColor = blended;
    }
  }
`;

const DitherMaterial = shaderMaterial(
  {
    uTexture: null, uBlueNoise: null,
    uTime: 0, uFrame: 0,
    uLevels: 4.0, uNoiseDensity: 30.0, uNoiseAmount: 0.5, uSuperposition: 0.0,
    uContrast: 1.1, // ✨ 초기값 세팅
    uColor1: new THREE.Color('#111111'), uColor2: new THREE.Color('#f2f2f0'),
    uTexelSize: new THREE.Vector2(0, 0)
  },
  vertexShader, fragmentShader
);
DitherMaterial.glslVersion = THREE.GLSL3;

const BlendMaterial = shaderMaterial(
  { uCurrentFrame: null, uPreviousFrame: null, uAccumulation: 0.85, uIsFinalOutput: false },
  vertexShader, blendFragmentShader
);
BlendMaterial.glslVersion = THREE.GLSL3;

extend({ DitherMaterial, BlendMaterial });

// =========================================================
// 3. 엔진 코어 (더블 버퍼링 FBO)
// =========================================================
const EngineCore = ({ texture, bNoise, aspect }) => {
  const { gl, size, camera } = useThree();

  // 화면 꽉 차게 렌더링 평면 크기 계산 (Cover 방식)
  const FOV_HEIGHT = 8.0;
  const canvasAspect = size.width / size.height;
  const planeW = aspect > canvasAspect ? FOV_HEIGHT * aspect : FOV_HEIGHT * canvasAspect;
  const planeH = aspect > canvasAspect ? FOV_HEIGHT : FOV_HEIGHT * canvasAspect / aspect;

  const renderScene = useMemo(() => new THREE.Scene(), []);
  const blendScene  = useMemo(() => new THREE.Scene(), []);
  const orthoCamera = useMemo(() => new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1), []);
  const ditherMatRef = useRef();
  const blendMatRef  = useRef();

  const fboSettings = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, type: THREE.HalfFloatType };
  const targetA    = useFBO(size.width, size.height, fboSettings);
  const targetB    = useFBO(size.width, size.height, fboSettings);
  const currentFbo = useFBO(size.width, size.height, fboSettings);
  const isTargetA  = useRef(true);
  
  const frameRef = useRef(0);
  const uTexelSize = useMemo(() => new THREE.Vector2(1 / (texture.image?.width || 1), 1 / (texture.image?.height || 1)), [texture]);

  useFrame((state) => {
    if (!ditherMatRef.current || !blendMatRef.current) return;

    frameRef.current += 1;

    // 1. 디더링 머티리얼 파라미터 업데이트
    const dm = ditherMatRef.current.uniforms;
    dm.uTime.value = state.clock.elapsedTime;
    dm.uFrame.value = frameRef.current;
    dm.uLevels.value = CONFIG.levels;
    dm.uNoiseDensity.value = CONFIG.noiseDensity;
    dm.uNoiseAmount.value = CONFIG.noiseAmount;
    dm.uSuperposition.value = CONFIG.superposition;
    dm.uContrast.value = CONFIG.contrast; // ✨ 프레임마다 컨트라스트 값 업데이트
    dm.uColor1.value.set(CONFIG.color1);
    dm.uColor2.value.set(CONFIG.color2);

    // 2. FBO 타겟 스와핑 설정
    const writeBuffer = isTargetA.current ? targetA : targetB;
    const readBuffer  = isTargetA.current ? targetB : targetA;

    // Step A: 원본 텍스처 -> 디더링 적용 후 currentFbo 에 렌더링
    gl.setRenderTarget(currentFbo);
    gl.render(renderScene, camera);

    // Step B: 현재 프레임 + 이전 프레임(readBuffer) 섞어서 writeBuffer 에 저장
    const bm = blendMatRef.current.uniforms;
    bm.uCurrentFrame.value = currentFbo.texture;
    bm.uPreviousFrame.value = readBuffer.texture;
    bm.uAccumulation.value = frameRef.current < 2 ? 0.0 : CONFIG.accumulation; // 첫 프레임 잔상 방지
    bm.uIsFinalOutput.value = false;

    gl.setRenderTarget(writeBuffer);
    gl.render(blendScene, orthoCamera);

    // Step C: 최종 결과물(writeBuffer)을 화면(null)에 출력
    bm.uCurrentFrame.value = writeBuffer.texture;
    bm.uAccumulation.value = 0.0;
    bm.uIsFinalOutput.value = true;

    gl.setRenderTarget(null);
    gl.render(blendScene, orthoCamera);
    
    isTargetA.current = !isTargetA.current;
  }, 1);

  return (
    <>
      {createPortal(
        <mesh>
          <planeGeometry args={[planeW, planeH]} />
          <ditherMaterial ref={ditherMatRef} uTexture={texture} uBlueNoise={bNoise} uTexelSize={uTexelSize} />
        </mesh>,
        renderScene
      )}
      {createPortal(
        <mesh>
          <planeGeometry args={[2, 2]} />
          <blendMaterial ref={blendMatRef} />
        </mesh>,
        blendScene
      )}
    </>
  );
};

// =========================================================
// 4. 메인 컴포넌트 & 에셋 로더
// =========================================================
export default function MidoreArtwork() {
  const [texture, setTexture] = useState(null);
  const [bNoise, setBNoise] = useState(null);

  useEffect(() => {
    // CSS로 body 리셋하여 스크롤바나 여백 없애기
    document.body.style.margin = '0';
    document.body.style.overflow = 'hidden';
    document.body.style.backgroundColor = '#000';

    const loader = new THREE.TextureLoader();
    
    // 블루 노이즈 텍스처 로드
    loader.load(blueNoiseUrl, (tex) => {
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.minFilter = tex.magFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      setBNoise(tex);
    });

    // 메인 이미지 로드
    loader.setCrossOrigin('anonymous');
    loader.load(CONFIG.imageUrl, setTexture);

    return () => {
      document.body.style.margin = '';
      document.body.style.overflow = '';
      document.body.style.backgroundColor = '';
    };
  }, []);

  const aspect = texture ? texture.image?.width / texture.image?.height || 1 : 1;

  return (
    <div style={{ width: '100vw', height: '100dvh', backgroundColor: '#000' }}>
      <Canvas
        camera={{ position: [0, 0, 10], fov: 43.6028 }}
        gl={{ antialias: false, outputColorSpace: THREE.LinearSRGBColorSpace }}
      >
        <Suspense fallback={null}>
          {texture && bNoise && <EngineCore texture={texture} bNoise={bNoise} aspect={aspect} />}
        </Suspense>
      </Canvas>
      
      {/* 로딩 표시 */}
      {(!texture || !bNoise) && (
        <div style={{
          position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
          color: '#fff', fontFamily: 'sans-serif', fontSize: '12px', letterSpacing: '0.1em'
        }}>
          LOADING...
        </div>
      )}
    </div>
  );
}