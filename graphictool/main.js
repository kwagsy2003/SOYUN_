(() => {
'use strict';

// mobile.html이 main.js보다 먼저 `window.MOBILE_MODE = true;`를 심어두면
// 여기서 그 값을 읽어, 모바일 화면비에 맞춰야 하는 몇 안 되는 기본값만
// 다르게 잡는다(그 외 로직/모드 동작은 index.html과 완전히 동일 — 그래픽
// 자체는 이미 화면 짧은 변/비율 기준으로 정규화돼 있어 추가로 바꿀 게 없다).
const IS_MOBILE = typeof window !== 'undefined' && !!window.MOBILE_MODE;

// 그리드/스캔라인은 전부 "화면 픽셀" 기준 두께(px)라서, 물리적으로 작은
// 모바일 화면에서는 같은 두께가 상대적으로 훨씬 두껍고 거칠게 보인다 —
// "스캔라인이 너무 두꺼워 보이지 않게, 그리드도 좀 덜하게"(모바일에서만,
// 웹 화면은 그대로). 아래 두 배율을 각 렌더 호출부에서만 곱해 쓰고,
// params/SCANLINE_BY_MODE 등 원본 값 자체는 전혀 안 바꾼다 — 그래서 데스크톱
// (IS_MOBILE=false, 배율 1)은 지금과 완전히 동일하게 나온다.
const MOBILE_GRID_THICKNESS_SCALE = IS_MOBILE ? 0.6 : 1;
const MOBILE_GRID_BRIGHTNESS_SCALE = IS_MOBILE ? 0.8 : 1;
// "그리드 선들만 좀 단순화해줘" -- 칸을 5등분하는 짧은 눈금(축 위/바깥 격자선
// 위 둘 다, GRID_COMPOSITE_FRAG의 vTick/hTick)만 모바일에서 끈다. 길이를
// 0으로 주면 셰이더는 그대로 두고 눈금만 사라지고, 격자선 자체(가로/세로
// 전체 줄)는 평소처럼 다 남아 "단순하지만 여전히 격자"로 보인다.
const MOBILE_GRID_TICK_SCALE = IS_MOBILE ? 0 : 1;
const MOBILE_SCANLINE_SCALE = IS_MOBILE ? 0.5 : 1; // "스캔라인이 1/2정도 두께로"

function showError(msg){
  const el = document.getElementById('err');
  el.style.display = 'block';
  el.textContent = msg;
  console.error(msg);
}


// 바깥 루프는 더 이상 추출 데이터를 쓰지 않는다. 보라색 레퍼런스와 겹쳐
// 검증된 타원+봉우리 수식(LOOPS/ROTATION)으로 매 프레임이 아니라 변경 시에만
// 생성한다 (조절 패널에서 LOOPS 값이나 ROTATION을 바꾸면 rebuildRedVBOs 재호출).
const LOOPS = [
  { a: 2.675, b: 0.31,  h: 0.94,  w: 1.18, p: 2.6 }, // 가장 바깥
  { a: 2.258, b: 0.275, h: 0.90,  w: 1.06, p: 2.8 },
  { a: 1.853, b: 0.235, h: 0.885, w: 0.98, p: 3.0 },
  { a: 1.448, b: 0.19,  h: 0.875, w: 0.92, p: 3.2 }, // 가장 안쪽
];
const rotationHolder = { value: 0 }; // 0 = 레퍼런스 그림처럼 수평

// 편집 모드(E 키)에서 0 키로 되돌아갈 "지금 확정값" — 코드에 적힌 원래 LOOPS를
// 깊은 복사해서 따로 들고 있는다(localStorage에서 불러온 값으로 LOOPS 자체가
// 바뀌어도 이 기본값은 영향받지 않는다).
const LOOPS_DEFAULT = LOOPS.map(l => ({ ...l }));
const LOOPS_RANGE = { a: [0.5, 4.0], b: [0.05, 1.0], h: [0.1, 2.0], w: [0.2, 2.0], p: [0.5, 6.0] };
const LOOPS_STORAGE_KEY = 'arcmatrix_loops_v1';
function clampLoopVal(key, v){
  const [lo, hi] = LOOPS_RANGE[key];
  return Math.min(hi, Math.max(lo, v));
}
function saveLoopsToStorage(){
  try {
    localStorage.setItem(LOOPS_STORAGE_KEY, JSON.stringify(LOOPS.map(l => ({ a: l.a, b: l.b, h: l.h, w: l.w, p: l.p }))));
  } catch(e){ /* 저장 실패해도 그냥 넘어간다 */ }
}
function loadLoopsFromStorage(){
  try {
    const raw = localStorage.getItem(LOOPS_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!Array.isArray(saved)) return;
    saved.forEach((s, i) => {
      if (!LOOPS[i] || !s) return;
      ['a','b','h','w','p'].forEach(key => {
        if (typeof s[key] === 'number' && isFinite(s[key])) LOOPS[i][key] = clampLoopVal(key, s[key]);
      });
    });
  } catch(e){ /* 저장된 값이 없거나 깨져 있어도 기본값(코드에 적힌 LOOPS)으로 계속 동작 */ }
}
// 새로고침하거나 시작 페이지를 거쳐 모드로 다시 들어올 때마다 항상 코드에
// 적힌 기본값으로 새로 시작한다 — 그래서 여기서는 일부러 불러오지 않는다
// (enterMode()가 매번 LOOPS_DEFAULT로 리셋한다. 아래 저장 자체는 남겨둬도
// 해롭지 않지만 실질적으로는 더 이상 읽히지 않는다).

const canvas = document.getElementById('c');
const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
if (!gl){ showError('WebGL을 사용할 수 없습니다.'); return; }
gl.getExtension('OES_standard_derivatives'); // 카우스틱스 모드의 fwidth() 사용
// 카우스틱스 파문의 물결 시뮬레이션에 float 텍스처가 필요하다(높이가 -1~1
// 범위를 오갈 수 있어 8비트로는 정밀도가 부족). 둘 다 없으면(구형 기기 등)
// 시뮬레이션 텍스처가 그냥 0으로 남아 파문이 안 보일 뿐, 나머지는 정상 동작한다.
gl.getExtension('OES_texture_float');
gl.getExtension('OES_texture_float_linear');
gl.getExtension('WEBGL_color_buffer_float');

// ============================================================
// 글자(텍스트) 레이어용 폰트 — 이 한 줄만 바꾸면 다른 폰트 파일을 쓸 수 있다.
// FontFace API로 이 파일만 불러와서 쓰고, 다른 시스템 폰트로 대체하지 않는다
// (불러오기 실패 시 글자를 그리지 않고 화면 구석에 작게 표시만 한다).
// file://로 열면 폰트 fetch가 막히는 브라우저가 많아 로컬 서버로 열어야 한다.
// ============================================================
const FONT_FILE = "fonts/Neuropol.otf";
const TEXT_FONT_FAMILY = 'ArcMatrixTextFont';
let textFontLoaded = false;
let textFontLoadFailed = false;
const fontUnavailableEl = document.getElementById('fontUnavailable');
const textFontFace = new FontFace(TEXT_FONT_FAMILY, `url("${FONT_FILE}")`);
textFontFace.load().then(loaded => {
  document.fonts.add(loaded);
  textFontLoaded = true;
  fontUnavailableEl.style.display = 'none';
  rebuildUITexture();
  if (typeof rebuildStartTexture === 'function') rebuildStartTexture(); // 시작 페이지 글자도 같은 폰트
}).catch(() => {
  textFontLoadFailed = true;
  fontUnavailableEl.style.display = 'block';
});

// 직접 쓰는 메인 글자(더블클릭으로 입력하는 글자)만 쓰는 별도 폰트 — 배경의
// 격자/HUD 수치 폰트(위 TEXT_FONT_FAMILY)는 그대로 Neuropol을 쓰고, 이
// 폰트만 바꾼다.
const MAIN_FONT_FILE = "fonts/chintzy.ttf";
const MAIN_TEXT_FONT_FAMILY = 'ArcMatrixMainFont';
let mainTextFontLoaded = false;
let mainTextFontLoadFailed = false;
const mainTextFontFace = new FontFace(MAIN_TEXT_FONT_FAMILY, `url("${MAIN_FONT_FILE}")`);
mainTextFontFace.load().then(loaded => {
  document.fonts.add(loaded);
  mainTextFontLoaded = true;
  fontUnavailableEl.style.display = 'none';
  if (typeof rebuildTextTexture === 'function') rebuildTextTexture();
  if (typeof rebuildUITexture === 'function') rebuildUITexture();
}).catch(() => {
  mainTextFontLoadFailed = true;
  fontUnavailableEl.style.display = 'block';
});

// 메인 메뉴 전용 폰트 — 진짜 픽셀/터미널 서체(VT323, Google Fonts의 레트로
// CRT 터미널 모노스페이스 폰트). 메뉴 외 다른 곳(글자 레이어/HUD)에는 쓰지
// 않는다.
const START_FONT_FILE = "fonts/VT323-Regular.ttf";
const START_FONT_FAMILY = 'ArcMatrixStartFont';
let startFontLoaded = false;
const startFontFace = new FontFace(START_FONT_FAMILY, `url("${START_FONT_FILE}")`);
startFontFace.load().then(loaded => {
  document.fonts.add(loaded);
  startFontLoaded = true;
  if (typeof rebuildStartTexture === 'function') rebuildStartTexture();
}).catch(() => { /* 로드 실패해도 브라우저 기본 폰트로 메뉴는 계속 보인다 */ });

// 실제 모드 화면의 격자 HUD 수치·BACK 버튼도 결국 VT323(위 START_FONT_FAMILY와
// 같은 폰트 파일)을 쓰기로 해서, 별도 폰트(이전엔 Space Grotesk)를 더 로드하지
// 않고 rebuildHudTexture에서도 START_FONT_FAMILY를 그대로 재사용한다.

// ============================================================
// 기하 파라미터. 초록 원은 이전과 동일(건드리지 않음).
// 빨간 루프는 추출 데이터 대신 LOOPS 수식으로 생성하고, 조절 패널에서
// LOOPS 값과 ROTATION을 바꾸면 그때마다 rebuildRedVBOs()로 다시 만든다.
// ============================================================
const ORIGIN_PX = [748.0, 602.0];
const GREEN_RADII = [208.8, 224.9, 231.7, 250.3];
const GREEN_OUTER_R = GREEN_RADII[GREEN_RADII.length-1];
const GREEN_POINTS = 1000;

function buildCirclePoints(radius){
  const pts = [];
  for (let k=0; k<GREEN_POINTS; k++){
    const a = (k/GREEN_POINTS)*Math.PI*2;
    pts.push([ORIGIN_PX[0]+Math.cos(a)*radius, ORIGIN_PX[1]+Math.sin(a)*radius, 0.0]);
  }
  return pts;
}

// 각 점에 theta(th)를 3번째 값으로, 두께 배율을 4번째 값으로 같이 들고
// 다닌다 (끝부분 두께 계산 / 가지치기 테이퍼용). 4번째 값 생략 시 1.0(기존과 동일).
function ribbonVertices(pts){
  const n = pts.length;
  const verts = [];
  for (let idx=0; idx<=n; idx++){
    const i = idx % n;
    const iPrev = (i-1+n) % n;
    const iNext = (i+1) % n;
    const p = pts[i], pPrev = pts[iPrev], pNext = pts[iNext];
    let tx = pNext[0]-pPrev[0], ty = pNext[1]-pPrev[1];
    const tl = Math.hypot(tx,ty) || 1;
    tx/=tl; ty/=tl;
    const nx = -ty, ny = tx;
    const t = idx===n ? 1.0 : i/n;
    const theta = p[2] || 0;
    const width = p[3] === undefined ? 1.0 : p[3];
    verts.push(p[0],p[1], nx,ny, t, 1.0, theta, width);
    verts.push(p[0],p[1], nx,ny, t, -1.0, theta, width);
  }
  return new Float32Array(verts);
}

function makeVBO(data){
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  return { buf, count: data.length/8 };
}

// 바깥 루프 경로: 보라색 레퍼런스와 겹쳐서 검증된 수식 (LOOPS/ROTATION).
// th 증가 방향이 그대로 흐름 방향이 된다: th∈(0,π) 아래쪽 직선 구간은
// 오른쪽→왼쪽, th∈(π,2π) 위쪽 아치 구간은 왼쪽→오른쪽으로 자연스럽게 나온다.
const DY = 0.23;
function loopPoints(loop, R, cx, cy, rotationDeg, n = 1500){
  const { a, b, h, w, p } = loop;
  const pts = [];
  const rot = rotationDeg * Math.PI / 180;
  const cosr = Math.cos(rot), sinr = Math.sin(rot);
  for (let i = 0; i < n; i++){
    const th = (i / n) * Math.PI * 2;
    let x = a * Math.cos(th);
    let y = DY + b * Math.sin(th);
    const top = Math.pow(Math.max(0, -Math.sin(th)), 1.5);
    const bump = Math.exp(-Math.pow(Math.abs(x) / w, p));
    y -= h * bump * top;
    const xr = x * cosr - y * sinr;
    const yr = x * sinr + y * cosr;
    pts.push([cx + xr * R, cy + yr * R, th]);
  }
  return pts;
}

function generateRedPaths(){
  return LOOPS.map(loop => loopPoints(loop, GREEN_OUTER_R, ORIGIN_PX[0], ORIGIN_PX[1], rotationHolder.value));
}

let redPathPoints = generateRedPaths(); // 편집 모드 히트테스트용 — 월드 px 점 배열 캐시
let redVBOs = redPathPoints.map(loop => makeVBO(ribbonVertices(loop)));
function rebuildRedVBOs(){
  redPathPoints = generateRedPaths();
  redVBOs = redPathPoints.map(loop => makeVBO(ribbonVertices(loop)));
}

const greenVBOs = GREEN_RADII.map(r => makeVBO(ribbonVertices(buildCirclePoints(r))));

// ============================================================
// 블랙홀 루프 편집 모드 — 마우스로 직접 a/b/h/w/p 조절(E 키로 on/off).
// RIBBON_VERT의 월드→클립 변환(u_screenSpace=0 분기)을 그대로 거꾸로 계산해서
// CSS 마우스 좌표 <-> 월드 px <-> 루프 로컬(회전 풀기 전) (x,y) 사이를 오간다.
// ============================================================
function loopLocalXY(loop, th){
  const { a, b, h, w, p } = loop;
  const x = a * Math.cos(th);
  let y = DY + b * Math.sin(th);
  const top = Math.pow(Math.max(0, -Math.sin(th)), 1.5);
  const bump = Math.exp(-Math.pow(Math.abs(x) / w, p));
  y -= h * bump * top;
  return [x, y];
}
function rotateXY(x, y, rotationDeg){
  const rot = rotationDeg * Math.PI / 180;
  const cosr = Math.cos(rot), sinr = Math.sin(rot);
  return [x * cosr - y * sinr, x * sinr + y * cosr];
}
function unrotateXY(xr, yr, rotationDeg){
  const rot = rotationDeg * Math.PI / 180;
  const cosr = Math.cos(rot), sinr = Math.sin(rot);
  return [xr * cosr + yr * sinr, -xr * sinr + yr * cosr];
}
// 루프 로컬 (x,y) -> 월드 px (loopPoints의 cx+xr*R, cy+yr*R와 동일한 식).
function loopLocalToWorldPx(x, y){
  const [xr, yr] = rotateXY(x, y, rotationHolder.value);
  return [ORIGIN_PX[0] + xr * GREEN_OUTER_R, ORIGIN_PX[1] + yr * GREEN_OUTER_R];
}
// 월드 px -> 루프 로컬 (x,y) (위 식의 역변환).
function worldPxToLoopLocal(wx, wy){
  const xr = (wx - ORIGIN_PX[0]) / GREEN_OUTER_R;
  const yr = (wy - ORIGIN_PX[1]) / GREEN_OUTER_R;
  return unrotateXY(xr, yr, rotationHolder.value);
}
// 월드 px -> 화면 CSS px (RIBBON_VERT의 u_screenSpace=0 변환을 그대로 따라감).
function worldPxToScreenCss(wx, wy){
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const centeredX = wx - ORIGIN_PX[0], centeredY = wy - ORIGIN_PX[1];
  const pixelScale = params.imageScale * (1 / 720);
  const uvx = centeredX * pixelScale + params.offsetX;
  const uvy = -centeredY * pixelScale + params.offsetY;
  const minDim = Math.min(canvas.width, canvas.height);
  const clipx = uvx * (2 * minDim) / canvas.width;
  const clipy = uvy * (2 * minDim) / canvas.height;
  const deviceX = (clipx * 0.5 + 0.5) * canvas.width;
  const deviceY = (1 - (clipy * 0.5 + 0.5)) * canvas.height;
  return [deviceX / dpr, deviceY / dpr];
}
// 화면 CSS px(마우스 좌표) -> 월드 px (위 변환의 역).
function screenCssToWorldPx(cssX, cssY){
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const deviceX = cssX * dpr, deviceY = cssY * dpr;
  const minDim = Math.min(canvas.width, canvas.height);
  const clipx = (deviceX / canvas.width) * 2 - 1;
  const clipy = (1 - deviceY / canvas.height) * 2 - 1;
  const uvx = clipx * canvas.width / (2 * minDim);
  const uvy = clipy * canvas.height / (2 * minDim);
  const pixelScale = params.imageScale * (1 / 720);
  const centeredX = (uvx - params.offsetX) / pixelScale;
  const centeredY = -(uvy - params.offsetY) / pixelScale;
  return [centeredX + ORIGIN_PX[0], centeredY + ORIGIN_PX[1]];
}
function screenCssToLoopLocal(cssX, cssY){
  const [wx, wy] = screenCssToWorldPx(cssX, cssY);
  return worldPxToLoopLocal(wx, wy);
}
// 루프 로컬 x에서(|x|<=a 필요) 봉우리 활성 구간(위쪽 아치, sin(th)<0)의 th.
function thForLocalX(loop, x){
  const ratio = Math.max(-1, Math.min(1, x / loop.a));
  return Math.PI * 2 - Math.acos(ratio);
}
// 선택된 루프의 손잡이 6개를 "루프 로컬 (x,y)" 좌표로 계산해 돌려준다.
function loopHandlePoints(loop){
  const bTh = Math.PI / 2;
  const hTh = Math.PI * 1.5;
  const wRightTh = thForLocalX(loop, loop.w);
  const wLeftTh = thForLocalX(loop, -loop.w);
  return {
    aRight: { type: 'aRight', xy: loopLocalXY(loop, 0) },
    aLeft:  { type: 'aLeft',  xy: loopLocalXY(loop, Math.PI) },
    b:      { type: 'b',      xy: loopLocalXY(loop, bTh) },
    h:      { type: 'h',      xy: loopLocalXY(loop, hTh) },
    wRight: { type: 'wRight', xy: loopLocalXY(loop, wRightTh) },
    wLeft:  { type: 'wLeft',  xy: loopLocalXY(loop, wLeftTh) },
  };
}

// ============================================================
// 거품(Bubbles) 모드 — 블랙홀과 같은 렌더러를 공유한다.
// 원(안 잘린 부분)은 u_isRedLoop=0 경로(고정 두께), 경계막은 u_isRedLoop=1
// 경로(theta 기반 TIP 두께, 접점=끝에서 두꺼움)를 그대로 재사용한다.
// 정점 포맷은 기존과 동일한 7-float(pos,normal,t,cross,theta)이다.
// ============================================================
// ?mode=blackhole / bubbles / branch / caustics 로 시작 모드 지정 가능.
// 기본은 caustics(새 기능 확인이 쉽도록).
function getInitialMode(){
  try {
    const q = new URLSearchParams(window.location.search).get('mode');
    if (q === 'blackhole' || q === 'bubbles' || q === 'branch' || q === 'caustics') return q;
  } catch (e){}
  return 'blackhole'; // 시작 모드는 1번(블랙홀) — 4번(카우스틱스)으로 시작하지 않는다
}
let mode = getInitialMode(); // 'blackhole' | 'bubbles' | 'branch' | 'caustics'
// ?mode=로 직접 지정해서 들어온 게 아니면 그래픽 대신 시작 페이지(CYBER NATURE)를
// 먼저 보여준다. 숫자 키나 버튼 클릭으로 모드에 들어가면 꺼진다.
function hasExplicitModeParam(){
  try {
    const q = new URLSearchParams(window.location.search).get('mode');
    return q === 'blackhole' || q === 'bubbles' || q === 'branch' || q === 'caustics';
  } catch(e){ return false; }
}
let showStartPage = true; // 항상 메인 메뉴부터 시작한다(새로고침해도 메뉴로)

// 거품 좌표계는 블랙홀의 R단위/원점 좌표계를 전혀 쓰지 않는다 — 실제로
// 보이는 화면(CSS 픽셀, devicePixelRatio와 무관) 전체를 그대로 쓴다.
// 창 크기가 바뀌면 매 프레임 다시 읽으므로 범위가 같이 갱신된다.
function bubbleScreenSize(){
  return { w: window.innerWidth, h: window.innerHeight };
}

const bubbleParams = {
  count: 15,
  minR: 0.04,  // 화면 짧은 변에 대한 비율
  maxR: 0.14,
  bigCount: 3, // 큰 거품 개수 (나머지는 작게)
  floatSpeed: 26,
  edgePush: 220,
  overlapAmount: 0.3,
  membraneWidthRatio: 0.65,
  junctionSize: 1.8,
  satelliteCount: 3,
  dropletCount: 32,       // 아주 작은 방울 개수
  dropletMinR: 0.006,     // 화면 짧은 변에 대한 비율
  dropletMaxR: 0.025,
  dropletSpeed: 1.8,      // 떠다니는 속도 배율(일반 거품 대비)
  dropletAttract: 90,     // 큰 거품 표면으로 끌리는 힘
  dragFollow: 0.22,       // 드래그 중 커서를 따라오는 부드러움(0~1, 클수록 즉각적)
  releaseInertia: 1.0,    // 놓았을 때 관성 세기(드래그 속도 배율)
};

const MIN_GRAB_R = 20; // 거품을 잡을 수 있는 최소 반지름(px)

// 결합/분리 타이밍 — "뭉치는 세기/움직임/모이는 정도"(bubbleParams)와는 분리된
// 값이라 패널에 넣지 않고 고정했다. 결합 시작(처음 닿는 순간) 후 정확히 이
// 시간이 지나면 분리 단계로 들어가고, 분리가 끝나면 같은 쌍은 아래 쿨다운
// 동안 다시 붙지 못한다(다른 거품과는 그 사이에도 붙을 수 있음).
const BUBBLE_STICK_SECONDS = 5.0;
const BUBBLE_REBOND_COOLDOWN_MIN = 3.0;
const BUBBLE_REBOND_COOLDOWN_MAX = 4.0;
const BUBBLE_SEPARATE_PUSH = 70; // 분리 단계에서 서로 밀어내는 힘(px/s) — 결합 스프링/모이는 힘보다
                                  // 확실히 커야 실제로 떨어진다(안 그러면 밀어내자마자 다시 붙는다).

let bubbles = [];
let bonds = new Map(); // key: "i-j"(i<j, bubbles 배열 인덱스) -> { i, j, state, grow, stickTimer, ... }
let rebondCooldown = new Map(); // key: "i-j" -> 재결합까지 남은 시간(초). 분리 직후에만 채워짐.
let dragState = null; // { idx, pointerId, curX, curY, lastX, lastY, lastT, vx, vy }

function rand(a,b){ return a + Math.random()*(b-a); }
function pairKey(a,b){ return a<b ? (a+'-'+b) : (b+'-'+a); }
// 분리 중이거나 재결합 쿨다운 중인 쌍인지 — 이 사이에는 "모이는 힘"(방울의
// 큰 거품 표면 흡착)도 꺼야 분리 즉시 다시 붙지 않는다.
function isPairSeparatingOrCooling(idxA, idxB){
  const key = pairKey(idxA, idxB);
  const bond = bonds.get(key);
  if (bond && bond.state==='shrinking') return true;
  const cd = rebondCooldown.get(key);
  if (cd && cd > 0) return true;
  return false;
}

function hash11js(p){
  p = ((p*0.1031)%1+1)%1;
  p = p*(p+33.33);
  p = p*(p+p);
  return ((p)%1+1)%1;
}
function vnoise1js(x){
  const i = Math.floor(x);
  const f = x-i;
  const a = hash11js(i), b = hash11js(i+1);
  const u = f*f*(3-2*f);
  return a+(b-a)*u;
}

function initBubbles(){
  bubbles = [];
  const { w, h } = bubbleScreenSize();
  const minDim = Math.min(w, h);
  const n = bubbleParams.count;

  // 화면 전체에 고르게 흩어지도록 지터링된 격자로 시작 위치를 뽑는다.
  const cols = Math.ceil(Math.sqrt(n * w / h));
  const rows = Math.ceil(n / cols);
  const cellW = w / cols, cellH = h / rows;
  const cells = [];
  for (let r=0;r<rows;r++){ for (let c=0;c<cols;c++){ cells.push([c,r]); } }
  for (let k=cells.length-1;k>0;k--){ const j=Math.floor(Math.random()*(k+1)); [cells[k],cells[j]]=[cells[j],cells[k]]; }

  for (let i=0;i<n;i++){
    const isBig = i < bubbleParams.bigCount;
    const r = isBig
      ? rand(bubbleParams.maxR*0.75, bubbleParams.maxR) * minDim
      : rand(bubbleParams.minR, bubbleParams.minR + (bubbleParams.maxR-bubbleParams.minR)*0.45) * minDim;
    const [c, rr] = cells[i % cells.length];
    const cx = (c+0.5)*cellW + rand(-cellW*0.3, cellW*0.3);
    const cy = (rr+0.5)*cellH + rand(-cellH*0.3, cellH*0.3);
    bubbles.push({
      x: Math.min(Math.max(cx, r), w-r),
      y: Math.min(Math.max(cy, r), h-r),
      r,
      seedX: Math.random()*1000,
      seedY: Math.random()*2000+500,
      flowDir: Math.random()<0.5 ? 1 : -1,
      flowSpeedMul: rand(0.6,1.5),
      tiny: false,
      dragging: false,
      vx: 0, vy: 0,
    });
  }

  // 아주 작은 방울: 같은 bubbles 배열에 섞어 넣어 결합/드래그 로직을 그대로 공유한다.
  // 가로선 분절 띠 높이(ROW_H)의 2배보다 작으면 분절 때문에 거의 안 보이므로
  // 비율 기반 크기가 그보다 작아지면 최소 반지름을 강제한다.
  const minRadiusForRows = SCANLINE_ROW_HEIGHT * 2;
  for (let i=0;i<Math.round(bubbleParams.dropletCount);i++){
    const rRatio = rand(bubbleParams.dropletMinR, bubbleParams.dropletMaxR) * minDim;
    const r = Math.max(rRatio, minRadiusForRows);
    const x = rand(r, w-r);
    const y = rand(r, h-r);
    bubbles.push({
      x, y, r,
      seedX: Math.random()*1000,
      seedY: Math.random()*2000+500,
      flowDir: Math.random()<0.5 ? 1 : -1,
      flowSpeedMul: rand(1.3,2.0),
      tiny: true,
      dragging: false,
      vx: 0, vy: 0,
    });
  }
  bonds.clear();
  rebondCooldown.clear();
}
// 초기 호출은 params(ROW_H) 정의 뒤로 미룬다 — 아래쪽 "initBubbles(); // 최초 호출" 참고.

let lastBubbleTime = null;
function updateBubbles(timeSec){
  if (lastBubbleTime===null) lastBubbleTime = timeSec;
  const dt = Math.min(Math.max(timeSec-lastBubbleTime,0), 0.05);
  lastBubbleTime = timeSec;
  if (dt<=0) return;

  const { w, h } = bubbleScreenSize();

  for (let bi2=0; bi2<bubbles.length; bi2++){
    const b = bubbles[bi2];

    if (b.dragging && dragState){
      // 드래그 중: 평소 부유 로직 대신 커서를 스프링으로 따라간다(즉시 순간이동 아님).
      const k = 1 - Math.pow(Math.max(0, 1-bubbleParams.dragFollow), dt*60);
      b.x += (dragState.curX - b.x) * k;
      b.y += (dragState.curY - b.y) * k;
      b.x = Math.min(Math.max(b.x, 0), w);
      b.y = Math.min(Math.max(b.y, 0), h);
      continue;
    }

    const nx = vnoise1js(b.seedX + timeSec*0.08) - 0.5;
    const ny = vnoise1js(b.seedY + timeSec*0.08) - 0.5;
    const speedMul = b.tiny ? bubbleParams.dropletSpeed : 1.0;
    let fx = nx * bubbleParams.floatSpeed * speedMul;
    let fy = ny * bubbleParams.floatSpeed * speedMul;

    if (b.tiny){
      // 살짝 떨리듯: 더 빠르게 변하는 보조 노이즈를 약하게 얹는다.
      const jx = vnoise1js(b.seedX*1.7 + timeSec*0.9) - 0.5;
      const jy = vnoise1js(b.seedY*1.7 + timeSec*0.9 + 123.0) - 0.5;
      fx += jx * bubbleParams.floatSpeed * 0.8;
      fy += jy * bubbleParams.floatSpeed * 0.8;

      // 가장 가까운 '큰' 거품의 표면 쪽으로 끌리는 힘 — 사진처럼 큰 거품
      // 가장자리에 작은 방울들이 줄지어 모이는 모습을 만든다. 단, 방금
      // 분리했거나 분리 중인 상대는 제외 — 안 그러면 떼어내는 즉시 이
      // 힘이 다시 끌어당겨서 분리가 무의미해진다. 다른 큰 거품과는 평소처럼 끌린다.
      let nearest = null, nearestD = Infinity;
      for (let oi=0; oi<bubbles.length; oi++){
        const other = bubbles[oi];
        if (other===b || other.tiny) continue;
        if (isPairSeparatingOrCooling(bi2, oi)) continue;
        const d2 = Math.hypot(other.x-b.x, other.y-b.y);
        if (d2<nearestD){ nearestD=d2; nearest=other; }
      }
      if (nearest){
        const ddx=nearest.x-b.x, ddy=nearest.y-b.y;
        const dd = Math.hypot(ddx,ddy)||1;
        const targetSurfaceD = nearest.r + b.r*0.5;
        const diff = dd - targetSurfaceD;
        const pull = diff * bubbleParams.dropletAttract * 0.01;
        fx += (ddx/dd) * pull;
        fy += (ddy/dd) * pull;
      }
    }

    // 가장자리로 갈수록 부드럽게 안쪽으로 미는 힘 (딱 튕기지 않음)
    const margin = b.r;
    if (b.x < margin) fx += (margin - b.x) * (bubbleParams.edgePush/margin);
    if (b.x > w-margin) fx -= (b.x - (w-margin)) * (bubbleParams.edgePush/margin);
    if (b.y < margin) fy += (margin - b.y) * (bubbleParams.edgePush/margin);
    if (b.y > h-margin) fy -= (b.y - (h-margin)) * (bubbleParams.edgePush/margin);

    b.x += fx * dt;
    b.y += fy * dt;

    // 놓은 직후의 관성: 드래그 속도가 서서히 감쇠하며 더해진다.
    if (b.vx || b.vy){
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      const decay = Math.exp(-dt/0.6);
      b.vx *= decay; b.vy *= decay;
      if (Math.hypot(b.vx,b.vy) < 1){ b.vx = 0; b.vy = 0; }
    }

    // 안전망: 항상 화면 안에 완전히 들어오게 최종 클램프
    b.x = Math.min(Math.max(b.x, b.r), Math.max(w-b.r, b.r));
    b.y = Math.min(Math.max(b.y, b.r), Math.max(h-b.r, b.r));
  }

  // 재결합 쿨다운 진행 — 접촉 여부와 무관하게 시간이 흘러야 하므로 쌍 판정
  // 루프와 별도로, 떨어져 있는 동안에도 계속 줄어들게 한다.
  for (const [key, remain] of rebondCooldown){
    const next = remain - dt;
    if (next <= 0) rebondCooldown.delete(key);
    else rebondCooldown.set(key, next);
  }

  for (let i=0;i<bubbles.length;i++){
    for (let j=i+1;j<bubbles.length;j++){
      const bi=bubbles[i], bj=bubbles[j];
      const dx=bj.x-bi.x, dy=bj.y-bi.y;
      const d = Math.hypot(dx,dy);
      const key = i+'-'+j;
      let bond = bonds.get(key);

      if (!bond){
        // 방금 분리한 쌍은 쿨다운이 끝나기 전까지 다시 붙지 않는다(다른
        // 거품과는 이 사이에도 자유롭게 붙을 수 있다 — 이 쌍만 막는다).
        const cooling = rebondCooldown.has(key);
        if (!cooling && d < (bi.r+bj.r)*0.985){
          bonds.set(key, {
            i, j, state:'growing', grow:0,
            // "처음 닿는 순간" 한 번만 기록 — 이후 붙어있는 동안 절대 리셋하지 않는다.
            stickTimer: BUBBLE_STICK_SECONDS,
            satSeed: Math.random()*1000,
            flowDir: Math.random()<0.5?1:-1,
            flowSpeedMul: rand(0.7,1.3),
          });
        }
        continue;
      }

      // 둘 중 하나라도 지금 드래그로 잡혀 있으면 그 쌍의 타이머만 멈춘다
      // (다른 쌍의 타이머는 영향받지 않는다).
      const pairDragged = !!dragState && (bond.i===dragState.idx || bond.j===dragState.idx);

      if (bond.state==='growing'){
        bond.grow = Math.min(1, bond.grow + dt/0.4);
        if (bond.grow>=1) bond.state='stuck';
        if (!pairDragged) bond.stickTimer -= dt;
        if (bond.stickTimer<=0) bond.state='shrinking';
      } else if (bond.state==='stuck'){
        if (!pairDragged) bond.stickTimer -= dt;
        if (bond.stickTimer<=0) bond.state='shrinking';
      } else if (bond.state==='shrinking'){
        // 결합 스프링과 모이는 힘은 꺼진 채(아래 분기에서 더 이상 안 걸림),
        // 서로를 확실히 밀어내는 힘만 적용 — 완전히 떨어질 때까지 계속된다.
        bond.grow = Math.max(0, bond.grow - dt/0.6); // 막(membrane) 연출은 기존 그대로 0.6초
        const dNow2 = Math.hypot(bj.x-bi.x, bj.y-bi.y);
        const margin = Math.max(6, (bi.r+bj.r)*0.05);
        const separated = dNow2 > (bi.r+bj.r) + margin;
        if (!separated && dNow2>0.001){
          const push = BUBBLE_SEPARATE_PUSH*dt;
          const ux=(bj.x-bi.x)/dNow2, uy=(bj.y-bi.y)/dNow2;
          const iFree = !bi.dragging, jFree = !bj.dragging;
          if (iFree){ bi.x -= ux*push*0.5; bi.y -= uy*push*0.5; }
          if (jFree){ bj.x += ux*push*0.5; bj.y += uy*push*0.5; }
        }
        if (bond.grow<=0 && separated){
          bonds.delete(key);
          rebondCooldown.set(key, rand(BUBBLE_REBOND_COOLDOWN_MIN, BUBBLE_REBOND_COOLDOWN_MAX));
          continue;
        }
      }

      if (bond.state==='growing' || bond.state==='stuck'){
        const targetD = (bi.r+bj.r) * (1 - bubbleParams.overlapAmount*bond.grow);
        const dNow = Math.hypot(bj.x-bi.x, bj.y-bi.y);
        if (dNow>0.001){
          const diff = targetD - dNow;
          const corr = diff*0.07;
          const ux=(bj.x-bi.x)/dNow, uy=(bj.y-bi.y)/dNow;
          // 드래그 중인 쪽은 커서가 직접 움직이므로 보정력을 받지 않고,
          // 반대쪽이 그만큼(또는 전부) 받아서 끌려오는 덩어리처럼 따라온다.
          const iFree = !bi.dragging, jFree = !bj.dragging;
          const iShare = iFree ? (jFree ? 0.5 : 1.0) : 0.0;
          const jShare = jFree ? (iFree ? 0.5 : 1.0) : 0.0;
          bi.x -= ux*corr*iShare; bi.y -= uy*corr*iShare;
          bj.x += ux*corr*jShare; bj.y += uy*corr*jShare;
        }
      }
    }
  }
}

function circleIntersection(c1,r1,c2,r2){
  const dx=c2.x-c1.x, dy=c2.y-c1.y;
  const d = Math.hypot(dx,dy);
  if (d<1e-6 || d>r1+r2 || d<Math.abs(r1-r2)) return null;
  const a = (r1*r1-r2*r2+d*d)/(2*d);
  const h2 = r1*r1-a*a;
  if (h2<0) return null;
  const h = Math.sqrt(h2);
  const ux=dx/d, uy=dy/d;
  const midx=c1.x+a*ux, midy=c1.y+a*uy;
  const px=-uy, py=ux;
  return {
    p1:{x:midx+h*px, y:midy+h*py},
    p2:{x:midx-h*px, y:midy-h*py},
  };
}

function angleInInterval(angle, start, end){
  const TWO_PI = Math.PI*2;
  const a = (((angle-start)%TWO_PI)+TWO_PI)%TWO_PI;
  const span = (((end-start)%TWO_PI)+TWO_PI)%TWO_PI;
  return a <= span;
}

// 열린 스트립(닫힌 루프로 봉합하지 않음) 버전. 잘린 원호/경계막에 쓴다.
function ribbonVerticesOpen(pts){
  const n = pts.length;
  if (n<2) return new Float32Array(0);
  const verts = [];
  for (let i=0;i<n;i++){
    const iPrev = i>0 ? i-1 : 0;
    const iNext = i<n-1 ? i+1 : n-1;
    const p=pts[i], pPrev=pts[iPrev], pNext=pts[iNext];
    let tx=pNext.x-pPrev.x, ty=pNext.y-pPrev.y;
    const tl=Math.hypot(tx,ty)||1;
    tx/=tl; ty/=tl;
    const nx=-ty, ny=tx;
    const width = p.width===undefined ? 1.0 : p.width;
    verts.push(p.x,p.y, nx,ny, p.t, 1.0, p.theta||0, width);
    verts.push(p.x,p.y, nx,ny, p.t, -1.0, p.theta||0, width);
  }
  return new Float32Array(verts);
}

const CIRCLE_SAMPLES = 420;

function buildBubbleGeometry(){
  const hiddenByBubble = bubbles.map(()=>[]);
  const activeBonds = [];
  for (const bond of bonds.values()){
    if (bond.grow<=0.001) continue;
    const bi=bubbles[bond.i], bj=bubbles[bond.j];
    const inter = circleIntersection(bi,bi.r,bj,bj.r);
    if (!inter) continue;
    activeBonds.push({bond, bi, bj, inter});

    const angleToOther_i = Math.atan2(bj.y-bi.y, bj.x-bi.x);
    const a1_i = Math.atan2(inter.p1.y-bi.y, inter.p1.x-bi.x);
    const a2_i = Math.atan2(inter.p2.y-bi.y, inter.p2.x-bi.x);
    let hidStart=a1_i, hidEnd=a2_i;
    if (!angleInInterval(angleToOther_i, a1_i, a2_i)) { hidStart=a2_i; hidEnd=a1_i; }
    hiddenByBubble[bond.i].push([hidStart,hidEnd]);

    const angleToOther_j = Math.atan2(bi.y-bj.y, bi.x-bj.x);
    const a1_j = Math.atan2(inter.p1.y-bj.y, inter.p1.x-bj.x);
    const a2_j = Math.atan2(inter.p2.y-bj.y, inter.p2.x-bj.x);
    let hidStart2=a1_j, hidEnd2=a2_j;
    if (!angleInInterval(angleToOther_j, a1_j, a2_j)) { hidStart2=a2_j; hidEnd2=a1_j; }
    hiddenByBubble[bond.j].push([hidStart2,hidEnd2]);
  }

  const circleVBOs = [];
  const membraneVBOs = [];
  const junctionVBOs = [];
  const satelliteVBOs = [];

  bubbles.forEach((b, idx) => {
    const hidden = hiddenByBubble[idx];
    if (hidden.length===0){
      const pts=[];
      for (let k=0;k<CIRCLE_SAMPLES;k++){
        const a=(k/CIRCLE_SAMPLES)*Math.PI*2;
        pts.push([b.x+Math.cos(a)*b.r, b.y+Math.sin(a)*b.r]);
      }
      circleVBOs.push({ vbo: makeVBO(ribbonVertices(pts)), flowDir:b.flowDir, flowSpeedMul:b.flowSpeedMul, widthMul: b.tiny?0.45:1.0 });
      return;
    }
    const visible = new Array(CIRCLE_SAMPLES);
    for (let k=0;k<CIRCLE_SAMPLES;k++){
      const a = (k/CIRCLE_SAMPLES)*Math.PI*2 - Math.PI;
      let vis = true;
      for (const [hs,he] of hidden){
        if (angleInInterval(a, hs, he)){ vis=false; break; }
      }
      visible[k] = vis;
    }
    let k=0;
    while (k<CIRCLE_SAMPLES){
      if (!visible[k]){ k++; continue; }
      let start=k;
      while (k<CIRCLE_SAMPLES && visible[k]) k++;
      let end=k;
      const segPts = [];
      for (let m=start; m<end; m++){
        const a = (m/CIRCLE_SAMPLES)*Math.PI*2 - Math.PI;
        const tVal = (a + Math.PI) / (Math.PI*2);
        segPts.push({ x: b.x+Math.cos(a)*b.r, y: b.y+Math.sin(a)*b.r, t: tVal, theta: 0 });
      }
      if (segPts.length>=2){
        circleVBOs.push({ vbo: makeVBO(ribbonVerticesOpen(segPts)), flowDir:b.flowDir, flowSpeedMul:b.flowSpeedMul, widthMul: b.tiny?0.45:1.0 });
      }
      k=end;
    }
  });

  const MEMBRANE_SAMPLES = 80;
  for (const {bond,bi,bj,inter} of activeBonds){
    const rSmall = Math.min(bi.r,bj.r), rBig = Math.max(bi.r,bj.r);
    const biggerC = bi.r>=bj.r ? bi : bj;
    const p1=inter.p1, p2=inter.p2;
    const mx=(p1.x+p2.x)/2, my=(p1.y+p2.y)/2;
    const L = Math.hypot(p2.x-p1.x, p2.y-p1.y);
    const denom = Math.max(Math.abs(1/rSmall - 1/rBig), 1e-5);
    const Rm = 1/denom;
    const sagitta = Math.max(0, Rm - Math.sqrt(Math.max(0, Rm*Rm - (L*0.5)*(L*0.5))));
    let bx = biggerC.x-mx, by = biggerC.y-my;
    const bl = Math.hypot(bx,by)||1;
    bx/=bl; by/=bl;
    const ctrlX = mx + bx*sagitta*1.33;
    const ctrlY = my + by*sagitta*1.33;

    const segPts = [];
    for (let m=0;m<=MEMBRANE_SAMPLES;m++){
      const tt = m/MEMBRANE_SAMPLES;
      const omt = 1-tt;
      const x = omt*omt*p1.x + 2*omt*tt*ctrlX + tt*tt*p2.x;
      const y = omt*omt*p1.y + 2*omt*tt*ctrlY + tt*tt*p2.y;
      segPts.push({ x, y, t: tt, theta: tt*Math.PI });
    }
    const eitherTiny = bi.tiny || bj.tiny;
    const thinMul = eitherTiny ? 0.5 : 1.0;
    membraneVBOs.push({ vbo: makeVBO(ribbonVerticesOpen(segPts)), flowDir:bond.flowDir, flowSpeedMul:bond.flowSpeedMul, widthMul: thinMul });

    for (const pt of [p1,p2]){
      const jr = Math.max(2, bubbleParams.junctionSize*2.2) * (0.4+0.6*bond.grow) * (eitherTiny?0.6:1.0);
      const jPts=[];
      for (let k=0;k<=32;k++){
        const a=(k/32)*Math.PI*2;
        jPts.push({ x: pt.x+Math.cos(a)*jr, y: pt.y+Math.sin(a)*jr, t: k/32, theta:0 });
      }
      junctionVBOs.push({ vbo: makeVBO(ribbonVerticesOpen(jPts)), width: jr*2.0 });
    }

    for (let s=0;s<bubbleParams.satelliteCount;s++){
      const seed = bond.satSeed + s*7.77;
      const which = hash11js(seed)<0.5 ? p1 : p2;
      const ang = hash11js(seed+1.1)*Math.PI*2;
      const dist = rSmall*(0.12+hash11js(seed+2.2)*0.22);
      const satR = Math.max(1.5, rSmall*(0.03+hash11js(seed+3.3)*0.06));
      const cx2 = which.x+Math.cos(ang)*dist;
      const cy2 = which.y+Math.sin(ang)*dist;
      const sPts=[];
      const SR = Math.max(6, Math.round(satR*2));
      for (let k=0;k<=SR;k++){
        const a=(k/SR)*Math.PI*2;
        sPts.push({ x:cx2+Math.cos(a)*satR, y:cy2+Math.sin(a)*satR, t:k/SR, theta:0 });
      }
      satelliteVBOs.push({ vbo: makeVBO(ribbonVerticesOpen(sPts)) });
    }
  }

  return { circleVBOs, membraneVBOs, junctionVBOs, satelliteVBOs };
}

// ============================================================
// 가지치기(Branch) 모드 — 블랙홀/거품과 같은 렌더러를 공유한다.
// 좌표계는 거품과 동일한 CSS 픽셀 스크린스페이스(u_screenSpace=1)를 쓴다.
// space colonization 알고리즘: 보이지 않는 "영양분 점"을 향해 가지 끝이
// 자라면서 점을 소비한다. 점이 많은 곳은 촘촘하게, 없는 곳은 가지가 안 생긴다.
// ============================================================
// 예전엔 이 상한에 닿으면 클릭해도 더 이상 안 자랐다(실제로 겪은 버그의
// 핵심 원인). 이제는 진짜 안전판(비정상적으로 오래 켜둔 경우 대비)일 뿐이고,
// 평소에는 BRANCH_PRUNE_SOFT_CAP 근처부터 가장 오래된 가는 잔가지를 솎아내서
// 전체 개수를 그 아래로 계속 되돌리므로, 클릭하는 한 사실상 끝없이 자란다.
const BRANCH_MAX_SEGMENTS = 60000; // 진짜 안전 상한(사실상 닿을 일 없음)
const BRANCH_PRUNE_SOFT_CAP = 10000; // 이 개수를 넘으면 오래된 가는 잔가지부터 솎아내기 시작
const BRANCH_FADE_DURATION = 2.5; // 초 — 솎아낼 잔가지가 "아주 천천히" 사라지는 데 걸리는 시간
const BRANCH_T_UNIT = 140; // 뿌리부터의 누적 거리(px) -> flow t 변환 스케일
const BRANCH_CATMULL_SUBDIV = 4; // 성장 지점 사이를 매끈하게 보간하는 샘플 수

const branchParams = {
  growthSpeed: 8,           // 가속이 끝난 뒤의 안정적인 프레임당 새 가지 수 상한
  initialGrowthSpeed: 1,    // 시작 직후의 느린 성장 속도
  rampUpTime: 4.0,          // 초기 속도 -> 정상 속도로 가속되는 데 걸리는 시간(초)
  stepLen: 9,               // 성장 단위 길이(px)
  influenceRadius: 70,      // 영향 반경(px)
  killDistance: 14,         // 소비 거리(px)
  initialAttractors: 260,   // 좁은 초기 영역 안에 뿌리는 영양분 점 개수
  clumpiness: 2.1,          // 밀도 덩어리 정도(노이즈 스케일, 클수록 덩어리가 작아짐)
  seedHeightRatio: 0.29,    // 초기 성장 영역 높이(화면 높이 비율)
  seedAngleWidth: 55,       // 초기 성장 영역 폭(도) — 뿌리에서 위로 향하는 부채꼴
  attractorLifespan: 10,    // 영양분 점 수명(초) — 못 닿으면 서서히 사라짐
  longRatio: 0.2,           // 장거리형 비율
  shortRatio: 0.4,          // 단거리형 비율
  maxTurnDeg: 7.5,          // 한 단계에 꺾을 수 있는 최대 각도
  angleJitter: 0.25,        // 굽이침 정도
  energyMin: 16,            // 가지 에너지 범위(최소)
  energyMax: 130,           // 가지 에너지 범위(최대)
  growthBudgetStart: 60,    // 성장 예산 시작값
  budgetPerClick: 100,      // 클릭당 예산 증가량
  clickGuideCount: 2,       // 클릭 시 유도되는 가지 끝 개수
  clickCount: 155,          // 클릭(목표) 주변에 뿌리는 점 개수
  clickRadiusRatio: 0.06,   // 클릭 주변 영역 반경(화면비)
  rootWidth: 30,            // 뿌리 두께(px)
};

function branchScreenSize(){ return bubbleScreenSize(); } // 거품과 동일하게 재사용

function branchRand(a,b){ return a + Math.random()*(b-a); }

// ============================================================
// 카우스틱스(Caustics) 모드 — 블랙홀/거품/가지와 달리 경로 메시가 아니라
// 화면 전체를 프래그먼트 셰이더 한 번으로 계산한다(causticsProg, 풀스크린
// 삼각형). 출력 포맷(r=밝기, g=blurAmount, b=edgeSharp)은 RIBBON_FRAG와
// 맞춰서(r,g) 블룸/톤맵/트레일/스캔라인/그레인 파이프라인을 그대로 재사용한다.
// 빛 선 자체는 보로노이 경계가 아니라 실제 코스틱 원리로 만든다: 여러 파동을
// 겹친 수면 높이 h(p) → 굴절된 바닥 위치 p'=p+굴절강도×∇h → 그 사상의 야코비안
// 행렬식 역수(1/|det|)가 빛의 밀도. 빛이 접히는 곳(det≈0)이 가장 밝아서 각진
// 다각형 없이 자연스럽게 굵기가 변하는 곡선이 나온다.
// ============================================================
const causticsParams = {
  waveScale: 3.2,                // 수면 파동 크기(주파수) — 이보다 높이면 야코비안의 유한차분이
                                  // 짧아진 파장을 못 따라가서(에일리어싱) 오히려 선이 사라진다.
                                  // 선 개수는 waveCount/refraction으로 늘린다.
  waveCount: 4,                  // 겹치는 파동 레이어 개수(2~7) — 6 이상은 야코비안의
                                  // 유한차분이 못 따라가는 고주파가 섞여 선이 오히려 사라진다.
  waveSpeed: 0.6,                // 수면 파동이 변하는 속도
  warpAmount: 0.8,               // domain warp 강도(파동 자체를 불규칙하게)
  refraction: 0.4,               // 굴절 강도(수면 기울기 → 바닥 위치 변위) — 더 자주 모이도록 소폭 상향
  densityCompress: 0.02,         // 밀도 압축(선 굵기/대비) — 클수록 가늘고 강한 선만 남음
  centerBrightness: 2.0,         // 중심부(코어) 밝기 대비
  glowWidth: 1.1,                 // 발광 폭(블룸 반경 쪽으로 밀어주는 정도)
  glowIntensity: 0.91,            // 발광 강도(코어 주변에 더하는 양)
  ambientGlow: 0.29,              // 선 사이 넓은 면에 깔리는 옅은 빛의 양
  flowSpeed: 0.5,                 // 빛이 선을 따라 흐르는 속도
  // --- 파문: 진짜 GPU 물결 시뮬레이션(2D 파동방정식, ping-pong 높이 텍스처) ---
  simDamping: 0.99,               // 감쇠 — 1에 가까울수록 오래 퍼짐(실시간 1초 기준, 아래 단계 수와 무관하게 유지됨)
  simSubsteps: 3,                  // 프레임당 시뮬레이션 단계 수 — 클수록 파문이 더 빨리 퍼짐(사라지는 시간은 감쇠를 보정해서 그대로 유지)
  simScale: 3,                    // 시뮬레이션 해상도 = 화면 해상도/이 값 (클수록 저해상도/가벼움)
  clickBlobRadius: 46,            // 클릭 때 찍는 물방울 반경(px)
  clickBlobStrength: 1.4,         // 클릭 물방울 세기
  dragBlobRadius: 18,             // 드래그 중 물방울 반경(px)
  dragBlobStrength: 0.55,         // 드래그 물방울 세기
  dragRippleInterval: 30,         // 누른 채 끌 때, 이 거리(px)만큼 움직이면 물방울 하나 추가
  rippleRefraction: 34.0,         // 파문 굴절 강도 — 수면 기울기만큼 코스틱 좌표를 밀어서 빛 선을 휘고 끊는다
  rippleFocusGain: 10.0,          // 파문 곡률(라플라시안) → 집광 밝기 변환 강도
  rippleShading: 0.2,             // 입체 음영 강도(고리 한쪽은 밝게, 반대쪽은 어둡게)
  rippleLightAngle: 39,           // 입체 음영에 쓰는 빛의 방향(도, 0=오른쪽에서 반시계)
  rainbowAmount: 3.1,             // 선 가장자리 전반의 아주 약한 무지개 번짐 강도(px)
};

// 파문은 더 이상 "나이(age)를 가진 영구 목록"이 아니라, 누른/끄는 순간 수면
// 높이에 물방울을 한 번 더하는 "이벤트"다. 그 다음부터는 물결 시뮬레이션
// 자체(아래 SIM_FRAG)가 퍼짐/감쇠/간섭을 전부 계산하므로, 매 프레임 비워지는
// 아주 짧은 대기열만 있으면 된다.
const MAX_INJECT = 8;
const causticsInjectPosArr = new Float32Array(MAX_INJECT * 2); // uv(0..1), 메인 캔버스와 같은 좌표계
const causticsInjectStrengthArr = new Float32Array(MAX_INJECT);
const causticsInjectRadiusArr = new Float32Array(MAX_INJECT); // uv 단위 반경
let causticsInjectCount = 0;
let causticsLastPointer = null; // 최근 물방울을 찍은 위치 {x,y}(px)
let causticsLastSimTime = null; // 시간 기반 서브스텝 계산용(실제 초 단위)
let causticsSimAccum = 0; // 아직 다 못 돌린 시뮬레이션 시간(초)
let causticsRippleTotal = 0; // 지금까지 찍힌 파문 누적 개수 — Grid HUD 수치 표시용

function queueCausticsInjection(xPx, yPx, strength, radiusPx){
  if (causticsInjectCount >= MAX_INJECT) return; // 한 프레임에 이보다 많이 몰리는 일은 거의 없다
  causticsRippleTotal++;
  const idx = causticsInjectCount++;
  causticsInjectPosArr[idx*2] = xPx / canvas.width;
  // WebGL의 uv(gl_FragCoord 기준, SIM_FRAG/CAUSTICS_FRAG 둘 다 이렇게 읽는다)는
  // 아래가 0·위가 1인데, yPx(clientY*dpr)는 반대로 위가 0인 DOM 좌표라서 그대로
  // 나누면 위아래가 뒤집혀 반대편에 찍힌다 — 1에서 빼서 뒤집어야 맞는다.
  causticsInjectPosArr[idx*2+1] = 1.0 - (yPx / canvas.height);
  causticsInjectStrengthArr[idx] = strength;
  // 반경은 텍셀 단위로 — SIM_FRAG가 거리도 텍셀 단위(정사각형이라 등방)로 재므로
  // 단위를 맞춰야 한다. 텍셀 하나 = simScale 개의 실제 픽셀.
  causticsInjectRadiusArr[idx] = radiusPx / causticsParams.simScale;
}

// 2D 값 노이즈 (기존 1D vnoise1js를 두 축으로 섞어 덩어리진 밀도를 만든다).
function vnoise2js(x,y){
  const n1 = vnoise1js(x*1.7 + y*0.31);
  const n2 = vnoise1js(y*1.3 + x*0.71 + 91.7);
  return n1*0.6 + n2*0.4;
}

// 가지마다 "에너지"(remaining)를 다르게 받는다 — 길게/짧게/보통으로 자라다
// 멈추는 성향. energyMin~energyMax 범위에 성향별 배율을 곱해서 절대 에너지
// 양을 조절 패널에서 조정할 수 있게 한다.
function rollBranchPersonality(){
  const r = Math.random();
  let type, stepMul, branchProb, typeMul;
  if (r < branchParams.longRatio){
    type = 'long'; stepMul = branchRand(1.15,1.4); branchProb = branchRand(0.08,0.22); typeMul = branchRand(1.4,2.2);
  } else if (r < branchParams.longRatio + branchParams.shortRatio){
    type = 'short'; stepMul = branchRand(0.55,0.85); branchProb = branchRand(0.5,0.8); typeMul = branchRand(0.1,0.25);
  } else {
    type = 'normal'; stepMul = branchRand(0.85,1.15); branchProb = branchRand(0.25,0.45); typeMul = branchRand(0.7,1.3);
  }
  const life = branchRand(branchParams.energyMin, branchParams.energyMax) * typeMul;
  return {
    type,
    stepMul,
    branchProb,
    remaining: life,
    speedBias: branchRand(0.6,1.0),
    jitterPhase: Math.random()*1000,
    target: null, // 클릭으로 유도 중인 목표 지점 {x,y} | null
  };
}

// 진행 방향에 관성을 줘서, 목표/끌림 방향이 갑자기 바뀌어도 한 단계에
// maxTurnDeg 이상은 꺾지 못하게 한다 (급한 지그재그 금지, 크게 휘어 돈다).
// 목표가 없을 때도 느린 노이즈를 살짝 더해 굽이치며 자라게 한다.
function computeBranchDir(node, desiredX, desiredY){
  const dl = Math.hypot(desiredX, desiredY) || 1;
  let ddx = desiredX/dl, ddy = desiredY/dl;
  const noiseAngle = (vnoise1js(node.personality.jitterPhase + node.dist*0.02) - 0.5) * 2 * branchParams.angleJitter;
  const cosN = Math.cos(noiseAngle), sinN = Math.sin(noiseAngle);
  const nx = ddx*cosN - ddy*sinN, ny = ddx*sinN + ddy*cosN;

  const baseDir = node.dir || { x:0, y:-1 };
  const angleCurrent = Math.atan2(baseDir.y, baseDir.x);
  const angleDesired = Math.atan2(ny, nx);
  let diff = angleDesired - angleCurrent;
  diff = Math.atan2(Math.sin(diff), Math.cos(diff));
  const maxTurn = branchParams.maxTurnDeg * Math.PI/180;
  const clamped = Math.max(-maxTurn, Math.min(maxTurn, diff));
  const newAngle = angleCurrent + clamped;
  return { x: Math.cos(newAngle), y: Math.sin(newAngle) };
}

let branchAttractors = []; // {x,y,alive,source:'init'|'click',bornAt,life}
let branchNodes = [];      // {x,y,parent,children:[],dist,personality,fine,thickness}
let branchRoot = null;
let branchBudget = 0;      // 현재까지 허용된 전체 성장량(세그먼트 수) — 클릭마다 늘어난다
let branchStartTime = 0;   // 가속(초기 느린 성장) 계산 기준 시각
let branchClickMarkers = []; // {x,y,bornAt} — 클릭 위치에 잠깐 나타났다 사라지는 표시
const clickMarkerVisible = true; // 항상 켜둔다(이전엔 H 키로 토글했던 자리)

// "모바일은 세로로 보니까 가지가 세로화면 가장 밑부분부터 자라게" — 데스크톱/
// 웹(또는 모바일이라도 가로)에서는 기존 그대로(rootY=h*0.97, seedHeightRatio
// 그대로)라 전혀 안 바뀐다. 세로로 긴 모바일 화면에 그 비율을 그대로 쓰면
// 초기 성장 영역(뿌리 위 좁은 부채꼴)이 화면 아래쪽에만 몰려서 위쪽 대부분이
// 비어 보였다("중간부터 자라는 것처럼" 보인 원인) — 세로일 때만 뿌리를 진짜
// 맨 아래로 더 붙이고, 초기 성장 반경도 화면 위쪽까지 닿도록 훨씬 크게 잡는다.
const BRANCH_MOBILE_PORTRAIT_SEED_HEIGHT_RATIO = 0.85;
function branchRootPos(){
  const { w, h } = branchScreenSize();
  const isMobilePortrait = IS_MOBILE && h > w;
  return { x: w*0.5, y: isMobilePortrait ? h*0.995 : h*0.97, isMobilePortrait, w, h };
}

// 초기 영양분 점은 화면 전체가 아니라 뿌리(가운데 아래)에서 위로 좁은
// 부채꼴 영역에만 뿌린다. 그 바깥은 사용자가 클릭으로 유도해야 자란다.
function seedInitialBranchAttractors(){
  branchAttractors = [];
  const { x: rootX, y: rootY, isMobilePortrait, w, h } = branchRootPos();
  const maxDist = h * (isMobilePortrait ? BRANCH_MOBILE_PORTRAIT_SEED_HEIGHT_RATIO : branchParams.seedHeightRatio);
  const halfAngle = (branchParams.seedAngleWidth * Math.PI/180) / 2;
  const n = Math.round(branchParams.initialAttractors);
  const cell = Math.max(1, maxDist / Math.max(0.5, branchParams.clumpiness) / 6);
  const now = performance.now()/1000;
  let tries = 0;
  while (branchAttractors.length < n && tries < n*25){
    tries++;
    const dist = Math.sqrt(Math.random()) * maxDist; // 면적 기준 균등 분포
    const ang = -Math.PI/2 + branchRand(-halfAngle, halfAngle); // 위쪽 기준 부채꼴
    const x = rootX + Math.cos(ang)*dist;
    const y = rootY + Math.sin(ang)*dist;
    if (x<0 || x>w || y<0 || y>h) continue;
    const density = vnoise2js(x/cell, y/cell);
    if (Math.random() < density*0.85 + 0.08){
      const life = branchParams.attractorLifespan * branchRand(0.7,1.3);
      branchAttractors.push({ x, y, alive:true, source:'init', bornAt: now, life });
    }
  }
}

function resetBranch(){
  const { x: rootX, y: rootY } = branchRootPos();
  branchStartTime = performance.now();
  branchBudget = Math.max(2, Math.round(branchParams.growthBudgetStart));
  seedInitialBranchAttractors();
  branchRoot = {
    x: rootX, y: rootY,
    parent: null, children: [],
    dist: 0,
    dir: { x:0, y:-1 },
    personality: { type:'root', stepMul:1.0, branchProb:0.3, remaining:999999, speedBias:1.0, jitterPhase: Math.random()*1000, target:null },
    fine: false,
    thickness: 1,
  };
  branchNodes = [branchRoot];
  branchGeoCacheNodeCount = -1;
  branchGeoCache = null;
  branchGeoCacheFrameCounter = 0;
  branchStalledFrames = 0;
  branchClickMarkers = [];
  branchPruningQueue = [];
  branchPruneScanIdx = 0;
  branchPruneFrameCounter = 0;
  branchFlowerBlooms = [];
}

// ============================================================
// 가지가 메인 글자(클릭으로 만드는 글자 블록들)에 닿으면 그 자리에 작은 꽃이
// 핀다 — 한 번에 최대 3군데, 크기는 지금 떠 있는 글자 블록 중 가장 큰
// fontSize의 1/2를 넘지 않는 선에서 조금씩 다르게. 실제 글자 "획"에 닿았을
// 때만(네모난 박스 전체가 아니라) 피도록 textCanvas의 알파를 직접 찍어서 확인한다.
// ============================================================
let branchFlowerBlooms = []; // { x, y, tipDist, maxSize, bornAt, petalCount, rot, stamenCount, breathSeed, petalLenMul:[], petalWidMul:[], petalAngleJitter:[] }
const BRANCH_FLOWER_MAX_COUNT = 3;
const BRANCH_FLOWER_MIN_GAP = 36; // 같은 자리에 겹쳐 피지 않게(CSS px)
const BRANCH_FLOWER_GROW_MS = 1300; // 꽃잎이 0에서 펼쳐지는 데 걸리는 시간(1~1.5초)

// 가지 공간 좌표(screenCss와 같은 CSS px 단위)의 한 점이 실제로 그려진 글자
// 획(알파가 있는 픽셀) 위에 있는지 — 글자 박스 전체가 아니라 또렷한 글자
// 모양에 닿았을 때만 꽃이 피게 하려고 textCanvas를 직접 찍어본다.
function branchNodeTouchesMainText(cssX, cssY){
  if (typeof textHasContent !== 'function' || !textHasContent()) return false;
  if (typeof textBBoxDevice === 'undefined' || !textBBoxDevice) return false;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const px = cssX * dpr, py = cssY * dpr;
  if (px < textBBoxDevice.left || px > textBBoxDevice.right || py < textBBoxDevice.top || py > textBBoxDevice.bottom) return false;
  try {
    const ix = Math.max(0, Math.min(textCanvas.width - 1, Math.round(px)));
    const iy = Math.max(0, Math.min(textCanvas.height - 1, Math.round(py)));
    return textCtx.getImageData(ix, iy, 1, 1).data[3] > 40;
  } catch(e){ return false; }
}

// tipDist = 그 가지 끝의 누적 거리(node.dist) — 꽃잎의 빛 흐름 t값을 여기서부터
// 이어서 시작해 가지 끝과 꽃이 같은 흐름으로 자연스럽게 이어지게 한다.
function trySpawnBranchFlower(cssX, cssY, tipDist){
  if (branchFlowerBlooms.length >= BRANCH_FLOWER_MAX_COUNT) return;
  for (const b of branchFlowerBlooms){
    if (Math.hypot(b.x - cssX, b.y - cssY) < BRANCH_FLOWER_MIN_GAP) return;
  }
  const curMaxFontSize = (typeof textObjects !== 'undefined' && textObjects.length) ? Math.max(...textObjects.map(o => o.fontSize)) : (typeof TEXT_DEFAULT_FONT_SIZE !== 'undefined' ? TEXT_DEFAULT_FONT_SIZE : 64);
  const maxSize = Math.max(6, curMaxFontSize * 0.5);
  const petalCount = 5 + Math.floor(Math.random()*2); // 5~6장
  const petalLenMul = [], petalWidMul = [], petalAngleJitter = [];
  for (let i=0;i<petalCount;i++){
    petalLenMul.push(0.82 + Math.random()*0.36); // 꽃잎마다 크기가 살짝씩 다르게
    petalWidMul.push(0.82 + Math.random()*0.36);
    petalAngleJitter.push((Math.random()-0.5)*0.35); // 각도도 살짝씩 다르게
  }
  branchFlowerBlooms.push({
    x: cssX, y: cssY, tipDist: tipDist || 0,
    maxSize: maxSize * (0.55 + Math.random()*0.45), // 꽃마다 전체 크기가 조금씩 다르게
    bornAt: performance.now(),
    petalCount, petalLenMul, petalWidMul, petalAngleJitter,
    rot: Math.random() * Math.PI * 2,
    stamenCount: 5 + Math.floor(Math.random()*4), // 5~8개
    breathSeed: Math.random() * 1000,
  });
}

// ---------- 꽃 지오메트리: 가지와 완전히 같은 리본(RIBBON_VERT/FRAG) 방식으로
// 짓는다 — 별도 색이나 스프라이트가 아니라, 가지와 똑같은 밝기 버퍼에 그려서
// 그라데이션 맵/스캔라인/그레인을 가지와 100% 동일하게 거친다. 꽃잎/수술은
// 전부 "선 윤곽"이고(채워진 면이 아님), theta를 중심(0, 가지 끝처럼 가장
// 밝아지는 지점)에서 가장자리(π/2, 효과 없음 = 맵 앞쪽 색)로 보내서 가지의
// "밝은 끝" 효과를 그대로 재사용한다. 가지 메인 지오메트리(buildBranchGeometry)는
// 건드리지 않고, 완전히 별도인 작은 VBO를 매 프레임 새로 만든다(꽃은 최대
// 3개뿐이라 가볍다 — 숨쉬듯 흔들리는 애니메이션 때문에 매 프레임 다시 지어야
// 한다는 이유도 있다). ----------
function buildBranchFlowerGeometry(){
  if (!branchFlowerBlooms.length) return null;
  const allVerts = [];
  const stride = 8;
  function appendPath(pts){
    if (pts.length < 2) return;
    const chainVerts = ribbonVerticesOpen(pts);
    if (allVerts.length > 0){
      const prevLen = allVerts.length;
      for (let k=0;k<stride;k++) allVerts.push(allVerts[prevLen-stride+k]);
      for (let k=0;k<stride;k++) allVerts.push(chainVerts[k]);
    }
    for (let k=0;k<chainVerts.length;k++) allVerts.push(chainVerts[k]);
  }

  const now = performance.now();
  const PETAL_RING = 16, CORE_RING = 10, DOT_RING = 6;

  for (const b of branchFlowerBlooms){
    const growT = Math.min(1, (now - b.bornAt) / BRANCH_FLOWER_GROW_MS);
    const eased = growT * growT * (3 - 2*growT); // smoothstep — 펼쳐지는 느낌
    // 다 핀 뒤(growT>=1)에만 아주 미세하게 숨 쉬듯 흔들리는 스케일을 얹는다.
    const breathe = growT >= 1 ? 1 + 0.035*Math.sin(now*0.0011 + b.breathSeed) : 1;
    const scale = eased * breathe;
    if (scale <= 0.002) continue;
    const size = b.maxSize * scale;
    const baseT = b.tipDist / BRANCH_T_UNIT;

    // ---- 꽃잎: 중심에서 뻗어나가는 타원 "윤곽"(닫힌 링) petalCount장. ----
    for (let pi = 0; pi < b.petalCount; pi++){
      const ang = b.rot + (Math.PI*2/b.petalCount)*pi + b.petalAngleJitter[pi];
      const petalLen = size * 0.62 * b.petalLenMul[pi];
      const petalWid = petalLen * 0.5 * b.petalWidMul[pi];
      const offCx = Math.cos(ang) * petalLen * 0.5, offCy = Math.sin(ang) * petalLen * 0.5;
      const cosA = Math.cos(ang), sinA = Math.sin(ang);
      const maxReach = petalLen*0.5 + Math.hypot(offCx, offCy);
      const pts = [];
      let dist = 0, prevX = null, prevY = null;
      for (let k=0; k<=PETAL_RING; k++){
        const a = (k/PETAL_RING) * Math.PI * 2;
        const lx = Math.cos(a) * petalLen * 0.5, ly = Math.sin(a) * petalWid * 0.5;
        const rx = lx*cosA - ly*sinA, ry = lx*sinA + ly*cosA;
        const px = b.x + offCx + rx, py = b.y + offCy + ry;
        if (prevX !== null) dist += Math.hypot(px-prevX, py-prevY);
        prevX = px; prevY = py;
        const distFromCenter = Math.hypot(px-b.x, py-b.y);
        const thetaNorm = Math.min(1, maxReach > 0.001 ? distFromCenter/maxReach : 0);
        pts.push({ x: px, y: py, t: baseT + dist/BRANCH_T_UNIT, theta: thetaNorm*Math.PI*0.5, width: 0.3 });
      }
      appendPath(pts);
    }

    // ---- 수술: 중심의 작은 원(가장 밝게, theta=0) + 짧은 선 5~8개 + 끝의 작은 점. ----
    const stamenCoreR = size * 0.12;
    const corePts = [];
    for (let k=0; k<=CORE_RING; k++){
      const a = (k/CORE_RING)*Math.PI*2;
      corePts.push({ x: b.x+Math.cos(a)*stamenCoreR, y: b.y+Math.sin(a)*stamenCoreR, t: baseT, theta: 0, width: 0.4 });
    }
    appendPath(corePts);

    const filamentLen = size * 0.32;
    for (let si = 0; si < b.stamenCount; si++){
      const a = b.rot*0.6 + (Math.PI*2/b.stamenCount)*si;
      const tipX = b.x + Math.cos(a)*filamentLen, tipY = b.y + Math.sin(a)*filamentLen;
      const tTip = baseT + filamentLen/BRANCH_T_UNIT;
      appendPath([
        { x: b.x, y: b.y, t: baseT, theta: 0, width: 0.22 },
        { x: tipX, y: tipY, t: tTip, theta: 0, width: 0.18 },
      ]);
      const dotR = size * 0.035;
      const dotPts = [];
      for (let k=0;k<=DOT_RING;k++){
        const da = (k/DOT_RING)*Math.PI*2;
        dotPts.push({ x: tipX+Math.cos(da)*dotR, y: tipY+Math.sin(da)*dotR, t: tTip, theta: 0, width: 0.4 });
      }
      appendPath(dotPts);
    }
  }
  if (allVerts.length === 0) return null;
  return makeVBO(new Float32Array(allVerts));
}

// 노드를 공간 격자에 담아 영양분 점마다 전체 노드를 다 훑지 않고
// 가까운 칸만 검사하게 한다 (60fps 유지를 위한 가속 구조).
function buildBranchNodeGrid(cellSize){
  const grid = new Map();
  for (let i=0;i<branchNodes.length;i++){
    const node = branchNodes[i];
    if (node.personality.remaining <= 0) continue;
    const gx = Math.floor(node.x/cellSize), gy = Math.floor(node.y/cellSize);
    const key = gx + ',' + gy;
    let arr = grid.get(key);
    if (!arr){ arr = []; grid.set(key, arr); }
    arr.push(i);
  }
  return grid;
}

function branchStepGrowth(maxNew){
  const cellSize = Math.max(8, branchParams.influenceRadius);
  const grid = buildBranchNodeGrid(cellSize);
  const claims = new Map(); // nodeIndex -> {sumx,sumy,count,clickCount}
  const infl2 = branchParams.influenceRadius * branchParams.influenceRadius;

  for (const a of branchAttractors){
    if (!a.alive) continue;
    const gx = Math.floor(a.x/cellSize), gy = Math.floor(a.y/cellSize);
    let bestIdx = -1, bestD2 = infl2;
    for (let cx=-1; cx<=1; cx++){
      for (let cy=-1; cy<=1; cy++){
        const arr = grid.get((gx+cx) + ',' + (gy+cy));
        if (!arr) continue;
        for (const idx of arr){
          const node = branchNodes[idx];
          const dx = a.x-node.x, dy = a.y-node.y;
          const d2 = dx*dx+dy*dy;
          if (d2 < bestD2){ bestD2 = d2; bestIdx = idx; }
        }
      }
    }
    if (bestIdx >= 0){
      const node = branchNodes[bestIdx];
      let c = claims.get(bestIdx);
      if (!c){ c = { sumx:0, sumy:0, count:0, clickCount:0 }; claims.set(bestIdx, c); }
      c.sumx += (a.x-node.x);
      c.sumy += (a.y-node.y);
      c.count++;
      if (a.source === 'click') c.clickCount++;
    }
  }

  const { w: scrW, h: scrH } = branchScreenSize();
  const minDim = Math.min(scrW, scrH);
  const arriveR = minDim * branchParams.clickRadiusRatio * 1.4;
  const budgetCap = Math.min(BRANCH_MAX_SEGMENTS, branchBudget);

  // 한 프레임에 자랄 수 있는 가지 수를 제한해서(성장 속도 파라미터), 영양분이
  // 아무리 많아도 전부 한꺼번에 터지듯 자라지 않고 조금씩 자라는 게 보이게 한다.
  // 이번에 처리되지 않은 점은 소비되지 않으므로 다음 프레임에 다시 claim된다.
  const claimEntries = Array.from(claims.entries());
  for (let i=claimEntries.length-1; i>0; i--){
    const j = Math.floor(Math.random()*(i+1));
    [claimEntries[i], claimEntries[j]] = [claimEntries[j], claimEntries[i]];
  }

  let created = 0;
  for (const [idx, c] of claimEntries){
    if (created >= maxNew) break;
    if (branchNodes.length >= budgetCap) break;
    const node = branchNodes[idx];
    const isFork = node.children.length >= 1;
    if (isFork && Math.random() > node.personality.branchProb) continue;
    if (Math.random() > node.personality.speedBias) continue;

    // 클릭으로 유도 중인 목표가 있으면(아직 도착 전) 그 방향을 최우선으로 쓴다.
    let desiredX, desiredY;
    const tgt = node.personality.target;
    if (tgt){
      const tdx = tgt.x-node.x, tdy = tgt.y-node.y;
      if (Math.hypot(tdx,tdy) < arriveR){ node.personality.target = null; }
      else { desiredX = tdx; desiredY = tdy; }
    }
    if (desiredX === undefined){ desiredX = c.sumx; desiredY = c.sumy; }

    const newDir = computeBranchDir(node, desiredX, desiredY);
    const mostlyClick = c.clickCount > c.count*0.5;
    const fine = mostlyClick || node.fine;
    const stepLen = branchParams.stepLen * node.personality.stepMul * (fine ? 0.45 : 1.0);

    const newNode = {
      x: node.x + newDir.x*stepLen,
      y: node.y + newDir.y*stepLen,
      parent: node, children: [],
      dist: node.dist + stepLen,
      dir: newDir,
      personality: isFork ? rollBranchPersonality() : node.personality,
      fine,
      thickness: 1,
    };
    node.children.push(newNode);
    branchNodes.push(newNode);
    if (!isFork){
      node.personality.remaining -= 1;
    }
    created++;
    if (branchNodeTouchesMainText(newNode.x, newNode.y)) trySpawnBranchFlower(newNode.x, newNode.y, newNode.dist);
  }

  // 이번 턴에 당겨지지 않은, 아직 자랄 수 있는 리프는 목표(있으면) 또는
  // 마지막 방향으로 그대로 전진한다. 목표 없이 그냥 흘러가는 경우(blind)는
  // 에너지를 더 빨리 소모해서, 주변에 영양분이 없으면 더 빨리 멈추게 한다.
  const nStart = branchNodes.length;
  for (let idx=0; idx<nStart; idx++){
    if (created >= maxNew) break;
    if (claims.has(idx)) continue;
    if (branchNodes.length >= budgetCap) break;
    const node = branchNodes[idx];
    if (node.children.length !== 0) continue;
    if (node.personality.remaining <= 0) continue;
    if (Math.random() > node.personality.speedBias) continue;

    let desiredX, desiredY, blind = false;
    const tgt = node.personality.target;
    if (tgt){
      const tdx = tgt.x-node.x, tdy = tgt.y-node.y;
      if (Math.hypot(tdx,tdy) < arriveR){ node.personality.target = null; }
      else { desiredX = tdx; desiredY = tdy; }
    }
    if (desiredX === undefined){
      const baseDir = node.dir || { x:0, y:-1 };
      desiredX = baseDir.x; desiredY = baseDir.y;
      blind = true;
    }

    const newDir = computeBranchDir(node, desiredX, desiredY);
    const stepLen = branchParams.stepLen * node.personality.stepMul * (node.fine ? 0.45 : 1.0);

    const newNode = {
      x: node.x + newDir.x*stepLen,
      y: node.y + newDir.y*stepLen,
      parent: node, children: [],
      dist: node.dist + stepLen,
      dir: newDir,
      personality: node.personality,
      fine: node.fine,
      thickness: 1,
    };
    node.children.push(newNode);
    branchNodes.push(newNode);
    node.personality.remaining -= blind ? 2.5 : 1.0;
    created++;
    if (branchNodeTouchesMainText(newNode.x, newNode.y)) trySpawnBranchFlower(newNode.x, newNode.y, newNode.dist);
  }

  // 소비 거리 내 영양분 점 제거 (같은 격자 재사용).
  const kill2 = branchParams.killDistance * branchParams.killDistance;
  for (const a of branchAttractors){
    if (!a.alive) continue;
    const gx = Math.floor(a.x/cellSize), gy = Math.floor(a.y/cellSize);
    outer:
    for (let cx=-1; cx<=1; cx++){
      for (let cy=-1; cy<=1; cy++){
        const arr = grid.get((gx+cx) + ',' + (gy+cy));
        if (!arr) continue;
        for (const idx of arr){
          const node = branchNodes[idx];
          const dx=a.x-node.x, dy=a.y-node.y;
          if (dx*dx+dy*dy < kill2){ a.alive=false; break outer; }
        }
      }
    }
  }

  // 수명이 다한 영양분 점은 가지가 닿지 않아도 서서히 사라진다 — 가지가
  // 엉뚱한 곳까지 끝없이 뻗어나가지 않게 막는다.
  const nowSec = performance.now()/1000;
  for (const a of branchAttractors){
    if (a.alive && (nowSec - a.bornAt) > a.life) a.alive = false;
  }

  if (branchAttractors.length){
    branchAttractors = branchAttractors.filter(a => a.alive);
  }

  return created;
}

// 시작 직후 몇 초는 아주 느리게(initialGrowthSpeed) 자라다가, rampUpTime에
// 걸쳐 정상 속도(growthSpeed)로 서서히 빨라진다 — 싹이 트는 느낌.
function branchGrowthSpeedNow(){
  const elapsed = (performance.now() - branchStartTime) / 1000;
  const tt = Math.min(1, elapsed / Math.max(0.1, branchParams.rampUpTime));
  const smooth = tt*tt*(3-2*tt);
  return branchParams.initialGrowthSpeed + (branchParams.growthSpeed - branchParams.initialGrowthSpeed) * smooth;
}

// 완전히 멈춘 뒤(BRANCH_STALL_LIMIT 프레임 연속 변화 없음)에는 매 프레임
// 격자 재구성 + 전체 attractor 탐색을 다시 하지 않는다 — 멀리 떨어져
// 평생 닿지 못할 영양분 점이 남아 있으면 그 탐색 비용이 다 자란 뒤에도
// 계속 들어 60fps를 깎아먹기 때문. 클릭/리셋이 다시 깨운다.
const BRANCH_STALL_LIMIT = 20;
let branchStalledFrames = 0;
function stepBranchGrowth(){
  if (!branchRoot) resetBranch();
  if (branchNodes.length >= Math.min(BRANCH_MAX_SEGMENTS, branchBudget)) return;
  if (branchStalledFrames >= BRANCH_STALL_LIMIT) return;
  const budget = Math.max(1, Math.round(branchGrowthSpeedNow()));
  const before = branchNodes.length;
  branchStepGrowth(budget);
  if (branchNodes.length === before) branchStalledFrames++;
  else branchStalledFrames = 0;
}

// ============================================================
// 잔가지 솎아내기 — BRANCH_PRUNE_SOFT_CAP을 넘으면, 가장 오래 전에 만들어진
// (=배열 앞쪽) "가는(fine) + 더 이상 안 자라는(remaining<=0)" 막다른 잔가지
// 체인을 찾아 천천히 폭을 줄이다가 완전히 제거한다. 줄기/굵은 가지(fine이
// 아니거나 자식이 2개 이상인 분기점)는 절대 건드리지 않고 거기서 멈춘다.
// 이렇게 비운 자리가 바로 새 클릭 성장에 다시 쓰인다 — 그래서 상한에 닿아도
// 성장이 영영 멈추지 않는다.
// ============================================================
let branchPruningQueue = []; // { nodes:[leaf..stopNode 직전], stopNode, fadeStart }
let branchPruneScanIdx = 0;

function pickFineDeadTwigToPrune(){
  const n = branchNodes.length;
  for (let k=0; k<n; k++){
    const i = (branchPruneScanIdx + k) % n;
    const node = branchNodes[i];
    if (node.children.length !== 0) continue;
    if (node.personality.remaining > 0) continue;
    if (!node.fine) continue;
    if (node.pruneFadeStart) continue; // 이미 솎아내는 중
    const run = [node];
    let cur = node;
    while (cur.parent && cur.parent !== branchRoot && cur.parent.children.length === 1 && cur.parent.fine && !cur.parent.pruneFadeStart){
      cur = cur.parent;
      run.push(cur);
    }
    branchPruneScanIdx = (i+1) % n;
    return { nodes: run, stopNode: cur.parent || branchRoot };
  }
  branchPruneScanIdx = 0;
  return null;
}

let branchPruneFrameCounter = 0;
function updateBranchPruning(nowSec){
  if (!branchNodes.length) return;
  branchPruneFrameCounter++;
  // 10프레임에 한 번만 새 후보를 찾는다 — 트리가 아주 커져도 매 프레임
  // 전체를 훑지 않게(60fps 유지).
  if (branchNodes.length > BRANCH_PRUNE_SOFT_CAP && branchPruningQueue.length < 6 && (branchPruneFrameCounter % 10 === 0)){
    const picked = pickFineDeadTwigToPrune();
    if (picked){
      for (const nd of picked.nodes) nd.pruneFadeStart = nowSec;
      branchPruningQueue.push({ ...picked, fadeStart: nowSec });
    }
  }
  if (!branchPruningQueue.length) return;

  const stillPending = [];
  let removedAny = false;
  for (const entry of branchPruningQueue){
    if (nowSec - entry.fadeStart >= BRANCH_FADE_DURATION){
      const topMost = entry.nodes[entry.nodes.length-1];
      const idx = entry.stopNode.children.indexOf(topMost);
      if (idx >= 0) entry.stopNode.children.splice(idx, 1);
      const removeSet = new Set(entry.nodes);
      branchNodes = branchNodes.filter(nd => !removeSet.has(nd));
      removedAny = true;
    } else {
      stillPending.push(entry);
    }
  }
  branchPruningQueue = stillPending;
  if (removedAny) branchGeoCacheNodeCount = -1; // 다음 체크에서 바로 지오메트리 다시 만들게
}

// 클릭(또는 드래그 궤적) = 목표 지점. 예산을 늘리고, 목표 주변에 작은
// 영양분 점 뭉치를 뿌리고, 가장 가까운 리프 가지 끝 N개를 그쪽으로
// 유도한다(죽어 있던 가지도 에너지를 보충해 다시 깨운다).
function triggerBranchClick(cx, cy){
  if (!branchRoot) resetBranch();
  branchStalledFrames = 0;
  branchBudget = Math.min(BRANCH_MAX_SEGMENTS, branchBudget + branchParams.budgetPerClick);

  const { w, h } = branchScreenSize();
  const minDim = Math.min(w, h);
  const radius = minDim * branchParams.clickRadiusRatio;
  const count = Math.round(branchParams.clickCount);
  const now = performance.now()/1000;
  for (let i=0;i<count;i++){
    const ang = Math.random()*Math.PI*2;
    const rr = Math.sqrt(Math.random())*radius;
    const life = branchParams.attractorLifespan * branchRand(0.7,1.3);
    branchAttractors.push({ x: cx+Math.cos(ang)*rr, y: cy+Math.sin(ang)*rr, alive:true, source:'click', bornAt: now, life });
  }

  const leaves = [];
  for (let i=0;i<branchNodes.length;i++){
    if (branchNodes[i].children.length === 0) leaves.push(branchNodes[i]);
  }
  leaves.sort((a,b) => Math.hypot(a.x-cx,a.y-cy) - Math.hypot(b.x-cx,b.y-cy));
  const guideCount = Math.round(branchParams.clickGuideCount);
  for (let i=0; i<Math.min(guideCount, leaves.length); i++){
    const node = leaves[i];
    node.personality.target = { x: cx, y: cy };
    const refill = branchRand(branchParams.energyMin, branchParams.energyMax);
    node.personality.remaining = Math.max(node.personality.remaining, refill);
  }

  // 가지 끝이 전부 멈춰 있어도(또는 끝이 멀리 있어도) 항상 새로 자랄 거리가
  // 생기도록, 클릭 위치에서 가장 가까운 "몸통 위 지점"(끝이 아니어도, 줄기나
  // 오래된 굵은 가지 포함)에서 새 싹을 하나 틔운다. 부모의 현재 방향에서
  // 클릭 쪽으로 자연스럽게(maxTurnDeg 제한 그대로) 휘어 나가기 시작하고,
  // 두께는 기존 computeBranchThickness가 자식 합산으로 알아서 이어준다.
  let nearestBodyIdx = -1, nearestBodyD2 = Infinity;
  for (let i=0;i<branchNodes.length;i++){
    const node = branchNodes[i];
    const dx = node.x-cx, dy = node.y-cy;
    const d2 = dx*dx+dy*dy;
    if (d2 < nearestBodyD2){ nearestBodyD2 = d2; nearestBodyIdx = i; }
  }
  if (nearestBodyIdx >= 0){
    const parentNode = branchNodes[nearestBodyIdx];
    const sproutPersonality = rollBranchPersonality();
    sproutPersonality.target = { x: cx, y: cy };
    const sproutDir = computeBranchDir(
      { dir: parentNode.dir, personality: sproutPersonality, dist: parentNode.dist },
      cx - parentNode.x, cy - parentNode.y
    );
    const stepLen0 = branchParams.stepLen * sproutPersonality.stepMul;
    const sproutNode = {
      x: parentNode.x + sproutDir.x*stepLen0,
      y: parentNode.y + sproutDir.y*stepLen0,
      parent: parentNode, children: [],
      dist: parentNode.dist + stepLen0,
      dir: sproutDir,
      personality: sproutPersonality,
      fine: false,
      thickness: 1,
    };
    parentNode.children.push(sproutNode);
    branchNodes.push(sproutNode);
  }

  branchClickMarkers.push({ x: cx, y: cy, bornAt: now });
}

// 클릭 위치에 아주 옅게 잠깐 나타났다 사라지는 표시 (H 키로 숨김).
const BRANCH_MARKER_DURATION = 0.6;
function buildBranchClickMarkerGeometry(){
  const now = performance.now()/1000;
  branchClickMarkers = branchClickMarkers.filter(m => (now-m.bornAt) < BRANCH_MARKER_DURATION);
  if (!branchClickMarkers.length) return null;
  const stride = 8, SIDES = 24;
  const verts = [];
  for (const m of branchClickMarkers){
    const age = (now-m.bornAt)/BRANCH_MARKER_DURATION;
    const R = 10 + age*34;
    const ptsRing = [];
    for (let k=0;k<=SIDES;k++){
      const a = (k/SIDES)*Math.PI*2;
      ptsRing.push({ x:m.x+Math.cos(a)*R, y:m.y+Math.sin(a)*R, t:k/SIDES, theta:0, width: Math.max(0.05,1-age) });
    }
    const ringVerts = ribbonVerticesOpen(ptsRing);
    if (verts.length>0){
      const prevLen = verts.length;
      for (let k=0;k<stride;k++) verts.push(verts[prevLen-stride+k]);
      for (let k=0;k<stride;k++) verts.push(ringVerts[k]);
    }
    for (let k=0;k<ringVerts.length;k++) verts.push(ringVerts[k]);
  }
  return makeVBO(new Float32Array(verts));
}

// 노드 배열은 생성 순서(부모가 항상 자식보다 먼저)이므로, 역순으로 한 번
// 훑으면 자식을 모두 처리한 뒤에 부모를 처리하는 리프->루트 순서가 된다.
// 두께^2 = 자식 두께^2의 합 (실제 나무의 단면적 보존 규칙).
function computeBranchThickness(){
  const TIP = 1.0;
  for (let i=branchNodes.length-1; i>=0; i--){
    const node = branchNodes[i];
    if (node.children.length === 0){
      node.thickness = node.fine ? TIP*0.5 : TIP;
    } else {
      let sumSq = 0;
      for (const c of node.children) sumSq += c.thickness*c.thickness;
      node.thickness = Math.sqrt(sumSq);
    }
  }
}

// 트리를 분기점에서 갈라지는 "체인"들로 분해한다. 분기점은 그 체인의
// 마지막 점이자 다음 체인들의 공유 시작점이 되어, 두께/흐름(t)이 이어진다.
// 재귀 대신 명시적 스택을 써서 아주 긴 줄기에서도 스택 오버플로를 피한다.
function buildBranchChains(){
  if (!branchRoot) return [];
  const chains = [];
  const stack = [{ node: branchRoot, chain: [] }];
  while (stack.length){
    const { node, chain } = stack.pop();
    chain.push(node);
    if (node.children.length === 0){
      chains.push(chain);
    } else if (node.children.length === 1){
      stack.push({ node: node.children[0], chain });
    } else {
      chains.push(chain);
      for (const child of node.children){
        stack.push({ node: child, chain: [node] });
      }
    }
  }
  return chains;
}

function catmullRom1D(p0,p1,p2,p3,t){
  const t2=t*t, t3=t2*t;
  return 0.5*((2*p1) + (-p0+p2)*t + (2*p0-5*p1+4*p2-p3)*t2 + (-p0+3*p1-3*p2+p3)*t3);
}

// 성장 지점들을 Catmull-Rom으로 이어 꺾임 없는 곡선으로 만들고, t(뿌리로부터의
// 누적 거리)와 두께를 같이 보간한다. 살아있는 리프로 끝나는 체인은 끝쪽
// theta를 0으로 ramp해서(기존 TIP 밝기/블룸 공식 재사용) "자라는 끝"을 살짝
// 더 밝게 만든다 — 셰이더는 전혀 건드리지 않는다.
function buildBranchChainPoints(chain, rootThickness){
  const n = chain.length;
  if (n < 2) return [];
  const pts = [];
  const lastNode = chain[n-1];
  const isLiveTip = lastNode.children.length === 0 && lastNode.personality.remaining > 0;
  const TIP_RAMP_POINTS = 8;
  const nowFade = performance.now()/1000; // 솎아내는 중인 잔가지의 폭을 서서히 줄이는 데만 쓴다.

  for (let i=0;i<n-1;i++){
    const p0 = chain[Math.max(0,i-1)];
    const p1 = chain[i];
    const p2 = chain[i+1];
    const p3 = chain[Math.min(n-1,i+2)];
    const isLastSeg = (i === n-2);
    const subdiv = BRANCH_CATMULL_SUBDIV;
    const count = isLastSeg ? subdiv+1 : subdiv;
    for (let s=0; s<count; s++){
      const tt = s/subdiv;
      const x = catmullRom1D(p0.x,p1.x,p2.x,p3.x,tt);
      const y = catmullRom1D(p0.y,p1.y,p2.y,p3.y,tt);
      const dist = p1.dist + (p2.dist-p1.dist)*tt;
      const thick = p1.thickness + (p2.thickness-p1.thickness)*tt;
      // 두께 비율을 그대로 쓰면 큰 나무에서 잔가지가 1px도 안 되게 가늘어져
      // 거의 안 보이게 된다. sqrt로 눌러 완만하게 만들고 최소 두께를 보장해서,
      // 뿌리가 굵고 끝이 가늘다는 느낌은 유지하되 잔가지도 눈에 보이게 한다.
      const ratio = Math.min(1.0, thick/rootThickness);
      const MIN_WIDTH_RATIO = 0.16;
      const shapedWidth = MIN_WIDTH_RATIO + (1.0-MIN_WIDTH_RATIO) * Math.sqrt(ratio);
      // 솎아내는 중인 잔가지는 폭을 BRANCH_FADE_DURATION에 걸쳐 0까지 서서히
      // 줄인다(완전히 사라지면 updateBranchPruning이 실제로 배열에서 뺀다).
      const fade1 = p1.pruneFadeStart ? Math.max(0, 1 - (nowFade-p1.pruneFadeStart)/BRANCH_FADE_DURATION) : 1;
      const fade2 = p2.pruneFadeStart ? Math.max(0, 1 - (nowFade-p2.pruneFadeStart)/BRANCH_FADE_DURATION) : 1;
      const fadeMul = fade1 + (fade2-fade1)*tt;
      pts.push({ x, y, t: dist/BRANCH_T_UNIT, theta: Math.PI*0.5, width: shapedWidth * fadeMul });
    }
  }

  if (isLiveTip && pts.length > 1){
    const rampStart = Math.max(0, pts.length - TIP_RAMP_POINTS);
    for (let i=rampStart; i<pts.length; i++){
      const f = (i-rampStart)/Math.max(1,(pts.length-1-rampStart));
      pts[i].theta = Math.PI*0.5*(1-f); // π/2(효과 없음) -> 0(최대 tip 밝기)
    }
  } else if (!isLiveTip && lastNode.children.length === 0 && pts.length > 1){
    // 에너지가 다해 멈춘 가지: 끝 몇 점의 폭을 줄여 뭉툭하게(살짝 둥글게) 마무리한다.
    const rampStart = Math.max(0, pts.length - 6);
    for (let i=rampStart; i<pts.length; i++){
      const f = (i-rampStart)/Math.max(1,(pts.length-1-rampStart));
      pts[i].width *= (1 - f*0.7);
    }
  }
  return pts;
}

let branchGeoCache = null;
let branchGeoCacheNodeCount = -1;

function buildBranchGeometry(){
  if (!branchRoot || branchNodes.length < 2) return null;
  computeBranchThickness();
  const rootThickness = branchRoot.thickness || 1;
  const chains = buildBranchChains();
  const stride = 8;
  const allVerts = [];
  for (const chain of chains){
    if (chain.length < 2) continue;
    const pts = buildBranchChainPoints(chain, rootThickness);
    if (pts.length < 2) continue;
    const chainVerts = ribbonVerticesOpen(pts);
    if (allVerts.length > 0){
      const prevLen = allVerts.length;
      for (let k=0;k<stride;k++) allVerts.push(allVerts[prevLen-stride+k]); // 직전 블록 마지막 정점 복제(퇴화 삼각형)
      for (let k=0;k<stride;k++) allVerts.push(chainVerts[k]); // 새 블록 첫 정점 복제
    }
    for (let k=0;k<chainVerts.length;k++) allVerts.push(chainVerts[k]);
  }
  if (allVerts.length === 0) return null;
  return makeVBO(new Float32Array(allVerts));
}

// 전체 트리 지오메트리를 매 프레임 다시 만들면 노드가 많아질수록 비용이
// 커지고 GC 부담도 쌓인다. 새 노드가 어느 정도(batch) 쌓였을 때만, 또는
// 일정 프레임이 지났을 때만 다시 만들어 60fps를 유지한다 — 자라는 모습은
// 살짝(몇 프레임) 배치로 갱신되지만 눈에 띄는 지연은 아니다.
let branchGeoCacheFrameCounter = 0;
function getBranchGeometryCached(){
  const delta = branchNodes.length - branchGeoCacheNodeCount;
  const batch = Math.max(20, Math.round(branchParams.growthSpeed) * 3);
  branchGeoCacheFrameCounter++;
  const dueForRefresh = branchGeoCache === null || delta >= batch || branchGeoCacheFrameCounter >= 6;
  if (dueForRefresh && delta !== 0){
    branchGeoCache = buildBranchGeometry();
    branchGeoCacheNodeCount = branchNodes.length;
    branchGeoCacheFrameCounter = 0;
  }
  return branchGeoCache;
}

resetBranch();

// ============================================================
// 셰이더
// 빨강/초록 모두 같은 코드로 그린다 (두께/블러/펄스 전부 동일).
// 펄스는 루프당 2개, 각각 경로 길이의 20% 이상으로 넓은 가우시안이며
// sin 반복 줄무늬를 쓰지 않는다. 어두운 구간도 baseline으로 완전히 꺼지지 않는다.
// ============================================================
const RIBBON_VERT = `
attribute vec2 a_pos;
attribute vec2 a_normal;
attribute float a_t;
attribute float a_cross;
attribute float a_theta;
attribute float a_width;

uniform vec2 u_origin;
uniform vec2 u_resolution;
uniform float u_imageScale;
uniform vec2 u_imageOffset;
uniform float u_lineWidth;
uniform float u_isRedLoop;
uniform float u_tipMaxScale;
uniform float u_tipSharpness;
uniform float u_loopTipMul;
uniform float u_screenSpace;
uniform vec2 u_cssResolution;

varying float v_t;
varying float v_cross;
varying float v_blurAmount;

const float BASE_SCALE = 1.0/720.0;

void main(){
  // th=0,π 가 루프의 좌우 끝(U턴) — 끝에서 1, 아치/직선 가운데에서 0.
  float tip = 0.0;
  if (u_isRedLoop > 0.5){
    tip = pow(abs(cos(a_theta)), u_tipSharpness);
  }
  float widthScale = 1.0 + (u_tipMaxScale - 1.0) * u_loopTipMul * tip;

  vec2 worldPos = a_pos + a_normal * (u_lineWidth*0.5*widthScale*a_width) * a_cross;
  vec2 clip;

  if (u_screenSpace > 0.5){
    // 거품 모드: 블랙홀의 R단위/원점 변환을 전혀 쓰지 않고, CSS 픽셀
    // 좌표(a_pos)를 화면 전체 기준으로 직접 클립 공간에 매핑한다.
    vec2 ndc = (worldPos / u_cssResolution) * 2.0 - 1.0;
    clip = vec2(ndc.x, -ndc.y);
  } else {
    vec2 centered = worldPos - u_origin;
    float pixelScale = u_imageScale * BASE_SCALE;
    vec2 uv = vec2(centered.x, -centered.y) * pixelScale + u_imageOffset;
    float minDim = min(u_resolution.x, u_resolution.y);
    clip = uv * (2.0*minDim) / u_resolution;
  }

  gl_Position = vec4(clip, 0.0, 1.0);
  v_t = a_t;
  v_cross = a_cross;
  v_blurAmount = clamp(u_loopTipMul * tip, 0.0, 1.0);
}
`;

const RIBBON_FRAG = `
precision highp float;
varying float v_t;
varying float v_cross;
varying float v_blurAmount;

uniform float u_time;
uniform float u_flowSpeed;
uniform float u_pulseWidth;
uniform float u_baseline;
uniform float u_flowDir;
uniform float u_flowSpeedMul;

void main(){
  float crossFalloff = exp(-(v_cross*v_cross)/(2.0*0.45*0.45));

  float phase = u_time*u_flowSpeed*u_flowDir*u_flowSpeedMul*0.04;
  float pulses = 0.0;
  for (int k=0; k<2; k++){
    float center = float(k)/2.0;
    float dt = fract(v_t - phase - center + 0.5) - 0.5;
    pulses += exp(-(dt*dt)/(2.0*u_pulseWidth*u_pulseWidth));
  }
  pulses = clamp(pulses, 0.0, 1.0);

  float brightness = mix(u_baseline, 1.0, pulses);
  float o = brightness * crossFalloff;
  gl_FragColor = vec4(o, v_blurAmount, 0.0, 1.0);
}
`;

const SYM_BLUR_FRAG = `
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_texel;
uniform vec2 u_dir;
uniform float u_radius;
const int TAPS = 10;

void main(){
  vec2 uv = gl_FragCoord.xy * u_texel;
  float sigma = max(u_radius/3.0, 0.6);
  vec4 sum = vec4(0.0);
  float wsum = 0.0;
  float step = u_radius/float(TAPS);
  for (int i=-TAPS; i<=TAPS; i++){
    float fi = float(i);
    float w = exp(-0.5*(fi*fi)/(sigma*sigma));
    vec2 offset = u_dir * (fi*step) * u_texel;
    sum += texture2D(u_src, uv+offset) * w;
    wsum += w;
  }
  gl_FragColor = sum / wsum;
}
`;

const COMPOSITE_FRAG = `
precision highp float;
uniform sampler2D u_sharp;
uniform sampler2D u_bloom;
uniform sampler2D u_bloomTip;
uniform sampler2D u_trailPrev;
uniform vec2 u_resolution;
uniform float u_bloomAmount;
uniform float u_trailDecay;
uniform vec3 u_tone0;
uniform vec3 u_tone1;
uniform vec3 u_tone2;
uniform vec3 u_tone3;
uniform vec3 u_tone4;
uniform vec3 u_tone5;

// 카우스틱스 모드에서만 쓰는, 선 가장자리의 아주 약한 색 채널 어긋남.
// u_causticsActive가 0이면 분기 전체를 타지 않아 다른 모드는 완전히 그대로다.
uniform float u_causticsActive;
uniform float u_rainbowAmount;

vec3 toneMap(float b){
  float tt = clamp(b,0.0,1.0)*5.0;
  if (tt<1.0) return mix(u_tone0,u_tone1,tt);
  if (tt<2.0) return mix(u_tone1,u_tone2,tt-1.0);
  if (tt<3.0) return mix(u_tone2,u_tone3,tt-2.0);
  if (tt<4.0) return mix(u_tone3,u_tone4,tt-3.0);
  return mix(u_tone4,u_tone5,tt-4.0);
}

void main(){
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec3 color;
  // 글자 레이어가 보고 쓸 "이번 프레임만의" 그래픽 밝기(잔상 영향 없음) — 아래에서
  // 결정해 알파 채널에 실어 다음 단계(TEXT_COMPOSITE_FRAG)로 넘긴다. 잔상 버퍼
  // 자체(블렌딩되는 색)에는 영향을 주지 않는다.
  float graphicsBrightness;

  if (u_causticsActive > 0.5){
    // 선 가장자리(edgeSharp, u_sharp.b)의 아주 약한 무지개 번짐.
    float edgeSharp = texture2D(u_sharp, uv).b;
    float shift = edgeSharp * u_rainbowAmount;
    vec2 offs = vec2(shift, 0.0) / u_resolution;
    float sharpR = texture2D(u_sharp, uv+offs).r;
    float sharpG = texture2D(u_sharp, uv).r;
    float sharpB = texture2D(u_sharp, uv-offs).r;
    vec4 bR = texture2D(u_bloom, uv+offs);
    vec4 bG = texture2D(u_bloom, uv);
    vec4 bB = texture2D(u_bloom, uv-offs);
    float tR = texture2D(u_bloomTip, uv+offs).r;
    float tG = texture2D(u_bloomTip, uv).r;
    float tB = texture2D(u_bloomTip, uv-offs).r;
    float bloomR = mix(bR.r, tR, clamp(bR.g, 0.0, 1.0));
    float bloomG = mix(bG.r, tG, clamp(bG.g, 0.0, 1.0));
    float bloomB = mix(bB.r, tB, clamp(bB.g, 0.0, 1.0));
    float brR = clamp(sharpR + bloomR*u_bloomAmount, 0.0, 1.0);
    float brG = clamp(sharpG + bloomG*u_bloomAmount, 0.0, 1.0);
    float brB = clamp(sharpB + bloomB*u_bloomAmount, 0.0, 1.0);
    color = vec3(toneMap(brR).r, toneMap(brG).g, toneMap(brB).b);
    graphicsBrightness = max(brR, max(brG, brB));
  } else {
    float sharp = texture2D(u_sharp, uv).r;
    vec4 bloomBase = texture2D(u_bloom, uv);
    float bloomTip = texture2D(u_bloomTip, uv).r;
    // bloomBase.g 는 (블러된) blurAmount — 두꺼워지는 쪽으로 갈수록 블룸도
    // base 반경에서 tip 반경으로 매끄럽게 넘어간다.
    float bloom = mix(bloomBase.r, bloomTip, clamp(bloomBase.g, 0.0, 1.0));
    float brightness = clamp(sharp + bloom*u_bloomAmount, 0.0, 1.0);
    color = toneMap(brightness);
    graphicsBrightness = brightness;
  }

  vec3 prevTrail = texture2D(u_trailPrev, uv).rgb;
  vec3 blended = mix(color, prevTrail, clamp(u_trailDecay, 0.0, 0.95));

  gl_FragColor = vec4(blended, graphicsBrightness);
}
`;

// --- 격자(사이버 계측 화면) 레이어 합성 — COMPOSITE_FRAG(그래픽+잔상) 바로 다음,
// 글자 레이어보다 먼저 적용되는 별도 패스. 그래픽처럼 "밝기값 -> toneMap"을 거쳐
// 그라데이션 맵 앞쪽(어두운) 색으로 그려지지만, 글자와 똑같은 이유로 이 패스에서만
// 계산되고 다음 프레임의 잔상 버퍼에는 쓰이지 않아 잔상/모션 트레일을 타지 않는다.
// 그래픽(이번 프레임 밝기, src.a)이 더 밝은 자리는 그래픽이 이기므로 격자는 항상
// 그래픽 뒤에 있고, 뒤이어 TEXT_COMPOSITE_FRAG가 같은 방식으로 글자를 그 위에
// 올리므로 격자는 글자보다도 뒤에 있다. ---
const GRID_COMPOSITE_FRAG = `
#extension GL_OES_standard_derivatives : enable
precision highp float;
uniform sampler2D u_src; // rgb: 그래픽+잔상이 끝난 색. a: 이번 프레임 그래픽 밝기(잔상 미반영)
uniform sampler2D u_hudTex; // 계측 수치(모드/시간/fps/마우스좌표/REF 등) — 알파만 사용
uniform vec2 u_resolution;
uniform float u_time;
uniform float u_enabled;
uniform float u_hudEnabled;
uniform float u_majorCols;
uniform float u_lineThickness;
uniform float u_outerLineThickness;
uniform float u_dashLen;
uniform float u_dashGap;
uniform float u_tickLen;
uniform float u_axisTickLen;
uniform float u_axisBrightness;
uniform float u_outerBrightness;
uniform float u_hideEdgeCol; // 시작 화면에서만 켜서(실제 4개 모드는 항상 0) 맨 왼쪽 가장자리 세로 점선 하나만 숨긴다
uniform float u_curveStrength;
uniform float u_falloff;
uniform float u_glowWidth;
uniform float u_arcCount;
uniform float u_edgeBars;
uniform float u_glitchFreq;
uniform float u_glitchIntensity;
uniform vec3 u_tone0;
uniform vec3 u_tone1;
uniform vec3 u_tone2;
uniform vec3 u_tone3;
uniform vec3 u_tone4;
uniform vec3 u_tone5;

vec3 toneMap(float b){
  float tt = clamp(b,0.0,1.0)*5.0;
  if (tt<1.0) return mix(u_tone0,u_tone1,tt);
  if (tt<2.0) return mix(u_tone1,u_tone2,tt-1.0);
  if (tt<3.0) return mix(u_tone2,u_tone3,tt-2.0);
  if (tt<4.0) return mix(u_tone3,u_tone4,tt-3.0);
  return mix(u_tone4,u_tone5,tt-4.0);
}

// 격자/수치 전용 — 원본 밝기(0..1)가 낮아도(얇은 선·안티앨리어싱 가장자리) 빠르게
// 1에 가깝게 밀어올려서, 선 중심이 그라데이션 맵의 가장 밝은 끝 색까지 확실히
// 도달하고 배경으로 꺼지는 구간만 짧게 남도록 한다. 그래픽 쪽 toneMap()은 그대로 둔다.
float fastRamp(float b, float k){
  return 1.0 - pow(clamp(1.0 - b, 0.0, 1.0), max(k, 0.5));
}

float hash11(float p){
  p = fract(p*0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}
float hash12(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// 얇은 선 하나를 fwidth 기반으로 안티앨리어싱해서 그린다 (dist=선까지의 거리(px)).
float lineMask(float dist, float halfWidth){
  float aa = max(fwidth(dist), 0.0008);
  return 1.0 - smoothstep(halfWidth, halfWidth + aa, abs(dist));
}

// "밝은 심(core) + 살짝 번지는 글로우" — 넓게 뭉개지지 않도록 글로우는 한 겹만,
// 좁게. dist는 점/선까지의 거리(px, 원이면 2D 거리를 그대로 넘긴다).
float coreGlow(float dist, float halfWidth, float glowWidth){
  float aa = max(fwidth(dist), 0.0008);
  float d = abs(dist);
  float core = 1.0 - smoothstep(halfWidth, halfWidth + aa, d);
  float g = max(d - halfWidth, 0.0);
  float glow = (glowWidth > 0.001) ? exp(-g / glowWidth) * 0.5 : 0.0;
  return clamp(max(core, glow), 0.0, 1.0);
}

void main(){
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec4 src = texture2D(u_src, uv);
  vec3 srcColor = src.rgb;
  float graphicsBrightness = src.a;

  if (u_enabled < 0.5){
    gl_FragColor = vec4(srcColor, graphicsBrightness);
    return;
  }

  vec2 fc = gl_FragCoord.xy;
  vec2 center = u_resolution * 0.5;
  float minDim = min(u_resolution.x, u_resolution.y);

  // ---------- 아주 약한 글리치 — 1초 창 단위로 이번 창에서 글리치가 일어날지,
  // 언제(창 안의 어느 구간) 일어날지를 해시로 고정해서 결정한다. 평소엔 전부 0. ----------
  float windowLen = 1.0;
  float win = floor(u_time / windowLen);
  float winLocal = fract(u_time / windowLen);
  float winHash = hash11(win * 13.17 + 4.0);
  float glitchDur = mix(0.1, 0.3, hash11(win * 7.91 + 1.0));
  float glitchActive = (winHash < clamp(u_glitchFreq, 0.0, 1.0) && winLocal < glitchDur) ? 1.0 : 0.0;
  float glitchT = glitchActive > 0.5 ? clamp(winLocal / max(glitchDur, 0.0001), 0.0, 1.0) : 0.0;
  float glitchEnv = glitchActive * (1.0 - abs(glitchT * 2.0 - 1.0)); // 삼각 포락선: 켜졌다 꺼짐

  // 정사각형 칸 — 가로 칸 수로 변 길이를 정하고, 세로는 같은 변 길이로 반복된다.
  float majorW = u_resolution.x / max(u_majorCols, 1.0);

  // 가로 띠 한두 줄이 좌우로 몇 px 밀렸다가 돌아옴 — 격자/수치 둘 다 이 좌표(gfc)를
  // 써서 같이 밀리므로 수치 표시에도 가끔 같이 글리치가 걸린다.
  float bandHeight = max(minDim / 14.0, 24.0);
  float bandIdx = floor(fc.y / bandHeight);
  float pickedBand = floor(hash11(win*31.7 + 9.0) * 14.0);
  float onGlitchBand = glitchActive * step(abs(bandIdx - pickedBand), 0.5);
  float shiftPx = onGlitchBand * (hash11(win*53.1 + 2.0) - 0.5) * 10.0 * u_glitchIntensity * glitchEnv;
  vec2 gfc = vec2(fc.x - shiftPx, fc.y);
  float relX = gfc.x - center.x;
  float relY = gfc.y - center.y;

  // 격자 일부 구역이 잠깐 밝아지거나 깜빡임(수치가 그 구역과 겹치면 같이 밝아진다)
  vec2 flickerCell = floor(vec2(relX, relY) / majorW);
  float flickerPick = hash12(vec2(win*5.0 + 1.0, win*9.0 + 2.0));
  float flickerCellHash = hash12(flickerCell + win*0.037);
  float flickerBoost = glitchActive * glitchEnv * u_glitchIntensity * step(flickerCellHash, 0.12 + flickerPick*0.1) * 0.45;

  // 격자선 하나가 바로 옆에 한 번 더 겹쳐 보임(복제)
  float dupPick = hash11(win*41.3 + 8.0);
  float dupOffset = (glitchActive > 0.5 && dupPick < 0.4) ? mix(2.0, 5.0, hash11(win*23.7 + 3.0)) : 0.0;

  float lineHalf = max(u_lineThickness, 0.3) * 0.5;
  float outerHalf = max(u_outerLineThickness, 0.3) * 0.5;
  float glowW = max(u_glowWidth, 0.0);

  // 가장 가까운 격자선(세로줄 vLineIdx / 가로줄 hLineIdx)과 그 선까지의 수직 거리.
  // 축(가운데 줄, 인덱스 0)은 두께가 아니라 "이 줄이 축이냐"로만 구분해서 눈금을
  // 더 길게/밝게 만든다 — 굵은 막대가 아니라 눈금 밀도로 축처럼 보이게 한다.
  float vLineIdx = floor(relX / majorW + 0.5);
  float vLineDist = abs(relX - vLineIdx * majorW);
  float hLineIdx = floor(relY / majorW + 0.5);
  float hLineDist = abs(relY - hLineIdx * majorW);
  float isAxisCol = step(abs(vLineIdx), 0.5);
  float isAxisRow = step(abs(hLineIdx), 0.5);

  // ---------- 1. 가운데 축 = 두께 3배의 연속된 실선, 나머지 격자 = 짧은 선이
  // 이어지는 점선(점이 아니라 선분) ----------
  float axisHalf = lineHalf * 3.0;
  float vAxisLine = coreGlow(vLineDist, axisHalf, glowW);
  float hAxisLine = coreGlow(hLineDist, axisHalf, glowW);

  // 선을 따라가는 방향으로 on/off를 반복해 "길이가 있는 짧은 선분"을 만든다 —
  // 선분 길이(dashLen)와 그 사이 간격(dashGap)을 따로 받는다(점처럼 보이지 않게).
  float dashLen = max(u_dashLen, 1.0);
  float dashGap = max(u_dashGap, 0.5);
  float dashPeriod = dashLen + dashGap;
  float dashAa = max(fwidth(relX), 0.5);
  float vAlong = abs(mod(relY + dashPeriod*0.5, dashPeriod) - dashPeriod*0.5);
  float vDashOn = 1.0 - smoothstep(dashLen*0.5 - dashAa, dashLen*0.5 + dashAa, vAlong);
  float vLinePresence = coreGlow(vLineDist, outerHalf, glowW) * vDashOn;
  float hAlong = abs(mod(relX + dashPeriod*0.5, dashPeriod) - dashPeriod*0.5);
  float hDashOn = 1.0 - smoothstep(dashLen*0.5 - dashAa, dashLen*0.5 + dashAa, hAlong);
  float hLinePresence = coreGlow(hLineDist, outerHalf, glowW) * hDashOn;

  // ---------- 2. 모든 격자선 위, 칸을 5등분하는 짧은 눈금 — 교차점에서는 가로/세로
  // 눈금이 겹쳐 저절로 작은 + 모양이 된다. 축 위의 눈금은 길이도(axisTickLen) 두께도
  // (axisHalf와 같은 2배) 더 크다. ----------
  float tickHalf = lineHalf * 2.0;
  float fineSp = majorW / 5.0;
  float vFineDist = abs(relY - floor(relY / fineSp + 0.5) * fineSp);
  float vTickLen = mix(u_tickLen, u_axisTickLen, isAxisCol);
  float vTickHalf = mix(lineHalf, tickHalf, isAxisCol);
  float vTick = lineMask(vFineDist, vTickHalf) * step(vLineDist, vTickLen);

  float hFineDist = abs(relX - floor(relX / fineSp + 0.5) * fineSp);
  float hTickLen = mix(u_tickLen, u_axisTickLen, isAxisRow);
  float hTickHalf = mix(lineHalf, tickHalf, isAxisRow);
  float hTick = lineMask(hFineDist, hTickHalf) * step(hLineDist, hTickLen);

  float axisRaw = max(isAxisCol * max(vAxisLine, vTick), isAxisRow * max(hAxisLine, hTick));

  // 화면 맨 왼쪽 가장자리에 걸리는 세로줄(격자가 화면 폭을 정확히 등분해서
  // 생기는 우연의 일치 — 축 열(index 0)과는 다른 열) 하나만 골라서 숨긴다.
  float leftEdgeColIdx = floor(-center.x / majorW + 0.5);
  float isLeftEdgeCol = step(abs(vLineIdx - leftEdgeColIdx), 0.5);
  float vOuterMask = 1.0 - u_hideEdgeCol * isLeftEdgeCol;
  float outerRaw = max((1.0-isAxisCol) * max(vLinePresence, vTick) * vOuterMask, (1.0-isAxisRow) * max(hLinePresence, hTick));

  if (dupOffset > 0.0){
    float dupLineDist = abs(relX - dupOffset - vLineIdx * majorW);
    float dupAlong = abs(mod(relY + dashPeriod*0.5, dashPeriod) - dashPeriod*0.5);
    float dupDashOn = 1.0 - smoothstep(dashLen*0.5 - dashAa, dashLen*0.5 + dashAa, dupAlong);
    outerRaw = max(outerRaw, coreGlow(dupLineDist, outerHalf, glowW) * dupDashOn * glitchEnv);
  }

  // ---------- 3. (기본 꺼짐) 화면을 크게 지나가는 얇은 원호 ----------
  for (int i=0; i<4; i++){
    if (float(i) >= u_arcCount) break;
    float fi = float(i);
    vec2 h2 = vec2(hash11(fi*3.1 + 1.0), hash11(fi*7.7 + 2.0));
    vec2 arcCenter = (h2 - 0.5) * u_resolution * 1.6;
    float arcRadius = minDim * (0.65 + fi*0.35);
    float d = length(gfc - arcCenter) - arcRadius;
    outerRaw = max(outerRaw, coreGlow(d, outerHalf, glowW*0.6) * 0.8);
  }

  // ---------- 4. (기본 꺼짐) 가장자리(왼쪽) 세로 막대 ----------
  if (u_edgeBars > 0.5){
    for (int i=0; i<5; i++){
      float fi = float(i);
      float barX = 14.0 + fi*16.0 + hash11(fi*5.3 + 9.0)*10.0;
      float barLen = minDim * (0.08 + hash11(fi*9.1 + 4.0)*0.18);
      float barYCenter = u_resolution.y * (0.15 + hash11(fi*2.3 + 7.0)*0.7);
      float withinBar = step(abs(gfc.y - barYCenter), barLen*0.5);
      outerRaw = max(outerRaw, lineMask(gfc.x - barX, outerHalf) * withinBar * 0.8);
    }
  }

  // ---------- 가운데 근처가 가장 밝고, 가장자리로 갈수록 아주 살짝만 어두워짐 ----------
  float distFromCenter = length(gfc - center);
  float maxRadius = length(u_resolution) * 0.5;
  float falloffMul = mix(1.0, clamp(1.0 - distFromCenter/maxRadius, 0.0, 1.0), clamp(u_falloff, 0.0, 1.0));

  float k = u_curveStrength;
  float axisContrib = fastRamp(axisRaw, k) * falloffMul * clamp(u_axisBrightness, 0.0, 1.0);
  float outerContrib = fastRamp(clamp(outerRaw + flickerBoost, 0.0, 1.0), k) * falloffMul * clamp(u_outerBrightness, 0.0, 1.0);

  // ---------- 모서리/축 근처의 작은 계측 수치 — 격자와 같은 밝기 버퍼·같은 빠른
  // 곡선을 거쳐 또렷하게 보인다. 거리감쇠는 받지 않고(모서리에서도 또렷하게) 축과
  // 같은 밝기 단계를 쓴다. ----------
  float hudAlpha = (u_hudEnabled > 0.5) ? texture2D(u_hudTex, clamp(gfc/u_resolution, 0.0, 1.0)).a : 0.0;
  float hudContrib = fastRamp(hudAlpha, k) * clamp(u_axisBrightness, 0.0, 1.0);

  float gridBrightnessVal = clamp(max(max(axisContrib, outerContrib), hudContrib), 0.0, 1.0);
  vec3 gridColor = toneMap(gridBrightnessVal);

  // 그래픽(이번 프레임 밝기)이 격자보다 밝은 자리는 그래픽이 이긴다 — 격자는 항상
  // 그래픽 뒤에서만 보인다. 글자 레이어가 같은 방식으로 이 결과 위에 한 번 더
  // 덮이므로 격자는 글자보다도 뒤에 있다.
  float showGraphics = smoothstep(-0.02, 0.02, graphicsBrightness - gridBrightnessVal);
  vec3 outColor = mix(gridColor, srcColor, showGraphics);
  gl_FragColor = vec4(outColor, graphicsBrightness);
}
`;

// --- 글자(텍스트) 레이어 합성 — GRID_COMPOSITE_FRAG(그래픽+잔상+격자) 바로 다음, 가로선
// 분절보다 먼저 적용되는 별도 패스. 글자는 이 패스에서만 계산되고 다음 프레임의
// 잔상 버퍼에는 전혀 쓰이지 않으므로, 거품/파문이 지나가도 흔적이 남지 않는다. ---
const TEXT_COMPOSITE_FRAG = `
precision highp float;
uniform sampler2D u_src; // rgb: 그래픽+잔상이 끝난 색. a: 이번 프레임 그래픽 밝기(잔상 미반영)
uniform vec2 u_resolution;
uniform vec3 u_tone0;
uniform vec3 u_tone1;
uniform vec3 u_tone2;
uniform vec3 u_tone3;
uniform vec3 u_tone4;
uniform vec3 u_tone5;

const int MAX_TEXT_BUBBLES = 80;
uniform float u_textActive;
uniform sampler2D u_textTex;
uniform float u_textBrightness;
// 블록마다 "독립된" 세로 그라데이션 — 전 블록을 하나로 묶은 범위가 아니라,
// 각 블록 자신의 위/아래 경계 안에서 0.55~1.0을 전부 쓴다("그라데이션이
// 나눠지는 게 아니라 각 텍스트박스 전부 따로 동일하게"). (left, right, top,
// bottom) uv 좌표, y는 0=화면 맨 아래/1=화면 맨 위(기존과 동일).
const int MAX_TEXT_OBJECTS = 16;
uniform float u_textObjCount;
uniform vec4 u_textObjBounds[MAX_TEXT_OBJECTS];

// 거품 모드 전용 — 거품/방울 원 안쪼에서만 글자가 렌즈처럼 휜다(원 밖은 변위 0).
uniform float u_bubbleLensActive;
uniform float u_bubbleLensStrength;
uniform float u_bubbleCount;
uniform vec2 u_bubbleCenters[MAX_TEXT_BUBBLES];
uniform float u_bubbleRadii[MAX_TEXT_BUBBLES];

// 카우스틱스 모드 전용 — 파문 시뮬레이션의 법선으로만 굴절(평소 수면 일렁임은 섞지 않음).
uniform float u_textRippleActive;
uniform sampler2D u_simTex;
uniform vec2 u_simTexel;
uniform float u_textRippleRefraction;

vec3 toneMap(float b){
  float tt = clamp(b,0.0,1.0)*5.0;
  if (tt<1.0) return mix(u_tone0,u_tone1,tt);
  if (tt<2.0) return mix(u_tone1,u_tone2,tt-1.0);
  if (tt<3.0) return mix(u_tone2,u_tone3,tt-2.0);
  if (tt<4.0) return mix(u_tone3,u_tone4,tt-3.0);
  return mix(u_tone4,u_tone5,tt-4.0);
}

void main(){
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 fc = gl_FragCoord.xy;
  vec4 src = texture2D(u_src, uv);
  vec3 srcColor = src.rgb;
  float graphicsBrightness = src.a;

  if (u_textActive < 0.5){
    gl_FragColor = vec4(srcColor, 1.0);
    return;
  }

  vec2 textUV = uv;

  if (u_bubbleLensActive > 0.5){
    // 가장 깊이 들어간(자기 반지름 대비 중심에 가장 가까운) 거품 하나만 골라 그
    // 거품의 렌즈 식을 적용한다. 모든 거품의 반지름 밖(d>=1)인 픽셀은 이 블록을
    // 전혀 타지 않아 textUV=uv(변위 0) 그대로 — 거품이 지나가면 그 즉시 원래
    // 모양으로 돌아오고, 이 패스가 매 프레임 새로 계산되며 잔상도 없어 흔적이
    // 남지 않는다.
    float bestD = 1.0;
    vec2 bestOffset = vec2(0.0);
    float bestRadiusPx = 0.0;
    for (int i=0; i<MAX_TEXT_BUBBLES; i++){
      if (float(i) >= u_bubbleCount) break;
      float r = u_bubbleRadii[i];
      if (r <= 0.0) continue;
      vec2 toC = fc - u_bubbleCenters[i];
      float dist0 = length(toC);
      float d = dist0 / r;
      if (d < bestD){ bestD = d; bestOffset = toC; bestRadiusPx = r; }
    }
    if (bestD < 1.0 && bestRadiusPx > 0.0){
      float dist = length(bestOffset);
      if (dist > 1e-4){
        vec2 dir = bestOffset/dist;
        // 반구 렌즈 근사: 가운데(bestD~0)는 살짝만 밀려서 확대되어 보이고,
        // 가장자리(bestD~1)로 갈수록 지수가 커져 많이 휘어 보이다가 테두리에서 0.
        float lensPower = 1.0 + u_bubbleLensStrength;
        float sampleDist = bestRadiusPx * pow(bestD, lensPower);
        vec2 warpedFc = (fc - bestOffset) + dir*sampleDist;
        textUV = warpedFc / u_resolution;
      }
    }
  }

  if (u_textRippleActive > 0.5){
    float simL = texture2D(u_simTex, uv - vec2(u_simTexel.x, 0.0)).r;
    float simR = texture2D(u_simTex, uv + vec2(u_simTexel.x, 0.0)).r;
    float simD = texture2D(u_simTex, uv - vec2(0.0, u_simTexel.y)).r;
    float simU_ = texture2D(u_simTex, uv + vec2(0.0, u_simTexel.y)).r;
    vec2 simGrad = vec2(simR-simL, simU_-simD);
    // 파문이 없으면 simGrad=0이라 textUV=uv(완전히 제자리) — 평소 수면 일렁임은
    // 전혀 섞지 않는다. CAUSTICS_FRAG(빛 그물)와 같은 p=fc/minDim 비율 공간에서
    // 굴절을 적용한 뒤 화면 uv로 환산해 체감 세기를 맞춘다.
    float minDim = min(u_resolution.x, u_resolution.y);
    vec2 pShift = simGrad * (u_textRippleRefraction / 50.0);
    textUV = uv + pShift * (minDim / u_resolution);
  }

  float textAlpha = texture2D(u_textTex, clamp(textUV, 0.0, 1.0)).a;
  // 글자 박스 안에서 위→아래로 밝기 0.55~1.0의 고정된 기울기(흐르지 않음, 정적).
  // 이 픽셀이 속한 블록을 찾아 "그 블록 자신의" 위/아래 경계로 그라데이션을
  // 계산한다 — 찾는 박스가 없으면(이론상 글자 알파가 있는 자리는 항상 어느
  // 박스 안이어야 하지만 방어적으로) 1.0(가장 밝은 끝)로 둔다.
  float textLocalT = 1.0;
  for (int i = 0; i < MAX_TEXT_OBJECTS; i++){
    if (float(i) >= u_textObjCount) break;
    vec4 b = u_textObjBounds[i]; // left, right, top, bottom
    if (textUV.x >= b.x && textUV.x <= b.y && textUV.y <= b.z && textUV.y >= b.w){
      textLocalT = clamp((b.z - textUV.y) / max(0.0001, b.z - b.w), 0.0, 1.0);
      break;
    }
  }
  float textRamp = mix(0.55, 1.0, textLocalT) * u_textBrightness;
  float textBrightness = clamp(textAlpha * textRamp, 0.0, 1.0);
  vec3 textColor = toneMap(textBrightness);

  // 그래픽(잔상 포함)이 있는 자리는 그래픽 우선, 없는 자리에만 글자 — 경계는
  // 부드럽게 크로스페이드. 글자는 이번 프레임 값만 쓰므로 잔상을 타지 않는다.
  // textBrightness가 0인(글자 글획이 전혀 없는) 자리는 smoothstep(-0.02,0.02,0-0)이
  // 정확히 0.5가 되어버려서, u_textActive가 켜진 순간 화면 전체(격자 포함)가 그
  // 자리의 색과 배경색 사이로 50% 섞여 흐려지는 버그가 있었다 — 글자 글획이 있는
  // 자리에서만 이 비교를 하도록 명시적으로 막아서, 글자와 안 겹치는 자리(격자 등)는
  // 글자가 있든 없든 완전히 같은 색 그대로 나오게 한다.
  float showText = (textBrightness > 0.001) ? smoothstep(-0.02, 0.02, textBrightness - graphicsBrightness) : 0.0;
  gl_FragColor = vec4(mix(srcColor, textColor, showText), 1.0);
}
`;

// --- Text/Color 캔버스 UI 합성 — 글자 레이어 다음, 가로선 분절 전에 적용되는
// 별도 패스. UI는 톤맵을 거치지 않고 흰색(스와치는 실제 색) 그대로 위에
// 덮이며, 그 아래쪽(배경/그래픽/글자)은 u_src에서 그대로 가져온다. ---
const UI_COMPOSITE_FRAG = `
precision highp float;
uniform sampler2D u_src;
uniform sampler2D u_uiTex;
uniform vec2 u_resolution;
void main(){
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec3 srcColor = texture2D(u_src, uv).rgb;
  vec4 ui = texture2D(u_uiTex, uv);
  gl_FragColor = vec4(mix(srcColor, ui.rgb, ui.a), 1.0);
}
`;

// 최종 결과(rtSharp)를 실제 화면(framebuffer null)에 그대로 복사하는 맨
// 마지막 블릿 패스 — finalProg(그레인)까지는 전부 오프스크린 렌더타겟에만
// 그리므로, 이 패스가 없으면 화면에 아무것도 나오지 않는다.
const BLIT_FRAG = `
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_resolution;
void main(){
  vec2 uv = gl_FragCoord.xy / u_resolution;
  gl_FragColor = vec4(texture2D(u_src, uv).rgb, 1.0);
}
`;

const FINAL_FRAG = `
precision highp float;
uniform sampler2D u_trail;
uniform vec2 u_resolution;
uniform float u_time;
uniform float u_grainAmount;
uniform float u_grainSize;
uniform float u_bgBrightness;

float hash12(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main(){
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec3 color = texture2D(u_trail, uv).rgb;
  vec2 grainCoord = floor(gl_FragCoord.xy / max(u_grainSize, 1.0));
  float grain = hash12(grainCoord + fract(u_time)*997.0) - 0.5;
  // 밝은 배경에서는 그레인이 탁하게 보이지 않도록 강도를 줄인다.
  float grainScale = mix(1.0, 0.4, u_bgBrightness);
  color += grain * u_grainAmount * grainScale;
  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

// 그라데이션 면을 수많은 얇은 가로선으로 분해하는 표현 패스. 그레인보다
// 먼저 적용되고(그레인은 지금처럼 맨 마지막), u_enabled가 0이면 입력을
// 그대로 반환해서 S키로 끈 상태는 이전 화면과 동일하다.
const SCANLINE_FRAG = `
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_resolution;
uniform float u_time;
uniform float u_enabled;
uniform float u_rowHeight;
uniform float u_lineThickness;
uniform float u_vEdgeSoft;
uniform float u_fragLength;
uniform float u_breakupContrast;
uniform float u_rowOffsetAmount;
uniform float u_blurWidth;
uniform float u_endFadeSoft;
uniform float u_changeSpeed;
uniform vec3 u_bgColor;
uniform float u_glitchSeed; // 글리치가 터질 때마다 JS에서 새로 바꿔주는 작은 시드 — 줄 밀림 패턴 자체가 바뀐 것처럼 보이게 한다

float hash11(float p){
  p = fract(p*0.1031);
  p *= p+33.33;
  p *= p+p;
  return fract(p);
}
float vnoise1(float x){
  float i = floor(x);
  float f = fract(x);
  float a = hash11(i);
  float b = hash11(i+1.0);
  float u = f*f*(3.0-2.0*f);
  return mix(a,b,u);
}

void main(){
  vec2 fc = gl_FragCoord.xy;
  vec3 bgColor = u_bgColor;

  if (u_enabled < 0.5){
    gl_FragColor = vec4(texture2D(u_src, fc/u_resolution).rgb, 1.0);
    return;
  }

  float rowH = max(u_rowHeight, 1.0);
  float row = floor(fc.y / rowH);
  float rowCenterY = (row+0.5)*rowH;
  float dy = abs(fc.y - rowCenterY);
  float halfLine = rowH*clamp(u_lineThickness,0.1,1.0)*0.5;
  float vSoft = max(u_vEdgeSoft, 0.1);
  float vMask = 1.0 - smoothstep(halfLine-vSoft, halfLine+vSoft, dy);

  if (vMask < 0.002){
    gl_FragColor = vec4(bgColor, 1.0);
    return;
  }

  float slowT = u_time*u_changeSpeed;
  float rowSeed = row*0.173 + 11.0 + u_glitchSeed;
  float rowOffset = (vnoise1(rowSeed + slowT) - 0.5) * 2.0 * u_rowOffsetAmount;
  float sampleX = fc.x + rowOffset;

  // 줄의 세로 중심 높이에서 가로로 넓게(가우시안) 블러 샘플링 -> 색이
  // 한쪽 극단으로 몰리지 않고 원래 그라데이션이 그대로 이어진다.
  float sigma = max(u_blurWidth, 0.5);
  const int BTAPS = 8;
  vec3 avgColor = vec3(0.0);
  float wsum = 0.0;
  for (int i=-BTAPS; i<=BTAPS; i++){
    float fi = float(i);
    float w = exp(-0.5*(fi*fi)/(sigma*sigma));
    vec2 sp = vec2(sampleX + fi*(sigma*2.2/float(BTAPS)), rowCenterY);
    avgColor += texture2D(u_src, sp/u_resolution).rgb * w;
    wsum += w;
  }
  avgColor /= wsum;
  float b = dot(avgColor, vec3(0.299,0.587,0.114));

  float freq = 1.0 / max(u_fragLength, 1.0);
  float n = vnoise1(sampleX*freq + rowSeed*7.0 + slowT*0.6);
  n = 0.5 + (n-0.5) * clamp(u_breakupContrast, 0.0, 1.0);

  float soft = clamp(u_endFadeSoft, 0.005, 0.5);
  float alpha = smoothstep(n-soft, n+soft, b);

  // 경계 쪽은 배경색으로, 안쪽은 원래 색으로 부드럽게 섞인다 (하드 컷 없음).
  vec3 color = mix(bgColor, avgColor, alpha) * vMask;
  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

// 카우스틱스 모드: 경로 메시 없이 화면 전체를 한 번에 계산하는 풀스크린 패스.
// 출력(r=밝기, g=blurAmount)은 RIBBON_FRAG와 같은 포맷이라 이후 블룸/톤맵/
// 트레일/스캔라인/그레인 파이프라인을 전혀 바꾸지 않고 그대로 통과시킨다.
const CAUSTICS_FRAG = `
#extension GL_OES_standard_derivatives : enable
precision highp float;

uniform vec2 u_resolution;
uniform float u_time;
uniform float u_waveScale;
uniform float u_waveCount;
uniform float u_waveSpeed;
uniform float u_warpAmount;
uniform float u_refraction;
uniform float u_densityCompress;
uniform float u_centerBrightness;
uniform float u_glowWidth;
uniform float u_glowIntensity;
uniform float u_ambientGlow;
uniform float u_flowSpeed;
uniform float u_pulseWidth;
uniform float u_baseline;

// 파문 — 실제 GPU 물결 시뮬레이션(ping-pong 높이 텍스처)의 결과를 그대로 읽는다.
uniform sampler2D u_simTex;
uniform vec2 u_simTexel;
uniform float u_rippleRefraction;
uniform float u_rippleFocusGain;
uniform float u_rippleShading;
uniform float u_rippleLightAngle;

float minDimGlobal;

float hash12(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float vnoise2(vec2 p){
  vec2 i = floor(p);
  vec2 f = fract(p);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0,0.0));
  float c = hash12(i + vec2(0.0,1.0));
  float d = hash12(i + vec2(1.0,1.0));
  vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
}

// 서로 다른 방향·주파수·속도·위상의 파동을 겹친 "수면 높이". 방향은 레이어마다
// 고정 해시값으로 흩어놓아 격자처럼 보이는 규칙적인 간섭을 피한다.
// 그래디언트(아래)를 해석적으로 쓰기 위해 높이도 같은 식을 그대로 쓴다.
float waveHeight(vec2 p, float t){
  float h = 0.0;
  for (int i=0; i<5; i++){
    if (float(i) >= u_waveCount) break;
    float fi = float(i);
    vec2 r = hash22(vec2(fi*17.13, fi*5.37 + 9.0));
    vec2 dir = vec2(cos(r.x*6.2831853), sin(r.x*6.2831853));
    float freq = u_waveScale * (0.55 + fi*0.4);
    float speed = u_waveSpeed * (0.35 + r.y*0.75) * (mod(fi, 2.0) < 0.5 ? 1.0 : -1.0);
    float phase = r.x*6.2831853 + r.y*3.1;
    h += sin(dot(p, dir)*freq + t*speed + phase) / (fi + 1.0);
  }
  return h;
}

// waveHeight의 해석적(analytic) 그래디언트. 야코비안 계산에 하드웨어 미분
// (dFdx/dFdy)을 거듭 쓰면 2차 미분에 해당해 양자화 잡음이 크게 보이므로,
// 적어도 1차 그래디언트는 수식으로 직접 구해서 잡음 없이 매끈하게 만든다.
vec2 waveGradient(vec2 p, float t){
  vec2 g = vec2(0.0);
  for (int i=0; i<5; i++){
    if (float(i) >= u_waveCount) break;
    float fi = float(i);
    vec2 r = hash22(vec2(fi*17.13, fi*5.37 + 9.0));
    vec2 dir = vec2(cos(r.x*6.2831853), sin(r.x*6.2831853));
    float freq = u_waveScale * (0.55 + fi*0.4);
    float speed = u_waveSpeed * (0.35 + r.y*0.75) * (mod(fi, 2.0) < 0.5 ? 1.0 : -1.0);
    float phase = r.x*6.2831853 + r.y*3.1;
    float c = cos(dot(p, dir)*freq + t*speed + phase);
    g += c * freq * dir / (fi + 1.0);
  }
  return g;
}

// waveGradient의 해석적 헤시안(2차 미분 행렬). sin의 미분이 cos이므로
// 닫힌 형태로 바로 나온다 — 유한차분을 전혀 쓰지 않으므로 waveScale/waveCount를
// 올려서 파장이 짧아져도 에일리어싱(표본 간격이 파장을 못 따라가서 선이
// 사라지는 문제)이 원천적으로 생기지 않는다.
mat2 waveHessian(vec2 p, float t){
  mat2 H = mat2(0.0);
  for (int i=0; i<5; i++){
    if (float(i) >= u_waveCount) break;
    float fi = float(i);
    vec2 r = hash22(vec2(fi*17.13, fi*5.37 + 9.0));
    vec2 dir = vec2(cos(r.x*6.2831853), sin(r.x*6.2831853));
    float freq = u_waveScale * (0.55 + fi*0.4);
    float speed = u_waveSpeed * (0.35 + r.y*0.75) * (mod(fi, 2.0) < 0.5 ? 1.0 : -1.0);
    float phase = r.x*6.2831853 + r.y*3.1;
    float theta = dot(p, dir)*freq + t*speed + phase;
    float coef = -sin(theta) * freq * freq / (fi + 1.0);
    H += coef * mat2(dir.x*dir.x, dir.x*dir.y, dir.x*dir.y, dir.y*dir.y);
  }
  return H;
}

// 굴절된 바닥 위치 p'(p) — 파동만의 함수. domain warp까지 포함해서 돌려준다.
// (이전 버전은 파문도 여기 굴절 그래디언트에 섞어 넣었는데, 그러면 파문의
// 기울기가 기존 그물의 야코비안 자체를 밀어버려서 — 특히 "펴지는"(det 커짐)
// 쪽에서는 — 멀쩡하던 빛이 사라지는 문제가 있었다. 그래서 기존 그물의 밀도는
// 이제 파동만으로 계산하고, 파문은 완전히 분리된 "덧붙는 밝기" 레이어로
// 아래쪽 rippleHeightAt/메인에서 따로 처리한다.)
vec2 refractedPos(vec2 pIn, float t){
  vec2 warpOffset = vec2(
    vnoise2(pIn*0.9 + t*0.015),
    vnoise2(pIn*0.9 + 41.0 - t*0.015)
  ) - 0.5;
  vec2 pwIn = pIn + warpOffset * u_warpAmount;
  vec2 gradH = waveGradient(pwIn, t);
  return pwIn + u_refraction * gradH;
}

// 한 지점에서의 "기존 그물" 코스틱 밀도(0..1, 파문과 무관). 굴절 사상 p→p'의
// 야코비안 행렬식으로 구한다 — 빛이 접히는 곳(det≈0)일수록 밀도가 커진다
// (실제 코스틱 현상). 야코비안 = I + 굴절강도×헤시안을 해석적으로 바로 쓴다
// (domain warp 자체의 미분은 무시 — 저주파라 기여가 작고, 이게 바로 전의
// 유한차분 에일리어싱 문제의 원인이었다).
float densityAt(vec2 pIn, float t){
  vec2 warpOffset = vec2(
    vnoise2(pIn*0.9 + t*0.015),
    vnoise2(pIn*0.9 + 41.0 - t*0.015)
  ) - 0.5;
  vec2 pw = pIn + warpOffset * u_warpAmount;
  mat2 H = waveHessian(pw, t);
  float Jxx = 1.0 + u_refraction * H[0][0];
  float Jyy = 1.0 + u_refraction * H[1][1];
  float Jxy = u_refraction * H[0][1];
  float det = Jxx*Jyy - Jxy*Jxy;
  float densityRaw = 1.0 / max(abs(det), 0.2);
  // det≈1(왜곡 없음)이 "기준"이라 그 상태에서는 빛이 전혀 없어야 한다 — 기준을
  // 넘어 실제로 모이는 만큼(excess)만 밝아지게 해서 접히는 곳(진짜 코스틱)만
  // 밝고 나머지는 어둡게 비워둔다. 무한대로 튀지 않게 부드럽게 압축.
  float excess = max(densityRaw - 1.0, 0.0);
  return 1.0 - exp(-u_densityCompress * excess);
}

void main(){
  vec2 fc = gl_FragCoord.xy;
  vec2 uv = fc / u_resolution;
  float minDim = min(u_resolution.x, u_resolution.y);
  minDimGlobal = minDim;
  vec2 p = fc / minDim;

  // 파문 — 실제로 시뮬레이션된 수면 높이를 읽는다. 그려진 선이 아니라 이
  // 텍스처 자체가 "수면의 움직임"이고, 아래에서 굴절/집광/음영 전부 여기서
  // 나온다. 중심차분으로 그래디언트(기울기)와 라플라시안(곡률)을 구한다.
  float simC  = texture2D(u_simTex, uv).r;
  float simL  = texture2D(u_simTex, uv - vec2(u_simTexel.x, 0.0)).r;
  float simR  = texture2D(u_simTex, uv + vec2(u_simTexel.x, 0.0)).r;
  float simD  = texture2D(u_simTex, uv - vec2(0.0, u_simTexel.y)).r;
  float simU_ = texture2D(u_simTex, uv + vec2(0.0, u_simTexel.y)).r;
  vec2 simGrad = vec2(simR - simL, simU_ - simD);
  float simLap = (simL + simR + simD + simU_ - 4.0*simC);

  // a) 굴절: 코스틱스를 계산하는 좌표 자체를 수면 기울기 방향으로 민다 —
  // 그 결과 아래의 밀도/흐름 계산이 전부 이 밀린 좌표를 쓰므로, 빛 그물이
  // 파문에 의해 실제로 휘고 끊기고 다시 이어진다(따로 그려지는 선이 아니다).
  vec2 pRippled = p + simGrad * u_rippleRefraction;

  vec2 pPrime = refractedPos(pRippled, u_time);

  // 수학적으로 정확한 접힘선은 몇 픽셀 폭이라 가로선 분절(블러+임계값) 단계에서
  // 거의 사라진다. 주변 몇 곳에서도 같은 밀도를 샘플링해 최댓값을 취해서
  // (모폴로지 dilate) 선 주위에 몇~십 픽셀 폭의 "닿는 거리"를 만든다 — 선
  // 자체의 수학은 그대로 두고, 가로선 분절/블룸과 어울리는 두께만 보강한다.
  float density01 = densityAt(pRippled, u_time);
  const int DILATE_N = 7;
  for (int i=0; i<DILATE_N; i++){
    float ang = (float(i)/float(DILATE_N)) * 6.2831853;
    vec2 dirA = vec2(cos(ang), sin(ang));
    density01 = max(density01, densityAt(pRippled + dirA*6.0/minDim, u_time) * 0.95);
    density01 = max(density01, densityAt(pRippled + dirA*11.0/minDim, u_time) * 0.75);
    density01 = max(density01, densityAt(pRippled + dirA*17.0/minDim, u_time) * 0.5);
  }

  // b) 집광: 수면 곡률(라플라시안)이 볼록한 곳(음수)은 빛이 모여 밝고, 오목한
  // 곳(양수)은 흩어져 어둡다 — 기존 그물 위에 더하는 별도의 밝기.
  // c) 입체 음영: 기울기(법선)와 비스듬한 빛 방향의 내적으로 고리의 한쪽만
  // 살짝 밝게 — 집광으로 생긴 밝기에만 곱해서, 수면이 평평한 곳엔 영향이 없다.
  float focusPeak = clamp(max(0.0, -simLap) * u_rippleFocusGain, 0.0, 1.3);
  // 밝기 대비를 세워서(거듭제곱) 그라데이션 맵의 중간 밝기(청록) 구간에 걸치는
  // 폭을 줄인다 — 굴절/집광 "세기"(refraction/focusGain)는 그대로 두고 밝기
  // 곡선만 가파르게 해서, 빛 선처럼 밝은 부분은 쨍하고 어두운 부분은 빠르게
  // 배경으로 돌아가게 한다(파문만 따로 칠해진 것처럼 보이지 않게).
  float focusSharp = pow(clamp(focusPeak / 1.3, 0.0, 1.0), 2.2) * 1.3;
  float gradLen = length(simGrad);
  vec2 lightDir2 = vec2(cos(u_rippleLightAngle), sin(u_rippleLightAngle));
  float shadeDot = gradLen > 1e-6 ? dot(simGrad/gradLen, lightDir2) : 0.0;
  float shadedPeak = focusSharp * (1.0 + shadeDot * u_rippleShading);
  density01 = clamp(density01 + max(shadedPeak, 0.0), 0.0, 1.3);

  // 선을 따라 흐르는 빛: 보로노이 각도 대신, 굴절된 좌표 p' 공간에서 천천히
  // 움직이는 노이즈 위상으로 빛 덩어리가 미끄러지듯 이동한다. 2개 레이어를
  // 서로 다른 방향/속도로 섞어서 구역마다 흐름이 달라 보이게 한다.
  float flowPhase = 0.0;
  for (int i=0; i<2; i++){
    vec2 fr = hash22(vec2(float(i)*29.3 + 3.0, float(i)*13.1 + 7.0));
    vec2 dir = vec2(cos(fr.x*6.2831853), sin(fr.x*6.2831853));
    flowPhase += vnoise2(pPrime*1.6 + dir*u_time*u_flowSpeed*(0.4 + fr.y*0.8)) - 0.5;
  }
  // (voronoi 버전의 narrow gaussian pulse는 "선 위의 1차원 위치"가 있어야
  // 유효한데, 여기선 flowPhase가 화면 전체에 걸친 2차원 스칼라장이라 그대로
  // 쓰면 밝은 지점이 선과 거의 안 겹쳐서 대부분 안 보이게 된다. 대신 전체
  // 구간을 고르게 덮는 부드러운 사인 변조를 쓰고, pulseWidth로 대비만 조절.
  float sinePulse = 0.5 + 0.5*sin(flowPhase*6.2831853 - u_time*u_flowSpeed*0.6);
  float pulses = pow(sinePulse, 1.0/clamp(u_pulseWidth*6.0, 0.25, 6.0));

  float core = pow(clamp(density01, 0.0, 1.0), 0.45) * u_centerBrightness;
  // 화면 전체를 덮는 독립적인 저주파 노이즈 필드는 가로선 분절의 줄별 수평
  // 오프셋과 겹치면서 대각선 모아레를 만든다. 그래서 ambient는 화면 전체가
  // 아니라 "이미 밝은 카우스틱 선 주변"에서만 나오게, 이미 계산된(dilate된)
  // density01에 기대어 공간적으로 제한한다 — 선에서 먼 곳은 정확히 0.
  float ambientMask = smoothstep(0.0, 0.2, density01);
  float ambient = u_ambientGlow * ambientMask * (0.5 + 0.5*vnoise2(p*1.4 + u_time*0.02));

  // 흐름 펄스의 위상이 하필 낮은 쪽에서 시작하면 "처음엔 안 보이다가 서서히
  // 나타나는" 것처럼 보일 수 있다. 그런 일이 없도록 바닥(baseline)과 별개로
  // core의 절반은 pulses와 무관하게 항상 보장한다.
  float lineVal = max(core * mix(u_baseline, 1.0, pulses), core * 0.55);
  lineVal += core * u_glowIntensity * 0.3;
  lineVal += ambient;

  float blurAmt = clamp(density01 * u_glowWidth, 0.0, 1.0);

  // 가장자리 날카로움(선 경계일수록 큼) — b채널에 실어서 콤포지트 패스가
  // 아주 약한 무지개 번짐을 선 가장자리에만 입힐 수 있게 한다.
  float edgeSharp = clamp(length(vec2(dFdx(lineVal), dFdy(lineVal))) * 6.0, 0.0, 1.0);

  gl_FragColor = vec4(clamp(lineVal, 0.0, 1.3), blurAmt, edgeSharp, 1.0);
}
`;

// 카우스틱스 파문의 물결 시뮬레이션(고전적인 2D 파동방정식 ping-pong).
// 텍스처는 r=현재 높이, g=이전 프레임 높이. 매 프레임:
//   새 높이 = (이웃 4개 평균 합)/2 - 이전 높이, 그리고 감쇠를 곱한다.
// 클릭/드래그로 생긴 "물방울"(코사인 모양 범프)을 이번 프레임에만 한 번 더한다.
const SIM_FRAG = `
precision highp float;
uniform sampler2D u_simTex;
uniform vec2 u_simRes;
uniform float u_damping;

const int MAX_INJECT = 8;
uniform vec2 u_injectPos[MAX_INJECT];
uniform float u_injectStrength[MAX_INJECT];
uniform float u_injectRadius[MAX_INJECT];
uniform float u_injectCount;

void main(){
  vec2 uv = gl_FragCoord.xy / u_simRes;
  vec2 texel = 1.0 / u_simRes;
  float hL = texture2D(u_simTex, uv - vec2(texel.x, 0.0)).r;
  float hR = texture2D(u_simTex, uv + vec2(texel.x, 0.0)).r;
  float hD = texture2D(u_simTex, uv - vec2(0.0, texel.y)).r;
  float hU = texture2D(u_simTex, uv + vec2(0.0, texel.y)).r;
  vec2 cur = texture2D(u_simTex, uv).rg; // r=현재 높이, g=이전 높이

  float newHeight = (hL + hR + hD + hU) * 0.5 - cur.g;
  newHeight *= u_damping;

  // 가장자리에서 자연스럽게 흡수되도록 경계 쪽에 추가 감쇠를 건다(반사 방지).
  float edge = min(min(uv.x, 1.0-uv.x), min(uv.y, 1.0-uv.y));
  float edgeDamp = smoothstep(0.0, 0.06, edge);
  newHeight *= mix(0.82, 1.0, edgeDamp);

  // 새로 주입하는 물방울은 "속도 0"으로 떨어뜨려야 한다 — 높이(r)에만 더하면
  // (이전 높이는 그대로라서) 한 프레임 만에 솟은 것처럼 되어 암시적 속도가
  // 생기고, 다음 프레임들에서 그 속도가 계속 더해지며 기하급수적으로
  // 발산한다(실제로 겪은 버그). 그래서 이전 높이(g)에도 같은 양을 더해서
  // 속도는 그대로 두고 높이만 끌어올린다.
  float totalBump = 0.0;
  for (int i=0; i<MAX_INJECT; i++){
    if (float(i) >= u_injectCount) break;
    // uv의 x/y는 각각 simW, simH 텍셀에 대응하는데 simW≠simH(화면이 정사각형이
    // 아니라서)라서, uv를 그대로 distance()에 넣으면 원이 아니라 타원이 된다.
    // 텍셀은 정사각형(=물리적으로 등방)이므로 u_simRes를 곱해 텍셀 단위로
    // 바꾼 뒤 거리를 재야 진짜 원이 나온다.
    vec2 diffTex = (uv - u_injectPos[i]) * u_simRes;
    float d = length(diffTex);
    float r = max(u_injectRadius[i], 0.0001);
    float t = clamp(d / r, 0.0, 1.0);
    totalBump += u_injectStrength[i] * 0.5 * (1.0 + cos(t * 3.14159265));
  }

  gl_FragColor = vec4(newHeight + totalBump, cur.r + totalBump, 0.0, 1.0);
}
`;

// ============================================================
// WebGL 프로그램 셋업
// ============================================================
function compileShader(type, src){
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)){
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('Shader compile error:\n' + log);
  }
  return sh;
}
function makeProgram(vertSrc, fragSrc){
  const vs = compileShader(gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl.FRAGMENT_SHADER, fragSrc);
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)){
    throw new Error('Program link error:\n' + gl.getProgramInfoLog(p));
  }
  return p;
}

const FULLSCREEN_VERT = `
attribute vec2 a_fspos;
void main(){ gl_Position = vec4(a_fspos, 0.0, 1.0); }
`;

let ribbonProg, symBlurProg, compositeProg, gridCompProg, textCompProg, uiCompProg, blitProg, finalProg, scanlineProg, causticsProg, simProg;
try {
  ribbonProg = makeProgram(RIBBON_VERT, RIBBON_FRAG);
  symBlurProg = makeProgram(FULLSCREEN_VERT, SYM_BLUR_FRAG);
  compositeProg = makeProgram(FULLSCREEN_VERT, COMPOSITE_FRAG);
  gridCompProg = makeProgram(FULLSCREEN_VERT, GRID_COMPOSITE_FRAG);
  textCompProg = makeProgram(FULLSCREEN_VERT, TEXT_COMPOSITE_FRAG);
  uiCompProg = makeProgram(FULLSCREEN_VERT, UI_COMPOSITE_FRAG);
  blitProg = makeProgram(FULLSCREEN_VERT, BLIT_FRAG);
  finalProg = makeProgram(FULLSCREEN_VERT, FINAL_FRAG);
  scanlineProg = makeProgram(FULLSCREEN_VERT, SCANLINE_FRAG);
  causticsProg = makeProgram(FULLSCREEN_VERT, CAUSTICS_FRAG);
  simProg = makeProgram(FULLSCREEN_VERT, SIM_FRAG);
} catch (e){
  showError(e.message);
  throw e;
}

const fsQuadBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, fsQuadBuf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
function bindFullscreenQuad(prog){
  const a = gl.getAttribLocation(prog, 'a_fspos');
  gl.bindBuffer(gl.ARRAY_BUFFER, fsQuadBuf);
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
}

const ribbonAttribs = {
  a_pos: gl.getAttribLocation(ribbonProg, 'a_pos'),
  a_normal: gl.getAttribLocation(ribbonProg, 'a_normal'),
  a_t: gl.getAttribLocation(ribbonProg, 'a_t'),
  a_cross: gl.getAttribLocation(ribbonProg, 'a_cross'),
  a_theta: gl.getAttribLocation(ribbonProg, 'a_theta'),
  a_width: gl.getAttribLocation(ribbonProg, 'a_width'),
};
function bindRibbonVBO(vbo){
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo.buf);
  const stride = 8*4;
  gl.enableVertexAttribArray(ribbonAttribs.a_pos);
  gl.vertexAttribPointer(ribbonAttribs.a_pos, 2, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(ribbonAttribs.a_normal);
  gl.vertexAttribPointer(ribbonAttribs.a_normal, 2, gl.FLOAT, false, stride, 8);
  gl.enableVertexAttribArray(ribbonAttribs.a_t);
  gl.vertexAttribPointer(ribbonAttribs.a_t, 1, gl.FLOAT, false, stride, 16);
  gl.enableVertexAttribArray(ribbonAttribs.a_cross);
  gl.vertexAttribPointer(ribbonAttribs.a_cross, 1, gl.FLOAT, false, stride, 20);
  gl.enableVertexAttribArray(ribbonAttribs.a_theta);
  gl.vertexAttribPointer(ribbonAttribs.a_theta, 1, gl.FLOAT, false, stride, 24);
  gl.enableVertexAttribArray(ribbonAttribs.a_width);
  gl.vertexAttribPointer(ribbonAttribs.a_width, 1, gl.FLOAT, false, stride, 28);
}

function uniformsOf(prog, names){
  const u = {};
  names.forEach(n => { u[n] = gl.getUniformLocation(prog, n); });
  return u;
}
const ribbonU = uniformsOf(ribbonProg, ['u_origin','u_resolution','u_imageScale','u_imageOffset','u_lineWidth','u_time','u_flowSpeed','u_pulseWidth','u_baseline','u_isRedLoop','u_tipMaxScale','u_tipSharpness','u_loopTipMul','u_flowDir','u_flowSpeedMul','u_screenSpace','u_cssResolution']);
const symBlurU = uniformsOf(symBlurProg, ['u_src','u_texel','u_dir','u_radius']);
const compU = uniformsOf(compositeProg, ['u_sharp','u_bloom','u_bloomTip','u_trailPrev','u_resolution','u_bloomAmount','u_trailDecay','u_tone0','u_tone1','u_tone2','u_tone3','u_tone4','u_tone5','u_causticsActive','u_rainbowAmount']);
const gridCompU = uniformsOf(gridCompProg, ['u_src','u_hudTex','u_resolution','u_time','u_enabled','u_hudEnabled','u_majorCols','u_lineThickness','u_outerLineThickness','u_dashLen','u_dashGap','u_tickLen','u_axisTickLen','u_axisBrightness','u_outerBrightness','u_hideEdgeCol','u_curveStrength','u_falloff','u_glowWidth','u_arcCount','u_edgeBars','u_glitchFreq','u_glitchIntensity','u_tone0','u_tone1','u_tone2','u_tone3','u_tone4','u_tone5']);
const textCompU = uniformsOf(textCompProg, ['u_src','u_resolution','u_tone0','u_tone1','u_tone2','u_tone3','u_tone4','u_tone5',
  'u_textActive','u_textTex','u_textBrightness','u_textObjCount','u_textObjBounds',
  'u_bubbleLensActive','u_bubbleLensStrength','u_bubbleCount','u_bubbleCenters','u_bubbleRadii',
  'u_textRippleActive','u_simTex','u_simTexel','u_textRippleRefraction']);
const uiCompU = uniformsOf(uiCompProg, ['u_src','u_uiTex','u_resolution']);
const blitU = uniformsOf(blitProg, ['u_src','u_resolution']);
const finalU = uniformsOf(finalProg, ['u_trail','u_resolution','u_time','u_grainAmount','u_grainSize','u_bgBrightness']);
const scanlineU = uniformsOf(scanlineProg, ['u_src','u_resolution','u_time','u_enabled','u_rowHeight','u_lineThickness','u_vEdgeSoft','u_fragLength','u_breakupContrast','u_rowOffsetAmount','u_blurWidth','u_endFadeSoft','u_changeSpeed','u_bgColor','u_glitchSeed']);
const causticsU = uniformsOf(causticsProg, ['u_resolution','u_time','u_waveScale','u_waveCount','u_waveSpeed','u_warpAmount','u_refraction','u_densityCompress','u_centerBrightness','u_glowWidth','u_glowIntensity','u_ambientGlow','u_flowSpeed','u_pulseWidth','u_baseline','u_simTex','u_simTexel','u_rippleRefraction','u_rippleFocusGain','u_rippleShading','u_rippleLightAngle']);
const simU = uniformsOf(simProg, ['u_simTex','u_simRes','u_damping','u_injectPos','u_injectStrength','u_injectRadius','u_injectCount']);

// ============================================================
// FBO 헬퍼
// ============================================================
function createTargetTexture(w, h){
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE){
    showError('FBO incomplete: 0x' + status.toString(16));
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fbo, w, h };
}

let rtSharp, rtTempH, rtBloom, rtBloomTip, rtPreGrain, rtTrailA, rtTrailB, trailFront, trailBack;
function buildTargets(w, h){
  rtSharp = createTargetTexture(w, h);
  rtTempH = createTargetTexture(w, h);
  rtBloom = createTargetTexture(w, h);
  rtBloomTip = createTargetTexture(w, h);
  rtPreGrain = createTargetTexture(w, h);
  rtTrailA = createTargetTexture(w, h);
  rtTrailB = createTargetTexture(w, h);
  trailFront = rtTrailA;
  trailBack = rtTrailB;
  const bg = currentPresetRGBArray(performance.now())[0];
  [rtTrailA, rtTrailB].forEach(rt => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
    gl.viewport(0, 0, w, h);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  });
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

// 카우스틱스 파문의 물결 시뮬레이션용 float 텍스처(r=높이, g=이전 높이).
function createFloatTargetTexture(w, h){
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fbo, w, h, complete };
}

let simW = 0, simH = 0, simFront, simBack;
function buildSimTargets(w, h){
  simW = Math.max(2, Math.floor(w / causticsParams.simScale));
  simH = Math.max(2, Math.floor(h / causticsParams.simScale));
  simFront = createFloatTargetTexture(simW, simH);
  simBack = createFloatTargetTexture(simW, simH);
  [simFront, simBack].forEach(rt => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
    gl.viewport(0, 0, simW, simH);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  });
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

// ============================================================
// 파라미터 / GUI
// ============================================================
function hexToRgb01(hex){
  const n = parseInt(hex.replace('#',''), 16);
  return [((n>>16)&255)/255, ((n>>8)&255)/255, (n&255)/255];
}
function luminance01(rgb){
  return 0.299*rgb[0] + 0.587*rgb[1] + 0.114*rgb[2];
}
function rgb01ToCss(rgb, alpha){
  const r = Math.round(Math.max(0, Math.min(1, rgb[0])) * 255);
  const g = Math.round(Math.max(0, Math.min(1, rgb[1])) * 255);
  const b = Math.round(Math.max(0, Math.min(1, rgb[2])) * 255);
  return alpha === undefined ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`;
}

// ============================================================
// 색 프리셋 5개 — Color 패널(색 직접 조절)을 대신한다. C 키로 1→2→3→4→5→1
// 순서로 순환하고, 바뀔 때 0.4초 동안 RGB 공간에서 smoothstep으로 부드럽게
// 넘어간다. 격자/HUD/글자/그래픽 전부 같은 톤맵(computeToneRamp)을 쓰므로
// 여기 하나만 바꾸면 다 같이 바뀐다.
// ============================================================
const COLOR_PRESETS = [
  { bg: '#000000', tones: ['#0a2a6e', '#1f6fd6', '#2fc6c0', '#bdeedd', '#fbf6e8'] }, // 1 기본
  { bg: '#0b1f5c', tones: ['#1a3a8f', '#3d6fe0', '#6fb8ff', '#c8e6ff', '#f4fbff'] }, // 2 파랑 배경
  { bg: '#d41a00', tones: ['#d41a00', '#6a2fa0', '#00c9a7', '#5fffd8', '#f2fff9'] }, // 3 빨강 배경, 민트 빛(쨍하게)
  { bg: '#ffffff', tones: ['#eef7fb', '#2fb8e8', '#00d4b4', '#4dffd2', '#dafff4'] }, // 4 흰 배경, 하늘·청록 빛(쨍하게)
  { bg: '#000000', tones: ['#10000f', '#3a0040', '#da26d0', '#ff68f2', '#7fe8ff'] }, // 5 검정 배경, 보라·하늘 빛(쨍하게, 핑크 조금 더 밝게)
  // 6: 사용자가 보내준 레퍼런스 스크린샷(스크린샷 2026-12-10 오후 12.01.16.png)에서
  // 직접 픽셀을 뽑아 만든 프리셋 — 배경은 이미지에서 가장 흔한 틸/스틸블루
  // (rgb(60,120,160), 샘플 7667개로 압도적 1위), 가장 밝은 지점은 거의 흰색에
  // 가까운 따뜻한 크림(rgb(250,244,237))이었다. 그 사이를 하늘색 → 옅은 민트로
  // 자연스럽게 이어지는 램프로 채웠다.
  { bg: '#3c78a0', tones: ['#4e92b8', '#6fb2d6', '#9ed1dc', '#dcf0d9', '#faf4ed'] }, // 6 틸(이미지 추출), 하늘·크림 빛
  // 7: "주황색 배경에 노란색 글씨와 그래픽" — 배경은 진한 주황, 톤은 주황 →
  // 호박색 → 황금색 → 밝은 노랑 → 거의 흰 노랑으로 끝난다(다른 프리셋들의
  // 마지막 톤이 전부 거의 흰색에 가까운 것과 같은 패턴).
  { bg: '#c1440e', tones: ['#e8600a', '#ffa726', '#ffd54f', '#ffee58', '#fffde7'] }, // 7 주황 배경, 노란 빛
];
let presetIndex = 0;
const PRESET_TRANSITION_MS = 400;
let presetTransitionStartMs = -Infinity;
let presetFromRGB = null; // 전환 시작 시점의 [bg,t1,t2,t3,t4,t5] RGB01 스냅샷(전환 중이 아니면 null)

function presetToRGBArray(preset){
  return [hexToRgb01(preset.bg), ...preset.tones.map(hexToRgb01)];
}
function currentPresetRGBArray(nowMs){
  const target = presetToRGBArray(COLOR_PRESETS[presetIndex]);
  if (!presetFromRGB) return target;
  const t = Math.min(1, (nowMs - presetTransitionStartMs) / PRESET_TRANSITION_MS);
  if (t >= 1){ presetFromRGB = null; return target; }
  const e = t*t*(3-2*t); // smoothstep — 시작/끝이 더 부드럽다
  return target.map((c, i) => [0,1,2].map(ch => presetFromRGB[i][ch] + (c[ch]-presetFromRGB[i][ch])*e));
}
function cyclePreset(dir){
  presetFromRGB = currentPresetRGBArray(performance.now()); // 전환 중이어도 "지금 보이는 색"에서 다시 시작
  presetIndex = (presetIndex + dir + COLOR_PRESETS.length) % COLOR_PRESETS.length;
  presetTransitionStartMs = performance.now();
  if (typeof applyGridGroupForPreset === 'function') applyGridGroupForPreset(presetIndex);
  if (typeof rebuildHudTexture === 'function') rebuildHudTexture(hudLastT); // HUD의 PRESET 번호 즉시 갱신
}

// 톤맵의 1단계(tone1)가 배경보다 어두우면(=어두운 배경 전제로 만든 값)
// 밝은 배경 위에서 테두리처럼 보이므로, 그 경우엔 그 단계를 건너뛰고
// 배경색으로 대체한다 (어두운 배경에서는 항상 tone1이 더 밝으므로 원래와 동일,
// 흰 배경(프리셋 4)에서는 이 규칙이 그대로 적용되어 테두리를 막아준다).
function computeToneRamp(){
  const [bg, t1, t2, t3, t4, t5] = currentPresetRGBArray(performance.now());
  const bgLum = luminance01(bg);
  const effT1 = (luminance01(t1) < bgLum) ? bg : t1;
  return [bg, effT1, t2, t3, t4, t5];
}

const params = {
  flowSpeed: 2.62,
  imageScale: 0.76,
  offsetX: 0.0,
  offsetY: 0.0,
  lineWidth: 28,
  pulseWidth: 0.09,
  baseline: 0.3,
  bloomAmount: 0.5,
  trailDecay: 0.21,
  grainAmount: 0.08,
  grainSize: 2.3,
  tipMaxScale: 2.2,
  tipSharpness: 3,
  loopTipMul: [1.0, 0.9, 0.8, 0.7],
  gridEnabled: true,
  gridMajorCols: IS_MOBILE ? 6 : 10, // 정사각형 칸 — 모바일은 폭이 좁아 칸 수를 줄여 눈금/숫자가 안 뭉치게 한다. 세로는 같은 칸 크기로 반복
  gridLineThickness: 2.6, // 축·눈금 두께 — 축은 지금 그대로 유지
  gridOuterLineThickness: 4.5, // 축 외 나머지 격자선 두께(기존의 약 1.7배) — 축과 별도로 조절
  gridDashLen: 10, // 점선을 이루는 선분 길이(px)
  gridDashGap: 10, // 선분 사이 간격(px) — 기존의 2배
  gridTickLen: 4, // 칸을 5등분하는 일반 눈금 길이(선 양쪽으로, px)
  gridAxisTickLen: 18, // 축 위의 눈금 길이(더 길게, px) — 촘촘히 박혀 사다리처럼 보이게
  // 격자/수치 전용 "빠른 그라데이션" 곡선(fastRamp, GRID_COMPOSITE_FRAG 참고) — 원본
  // 밝기가 낮아도(얇은 선) curveStrength만큼 빠르게 1에 밀어올려 선 중심이 그라데이션
  // 맵의 가장 밝은 색까지 확실히 닿고, 배경으로 꺼지는 구간만 짧게 남는다. 그 다음
  // 축/격자 각각의 천장값(axisBrightness/outerBrightness)으로 도달 색의 높낮이를 가른다 —
  // 축은 거의 1(가장 밝은 끝 색), 바깥 격자는 그보다 한 단계 낮게. 그래픽 쪽 toneMap은 그대로.
  gridAxisBrightness: 1.0,
  gridOuterBrightness: 0.8, // 축보다 한 단계 아래지만 화면 전체에 확실히 보이게
  gridCurveStrength: 4.5,
  gridFalloff: 0.15, // 가장자리로 갈수록 아주 살짝만 흐려짐
  gridGlowWidth: 1.8, // 넓게 뭉개지지 않는, 살짝 빛나는 정도
  gridHudEnabled: true,
  gridHudFontSize: 10,
  gridTitleEnabled: true,
  gridArcCount: 0,
  gridEdgeBars: false,
  gridGlitchFreq: 0.25,
  gridGlitchIntensity: 0.3,
};

// 스캔라인 분해 효과는 이제 조절 패널에서 뺀 고정값 — 모드별로 다르고, 항상 켜져
// 있다(이전의 S 키 on/off도 제거). 모드를 바꾸면 해당 모드의 값이 그대로 적용된다.
const SCANLINE_ROW_HEIGHT = 3.5; // 모든 모드에서 동일
const SCANLINE_BY_MODE = {
  blackhole: { rowHeight: SCANLINE_ROW_HEIGHT, lineThickness: 3, vEdgeSoft: 1.4, fragLength: 59, breakupContrast: 0, rowOffsetAmount: 2.5, blurWidth: 4.5, endFadeSoft: 0.4,   changeSpeed: 0.08 },
  bubbles:   { rowHeight: SCANLINE_ROW_HEIGHT, lineThickness: 3, vEdgeSoft: 1.4, fragLength: 59, breakupContrast: 0, rowOffsetAmount: 2.5, blurWidth: 4.5, endFadeSoft: 0.355, changeSpeed: 0.08 },
  branch:    { rowHeight: SCANLINE_ROW_HEIGHT, lineThickness: 3, vEdgeSoft: 1.4, fragLength: 59, breakupContrast: 0, rowOffsetAmount: 2.5, blurWidth: 4.5, endFadeSoft: 0.355, changeSpeed: 0.08 },
  caustics:  { rowHeight: SCANLINE_ROW_HEIGHT, lineThickness: 3, vEdgeSoft: 1.4, fragLength: 59, breakupContrast: 0, rowOffsetAmount: 2.5, blurWidth: 4.5, endFadeSoft: 0.36,  changeSpeed: 0.08 },
};

// ============================================================
// 줄 밀림 글리치 — 평소엔 SCANLINE_BY_MODE의 고정 rowOffsetAmount(2.5) 그대로
// 있다가, 가끔 랜덤한 순간에 순식간에 크게 튀었다 돌아온다. SCANLINE_BY_MODE
// 원본 값은 전혀 건드리지 않고, 매 프레임 "지금 실제로 셰이더에 넘길 값"만
// 따로 계산한다(tickScanlineGlitch). 전역 하나로 모든 모드에 똑같이 적용된다.
// ============================================================
const SCANLINE_GLITCH_PARAMS = {
  enabled: true,
  maxOffset: 9,       // 글리치 정점에서의 rowOffsetAmount
  minIntervalSec: 2,   // 글리치 사이 최소 대기 시간
  maxIntervalSec: 6,   // 글리치 사이 최대 대기 시간
  holdMs: 90,          // 정점에서 머무는 시간
};
const GLITCH_RISE_MS = 40, GLITCH_FALL_MS = 120;
const GLITCH_DOUBLE_CHANCE = 0.3;
let glitchState = 'idle'; // 'idle' | 'rising' | 'holding' | 'falling'
let glitchPhaseStartMs = 0;
let glitchNextTriggerMs = -Infinity; // idle 상태에서 이 시각이 되면 다음 글리치 시작
let glitchSeedValue = 0; // 지금 셰이더에 넘기는 u_glitchSeed — 새 글리치가 시작될 때만 바뀐다
let glitchIsDoubling = false; // 방금 더블 글리치의 첫 번째 튐을 끝낸 상태(한 번만 더 잇는다)

function scheduleNextGlitch(nowMs){
  const span = Math.max(0, SCANLINE_GLITCH_PARAMS.maxIntervalSec - SCANLINE_GLITCH_PARAMS.minIntervalSec);
  glitchNextTriggerMs = nowMs + (SCANLINE_GLITCH_PARAMS.minIntervalSec + Math.random() * span) * 1000;
}
// baseOffset: 그 모드의 평소 rowOffsetAmount(2.5). 매 프레임 호출해서
// {offset, seed}를 돌려받아 그대로 u_rowOffsetAmount/u_glitchSeed에 넣는다.
function tickScanlineGlitch(nowMs, baseOffset){
  if (!SCANLINE_GLITCH_PARAMS.enabled){
    glitchState = 'idle';
    glitchIsDoubling = false;
    return { offset: baseOffset, seed: 0 };
  }
  if (glitchState === 'idle'){
    if (glitchNextTriggerMs === -Infinity) scheduleNextGlitch(nowMs);
    if (nowMs >= glitchNextTriggerMs){
      glitchState = 'rising';
      glitchPhaseStartMs = nowMs;
      glitchSeedValue = Math.random() * 1000;
    }
    return { offset: baseOffset, seed: 0 };
  }
  if (glitchState === 'rising'){
    const t = Math.min(1, (nowMs - glitchPhaseStartMs) / GLITCH_RISE_MS);
    if (t >= 1){ glitchState = 'holding'; glitchPhaseStartMs = nowMs; }
    return { offset: baseOffset + (SCANLINE_GLITCH_PARAMS.maxOffset - baseOffset) * t, seed: glitchSeedValue };
  }
  if (glitchState === 'holding'){
    if (nowMs - glitchPhaseStartMs >= SCANLINE_GLITCH_PARAMS.holdMs){
      glitchState = 'falling';
      glitchPhaseStartMs = nowMs;
    }
    return { offset: SCANLINE_GLITCH_PARAMS.maxOffset, seed: glitchSeedValue };
  }
  // 'falling'
  const t = Math.min(1, (nowMs - glitchPhaseStartMs) / GLITCH_FALL_MS);
  if (t >= 1){
    if (!glitchIsDoubling && Math.random() < GLITCH_DOUBLE_CHANCE){
      // 연달아 두 번 튀는 더블 글리치 — 쉬지 않고 바로 다시 상승.
      glitchIsDoubling = true;
      glitchState = 'rising';
      glitchPhaseStartMs = nowMs;
      glitchSeedValue = Math.random() * 1000;
      return { offset: baseOffset, seed: glitchSeedValue };
    }
    glitchIsDoubling = false;
    glitchState = 'idle';
    scheduleNextGlitch(nowMs);
    return { offset: baseOffset, seed: 0 };
  }
  return { offset: SCANLINE_GLITCH_PARAMS.maxOffset + (baseOffset - SCANLINE_GLITCH_PARAMS.maxOffset) * t, seed: glitchSeedValue };
}

// ============================================================
// 글자 레이어 설정 — 모든 모드 공통. 내용/크기/위치만 localStorage에
// 저장해서 새로고침해도 유지한다(읽기/쓰기 둘 다 실패해도 동작하도록 try/catch).
// ============================================================
const TEXT_STORAGE_KEY = 'arcmatrix_text_v1';
// 공용 스타일 — 모든 글자 블록이 공유한다(패널에서 뺀 확정값들 + 항상 켜진
// visible). 블록마다 다른 값(content/fontSize/xFrac/yFrac)은 textObjects의
// 각 항목에 둔다 — "여러 개를 쓸 수 있게" 요청으로 단일 textParams에서 분리.
const textParams = {
  letterSpacing: 1.5,        // px — 확정값, 패널에서 뺌
  lineHeight: 0.8,           // 줄 간격 배율 — 확정값, 패널에서 뺌
  align: 'center',           // 확정값, 패널에서 뺌
  visible: true,              // 확정값(항상 표시), 패널에서 뺌
  brightness: 1.0,           // 확정값, 패널에서 뺌
  bubbleLensStrength: 1.5,   // 확정값, 패널에서 뺌
  causticsRefraction: 66.0,  // 확정값, 패널에서 뺌
};
const TEXT_DEFAULT_FONT_SIZE = IS_MOBILE ? 60 : 64; // "더 키워줘" -- 36→44로는 부족하다고 해서 데스크톱(64)에 더 가깝게 다시 올림
// 독립된 글자 블록들 — 빈 화면을 한 번 클릭하면 그 자리에 새로 생겨서
// 활성 블록이 되고(바로 타이핑 가능), 기존 블록을 클릭하면 그 블록이
// 활성 블록이 된다. 각 항목: { content, fontSize, xFrac, yFrac, bboxDevice }
// (xFrac/yFrac = 화면 폭/높이 대비 글자 중심 비율 — 창 크기가 바뀌어도 유지,
// bboxDevice는 rebuildTextTexture가 매 프레임 다시 채우는 히트테스트용 캐시).
let textObjects = [];
let activeTextIndex = -1; // textObjects로의 인덱스 — 지금 타이핑/드래그 대상. -1 = 없음
function activeTextObj(){ return (activeTextIndex >= 0 && activeTextIndex < textObjects.length) ? textObjects[activeTextIndex] : null; }
function activeTextHasContent(){ const o = activeTextObj(); return !!(o && o.content && o.content.trim().length); }
// 지금 선택된(포커스 여부와 무관) 블록을 내려놓는다 — 비어 있으면 지운다.
// uiTextInput의 blur 핸들러와 Escape 둘 다 이 로직을 쓴다(클릭만으로는
// 포커스를 안 주게 된 뒤로는, "선택은 됐지만 포커스는 없는" 상태에서 Esc를
// 누르는 경우도 생겨서 — 그때 메뉴로 나가버리면 안 되고 그냥 선택만 풀려야 한다).
function deselectActiveText(){
  const obj = activeTextObj();
  if (obj && !(obj.content && obj.content.trim().length)){
    textObjects.splice(activeTextIndex, 1);
  }
  activeTextIndex = -1;
  if (typeof rebuildTextTexture === 'function') rebuildTextTexture();
  if (typeof rebuildUITexture === 'function') rebuildUITexture();
}
function saveTextParamsToStorage(){
  try {
    localStorage.setItem(TEXT_STORAGE_KEY, JSON.stringify(textObjects.map(o => ({
      content: o.content, fontSize: o.fontSize, xFrac: o.xFrac, yFrac: o.yFrac,
    }))));
  } catch(e){ /* localStorage 불가해도 그냥 넘어간다 */ }
}
function loadTextParamsFromStorage(){
  try {
    const raw = localStorage.getItem(TEXT_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!Array.isArray(saved)) return;
    textObjects = saved.filter(o => o && typeof o.content === 'string').map(o => ({
      content: o.content,
      fontSize: (typeof o.fontSize === 'number' && isFinite(o.fontSize)) ? o.fontSize : TEXT_DEFAULT_FONT_SIZE,
      xFrac: (typeof o.xFrac === 'number' && isFinite(o.xFrac)) ? o.xFrac : 0.5,
      yFrac: (typeof o.yFrac === 'number' && isFinite(o.yFrac)) ? o.yFrac : 0.5,
      bboxDevice: null,
    }));
    activeTextIndex = -1;
  } catch(e){ /* 저장된 값이 없거나 깨져 있어도 기본값으로 계속 동작 */ }
}
// 시작할 때는 항상 빈 글자로 시작한다 — localStorage에 이전 입력이 남아있어도
// 더 이상 불러오지 않는다(저장 함수 자체는 그대로 둬서 나중에 다시 필요하면
// loadTextParamsFromStorage()를 다시 호출하기만 하면 된다).

initBubbles(); // 최초 호출 — 작은 방울 최소 크기가 SCANLINE_ROW_HEIGHT를 참조하므로 여기서 호출한다.

// lil-gui는 외부 CDN(jsdelivr)에서 불러온다 — 그 스크립트가 어떤 이유로든(네트워크
// 차단, 느린 연결 등) 로드되지 못하면 'lil'이 그냥 undefined가 되고, 바로 다음 줄
// `new lil.GUI(...)`에서 터지는 예외가 이후 나머지 스크립트 전체(렌더 루프 포함)를
// 막아버려서 화면이 완전히 안 뜬다 — 조절 패널은 못 쓰더라도 실제 화면/인터랙션은
// 항상 뜨도록, GUI가 없을 때는 모든 메서드 호출이 그대로 자기 자신을 돌려주는
// (체이닝 가능한) 빈 스텁으로 대체한다.
function makeNoopGUIStub(){
  const stub = new Proxy(function(){}, {
    get(target, prop){
      if (prop === 'then' || typeof prop === 'symbol') return undefined;
      return (..._args) => stub;
    },
    apply(){ return stub; },
  });
  return stub;
}
let gui;
try {
  gui = new lil.GUI({ title: 'ArcMatrix' });
} catch (e){
  console.warn('lil-gui를 불러오지 못해 조절 패널 없이 계속 진행합니다(화면/인터랙션은 정상):', e);
  gui = makeNoopGUIStub();
}

const loopFolder = gui.addFolder('바깥 루프 (LOOPS 수식)');
const loopLabels = ['루프1 (가장 바깥)', '루프2', '루프3', '루프4 (가장 안쪽)'];
// 마우스로 손잡이를 끌었을 때 패널 슬라이더도 같이 갱신하려면 컨트롤러 참조가
// 필요하다 — 루프별로 모아둔다.
const loopCtrls = LOOPS.map((loop, idx) => {
  const f = loopFolder.addFolder(loopLabels[idx] || ('루프'+(idx+1)));
  const ctrls = {
    a: f.add(loop, 'a', 0.5, 4.0, 0.001).name('가로 반지름 a').onChange(rebuildRedVBOs),
    b: f.add(loop, 'b', 0.05, 1.0, 0.001).name('세로 반지름 b').onChange(rebuildRedVBOs),
    h: f.add(loop, 'h', 0.1, 2.0, 0.001).name('봉우리 높이 h').onChange(rebuildRedVBOs),
    w: f.add(loop, 'w', 0.2, 2.0, 0.001).name('봉우리 폭 w').onChange(rebuildRedVBOs),
    p: f.add(loop, 'p', 0.5, 6.0, 0.01).name('봉우리 날카로움 p').onChange(rebuildRedVBOs),
  };
  return ctrls;
});
function refreshLoopControllers(){
  loopCtrls.forEach(c => { c.a.updateDisplay(); c.b.updateDisplay(); c.h.updateDisplay(); c.w.updateDisplay(); c.p.updateDisplay(); });
}
loopFolder.add(rotationHolder, 'value', -90, 90, 0.5).name('전체 기울기 (ROTATION)').onChange(rebuildRedVBOs);

const tipFolder = gui.addFolder('끝부분(U턴) 두께');
tipFolder.add(params, 'tipMaxScale', 1, 4, 0.01).name('TIP_MAX_SCALE');
tipFolder.add(params, 'tipSharpness', 1, 8, 0.05).name('TIP_SHARPNESS');
loopLabels.forEach((label, idx) => {
  tipFolder.add(params.loopTipMul, String(idx), 0.0, 1.5, 0.01).name(label + ' 배율');
});

// 블랙홀 모드 전용 11개 항목 — 전부 한 폴더에, 오른쪽 아래 "Controls" 버튼을
// 열고 블랙홀 모드일 때만 보인다(아래 syncControlsVisibility 참고).
const hiddenSettingsFolder = gui.addFolder('Blackhole');
hiddenSettingsFolder.add(params, 'imageScale', 0.5, 1.5, 0.005).name('이미지 크기(정렬)');
hiddenSettingsFolder.add(params, 'flowSpeed', 0.05, 3.0, 0.01).name('흐름 속도');
hiddenSettingsFolder.add(params, 'offsetX', -0.3, 0.3, 0.001).name('가로 위치(정렬)');
hiddenSettingsFolder.add(params, 'offsetY', -0.3, 0.3, 0.001).name('세로 위치(정렬)');
hiddenSettingsFolder.add(params, 'lineWidth', 2.0, 40.0, 0.5).name('선 두께 (빨강/초록 공통)');
hiddenSettingsFolder.add(params, 'pulseWidth', 0.05, 0.3, 0.005).name('빛 덩어리 크기');
hiddenSettingsFolder.add(params, 'baseline', 0.0, 0.6, 0.01).name('바탕 밝기(잔광)');
hiddenSettingsFolder.add(params, 'bloomAmount', 0.0, 1.5, 0.02).name('블룸 강도');
hiddenSettingsFolder.add(params, 'trailDecay', 0.0, 0.9, 0.01).name('잔상 길이');
hiddenSettingsFolder.add(params, 'grainAmount', 0.0, 0.2, 0.001).name('그레인 강도');
hiddenSettingsFolder.add(params, 'grainSize', 1.0, 6.0, 0.1).name('그레인 크기');
hiddenSettingsFolder.hide();

// Text/Color 패널은 더 이상 lil-gui를 쓰지 않는다 — 전용 캔버스 UI로 대체되어
// 아래쪽 "글자/색 전용 커스텀 캔버스 UI" 섹션에서 정의된다(그래픽과 똑같이
// 가로선 분절·그레인을 받기 위해 2D 캔버스에 그려 텍스처로 합성하는 방식).

// 오른쪽 아래 "Controls" 버튼 — Color/Text를 뺀 나머지 패널 전체를 열고 닫는다
// (그래픽을 가리지 않게 작고 반투명하게 만들어뒀다. 위 CSS 참고). 패널이 열려
// 있는 동안에도 모드에 따라 그 모드의 항목만 보이게, 모드를 바꾸면 바로
// 전환된다 — causticsFolder/scanlineFolder는 아래에서 정의되지만, 이 함수는
// 실제 클릭/모드 전환 시점(스크립트 전체가 이미 실행된 뒤)에만 호출되므로
// 문제없다.
// Controls 버튼은 없앴고, 대신 P 키로 조절 패널을 토글한다(기본은 꺼짐).
let controlsOpen = false;
function syncControlsVisibility(){
  if (controlsOpen) gui.show(); else gui.hide();
  const showBlackhole = controlsOpen && mode === 'blackhole';
  const showBranch = controlsOpen && mode === 'branch';
  const showCaustics = controlsOpen && mode === 'caustics';
  if (showBlackhole) hiddenSettingsFolder.show(); else hiddenSettingsFolder.hide();
  if (showBranch) branchFolder.show(); else branchFolder.hide();
  if (showCaustics) causticsFolder.show(); else causticsFolder.hide();
}

// 메인 메뉴가 떠 있는 동안은 GUI 조절 패널을 숨긴다. 숨겨둔 실제 입력 요소
// (uiTextInput)가 엉뚱한 자리에 남아있지 않도록 편집도 끝내둔다.
function syncStartPageVisibility(){
  if (showStartPage){
    gui.hide();
    if (document.activeElement === uiTextInput) uiTextInput.blur();
    if (typeof rebuildUITexture === 'function') rebuildUITexture();
  } else {
    syncControlsVisibility();
  }
}

const bubblesFolder = gui.addFolder('Bubbles');
bubblesFolder.add(bubbleParams, 'count', 10, 16, 1).name('거품 개수').onChange(initBubbles);
bubblesFolder.add(bubbleParams, 'minR', 0.02, 0.12, 0.005).name('최소 크기(화면비)').onChange(initBubbles);
bubblesFolder.add(bubbleParams, 'maxR', 0.08, 0.20, 0.005).name('최대 크기(화면비)').onChange(initBubbles);
bubblesFolder.add(bubbleParams, 'bigCount', 0, 5, 1).name('큰 거품 개수').onChange(initBubbles);
bubblesFolder.add(bubbleParams, 'floatSpeed', 2, 80, 1).name('떠다니는 속도');
bubblesFolder.add(bubbleParams, 'edgePush', 20, 600, 10).name('가장자리 미는 힘');
bubblesFolder.add(bubbleParams, 'overlapAmount', 0.0, 0.6, 0.01).name('겹침 정도');
bubblesFolder.add(bubbleParams, 'membraneWidthRatio', 0.2, 1.2, 0.01).name('경계막 두께');
bubblesFolder.add(bubbleParams, 'junctionSize', 0.5, 4.0, 0.1).name('접점 뭉침 크기');
bubblesFolder.add(bubbleParams, 'satelliteCount', 0, 5, 1).name('작은 위성 거품 개수');
bubblesFolder.add(bubbleParams, 'dropletCount', 0, 60, 1).name('작은 방울 개수').onChange(initBubbles);
bubblesFolder.add(bubbleParams, 'dropletMinR', 0.003, 0.02, 0.001).name('작은 방울 최소 크기(화면비)').onChange(initBubbles);
bubblesFolder.add(bubbleParams, 'dropletMaxR', 0.01, 0.04, 0.001).name('작은 방울 최대 크기(화면비)').onChange(initBubbles);
bubblesFolder.add(bubbleParams, 'dropletSpeed', 0.5, 4.0, 0.1).name('작은 방울 속도');
bubblesFolder.add(bubbleParams, 'dropletAttract', 0, 300, 5).name('큰 거품 주변으로 모이는 정도');
bubblesFolder.add(bubbleParams, 'dragFollow', 0.03, 0.8, 0.01).name('드래그 따라오는 부드러움');
bubblesFolder.add(bubbleParams, 'releaseInertia', 0.0, 2.0, 0.05).name('놓았을 때 관성 세기');

const branchFolder = gui.addFolder('Branch');
branchFolder.add(branchParams, 'maxTurnDeg', 1, 20, 0.5).name('최대 꺾임 각도(도)');
branchFolder.add(branchParams, 'angleJitter', 0, 1.2, 0.01).name('굽이침 정도');
branchFolder.add(branchParams, 'initialGrowthSpeed', 0.2, 10, 0.1).name('초기 성장 속도');
branchFolder.add(branchParams, 'growthSpeed', 1, 40, 1).name('성장 속도(가속 후)');
branchFolder.add(branchParams, 'rampUpTime', 0.5, 15, 0.5).name('가속까지 걸리는 시간(초)');
branchFolder.add(branchParams, 'seedHeightRatio', 0.1, 0.8, 0.01).name('초기 성장 영역 높이(화면비)').onChange(resetBranch);
branchFolder.add(branchParams, 'seedAngleWidth', 15, 160, 1).name('초기 성장 영역 폭(도)').onChange(resetBranch);
branchFolder.add(branchParams, 'growthBudgetStart', 10, 400, 5).name('성장 예산(시작값)').onChange(resetBranch);
branchFolder.add(branchParams, 'budgetPerClick', 10, 400, 5).name('클릭당 예산 증가량');
branchFolder.add(branchParams, 'energyMin', 2, 100, 1).name('가지 에너지 범위(최소)');
branchFolder.add(branchParams, 'energyMax', 5, 150, 1).name('가지 에너지 범위(최대)');
branchFolder.add(branchParams, 'attractorLifespan', 2, 40, 1).name('영양분 점 수명(초)');
branchFolder.add(branchParams, 'stepLen', 4, 30, 0.5).name('성장 단위 길이(px)');
branchFolder.add(branchParams, 'influenceRadius', 30, 200, 1).name('영향 반경(px)');
branchFolder.add(branchParams, 'killDistance', 4, 60, 1).name('소비 거리(px)');
branchFolder.add(branchParams, 'initialAttractors', 50, 1000, 10).name('초기 영양분 점 개수').onChange(resetBranch);
branchFolder.add(branchParams, 'clumpiness', 0.5, 6, 0.1).name('밀도 덩어리 정도').onChange(resetBranch);
branchFolder.add(branchParams, 'longRatio', 0, 0.6, 0.01).name('장거리형 비율').onChange(resetBranch);
branchFolder.add(branchParams, 'shortRatio', 0, 0.8, 0.01).name('단거리형 비율').onChange(resetBranch);
branchFolder.add(branchParams, 'clickGuideCount', 2, 4, 1).name('클릭 시 유도되는 가지 개수');
branchFolder.add(branchParams, 'clickCount', 30, 300, 5).name('클릭 시 점 개수');
branchFolder.add(branchParams, 'clickRadiusRatio', 0.02, 0.2, 0.005).name('클릭 반경(화면비)');
branchFolder.add(branchParams, 'rootWidth', 4, 40, 0.5).name('뿌리 두께(px)');
const branchActions = { reset: resetBranch };
branchFolder.add(branchActions, 'reset').name('R: 처음부터 다시 자라기');
// 블랙홀/카우스틱스와 같은 방식 — 기본 화면에서 숨기고, Setting 버튼으로만 연다.
// (R 키로 다시 자라기는 이 버튼과 무관하게 항상 그대로 동작한다.)
branchFolder.hide();

const causticsFolder = gui.addFolder('Caustics');
causticsFolder.add(causticsParams, 'waveScale', 0.5, 16.0, 0.1).name('수면 파동 크기');
causticsFolder.add(causticsParams, 'waveCount', 2, 5, 1).name('수면 파동 개수');
causticsFolder.add(causticsParams, 'waveSpeed', 0.02, 1.0, 0.01).name('수면 파동 속도');
causticsFolder.add(causticsParams, 'warpAmount', 0.0, 1.5, 0.01).name('휘어짐 정도(warp)');
causticsFolder.add(causticsParams, 'refraction', 0.0, 3.0, 0.01).name('굴절 강도');
causticsFolder.add(causticsParams, 'densityCompress', 0.02, 1.2, 0.01).name('밀도 압축(선 굵기 대비)');
causticsFolder.add(causticsParams, 'centerBrightness', 0.1, 9.0, 0.01).name('중심 밝기');
causticsFolder.add(causticsParams, 'glowWidth', 0.0, 2.5, 0.01).name('발광 폭');
causticsFolder.add(causticsParams, 'glowIntensity', 0.0, 2.5, 0.01).name('발광 강도');
causticsFolder.add(causticsParams, 'ambientGlow', 0.0, 0.3, 0.005).name('면 사이 옅은 빛 양');
causticsFolder.add(causticsParams, 'flowSpeed', 0.05, 3.0, 0.01).name('흐름 속도');
causticsFolder.add(causticsParams, 'simDamping', 0.9, 0.999, 0.001).name('파문 감쇠');
causticsFolder.add(causticsParams, 'simSubsteps', 1, 8, 1).name('프레임당 시뮬레이션 단계 수');
causticsFolder.add(causticsParams, 'simScale', 1.5, 6, 0.5).name('시뮬레이션 해상도 분할').onChange(() => buildSimTargets(canvas.width, canvas.height));
causticsFolder.add(causticsParams, 'clickBlobRadius', 10, 150, 2).name('클릭 물방울 반경(px)');
causticsFolder.add(causticsParams, 'clickBlobStrength', 0.0, 4.0, 0.05).name('클릭 물방울 세기');
causticsFolder.add(causticsParams, 'dragBlobRadius', 5, 100, 2).name('드래그 물방울 반경(px)');
causticsFolder.add(causticsParams, 'dragBlobStrength', 0.0, 2.0, 0.05).name('드래그 물방울 세기');
causticsFolder.add(causticsParams, 'dragRippleInterval', 10, 100, 1).name('드래그 파문 간격(px)');
causticsFolder.add(causticsParams, 'rippleRefraction', 0.0, 150.0, 1.0).name('파문 굴절 강도');
causticsFolder.add(causticsParams, 'rippleFocusGain', 0.0, 40.0, 0.5).name('파문 집광 강도');
causticsFolder.add(causticsParams, 'rippleShading', 0.0, 1.5, 0.01).name('파문 입체 음영 강도');
causticsFolder.add(causticsParams, 'rippleLightAngle', 0, 360, 1).name('파문 빛 방향(도)');
causticsFolder.add(causticsParams, 'rainbowAmount', 0.0, 4.0, 0.05).name('무지개 번짐 강도');
// Controls 버튼과 같은 방식 — 기본 화면에서 숨기고, 버튼으로만 연다.
causticsFolder.hide();

// 가로선 분절(스캔라인) — 모드별 고정값(SCANLINE_BY_MODE)을 그대로 보여주고
// 수정한다. 모드와 무관하게 Controls가 열려있으면 항상 보이고, 슬라이더를
// 바꾸면 "현재 모드"의 값만 바뀐다. getter/setter로 현재 mode를 매번 다시
// 읽으므로 모드가 바뀌면 updateDisplay()만 호출해 표시값을 새로고침하면 된다.
const scanlineProxy = {
  get rowHeight(){ return SCANLINE_BY_MODE[mode].rowHeight; },
  set rowHeight(v){ SCANLINE_BY_MODE[mode].rowHeight = v; },
  get lineThickness(){ return SCANLINE_BY_MODE[mode].lineThickness; },
  set lineThickness(v){ SCANLINE_BY_MODE[mode].lineThickness = v; },
  get vEdgeSoft(){ return SCANLINE_BY_MODE[mode].vEdgeSoft; },
  set vEdgeSoft(v){ SCANLINE_BY_MODE[mode].vEdgeSoft = v; },
  get fragLength(){ return SCANLINE_BY_MODE[mode].fragLength; },
  set fragLength(v){ SCANLINE_BY_MODE[mode].fragLength = v; },
  get breakupContrast(){ return SCANLINE_BY_MODE[mode].breakupContrast; },
  set breakupContrast(v){ SCANLINE_BY_MODE[mode].breakupContrast = v; },
  get rowOffsetAmount(){ return SCANLINE_BY_MODE[mode].rowOffsetAmount; },
  set rowOffsetAmount(v){ SCANLINE_BY_MODE[mode].rowOffsetAmount = v; },
  get blurWidth(){ return SCANLINE_BY_MODE[mode].blurWidth; },
  set blurWidth(v){ SCANLINE_BY_MODE[mode].blurWidth = v; },
  get endFadeSoft(){ return SCANLINE_BY_MODE[mode].endFadeSoft; },
  set endFadeSoft(v){ SCANLINE_BY_MODE[mode].endFadeSoft = v; },
  get changeSpeed(){ return SCANLINE_BY_MODE[mode].changeSpeed; },
  set changeSpeed(v){ SCANLINE_BY_MODE[mode].changeSpeed = v; },
};
const scanlineFolder = gui.addFolder('Scanline');
const scanlineCtrls = [
  scanlineFolder.add(scanlineProxy, 'rowHeight', 2, 20, 0.5).name('줄 높이'),
  scanlineFolder.add(scanlineProxy, 'lineThickness', 0.1, 3.0, 0.05).name('줄 두께'),
  scanlineFolder.add(scanlineProxy, 'vEdgeSoft', 0, 10, 0.1).name('수직 가장자리 부드러움'),
  scanlineFolder.add(scanlineProxy, 'fragLength', 10, 150, 1).name('조각 길이'),
  scanlineFolder.add(scanlineProxy, 'breakupContrast', 0, 2, 0.01).name('분절 대비'),
  scanlineFolder.add(scanlineProxy, 'rowOffsetAmount', 0, 20, 0.1).name('줄 밀림 정도'),
  scanlineFolder.add(scanlineProxy, 'blurWidth', 0, 15, 0.1).name('블러 폭'),
  scanlineFolder.add(scanlineProxy, 'endFadeSoft', 0, 1, 0.005).name('끝부분 페이드'),
  scanlineFolder.add(scanlineProxy, 'changeSpeed', 0, 1, 0.01).name('변화 속도'),
];
function refreshScanlineControllers(){
  scanlineCtrls.forEach(c => c.updateDisplay());
}

const glitchFolder = scanlineFolder.addFolder('글리치');
glitchFolder.add(SCANLINE_GLITCH_PARAMS, 'enabled').name('켜기/끄기');
glitchFolder.add(SCANLINE_GLITCH_PARAMS, 'maxOffset', 1, 30, 0.5).name('최대 밀림');
glitchFolder.add(SCANLINE_GLITCH_PARAMS, 'minIntervalSec', 0.5, 20, 0.5).name('최소 간격(초)');
glitchFolder.add(SCANLINE_GLITCH_PARAMS, 'maxIntervalSec', 0.5, 30, 0.5).name('최대 간격(초)');
glitchFolder.add(SCANLINE_GLITCH_PARAMS, 'holdMs', 10, 500, 10).name('지속 시간(ms)');

// 사이버 계측 화면 느낌의 격자 레이어 — 모든 모드 공통(Scanline과 같은 방식으로
// 모드와 무관하게 항상 보인다).
// 어두운 색 프리셋(1,2,3)과 밝은 색 프리셋(4,5) 각각에 맞는 Grid 확정값 — C로
// 프리셋을 바꾸면 격자도 같이 바뀐다. Grid 패널에서 슬라이더를 만지면 그
// 값이 "현재 프리셋이 속한 그룹"에 그대로 저장돼서, 같은 그룹 안의 다른
// 프리셋으로 넘어가도 유지되고 다른 그룹으로 넘어가면 그 그룹 값으로 바뀐다.
const GRID_GROUP_DARK = {
  gridEnabled: true, gridMajorCols: 6, gridLineThickness: 1.9, gridOuterLineThickness: 1.5,
  gridDashLen: 20, gridDashGap: 14.5, gridTickLen: 3, gridAxisTickLen: 19.5,
  gridAxisBrightness: 0.72, gridOuterBrightness: 0.73, gridCurveStrength: 6.1, gridGlowWidth: 2.9,
  gridHudEnabled: true, gridHudFontSize: 17, gridTitleEnabled: false, gridArcCount: 4, gridEdgeBars: false,
  gridGlitchFreq: 0, gridGlitchIntensity: 0.3,
};
const GRID_GROUP_LIGHT = {
  gridEnabled: true, gridMajorCols: 6, gridLineThickness: 0.5, gridOuterLineThickness: 1.5,
  gridDashLen: 6.5, gridDashGap: 16, gridTickLen: 1, gridAxisTickLen: 21,
  gridAxisBrightness: 0.43, gridOuterBrightness: 0.38, gridCurveStrength: 6.8, gridGlowWidth: 3.4,
  gridHudEnabled: true, gridHudFontSize: 17, gridTitleEnabled: false, gridArcCount: 3, gridEdgeBars: false,
  gridGlitchFreq: 0, gridGlitchIntensity: 0,
};
// presetIndex 0,1,2,4 = 프리셋 1/2/3/5(어두운 배경) → DARK 그룹. 3 = 프리셋
// 4(밝은 배경)만 → LIGHT 그룹.
function gridGroupForPreset(idx){ return idx === 3 ? GRID_GROUP_LIGHT : GRID_GROUP_DARK; }
function applyGridGroupForPreset(idx){
  Object.assign(params, gridGroupForPreset(idx));
  if (typeof refreshGridControllers === 'function') refreshGridControllers();
  if (typeof rebuildHudTexture === 'function') rebuildHudTexture(hudLastT);
}
// 슬라이더로 값을 바꿀 때마다 그 값을 현재 프리셋이 속한 그룹에도 그대로
// 적어둔다 — 이래야 다른 프리셋을 거쳐 돌아와도(그룹이 같으면) 값이 안 지워진다.
function rememberGridValue(key, v){ gridGroupForPreset(presetIndex)[key] = v; }

const gridFolder = gui.addFolder('Grid');
const gridCtrls = [
  gridFolder.add(params, 'gridEnabled').name('격자 켜기/끄기').onChange(v => rememberGridValue('gridEnabled', v)),
  gridFolder.add(params, 'gridMajorCols', 4, 20, 1).name('칸 개수(가로)').onChange(v => rememberGridValue('gridMajorCols', v)),
  gridFolder.add(params, 'gridLineThickness', 0.5, 8, 0.1).name('축 선 두께(px)').onChange(v => rememberGridValue('gridLineThickness', v)),
  gridFolder.add(params, 'gridOuterLineThickness', 0.5, 12, 0.1).name('나머지 격자 두께(px)').onChange(v => rememberGridValue('gridOuterLineThickness', v)),
  gridFolder.add(params, 'gridDashLen', 2, 24, 0.5).name('점선 선분 길이(px)').onChange(v => rememberGridValue('gridDashLen', v)),
  gridFolder.add(params, 'gridDashGap', 1, 16, 0.5).name('점선 간격(px)').onChange(v => rememberGridValue('gridDashGap', v)),
  gridFolder.add(params, 'gridTickLen', 1, 16, 0.5).name('일반 눈금 길이(px)').onChange(v => rememberGridValue('gridTickLen', v)),
  gridFolder.add(params, 'gridAxisTickLen', 1, 36, 0.5).name('축 눈금 길이(px)').onChange(v => rememberGridValue('gridAxisTickLen', v)),
  gridFolder.add(params, 'gridAxisBrightness', 0.0, 1.0, 0.01).name('축 밝기').onChange(v => rememberGridValue('gridAxisBrightness', v)),
  gridFolder.add(params, 'gridOuterBrightness', 0.0, 1.0, 0.01).name('격자 밝기').onChange(v => rememberGridValue('gridOuterBrightness', v)),
  gridFolder.add(params, 'gridCurveStrength', 0.5, 12, 0.1).name('격자 그라데이션 속도(곡선 강도)').onChange(v => rememberGridValue('gridCurveStrength', v)),
  gridFolder.add(params, 'gridGlowWidth', 0, 8, 0.1).name('글로우 폭(px)').onChange(v => rememberGridValue('gridGlowWidth', v)),
  gridFolder.add(params, 'gridHudEnabled').name('수치 표시 켜기/끄기').onChange(v => rememberGridValue('gridHudEnabled', v)),
  gridFolder.add(params, 'gridHudFontSize', 6, 24, 1).name('수치 글씨 크기(px)').onChange(v => { rememberGridValue('gridHudFontSize', v); rebuildHudTexture(hudLastT); }),
  gridFolder.add(params, 'gridTitleEnabled').name('제목 블록 켜기/끄기').onChange(v => { rememberGridValue('gridTitleEnabled', v); rebuildHudTexture(hudLastT); }),
  gridFolder.add(params, 'gridArcCount', 0, 4, 1).name('원호 개수').onChange(v => rememberGridValue('gridArcCount', v)),
  gridFolder.add(params, 'gridEdgeBars').name('가장자리 세로 막대').onChange(v => rememberGridValue('gridEdgeBars', v)),
  gridFolder.add(params, 'gridGlitchFreq', 0.0, 1.0, 0.01).name('글리치 빈도').onChange(v => rememberGridValue('gridGlitchFreq', v)),
  gridFolder.add(params, 'gridGlitchIntensity', 0.0, 1.0, 0.01).name('글리치 강도').onChange(v => rememberGridValue('gridGlitchIntensity', v)),
];
function refreshGridControllers(){
  gridCtrls.forEach(c => c.updateDisplay());
}

// 초기 상태: Controls 패널(지금까지 정의한 모든 모드별 폴더 포함) 전체를
// 기본적으로 닫아둔다. Color/Text는 별도의 캔버스 UI라 영향받지 않는다.
syncControlsVisibility();

const modeIndicatorEl = document.getElementById('modeIndicator');
const MODE_LABELS = { blackhole:'블랙홀', bubbles:'거품', branch:'가지', caustics:'카우스틱스' };
function updateModeIndicator(){
  modeIndicatorEl.textContent = MODE_LABELS[mode] || mode;
}
updateModeIndicator();

// 블랙홀 루프 편집 모드 — Blackhole GUI 폴더의 체크박스로 켜고 끈다. 다른
// 모드로 바뀌면 자동으로 꺼진다.
let blackholeEditMode = false;
let blackholeSelectedLoop = -1;
let blackholeHoveredLoop = -1;
const editIndicatorEl = document.getElementById('editIndicator');
let blackholeEditModeCtrl = null; // Blackhole GUI 폴더의 체크박스 — 아래에서 생성
function setBlackholeEditMode(on){
  blackholeEditMode = on && mode === 'blackhole';
  if (!blackholeEditMode){ blackholeSelectedLoop = -1; blackholeHoveredLoop = -1; }
  editIndicatorEl.style.display = blackholeEditMode ? 'block' : 'none';
  // 다른 경로(Esc, 모드 전환)로 꺼졌을 때도 체크박스 표시가 같이 갱신되게.
  if (blackholeEditModeCtrl) blackholeEditModeCtrl.updateDisplay();
}
// Blackhole GUI 폴더에 편집 모드 체크박스 + 기본값 리셋 버튼 — 이전엔 E/0
// 키였지만, 문자/숫자 키가 전부 글자 입력으로 가면서 이쪽으로 옮겼다.
const blackholeEditProxy = {
  get editMode(){ return blackholeEditMode; },
  set editMode(v){ setBlackholeEditMode(v); },
  resetLoops(){
    LOOPS.forEach((l, i) => { Object.assign(l, LOOPS_DEFAULT[i]); });
    rebuildRedVBOs();
    refreshLoopControllers();
    saveLoopsToStorage();
  },
};
blackholeEditModeCtrl = hiddenSettingsFolder.add(blackholeEditProxy, 'editMode').name('루프 편집 모드');
hiddenSettingsFolder.add(blackholeEditProxy, 'resetLoops').name('루프 기본값으로');

// 잔상(trail) 버퍼를 비운다 — 시작 페이지에서 모드로 들어갈 때, 한참 전에
// 마지막으로 그려졌던 모드의 잔상이 한 프레임 정도 흐릿하게 비쳐 보이는 것을
// 막는다(그 외엔 전혀 영향 없음 — 모드 전환 때만 호출).
function clearTrailBuffers(){
  if (typeof trailFront === 'undefined' || !trailFront) return;
  gl.bindFramebuffer(gl.FRAMEBUFFER, trailFront.fbo);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, trailBack.fbo);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

// 모드로 들어가는 모든 경로(숫자 키, B 키, 시작 페이지 버튼)가 공유하는 한
// 군데 — 중복 없이 한 곳만 고치면 되게.
// 시작 페이지를 거쳐 모드로 "새로" 들어갈 때마다 블랙홀 루프 모양을 기본값으로
// 되돌린다. 글자는 더 이상 여기서 지우지 않는다 — 내용/위치/크기가 새로고침
// 후에도 유지되어야 하므로(loadTextParamsFromStorage 참고) 그대로 둔다.
function resetTextAndLoopsToDefaults(){
  LOOPS.forEach((l, i) => { Object.assign(l, LOOPS_DEFAULT[i]); });
  if (typeof rebuildRedVBOs === 'function') rebuildRedVBOs();
  if (typeof refreshLoopControllers === 'function') refreshLoopControllers();
}

function enterMode(targetMode){
  const wasStartPage = showStartPage;
  const wasBranch = mode === 'branch';
  mode = targetMode;
  showStartPage = false;
  if (wasStartPage){
    clearTrailBuffers();
    resetTextAndLoopsToDefaults();
  }
  if (wasBranch && targetMode !== 'branch'){
    // 가지 모드를 벗어나면 꽃도 같이 지운다(가지 VBO와 별도로 만드는 꽃
    // VBO는 branchFlowerBlooms가 비면 그 자체로 더는 그려지지 않는다).
    branchFlowerBlooms = [];
  }
  // 다른 모드에 있다가 가지 모드로 "새로" 들어올 때만 처음부터 다시 자란다 —
  // 이미 가지 모드인 채로 다시 들어오는 경우(예: 같은 모드 재진입)는 리셋하지 않는다.
  if (!wasBranch && targetMode === 'branch'){
    resetBranch();
  }
  updateModeIndicator();
  canvas.style.cursor = '';
  syncControlsVisibility();
  syncStartPageVisibility();
  refreshScanlineControllers();
  setBlackholeEditMode(targetMode === 'blackhole' ? blackholeEditMode : false);
}

// 메인 메뉴 항목 순서 — 메뉴의 4줄이자, 메뉴로 돌아갈 때 "방금 있던 모드"를
// 다시 찾는 데도 쓴다(returnToMenu 참고).
const MODE_ORDER = ['blackhole', 'bubbles', 'branch', 'caustics'];

window.addEventListener('keydown', e => {
  // 글자 입력칸(textarea)에 포커스가 있는 동안은 전역 단축키가 전혀 발동하지
  // 않게 막는다 — 글자를 입력하는 중이기 때문. 문자/숫자 키는 전부 글자 입력
  // 쪽으로 가므로(아래 "포커스 없이 바로 타이핑" 블록 참고) 남은 전역 단축키는
  // 메뉴 탐색(↑↓→/Enter)·백틱·Esc뿐이다.
  const activeEl = document.activeElement;
  const activeTag = activeEl && activeEl.tagName;
  if (activeTag === 'TEXTAREA') return;
  if (showStartPage){
    handleStartMenuKey(e); // ↑/↓/→/Enter — 자연현상은 메뉴에서만 고른다(아래 정의)
  }
  if (e.key === '`'){
    controlsOpen = !controlsOpen;
    syncControlsVisibility();
  }
  if (e.key === 'Escape'){
    if (!showStartPage){
      // 드래그 중간에 Esc를 눌렀을 수도 있으니 모든 모드의 드래그 상태를 정리.
      canvas.style.cursor = '';
      dragState = null;
      blackholeDrag = null;
      textDragState = null;
      branchDragActive = false;
      if (textMoveMode){ textMoveMode = false; if (typeof rebuildUITexture === 'function') rebuildUITexture(); }
      setBlackholeEditMode(false); // EDIT 표시/휠 조작도 같이 꺼둔다
      if (document.activeElement === uiTextInput){
        // 입력 중이었다면 이번 Esc는 입력만 끝낸다 — 메뉴로는 아직 안 돌아간다.
        uiTextInput.blur();
      } else if (activeTextIndex !== -1){
        // 포커스는 없지만(클릭으로 "고르기만" 한 상태) 선택된 블록이 있으면,
        // 이번 Esc는 그 선택만 풀고 메뉴로는 안 나간다.
        deselectActiveText();
      } else {
        returnToMenu();
      }
    }
  }

  // ---------- 클릭으로 고른 블록에만 타이핑 ----------
  // "한 번 클릭해야 그 부분에 글씨를 쓸 수 있게" — activeTextIndex(캔버스를
  // 클릭해 고른 블록, 아래 pointerdown 핸들러 참고)가 있을 때만 타이핑이 그
  // 블록으로 들어간다 — 고른 블록이 없으면 키 입력은 그냥 아무 일도 안 한다.
  // (실제로는 클릭 시점에 이미 uiTextInput이 포커스를 받고 있어서 이 수동
  // append 경로는 거의 안 타고 네이티브 타이핑이 대신한다 — 포커스가 예상치
  // 못하게 풀렸을 때를 위한 안전망으로 남겨둔다.)
  if (!showStartPage && !e.ctrlKey && !e.metaKey && !e.altKey){
    const activeObj = activeTextObj();
    if (activeObj){
      const isTypableChar = e.key.length === 1 && filterEnglishOnly(e.key) === e.key;
      const isBackspace = e.key === 'Backspace' && uiTextInput.value.length > 0;
      if (isTypableChar || isBackspace){
        e.preventDefault();
        uiTextInput.value = isTypableChar ? (uiTextInput.value + e.key) : uiTextInput.value.slice(0, -1);
        activeObj.content = uiTextInput.value;
        uiTextInput.focus();
        const len = uiTextInput.value.length;
        try { uiTextInput.setSelectionRange(len, len); } catch(err){ /* 포커스 직후라 일부 브라우저는 바로 안 먹을 수 있다 */ }
        textEditing = true;
        uiCursorVisible = true;
        rebuildTextTexture();
        saveTextParamsToStorage();
        rebuildUITexture();
        scheduleTextAutoFinalize();
      }
    }
  }
});

// ============================================================
// 블랙홀 루프 편집 — 마우스로 손잡이를 끌어 a/b/h/w/p를 직접 조절.
// Shift+드래그(글자 이동)는 캡처 단계에서 먼저 처리되고 끝나므로(위 참고),
// 여기서는 Shift가 눌려있으면 그냥 아무것도 하지 않아 그 쪽이 우선한다.
// 편집 모드가 아니거나 블랙홀 모드가 아니면 전부 조용히 통과한다 — 다른
// 모드의 기존 동작과 전혀 섞이지 않는다.
// ============================================================
const HANDLE_HIT_CSS_PX = 16;
const CURVE_HIT_CSS_PX = 12;

function nearestHandleOnLoop(loopIdx, cssX, cssY){
  const loop = LOOPS[loopIdx];
  const handles = loopHandlePoints(loop);
  let best = null, bestD = Infinity;
  for (const key in handles){
    const h = handles[key];
    const wpx = loopLocalToWorldPx(h.xy[0], h.xy[1]);
    const [sx, sy] = worldPxToScreenCss(wpx[0], wpx[1]);
    const d = Math.hypot(cssX - sx, cssY - sy);
    if (d < bestD){ bestD = d; best = h.type; }
  }
  if (bestD <= HANDLE_HIT_CSS_PX) return best;
  return null;
}

function nearestLoopOnCurve(cssX, cssY){
  let bestIdx = -1, bestD = Infinity;
  for (let li = 0; li < redPathPoints.length; li++){
    const pts = redPathPoints[li];
    // 매 프레임이 아니라 호버/클릭 때만 호출되므로 1500점 전부를 다 봐도 가볍다.
    for (let i = 0; i < pts.length; i += 3){ // 3개마다 하나씩만 봐도 16px 판정에는 충분
      const [sx, sy] = worldPxToScreenCss(pts[i][0], pts[i][1]);
      const d = Math.hypot(cssX - sx, cssY - sy);
      if (d < bestD){ bestD = d; bestIdx = li; }
    }
  }
  if (bestD <= CURVE_HIT_CSS_PX) return bestIdx;
  return -1;
}

let blackholeDrag = null; // { pointerId, handleType, loopIdx, altAll, startValues:[4개], startSelected }
function applyHandleValue(loopIdx, handleType, localX, localY, altAll){
  const loop = LOOPS[loopIdx];
  let key, newVal;
  if (handleType === 'aRight'){ key = 'a'; newVal = localX; }
  else if (handleType === 'aLeft'){ key = 'a'; newVal = -localX; }
  else if (handleType === 'b'){ key = 'b'; newVal = localY - DY; }
  else if (handleType === 'h'){ key = 'h'; newVal = (DY - loop.b) - localY; }
  else if (handleType === 'wRight' || handleType === 'wLeft'){ key = 'w'; newVal = Math.abs(localX); }
  else return;
  newVal = clampLoopVal(key, newVal);
  if (altAll && blackholeDrag){
    const oldSelected = blackholeDrag.startValues[loopIdx][key];
    const ratio = oldSelected !== 0 ? newVal / oldSelected : 1;
    LOOPS.forEach((l, i) => {
      l[key] = clampLoopVal(key, blackholeDrag.startValues[i][key] * ratio);
    });
  } else {
    loop[key] = newVal;
  }
  rebuildRedVBOs();
  refreshLoopControllers();
}

// ============================================================
// 왼쪽 위 Back 버튼 — 자연현상 페이지(블랙홀/거품/가지/카우스틱스)에서 메뉴로
// 돌아간다. HUD처럼 2D 캔버스(hudCanvas, 아래 rebuildHudTexture)에 그려서
// 히트테스트만 따로 한다. 다른 모드별 포인터 핸들러(블랙홀 편집 손잡이, 거품
// 드래그, 가지 클릭, 카우스틱스 파문)보다 반드시 먼저 걸려야 해서 이 리스너를
// 파일에서 가장 먼저 등록한다 — capture:true 리스너는 같은 엘리먼트 위에서
// "등록된 순서대로" 실행되므로, 여기서 먼저 막으면 그 아래 리스너들은 아예
// 실행되지 않는다.
// ============================================================
let hudBackHitRegion = null; // CSS px 기준 {x,y,w,h} — rebuildHudTexture가 매번 다시 계산해둔다
function hitTestBackButton(clientX, clientY){
  const r = hudBackHitRegion;
  if (!r) return false;
  return clientX >= r.x && clientX <= r.x + r.w && clientY >= r.y && clientY <= r.y + r.h;
}
canvas.addEventListener('pointerdown', e => {
  if (showStartPage || !hitTestBackButton(e.clientX, e.clientY)) return;
  e.stopPropagation();
  e.preventDefault();
  if (document.activeElement === uiTextInput) uiTextInput.blur(); // 입력 중이었어도 Back은 바로 메뉴로
  returnToMenu();
}, { capture: true });
canvas.addEventListener('pointermove', e => {
  if (showStartPage) return;
  if (hitTestBackButton(e.clientX, e.clientY)) canvas.style.cursor = 'pointer';
}, { capture: true });

canvas.addEventListener('pointerdown', e => {
  if (mode !== 'blackhole' || e.shiftKey) return;
  if (!blackholeEditMode){
    // "블랙홀 선 부분을 누르면 에딧되는 걸로" -- 편집 모드를 미리 켜두지 않아도
    // 선(루프 커브) 위를 바로 클릭하면 그 자리에서 편집 모드로 들어가고 그
    // 루프가 바로 선택된다(기존 GUI 체크박스/단축키 경로는 그대로 남아있고,
    // 이건 그보다 더 직접적인 추가 경로). 빈 곳 클릭은 기존과 똑같이 아무
    // 일도 안 일어난다.
    const hit = nearestLoopOnCurve(e.clientX, e.clientY);
    if (hit < 0) return;
    setBlackholeEditMode(true);
    blackholeSelectedLoop = hit;
    e.stopPropagation();
    return;
  }
  if (blackholeSelectedLoop >= 0){
    const handleType = nearestHandleOnLoop(blackholeSelectedLoop, e.clientX, e.clientY);
    if (handleType){
      blackholeDrag = {
        pointerId: e.pointerId,
        handleType,
        loopIdx: blackholeSelectedLoop,
        startValues: LOOPS.map(l => ({ a: l.a, b: l.b, h: l.h, w: l.w, p: l.p })),
      };
      canvas.setPointerCapture(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
  }
  const nearest = nearestLoopOnCurve(e.clientX, e.clientY);
  blackholeSelectedLoop = nearest;
  if (nearest >= 0) e.stopPropagation();
});
canvas.addEventListener('pointermove', e => {
  if (mode !== 'blackhole' || !blackholeEditMode) return;
  if (blackholeDrag && e.pointerId === blackholeDrag.pointerId){
    const [lx, ly] = screenCssToLoopLocal(e.clientX, e.clientY);
    applyHandleValue(blackholeDrag.loopIdx, blackholeDrag.handleType, lx, ly, e.altKey);
    e.stopPropagation();
    return;
  }
  if (e.shiftKey) return;
  blackholeHoveredLoop = nearestLoopOnCurve(e.clientX, e.clientY);
});
function endBlackholeDrag(e){
  if (!blackholeDrag) return;
  if (e && e.pointerId !== undefined && e.pointerId !== blackholeDrag.pointerId) return;
  blackholeDrag = null;
  saveLoopsToStorage();
}
canvas.addEventListener('pointerup', e => { if (blackholeDrag){ endBlackholeDrag(e); e.stopPropagation(); } });
canvas.addEventListener('pointercancel', e => { if (blackholeDrag){ endBlackholeDrag(e); e.stopPropagation(); } });
canvas.addEventListener('wheel', e => {
  if (mode !== 'blackhole' || !blackholeEditMode || blackholeSelectedLoop < 0) return;
  const handleType = nearestHandleOnLoop(blackholeSelectedLoop, e.clientX, e.clientY);
  if (handleType !== 'h') return; // p는 봉우리 꼭대기(h와 같은 점) 위에서 휠로만 조절
  e.preventDefault();
  const step = (e.deltaY < 0 ? 1 : -1) * 0.05;
  const loop = LOOPS[blackholeSelectedLoop];
  const newVal = clampLoopVal('p', loop.p + step);
  if (e.altKey){
    const ratio = loop.p !== 0 ? newVal / loop.p : 1;
    LOOPS.forEach(l => { l.p = clampLoopVal('p', l.p * ratio); });
  } else {
    loop.p = newVal;
  }
  rebuildRedVBOs();
  refreshLoopControllers();
  saveLoopsToStorage();
}, { passive: false });

// 매 프레임 frame()에서 호출 — 편집 모드가 아니면 오버레이를 비워둔다.
function drawBlackholeEditOverlay(){
  const w = editOverlayCanvas.width, h = editOverlayCanvas.height;
  editOverlayCtx.clearRect(0, 0, w, h);
  if (mode !== 'blackhole' || !blackholeEditMode) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  editOverlayCtx.save();
  editOverlayCtx.scale(dpr, dpr);

  // 호버 중인(아직 선택 안 된) 루프를 살짝 강조.
  if (blackholeHoveredLoop >= 0 && blackholeHoveredLoop !== blackholeSelectedLoop){
    drawLoopHighlight(blackholeHoveredLoop, 'rgba(255,255,255,0.35)', 2);
  }
  if (blackholeSelectedLoop >= 0){
    drawLoopHighlight(blackholeSelectedLoop, 'rgba(120,200,255,0.55)', 2.5);
    const handles = loopHandlePoints(LOOPS[blackholeSelectedLoop]);
    for (const key in handles){
      const wpx = loopLocalToWorldPx(handles[key].xy[0], handles[key].xy[1]);
      const [sx, sy] = worldPxToScreenCss(wpx[0], wpx[1]);
      editOverlayCtx.beginPath();
      editOverlayCtx.arc(sx, sy, 6, 0, Math.PI * 2);
      editOverlayCtx.fillStyle = 'rgba(255,255,255,0.55)';
      editOverlayCtx.fill();
      editOverlayCtx.lineWidth = 1.5;
      editOverlayCtx.strokeStyle = 'rgba(0,0,0,0.5)';
      editOverlayCtx.stroke();
    }
  }
  editOverlayCtx.restore();
}
function drawLoopHighlight(loopIdx, color, lineWidth){
  const pts = redPathPoints[loopIdx];
  if (!pts || !pts.length) return;
  editOverlayCtx.beginPath();
  for (let i = 0; i <= pts.length; i += 2){
    const p = pts[i % pts.length];
    const [sx, sy] = worldPxToScreenCss(p[0], p[1]);
    if (i === 0) editOverlayCtx.moveTo(sx, sy); else editOverlayCtx.lineTo(sx, sy);
  }
  editOverlayCtx.strokeStyle = color;
  editOverlayCtx.lineWidth = lineWidth;
  editOverlayCtx.stroke();
}

// ============================================================
// Shift+드래그 (또는 더블클릭/더블탭으로 켠 이동 모드)로 글자 이동/크기조절 —
// 캡처 단계에서 먼저 가로채서, (Shift가 눌려있거나 textMoveMode가 켜져있고)
// 글자 위(또는 모서리 손잡이 위)일 때만 stopPropagation으로 각 모드의 기존
// 포인터 동작(거품 잡기, 파문, 가지 유도)이 전혀 일어나지 않게 막는다. 둘 다
// 아니면 그냥 통과시켜 기존 동작이 평소와 똑같이 이어지게 한다. 더블클릭
// 토글은 Shift 키가 없는 모바일에서도 같은 기능을 쓸 수 있게 하는 경로다.
// ============================================================
let shiftHeld = false;
// 글자를 입력하는 중(대문자 등 Shift+타이핑)에는 박스/손잡이가 깜빡이지 않게
// 추적을 건너뛴다 — typeof textEditing은 이 코드보다 뒤에서 선언되지만, 이
// 콜백은 실제 키 입력 이벤트가 있을 때만(스크립트 전체 실행 이후) 돌아서 안전하다.
window.addEventListener('keydown', e => { if (e.key === 'Shift' && !textEditing) { shiftHeld = true; if (typeof rebuildUITexture === 'function') rebuildUITexture(); } }, { capture: true });
window.addEventListener('keyup', e => { if (e.key === 'Shift') { shiftHeld = false; if (typeof rebuildUITexture === 'function') rebuildUITexture(); } }, { capture: true });
window.addEventListener('blur', () => { if (shiftHeld){ shiftHeld = false; if (typeof rebuildUITexture === 'function') rebuildUITexture(); } });

// 글자 박스를 CSS px 사각형으로(손잡이 그리기/판정용 — hitTestTextBBox는 판정
// 전용이라 여유(pad)가 들어가 있어 그리기에는 이 순수 사각형을 따로 쓴다).
// 둘 다 "지금 선택된(활성) 블록" 기준 — 여러 블록 중 어느 블록을 가리키는지는
// activeTextIndex가 정한다(아래 click-to-select/create 핸들러 참고).
function textBBoxCssRect(){
  const obj = activeTextObj();
  if (!obj || !obj.bboxDevice) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  return {
    left: obj.bboxDevice.left/dpr, right: obj.bboxDevice.right/dpr,
    top: obj.bboxDevice.top/dpr, bottom: obj.bboxDevice.bottom/dpr,
  };
}
// 모바일은 손가락이 마우스 커서보다 훨씬 부정확하므로 모서리 손잡이의 실제
// 터치 판정 반경을 넉넉하게 키운다(기존 14px는 데스크톱 마우스 기준) — "두 번
// 터치하면 크기/위치 수정도 되게" 하려면 그 손잡이를 실제로 손가락으로 집을
// 수 있어야 한다.
const TEXT_HANDLE_HIT_PX = IS_MOBILE ? 26 : 14;
function hitTestTextHandle(clientX, clientY){
  const r = textBBoxCssRect();
  if (!r) return null;
  const corners = { nw: [r.left, r.top], ne: [r.right, r.top], sw: [r.left, r.bottom], se: [r.right, r.bottom] };
  for (const key in corners){
    const [hx, hy] = corners[key];
    if (Math.hypot(clientX - hx, clientY - hy) <= TEXT_HANDLE_HIT_PX) return key;
  }
  return null;
}
// Shift+드래그/판정 전용 — "지금 선택된 블록"의 박스 안인지. 여러 블록 중
// 어느 블록이 클릭됐는지 찾는 hitTestTextObjectIndex(아래)와는 다른 함수.
function hitTestTextBBox(clientX, clientY){
  const r = textBBoxCssRect();
  if (!r) return false;
  const pad = 8;
  return clientX >= r.left - pad && clientX <= r.right + pad && clientY >= r.top - pad && clientY <= r.bottom + pad;
}
// 여러 블록 중 (clientX,clientY)를 포함하는 블록의 인덱스를 찾는다(나중에
// 그려진, 즉 화면에서 위에 있는 블록부터 검사) — 없으면 -1.
function hitTestTextObjectIndex(clientX, clientY){
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pad = 8;
  for (let i = textObjects.length - 1; i >= 0; i--){
    const obj = textObjects[i];
    if (!obj.bboxDevice) continue;
    const left = obj.bboxDevice.left/dpr - pad, right = obj.bboxDevice.right/dpr + pad;
    const top = obj.bboxDevice.top/dpr - pad, bottom = obj.bboxDevice.bottom/dpr + pad;
    if (clientX >= left && clientX <= right && clientY >= top && clientY <= bottom) return i;
  }
  return -1;
}
const TEXT_FONT_SIZE_MIN = 12, TEXT_FONT_SIZE_MAX = 300;

// 더블클릭(또는 더블탭)으로 글자 이동/크기조절 모드를 켜고 끈다 — Shift 키가
// 없는 모바일에서도 같은 기능을 쓸 수 있게 하는 대체 진입 경로(아래 Shift+
// 드래그 핸들러들이 (e.shiftKey || textMoveMode)로 둘 다 받아들인다). 켜진
// 뒤에는 Shift를 누른 것과 완전히 똑같이 평범한 드래그로 이동/모서리 드래그로
// 크기조절한다. 글자 바깥을 평범하게 한 번 클릭하면 꺼진다(편집 모드가 바깥
// 클릭으로 꺼지는 것과 동일한 패턴) — 이 클릭 자체는 stopPropagation 없이
// 모드 동작에 그대로 넘긴다. (이 더블클릭의 "첫 클릭"이 아래 click-to-select
// 핸들러에서 이미 해당 블록을 활성 블록으로 골라두므로, 여기서는 항상
// "활성 블록" 기준으로만 판정해도 더블클릭 대상과 일치한다 — 그 click-to-
// select 핸들러가 포커스는 안 주므로, 이 "두 번째 클릭"도 진짜 textarea가
// 아니라 캔버스로 정상적으로 떨어진다.)
// 모바일은 손가락 두 번 탭 사이 위치가 마우스 더블클릭만큼 정확히 겹치지
// 않는다(같은 자리를 노려도 보통 10px 이상 벌어진다) -- 10px 그대로 두면
// 실제 터치에서는 더블탭 판정 자체가 거의 안 걸려서 이동/크기조절 모드가
// 안 켜진다. 모바일에서만 허용 거리를 넉넉히 키운다.
const TEXT_MOVE_DBLCLICK_MS = 400, TEXT_MOVE_DBLCLICK_PX = IS_MOBILE ? 36 : 10;
let textMoveLastClickT = 0, textMoveLastClickX = 0, textMoveLastClickY = 0;
let textMoveMode = false;
// 이 클릭 한 번으로 이동 모드가 "막 꺼졌는지" — 아래 click-to-select/create
// 핸들러(나중에 등록됨, 같은 pointerdown을 또 받는다)가 textMoveMode를 읽을
// 때는 이미 false로 바뀐 뒤라서, 그 핸들러가 "빈 곳 클릭"으로 오인해 바로
// 그 자리에 새 글자 블록을 만들어버리는 걸 막기 위한 1회성 신호.
let textMoveModeJustExited = false;
canvas.addEventListener('pointerdown', e => {
  if (e.button !== 0 || showStartPage || e.shiftKey) return;
  const now = performance.now();
  const isDblClick = (now - textMoveLastClickT) < TEXT_MOVE_DBLCLICK_MS &&
    Math.hypot(e.clientX - textMoveLastClickX, e.clientY - textMoveLastClickY) < TEXT_MOVE_DBLCLICK_PX;
  textMoveLastClickT = isDblClick ? 0 : now; // 더블클릭 바로 다음 클릭이 또 더블클릭으로 안 잡히게.
  textMoveLastClickX = e.clientX; textMoveLastClickY = e.clientY;
  if (isDblClick){
    if (activeTextHasContent() && hitTestTextBBox(e.clientX, e.clientY)){
      textMoveMode = !textMoveMode;
      // 이동/크기조절 모드로 들어갈 때는 편집 중이 아니므로 포커스를 끝낸다
      // -- 특히 모바일에서, 바로 위 단일 탭이 이미 키보드를 띄워둔 상태로
      // 더블탭이 들어올 수 있어(탭1=포커스, 탭2=여기) 이동 모드인데 키보드가
      // 계속 떠 있는 어색함을 막는다.
      if (textMoveMode && document.activeElement === uiTextInput) uiTextInput.blur();
      e.stopImmediatePropagation(); // 이 클릭으로 바로 드래그가 시작되지 않게
      e.preventDefault();
      if (typeof rebuildUITexture === 'function') rebuildUITexture();
    }
    return;
  }
  if (textMoveMode && !hitTestTextBBox(e.clientX, e.clientY) && !hitTestTextHandle(e.clientX, e.clientY)){
    textMoveMode = false;
    textMoveModeJustExited = true;
    if (typeof rebuildUITexture === 'function') rebuildUITexture();
  }
}, { capture: true });

let textDragState = null;
// move:   { mode:'move', pointerId, obj, startClientX, startClientY, origXFrac, origYFrac }
// resize: { mode:'resize', pointerId, obj, centerX, centerY, startDist, startFontSize }
canvas.addEventListener('pointerdown', e => {
  if ((!e.shiftKey && !textMoveMode) || showStartPage) return;
  const obj = activeTextObj();
  if (!obj) return;
  const handle = hitTestTextHandle(e.clientX, e.clientY);
  if (handle){
    const r = textBBoxCssRect();
    const centerX = (r.left + r.right) / 2, centerY = (r.top + r.bottom) / 2;
    textDragState = {
      mode: 'resize', pointerId: e.pointerId, obj, centerX, centerY,
      startDist: Math.max(1, Math.hypot(e.clientX - centerX, e.clientY - centerY)),
      startFontSize: obj.fontSize,
    };
    canvas.style.cursor = (handle === 'nw' || handle === 'se') ? 'nwse-resize' : 'nesw-resize';
    // 포인터 캡처 없이는 손가락이 살짝만 빨리 움직여도 이후 pointermove가
    // 이 캔버스로 안 들어오는 경우가 실제 터치스크린에서 흔하다(블랙홀 편집
    // 손잡이 드래그 등 이 파일의 다른 드래그들은 전부 이미 캡처를 쓴다 --
    // 여기만 빠져 있었다).
    try { canvas.setPointerCapture(e.pointerId); } catch(err){ /* 일부 환경은 지원 안 해도 무시 */ }
    e.stopPropagation();
    e.preventDefault();
    return;
  }
  if (!hitTestTextBBox(e.clientX, e.clientY)) return;
  textDragState = {
    mode: 'move', pointerId: e.pointerId, obj,
    startClientX: e.clientX, startClientY: e.clientY,
    origXFrac: obj.xFrac, origYFrac: obj.yFrac,
  };
  canvas.style.cursor = 'move';
  try { canvas.setPointerCapture(e.pointerId); } catch(err){ /* 일부 환경은 지원 안 해도 무시 */ }
  e.stopPropagation();
  e.preventDefault();
}, { capture: true });
canvas.addEventListener('pointermove', e => {
  if (textDragState && e.pointerId === textDragState.pointerId){
    if (textDragState.mode === 'resize'){
      const dist = Math.hypot(e.clientX - textDragState.centerX, e.clientY - textDragState.centerY);
      const ratio = dist / textDragState.startDist;
      textDragState.obj.fontSize = Math.min(TEXT_FONT_SIZE_MAX, Math.max(TEXT_FONT_SIZE_MIN, Math.round(textDragState.startFontSize * ratio)));
      rebuildTextTexture();
      if (typeof rebuildUITexture === 'function') rebuildUITexture();
    } else {
      const w = window.innerWidth || 1, h = window.innerHeight || 1;
      const dxFrac = (e.clientX - textDragState.startClientX) / w;
      const dyFrac = (e.clientY - textDragState.startClientY) / h;
      textDragState.obj.xFrac = textDragState.origXFrac + dxFrac;
      textDragState.obj.yFrac = textDragState.origYFrac + dyFrac;
      rebuildTextTexture();
      if (typeof rebuildUITexture === 'function') rebuildUITexture();
    }
    e.stopPropagation();
    return;
  }
  if (e.shiftKey || textMoveMode){
    const handle = hitTestTextHandle(e.clientX, e.clientY);
    if (handle){
      canvas.style.cursor = (handle === 'nw' || handle === 'se') ? 'nwse-resize' : 'nesw-resize';
      e.stopPropagation();
      return;
    }
    if (hitTestTextBBox(e.clientX, e.clientY)){
      canvas.style.cursor = 'move';
      e.stopPropagation();
      return;
    }
  }
  if (canvas.style.cursor === 'move' || canvas.style.cursor === 'nwse-resize' || canvas.style.cursor === 'nesw-resize'){
    // 글자/손잡이 위에서 벗어났는데 커서가 남아있으면 먼저 비워둔다 — 거품
    // 모드처럼 버블 단계에서 자체적으로 커서를 다시 정하는 모드는 그대로
    // 덮어써지고, 그렇지 않은 모드(블랙홀/가지/카우스틱스)에서도 안 남는다.
    canvas.style.cursor = '';
  }
}, { capture: true });
function endTextDrag(e){
  if (!textDragState) return;
  if (e && e.pointerId !== undefined && e.pointerId !== textDragState.pointerId) return;
  try { canvas.releasePointerCapture(textDragState.pointerId); } catch(err){ /* ignore */ }
  textDragState = null;
  canvas.style.cursor = '';
  saveTextParamsToStorage();
}
canvas.addEventListener('pointerup', e => { if (textDragState){ endTextDrag(e); e.stopPropagation(); } }, { capture: true });
canvas.addEventListener('pointercancel', e => { if (textDragState){ endTextDrag(e); e.stopPropagation(); } }, { capture: true });

// Shift+휠로도 크기 조절 — 드래그 없이 빠르게. preventDefault로 페이지
// 스크롤/브라우저 확대를 막아야 해서 passive:false가 필요하다.
canvas.addEventListener('wheel', e => {
  if ((!e.shiftKey && !textMoveMode) || showStartPage || !activeTextHasContent()) return;
  e.preventDefault();
  const obj = activeTextObj();
  const factor = e.deltaY < 0 ? 1.06 : (1/1.06);
  obj.fontSize = Math.min(TEXT_FONT_SIZE_MAX, Math.max(TEXT_FONT_SIZE_MIN, Math.round(obj.fontSize * factor)));
  rebuildTextTexture();
  if (typeof rebuildUITexture === 'function') rebuildUITexture();
  saveTextParamsToStorage();
}, { passive: false });

// ============================================================
// 트랙패드 두 손가락 스크롤로 색 프리셋 전환 — 아래로 쓸어넘기면 다음,
// 위로 쓸어넘기면 이전. 관성 스크롤 때문에 한 번의 제스처로 여러 단계가
// 넘어가지 않도록 deltaY를 누적해서 임계값을 넘을 때 한 번만 넘기고, 그
// 뒤로는 같은 제스처(관성 포함)가 이어지는 동안 잠가둔다 — 휠 이벤트가
// LOCK_MS 넘게 끊겨야 "새 제스처"로 보고 잠금을 푼다. 위 두 휠 핸들러
// (블랙홀 편집 손잡이, Shift+휠 글자 크기) 뒤에 등록해 그쪽이 먼저 처리할
// 기회를 준다 — defaultPrevented 체크로 그 둘과 충돌하지 않는다.
// ============================================================
const PRESET_SCROLL_THRESHOLD_PX = 40;
const PRESET_SCROLL_LOCK_MS = 250;
let presetScrollAccum = 0;
let presetScrollLocked = false;
let presetScrollLastEventT = -Infinity;
canvas.addEventListener('wheel', e => {
  if (e.defaultPrevented) return; // 블랙홀 편집 손잡이 위 휠(또는 Shift+휠)이 이미 처리함
  if (e.shiftKey || e.ctrlKey) return; // Shift=글자 크기, Ctrl=트랙패드 핀치줌 제스처
  const now = performance.now();
  if (now - presetScrollLastEventT > PRESET_SCROLL_LOCK_MS){
    // 이전 제스처가 끝나고 한참 지난 뒤의 새 제스처 — 누적/잠금 초기화.
    presetScrollAccum = 0;
    presetScrollLocked = false;
  }
  presetScrollLastEventT = now;
  if (presetScrollLocked) return; // 같은 제스처(관성 포함) 안에서는 한 번만 넘긴다
  // deltaMode가 px(0)이 아니면(줄/페이지 단위) 대략 px로 환산해서 합친다.
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : (e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY);
  presetScrollAccum += dy;
  if (Math.abs(presetScrollAccum) >= PRESET_SCROLL_THRESHOLD_PX){
    cyclePreset(presetScrollAccum > 0 ? 1 : -1);
    presetScrollLocked = true;
  }
}, { passive: true });

let branchDragActive = false;
let branchLastDragPos = null;
let branchLastDragTime = 0;
canvas.addEventListener('pointerdown', e => {
  if (mode !== 'branch') return;
  triggerBranchClick(e.clientX, e.clientY);
  branchDragActive = true;
  branchLastDragPos = { x: e.clientX, y: e.clientY };
  branchLastDragTime = performance.now();
});
canvas.addEventListener('pointermove', e => {
  if (mode !== 'branch' || !branchDragActive) return;
  const now = performance.now();
  if (now - branchLastDragTime < 150) return;
  const dx = e.clientX - branchLastDragPos.x, dy = e.clientY - branchLastDragPos.y;
  if (Math.hypot(dx,dy) < 24) return;
  branchLastDragPos = { x: e.clientX, y: e.clientY };
  branchLastDragTime = now;
  triggerBranchClick(e.clientX, e.clientY); // 누른 채 끌면 궤적을 따라 목표가 이어진다
});
function endBranchDrag(){ branchDragActive = false; branchLastDragPos = null; }
canvas.addEventListener('pointerup', endBranchDrag);
canvas.addEventListener('pointercancel', endBranchDrag);
canvas.addEventListener('pointerleave', () => { if (branchDragActive) endBranchDrag(); });

// 거품(CSS px, y가 "아래로" 증가하는 화면/마우스 좌표계)을 gl_FragCoord와
// 완전히 같은 좌표계(디바이스 px, y가 "위로" 증가, DPR 반영)로 바꾼다.
// 거품은 CSS px·y-아래 좌표로 저장되는데(마우스 드래그 좌표와 같은 단위),
// 셰이더의 gl_FragCoord는 디바이스 px·y-위 좌표라서 그냥 DPR만 곱해서는
// 안 되고 y를 뒤집어야 한다 — 거품을 실제로 화면에 그리는 RIBBON_VERT도
// (셰이더 안에서이긴 하지만) 결국 같은 y 반전을 한다. 글자 왜곡 쪽에서
// 거품 위치가 필요한 곳은 전부 이 함수 하나만 거치게 해서 두 코드가
// 서로 다른 좌표계를 쓰다가 어긋나는 일이 없게 한다.
function bubbleToFragPx(bubble, dpr, canvasHeightPx){
  return { x: bubble.x * dpr, y: canvasHeightPx - bubble.y * dpr, r: bubble.r * dpr };
}

// ============================================================
// 거품 드래그 — 거품 모드에서만 동작. 가지 모드의 클릭(위)과 모드로
// 완전히 분리되어 있어 서로 섞이지 않는다.
// ============================================================
function bubbleHitTest(px, py){
  let bestIdx = -1, bestDist = Infinity;
  for (let i=0;i<bubbles.length;i++){
    const b = bubbles[i];
    const grabR = Math.max(b.r, MIN_GRAB_R);
    const d = Math.hypot(px-b.x, py-b.y);
    if (d <= grabR && d < bestDist){ bestDist = d; bestIdx = i; }
  }
  return bestIdx;
}

function endBubbleDrag(e){
  if (!dragState) return;
  if (e && e.pointerId !== undefined && e.pointerId !== dragState.pointerId) return;
  const b = bubbles[dragState.idx];
  if (b){
    b.dragging = false;
    b.vx = dragState.vx * bubbleParams.releaseInertia;
    b.vy = dragState.vy * bubbleParams.releaseInertia;
    // 놓은 순간부터 그 거품이 걸친 결합들의 5초 타이머를 새로 시작한다
    // (이 거품의 결합만 — 다른 쌍의 타이머는 그대로 둔다).
    for (const bond of bonds.values()){
      if ((bond.i===dragState.idx || bond.j===dragState.idx) && (bond.state==='stuck' || bond.state==='growing')){
        bond.stickTimer = BUBBLE_STICK_SECONDS;
      }
    }
  }
  try { canvas.releasePointerCapture(dragState.pointerId); } catch(err){}
  dragState = null;
  if (mode==='bubbles' && e){
    canvas.style.cursor = bubbleHitTest(e.clientX, e.clientY) >= 0 ? 'grab' : '';
  }
}

canvas.addEventListener('pointerdown', e => {
  if (mode !== 'bubbles') return;
  const idx = bubbleHitTest(e.clientX, e.clientY);
  if (idx < 0) return;
  canvas.setPointerCapture(e.pointerId);
  bubbles[idx].dragging = true;
  dragState = {
    idx, pointerId: e.pointerId,
    curX: e.clientX, curY: e.clientY,
    lastX: e.clientX, lastY: e.clientY, lastT: performance.now(),
    vx: 0, vy: 0,
  };
  canvas.style.cursor = 'grabbing';
});

canvas.addEventListener('pointermove', e => {
  if (mode !== 'bubbles') return;
  if (dragState && e.pointerId === dragState.pointerId){
    const now = performance.now();
    const dtMs = Math.max(1, now - dragState.lastT);
    dragState.vx = (e.clientX - dragState.lastX) / dtMs * 1000;
    dragState.vy = (e.clientY - dragState.lastY) / dtMs * 1000;
    dragState.lastX = e.clientX; dragState.lastY = e.clientY; dragState.lastT = now;
    dragState.curX = e.clientX; dragState.curY = e.clientY;
    return;
  }
  if (!dragState){
    canvas.style.cursor = bubbleHitTest(e.clientX, e.clientY) >= 0 ? 'grab' : '';
  }
});

canvas.addEventListener('pointerup', endBubbleDrag);
canvas.addEventListener('pointercancel', endBubbleDrag);
canvas.addEventListener('pointerleave', e => { if (dragState) endBubbleDrag(e); });

// ============================================================
// 카우스틱스 파문 — 그냥 지나가는 것만으로는 생기지 않는다. 누르는 순간
// (pointerdown) 그 자리에 파문 하나, 누른 채 끄는 동안(pointermove, 버튼
// 유지 중)에는 지나간 경로를 따라 일정 간격으로 작은 파문들이 생긴다.
// 떼면(pointerup/cancel/leave) 더 이상 생기지 않는다. pointer 이벤트라
// 마우스/트랙패드/터치스크린에서 모두 동작한다. gl_FragCoord와 같은 디바이스
// 픽셀 공간을 쓰므로 devicePixelRatio를 곱한다.
// ============================================================
function causticsDPR(){ return Math.min(window.devicePixelRatio || 1, 2); }
let causticsPointerActive = false;
let causticsActivePointerId = null;
canvas.addEventListener('pointerdown', e => {
  if (mode !== 'caustics') return;
  if (e.button !== undefined && e.button !== 0) return;
  const dpr = causticsDPR();
  const x = e.clientX * dpr, y = e.clientY * dpr;
  causticsPointerActive = true;
  causticsActivePointerId = e.pointerId;
  causticsLastPointer = { x, y };
  queueCausticsInjection(x, y, causticsParams.clickBlobStrength, causticsParams.clickBlobRadius * dpr);
});
canvas.addEventListener('pointermove', e => {
  if (mode !== 'caustics' || !causticsPointerActive) return;
  if (causticsActivePointerId !== null && e.pointerId !== causticsActivePointerId) return;
  const dpr = causticsDPR();
  const x = e.clientX * dpr, y = e.clientY * dpr;
  const dx = x - causticsLastPointer.x, dy = y - causticsLastPointer.y;
  const dist = Math.hypot(dx, dy);
  const interval = causticsParams.dragRippleInterval * dpr;
  if (dist < interval) return;
  causticsLastPointer = { x, y };
  queueCausticsInjection(x, y, causticsParams.dragBlobStrength, causticsParams.dragBlobRadius * dpr);
});
function endCausticsPointer(e){
  if (causticsActivePointerId !== null && e && e.pointerId !== undefined && e.pointerId !== causticsActivePointerId) return;
  causticsPointerActive = false;
  causticsActivePointerId = null;
}
canvas.addEventListener('pointerup', endCausticsPointer);
canvas.addEventListener('pointercancel', endCausticsPointer);
canvas.addEventListener('pointerleave', endCausticsPointer);

// 최종 결과(rtSharp)를 실제 화면에 그리는 마지막 패스 — finalProg(그레인)까지는
// 전부 오프스크린 렌더타겟에만 그리므로 이 호출이 매 프레임 반드시 있어야 한다.
function drawFinalBlitPass(srcTex, w, h){
  gl.useProgram(blitProg);
  bindFullscreenQuad(blitProg);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, srcTex);
  gl.uniform1i(blitU.u_src, 0);
  gl.uniform2f(blitU.u_resolution, w, h);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

// ============================================================
// 리사이즈
// ============================================================
// 블랙홀 편집 모드 손잡이용 — 그래픽 캔버스와 완전히 분리된 2D 오버레이.
const editOverlayCanvas = document.getElementById('editOverlay');
const editOverlayCtx = editOverlayCanvas.getContext('2d');

function resize(){
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.floor(window.innerWidth * dpr);
  const h = Math.floor(window.innerHeight * dpr);
  if (canvas.width !== w || canvas.height !== h){
    canvas.width = w;
    canvas.height = h;
    buildTargets(w, h);
    buildSimTargets(w, h);
    rebuildTextTexture(); // 화면 크기가 바뀌면 글자 텍스처도 새 해상도로 다시 그린다
  }
  gl.viewport(0, 0, canvas.width, canvas.height);
  if (editOverlayCanvas.width !== w || editOverlayCanvas.height !== h){
    editOverlayCanvas.width = w;
    editOverlayCanvas.height = h;
  }
  if (typeof rebuildUITexture === 'function') rebuildUITexture(); // 창 크기가 바뀌면 UI도 비율 맞춰 다시 그린다
  if (typeof rebuildStartTexture === 'function') rebuildStartTexture(); // 시작 페이지도 비율 맞춰 다시 그린다
}

// ============================================================
// 글자(텍스트) 레이어 — 2D 오프스크린 캔버스에 흰 글자만 그려서 알파 마스크로
// 올린다. 메인 WebGL 캔버스와 완전히 같은 해상도/좌표계를 쓰므로(별도 비율
// 보정 불필요) 셰이더에서 gl_FragCoord 기반 uv를 그대로 재사용할 수 있다.
// 내용/크기/위치가 바뀔 때만(위치는 Shift+드래그 중 매번 포함) 다시 그린다.
// ============================================================
const textCanvas = document.createElement('canvas');
const textCtx = textCanvas.getContext('2d');
let textGPUTex = null;
let textBBoxDevice = null; // {left,right,top,bottom} 디바이스 픽셀 기준, 글자 없으면 null
// 블록마다 독립된 세로 그라데이션 범위 — {left,right,top,bottom} uv 좌표
// (0..1, y는 화면 아래가 0/위가 1). 셰이더의 MAX_TEXT_OBJECTS와 같은 상한.
const TEXT_SHADER_MAX_OBJECTS = 16;
let textObjUVBounds = [];

function textHasContent(){
  return textParams.visible && mainTextFontLoaded && textObjects.some(o => o.content && o.content.trim().length);
}

function rebuildTextTexture(){
  const w = canvas.width, h = canvas.height;
  if (!w || !h) return;
  if (textCanvas.width !== w || textCanvas.height !== h){
    textCanvas.width = w;
    textCanvas.height = h;
  }
  textCtx.clearRect(0, 0, w, h);
  textBBoxDevice = null;
  textObjUVBounds = [];
  for (const o of textObjects) o.bboxDevice = null;

  if (!textParams.visible || !mainTextFontLoaded){
    uploadTextTexture();
    return;
  }

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let unionLeft = Infinity, unionRight = -Infinity, unionTop = Infinity, unionBottom = -Infinity;

  for (const obj of textObjects){
    if (!obj.content || !obj.content.trim().length) continue;

    const fontPx = Math.max(4, obj.fontSize) * dpr;
    const lineHeightPx = fontPx * Math.max(0.5, textParams.lineHeight);
    const lines = obj.content.split('\n');

    textCtx.font = `${fontPx}px "${MAIN_TEXT_FONT_FAMILY}"`;
    textCtx.textBaseline = 'middle';
    try { textCtx.letterSpacing = `${textParams.letterSpacing * dpr}px`; } catch(e){ /* 구형 브라우저는 자간 없이 그냥 그린다 */ }
    // 그래픽 선 가장자리처럼 아주 살짝만 부드럽게(1~2px, 화면 배율 보정).
    try { textCtx.filter = `blur(${1.2 * dpr}px)`; } catch(e){ /* 구형 브라우저는 필터 없이 또렷하게 그린다 */ }

    let maxWidth = 0;
    for (const line of lines){
      const lw = textCtx.measureText(line).width;
      if (lw > maxWidth) maxWidth = lw;
    }

    const totalHeight = lines.length * lineHeightPx;
    const centerX = obj.xFrac * w;
    const centerY = obj.yFrac * h;
    const blockTop = centerY - totalHeight/2;

    let anchorX;
    if (textParams.align === 'left'){ textCtx.textAlign = 'left'; anchorX = centerX - maxWidth/2; }
    else if (textParams.align === 'right'){ textCtx.textAlign = 'right'; anchorX = centerX + maxWidth/2; }
    else { textCtx.textAlign = 'center'; anchorX = centerX; }

    textCtx.fillStyle = '#ffffff';
    for (let i=0;i<lines.length;i++){
      const lineY = blockTop + i*lineHeightPx + lineHeightPx/2;
      if (lines[i].length) textCtx.fillText(lines[i], anchorX, lineY);
    }

    obj.bboxDevice = { left: centerX-maxWidth/2, right: centerX+maxWidth/2, top: blockTop, bottom: blockTop+totalHeight };
    unionLeft = Math.min(unionLeft, obj.bboxDevice.left);
    unionRight = Math.max(unionRight, obj.bboxDevice.right);
    unionTop = Math.min(unionTop, obj.bboxDevice.top);
    unionBottom = Math.max(unionBottom, obj.bboxDevice.bottom);

    // 셰이더의 uv.y는 화면 아래가 0, 위가 1(캔버스 row와 반대 방향)이므로
    // 뒤집어준다. "그라데이션이 전부 나눠지는 게 아니라 각 텍스트박스마다
    // 따로 동일하게" — 블록 전체를 합친 범위가 아니라, 이 블록 "자신의"
    // top/bottom만 넘긴다(셰이더가 픽셀별로 어느 블록에 속하는지 찾아 그
    // 블록 것만 쓴다). 상한(TEXT_SHADER_MAX_OBJECTS)을 넘는 블록은 그라데이션이
    // 적용 안 되지만(더 생긴 블록이 그라데이션 없이 단색으로만 보임), 그 정도로
    // 많이 쓸 일은 거의 없다.
    if (textObjUVBounds.length < TEXT_SHADER_MAX_OBJECTS){
      textObjUVBounds.push({
        left: obj.bboxDevice.left / w,
        right: obj.bboxDevice.right / w,
        top: Math.min(1, Math.max(0, 1 - obj.bboxDevice.top/h)),
        bottom: Math.min(1, Math.max(0, 1 - obj.bboxDevice.bottom/h)),
      });
    }
  }

  textBBoxDevice = (unionLeft <= unionRight) ? { left: unionLeft, right: unionRight, top: unionTop, bottom: unionBottom } : null;

  uploadTextTexture();
}

function uploadTextTexture(){
  if (!textGPUTex){
    textGPUTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, textGPUTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  } else {
    gl.bindTexture(gl.TEXTURE_2D, textGPUTex);
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textCanvas);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
}

// 문자 인덱스(selectionStart) → 캔버스 위 커서의 디바이스 픽셀 좌표(깜빡이는
// 커서를 그리는 데 쓴다). rebuildTextTexture()와 같은 레이아웃 계산을 그대로
// 따라가되 그리지는 않는다. 항상 "지금 활성(타이핑 대상)인 블록" 기준.
function computeTextCursorDevicePos(selStart){
  const obj = activeTextObj();
  if (!obj || !obj.content) return null;
  const w = canvas.width, h = canvas.height;
  if (!w || !h) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const fontPx = Math.max(4, obj.fontSize) * dpr;
  const lineHeightPx = fontPx * Math.max(0.5, textParams.lineHeight);
  const lines = obj.content.split('\n');

  textCtx.font = `${fontPx}px "${MAIN_TEXT_FONT_FAMILY}"`;
  try { textCtx.letterSpacing = `${textParams.letterSpacing * dpr}px`; } catch(e){ /* 구형 브라우저는 자간 없이 측정 */ }
  let maxWidth = 0;
  for (const line of lines){ const lw = textCtx.measureText(line).width; if (lw > maxWidth) maxWidth = lw; }
  const totalHeight = lines.length * lineHeightPx;
  const centerX = obj.xFrac * w;
  const centerY = obj.yFrac * h;
  const blockTop = centerY - totalHeight/2;

  let idx = 0, lineIdx = 0, col = 0;
  for (let i=0;i<lines.length;i++){
    const len = lines[i].length;
    if (selStart <= idx + len){ lineIdx = i; col = selStart - idx; break; }
    idx += len + 1;
    lineIdx = i;
    col = len;
  }
  const line = lines[lineIdx] || '';
  const lineWidth = textCtx.measureText(line).width;
  let lineLeft;
  if (textParams.align === 'left'){ lineLeft = centerX - maxWidth/2; }
  else if (textParams.align === 'right'){ lineLeft = centerX + maxWidth/2 - lineWidth; }
  else { lineLeft = centerX - lineWidth/2; }
  const subW = textCtx.measureText(line.slice(0, col)).width;
  const lineY = blockTop + lineIdx*lineHeightPx + lineHeightPx/2;
  return { x: lineLeft + subW, y: lineY - lineHeightPx*0.5, h: lineHeightPx };
}

// ============================================================
// Grid HUD — 모서리/축 근처의 작은 계측 수치(모드 이름·경과시간·fps·마우스
// 좌표·모드별 값·REF). textCanvas와 같은 폰트를 써서 오프스크린 캔버스에
// 그려 텍스처로 올리고, GRID_COMPOSITE_FRAG 안에서 격자와 같은 밝기 버퍼로
// 합성된다 — 격자와 똑같이 그라데이션 맵·스캔라인·그레인을 받고 잔상은 받지
// 않으며, 격자 글리치(가로 밀림/깜빡임)에도 같이 걸린다.
// ============================================================
const hudCanvas = document.createElement('canvas');
const hudCtx = hudCanvas.getContext('2d');
let hudGPUTex = null;
let hudLastT = 0;
let hudFps = 60;
let hudMouseX = 0, hudMouseY = 0, hudHasMouse = false;
canvas.addEventListener('pointermove', e => {
  const r = canvas.getBoundingClientRect();
  hudMouseX = e.clientX - r.left;
  hudMouseY = e.clientY - r.top;
  hudHasMouse = true;
}, { passive: true });

const HUD_MODE_LABEL = { blackhole: 'BLACKHOLE', bubbles: 'BUBBLES', branch: 'BRANCH', caustics: 'CAUSTICS' };
function hudModeValueLabel(){
  if (mode === 'bubbles') return 'BUBBLES ' + String(bubbles.length).padStart(3, '0');
  if (mode === 'branch') return 'BRANCH ' + String(branchNodes.length).padStart(4, '0');
  if (mode === 'caustics') return 'RIPPLES ' + String(causticsRippleTotal).padStart(4, '0');
  return 'LOOPS ' + String(LOOPS.length).padStart(2, '0');
}
function hudFormatTime(t){
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  const ds = Math.floor((s - Math.floor(s)) * 10);
  return String(m).padStart(2,'0') + ':' + String(ss).padStart(2,'0') + '.' + ds;
}

function uploadHudTexture(){
  if (!hudGPUTex){
    hudGPUTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, hudGPUTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  } else {
    gl.bindTexture(gl.TEXTURE_2D, hudGPUTex);
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, hudCanvas);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
}

// 매 프레임이 아니라 frame()에서 ~8회/초로만 호출된다 — 숫자가 너무 빨리
// 바뀌면 오히려 안 읽히고, 매 프레임 캔버스를 다시 그려 업로드할 필요도 없다.
function rebuildHudTexture(t){
  hudLastT = t;
  const w = canvas.width, h = canvas.height;
  if (!w || !h) return;
  if (hudCanvas.width !== w || hudCanvas.height !== h){ hudCanvas.width = w; hudCanvas.height = h; }
  hudCtx.clearRect(0, 0, w, h);

  if (!params.gridHudEnabled || !startFontLoaded){ uploadHudTexture(); return; }

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  // Back과 나머지 그리드 글씨가 서로 다른 크기라 baseFontPx에서 각자 다른
  // 배율로 따로 뽑아낸다.
  const baseFontPx = Math.max(6, params.gridHudFontSize) * dpr;
  const HUD_FONT_SCALE = 2.5; // 그리드 글씨(Back 제외) — 조금만 더 키움
  const BACK_FONT_SCALE = 2.4; // Back 버튼 — 너무 커서 줄임
  const fontPx = baseFontPx * HUD_FONT_SCALE;
  const lh = fontPx * 1.4;
  const pad = 14 * dpr;

  hudCtx.font = `${fontPx}px "${START_FONT_FAMILY}"`;
  hudCtx.fillStyle = '#ffffff';
  hudCtx.textBaseline = 'top';

  // ---------- 왼쪽 위 Back 버튼(메뉴로 돌아가기) — CH1 줄 바로 아래. ----------
  const backFontPx = baseFontPx * BACK_FONT_SCALE;
  hudCtx.font = `${backFontPx}px "${START_FONT_FAMILY}"`;
  const backPadX = backFontPx * 0.5, backPadY = backFontPx * 0.25;
  const backLabel = '◀ BACK';
  const backTextW = hudCtx.measureText(backLabel).width;
  const backW = backTextW + backPadX*2, backH = backFontPx * 1.4;
  const backX = pad, backY = pad + lh * 1.3;
  hudCtx.strokeStyle = '#ffffff';
  hudCtx.lineWidth = Math.max(1, dpr);
  hudCtx.strokeRect(backX, backY, backW, backH);
  hudCtx.textAlign = 'left';
  hudCtx.fillText(backLabel, backX + backPadX, backY + backPadY);
  hudBackHitRegion = { x: backX/dpr, y: backY/dpr, w: backW/dpr, h: backH/dpr };
  hudCtx.font = `${fontPx}px "${START_FONT_FAMILY}"`; // 나머지 HUD 글씨는 원래 크기로

  // ---------- 위쪽 줄: 속도+약어(그래픽 옆) ----------
  // CH1/전압, 시간값(µS), VOLTS/전압값은 삭제 요청(스크린샷 빨간 동그라미)으로
  // 제거했다 — BTA/시간/FPS/PRESET만 남긴다.
  hudCtx.textAlign = 'right';
  if (!IS_MOBILE){
    hudCtx.fillText('BTA', w - pad, pad);
    hudCtx.fillText(hudFormatTime(t), w - pad, pad + lh);
    hudCtx.fillText(String(Math.round(hudFps)).padStart(3,'0') + ' FPS', w - pad, pad + lh*2);
  }
  hudCtx.fillText('PRESET ' + String(presetIndex + 1).padStart(2,'0'), w - pad, IS_MOBILE ? pad : pad + lh*3);

  // ---------- 제목 블록(모드 이름) — 그래픽 옆 빈 공간, 조금 더 큰 글씨 ----------
  if (params.gridTitleEnabled && !IS_MOBILE){
    const titleFontPx = fontPx * 1.7;
    hudCtx.font = `${titleFontPx}px "${START_FONT_FAMILY}"`;
    hudCtx.textAlign = 'left';
    const titleX = w * 0.64, titleY = h * 0.2, titleLh = titleFontPx * 1.15;
    hudCtx.fillText('CYBER', titleX, titleY);
    hudCtx.fillText('NATURE', titleX, titleY + titleLh);
    hudCtx.fillText(HUD_MODE_LABEL[mode] || String(mode).toUpperCase(), titleX, titleY + titleLh*2);
    hudCtx.font = `${fontPx}px "${START_FONT_FAMILY}"`;
  }

  if (!IS_MOBILE){
    // ---------- 가운데 축 근처 — 마우스 좌표(실시간) ----------
    const cx = w/2, cy = h/2;
    const mx = hudHasMouse ? hudMouseX * dpr : cx;
    const my = hudHasMouse ? hudMouseY * dpr : cy;
    hudCtx.textAlign = 'left';
    hudCtx.fillText('X ' + mx.toFixed(1).padStart(6,'0'), cx + 10*dpr, cy - lh);
    hudCtx.fillText('Y ' + my.toFixed(1).padStart(6,'0'), cx + 10*dpr, cy);

    // ---------- 아래쪽 두 줄: 모드별 값(실시간) + CURS REF 계측값 ----------
    // VOLTS/%, 1.0000V/REF, NEW REF/DNB는 삭제 요청(스크린샷 빨간 동그라미)으로 제거.
    const rowB = h - pad - lh*2, rowA = h - pad - lh;
    hudCtx.textAlign = 'left';
    hudCtx.fillText(hudModeValueLabel(), pad, rowB);
    hudCtx.fillText('UNITS', pad, rowA);

    hudCtx.fillText('CURS REF=', w*0.5 - 30*dpr, rowB);
    hudCtx.fillText('178', w*0.5 - 30*dpr, rowA);
  }

  uploadHudTexture();
}
rebuildHudTexture(0); // 초기 상태 그려두기(hudGPUTex를 미리 만들어 첫 프레임부터 바인딩 가능하게)
// 시작 프리셋(1번)의 Grid 확정값 적용 — gridFolder 바로 아래에서 하려 했으나,
// 이 함수가 결국 rebuildHudTexture를 다시 불러서 hudCanvas 등 HUD 캔버스가
// 선언된 지금 이 지점 이후로 옮겨야 한다("Cannot access 'hudCanvas' before
// initialization" 방지 — 전에 이 자리를 잘못 잡아서 스크립트 전체가 멈춘 적이 있다).
applyGridGroupForPreset(presetIndex);

// ============================================================
// 글자 입력/편집 전용 오버레이 — Text/Color 패널은 더 이상 없다. 더블클릭 없이
// 포커스가 없는 채로 바로 타이핑하면 그 즉시 입력이 시작된다(전역 keydown
// 핸들러의 "포커스 없이 바로 타이핑" 블록 참고, 글자 위치는 Shift+드래그로만
// 옮긴다). Esc나 빈 곳 한 번 클릭으로 입력을 끝낸다.
// 입력은 영어(기본 문장부호 포함)만 받고 한글 등은 무시한다(filterEnglishOnly).
// Shift를 누르고 있으면 글자 둘레에 박스+모서리 손잡이가 떠서 이동/크기조절을
// 할 수 있다. 실제 글자는 캔버스(textCanvas)에서 그려서 스캔라인/그라데이션을
// 그대로 받고, 여기 uiCanvas에는 커서/박스/손잡이만 흰색으로 그려 텍스처로
// 올린 뒤 그라데이션 맵 다음·가로선 분절 전에 별도 패스(UI_COMPOSITE_FRAG)로
// 합성한다 — 그래픽과 똑같이 가로선 분절/그레인을 받는다.
// ============================================================
const uiTextInput = document.getElementById('uiTextInput');
let textEditing = false; // 더블클릭으로 편집을 시작한 뒤 Esc/빈 곳 클릭으로 끝날 때까지 true
let uiCursorVisible = true;

const uiCanvas = document.createElement('canvas');
const uiCtx = uiCanvas.getContext('2d');
let uiGPUTex = null;

// 둥근 사각형 path — 시작 페이지의 START 버튼도 같이 쓰는 공용 유틸리티.
function uiRoundRectPath(ctx, x, y, w, h, r){
  const rr = Math.max(0, Math.min(r, w/2, h/2));
  ctx.beginPath();
  ctx.moveTo(x+rr, y);
  ctx.lineTo(x+w-rr, y);
  ctx.arcTo(x+w, y, x+w, y+rr, rr);
  ctx.lineTo(x+w, y+h-rr);
  ctx.arcTo(x+w, y+h, x+w-rr, y+h, rr);
  ctx.lineTo(x+rr, y+h);
  ctx.arcTo(x, y+h, x, y+h-rr, rr);
  ctx.lineTo(x, y+rr);
  ctx.arcTo(x, y, x+rr, y, rr);
  ctx.closePath();
}

// 값이 바뀔 때(편집 시작/끝, Shift on/off, 드래그, 리사이즈, 커서 깜빡임)만 호출한다.
function rebuildUITexture(){
  const w = canvas.width, h = canvas.height;
  if (!w || !h) return;
  if (uiCanvas.width !== w || uiCanvas.height !== h){ uiCanvas.width = w; uiCanvas.height = h; }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  uiCtx.clearRect(0, 0, w, h);

  // 실제 textarea를 글자 자리(또는 막 더블클릭한 자리)에 투명하게 겹쳐둔다 —
  // 터치가 진짜 DOM 입력 위로 떨어져야 모바일에서도 가상 키보드가 뜬다.
  if (textEditing){
    const r = textBBoxCssRect();
    if (r){
      uiTextInput.style.left = r.left + 'px';
      uiTextInput.style.top = r.top + 'px';
      uiTextInput.style.width = Math.max(10, r.right - r.left) + 'px';
      uiTextInput.style.height = Math.max(10, r.bottom - r.top) + 'px';
    } else {
      const obj = activeTextObj();
      uiTextInput.style.left = ((obj ? obj.xFrac : 0.5) * w / dpr) + 'px';
      uiTextInput.style.top = ((obj ? obj.yFrac : 0.5) * h / dpr) + 'px';
      uiTextInput.style.width = '10px';
      uiTextInput.style.height = '10px';
    }
    uiTextInput.style.pointerEvents = 'auto';
  } else {
    uiTextInput.style.left = '-9999px';
    uiTextInput.style.top = '-9999px';
    uiTextInput.style.pointerEvents = 'none';
  }

  uiCtx.save();
  uiCtx.scale(dpr, dpr);

  // Shift를 누르고 있거나(또는 더블클릭으로 이동 모드가 켜져 있으면) 글자
  // 둘레에 얇은 박스 + 네 모서리 손잡이.
  if ((shiftHeld || textMoveMode) && activeTextHasContent()){
    const r = textBBoxCssRect();
    if (r){
      const pad = 10;
      const bx = r.left - pad, by = r.top - pad, bw = (r.right - r.left) + pad*2, bh = (r.bottom - r.top) + pad*2;
      uiCtx.strokeStyle = 'rgba(255,255,255,0.85)';
      uiCtx.lineWidth = 1.5;
      uiCtx.strokeRect(bx, by, bw, bh);
      const hs = IS_MOBILE ? 16 : 9; // 실제 터치 판정(TEXT_HANDLE_HIT_PX)이 커진 만큼 보이는 손잡이도 같이 키운다
      uiCtx.fillStyle = 'rgba(255,255,255,0.95)';
      [[bx,by],[bx+bw,by],[bx,by+bh],[bx+bw,by+bh]].forEach(([hx,hy]) => {
        uiCtx.fillRect(hx - hs/2, hy - hs/2, hs, hs);
      });
    }
  }

  // 편집 중 깜빡이는 커서 — textarea의 현재 커서(selectionStart) 위치에.
  if (textEditing && uiCursorVisible){
    const pos = computeTextCursorDevicePos(uiTextInput.selectionStart || 0);
    if (pos){
      const cx = pos.x / dpr, cy = pos.y / dpr, ch = pos.h / dpr;
      uiCtx.fillStyle = '#ffffff';
      uiCtx.fillRect(cx, cy, Math.max(1.2, 1.6), ch);
    }
  }

  uiCtx.restore();
  uploadUITexture();
}

function uploadUITexture(){
  if (!uiGPUTex){
    uiGPUTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, uiGPUTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  } else {
    gl.bindTexture(gl.TEXTURE_2D, uiGPUTex);
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, uiCanvas);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
}

// 영어(기본 문장부호 포함)만 허용 — 한글 등 그 외 입력은 그냥 걸러낸다.
function filterEnglishOnly(str){
  return str.replace(/[^A-Za-z0-9 .,!?'"\-:;()\n]/g, '');
}

// 한글 등은 IME가 여러 키 입력을 조합해 한 글자로 "커밋"하기 전까지
// compositionstart~compositionend 사이에 계속 compositionupdate가 불린다.
// 조합이 아직 끝나지 않았는데 textarea.value를 걸러서 강제로 바꿔버리면
// IME 조합 자체가 깨져서(브라우저가 조합 상태를 추적 못 해) 그 뒤로 어떤
// 키를 눌러도 아무 글자도 안 써지는 것처럼 보일 수 있다 — 그래서 조합 중
// (isComposing)에는 절대 value를 건드리지 않고, 커밋이 끝난 뒤(compositionend)
// 또는 조합 없는 보통 입력(영어 타이핑)에서만 필터를 적용한다.
let isComposing = false;
function applyEnglishOnlyFilter(){
  const raw = uiTextInput.value;
  const filtered = filterEnglishOnly(raw);
  if (filtered !== raw){
    // 걸러진 글자가 있으면 커서가 엉뚱한 자리로 튀지 않게, 커서 앞에서
    // 몇 글자가 걸러졌는지 세어 그만큼 보정한다.
    const selBefore = uiTextInput.selectionStart || 0;
    const removedBefore = raw.slice(0, selBefore).length - filterEnglishOnly(raw.slice(0, selBefore)).length;
    uiTextInput.value = filtered;
    const newSel = Math.max(0, selBefore - removedBefore);
    try { uiTextInput.setSelectionRange(newSel, newSel); } catch(e){ /* 일부 브라우저는 바로 안 먹을 수 있다 */ }
  }
  const obj = activeTextObj();
  if (obj) obj.content = uiTextInput.value;
  rebuildTextTexture();
  saveTextParamsToStorage();
  rebuildUITexture();
  scheduleTextAutoFinalize();
}
uiTextInput.value = '';

// ============================================================
// "5초 자동 완료 + 바로 아래 새 블록" — 글자를 치고 5초간 더 안 치면 지금
// 블록은 "끝난 것"으로 치고(편집은 끝나지만 지워지지는 않는다 — blur 핸들러의
// 빈 블록 정리는 내용이 있으면 안 건드린다), 그 블록 바로 밑에 새 빈 블록이
// 자동으로 생겨서 클릭 없이 바로 이어 쓸 수 있다. 다시 예전 블록에 쓰고
// 싶으면 그 상자를 한 번 클릭하면 된다(기존 click-to-select 그대로) — 더블
// 클릭으로 크기/이동 조절하는 것도 그대로 유지된다.
// 타이핑(실제 내용 변화)이 있을 때만 타이머를 걸고/다시 건다 — 아무것도 안
// 쓴 빈 블록은 5초가 지나도 아무 일도 안 일어난다(연쇄적으로 빈 블록만
// 계속 생기는 걸 막기 위함).
// ============================================================
const TEXT_AUTO_FINALIZE_MS = 5000;
let textAutoFinalizeTimer = null;
function clearTextAutoFinalize(){
  if (textAutoFinalizeTimer){ clearTimeout(textAutoFinalizeTimer); textAutoFinalizeTimer = null; }
}
function scheduleTextAutoFinalize(){
  clearTextAutoFinalize();
  const idxAtSchedule = activeTextIndex;
  textAutoFinalizeTimer = setTimeout(() => {
    textAutoFinalizeTimer = null;
    if (activeTextIndex !== idxAtSchedule) return; // 그 사이 다른 블록을 고르거나 새로 만들었으면 무시
    if (document.activeElement !== uiTextInput) return; // 이미 다른 방식(Esc·바깥 클릭)으로 편집이 끝나 있으면 중복 처리 안 함
    if (!activeTextHasContent()) return; // 아무것도 안 쓴 빈 블록은 자동 완료 대상이 아니다
    finalizeActiveTextAndCascade();
  }, TEXT_AUTO_FINALIZE_MS);
}
// 지금 활성 블록을 "완료" 처리하고 바로 아래에 새 블록을 만들어 포커스를
// 옮긴다 — 가로 위치(xFrac)는 그대로 이어가고, 세로는 방금 블록의 실제 렌더
// 높이(bboxDevice, 없으면 10% 기본값)만큼 한 줄 내려간다.
function finalizeActiveTextAndCascade(){
  const obj = activeTextObj();
  if (!obj) return;
  const h = window.innerHeight || 1;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let gapFrac = 0.1;
  if (obj.bboxDevice){
    const heightCss = (obj.bboxDevice.bottom - obj.bboxDevice.top) / dpr;
    gapFrac = (heightCss + 24) / h; // 글자 높이 + 24px 여백만큼 아래로
  }
  const newXFrac = obj.xFrac;
  const newYFrac = Math.min(0.96, obj.yFrac + gapFrac);
  uiTextInput.blur(); // 지금 블록 편집을 끝낸다(내용이 있으니 blur 핸들러가 지우지 않는다)
  textObjects.push({ content: '', fontSize: TEXT_DEFAULT_FONT_SIZE, xFrac: newXFrac, yFrac: newYFrac, bboxDevice: null });
  activeTextIndex = textObjects.length - 1;
  uiTextInput.value = '';
  uiTextInput.focus();
  textEditing = true;
  uiCursorVisible = true;
  rebuildTextTexture();
  rebuildUITexture();
}

uiTextInput.addEventListener('compositionstart', () => { isComposing = true; });
uiTextInput.addEventListener('compositionend', () => {
  isComposing = false;
  applyEnglishOnlyFilter(); // 조합이 끝나 커밋된 뒤에야 한글 등을 걸러낸다
});
uiTextInput.addEventListener('input', () => {
  if (isComposing) return; // 조합 중에는 그대로 두고, 끝나면 compositionend가 처리한다
  applyEnglishOnlyFilter();
});
// 입력 중에는 전역 키보드 단축키(화살표 모드 전환, 백틱 등)가 절대 발동하지
// 않게 여기서 한 번 더 막는다(전역 핸들러에도 같은 가드가 있지만 이중 안전장치).
// Escape는 입력을 끝내고 blur한다.
uiTextInput.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') uiTextInput.blur();
});
uiTextInput.addEventListener('focus', () => { textEditing = true; uiCursorVisible = true; shiftHeld = false; textMoveMode = false; rebuildUITexture(); });
uiTextInput.addEventListener('blur', () => {
  textEditing = false;
  clearTextAutoFinalize(); // 다른 방식(Esc·바깥 클릭)으로 먼저 끝났으면 5초 타이머가 뒤늦게 또 작동하지 않게
  // 빈 채로 남겨진 활성 블록은 바로 지운다 — 의미 없는 빈 블록이 클릭할
  // 때마다 쌓이지 않게(새 블록 생성/다른 블록 선택/자동 완료 전부 이 blur를 거친다).
  const obj = activeTextObj();
  if (obj && !(obj.content && obj.content.trim().length)){
    textObjects.splice(activeTextIndex, 1);
    activeTextIndex = -1;
    rebuildTextTexture();
  }
  rebuildUITexture();
});
setInterval(() => {
  if (textEditing){
    uiCursorVisible = !uiCursorVisible;
    rebuildUITexture();
  }
}, 530);

// 클릭으로 글자 블록을 고르거나 새로 만든다 — "한 번 클릭해야 그 부분에 글씨를
// 쓸 수 있고 여러 개를 쓸 수 있게". 기존 블록을 클릭하면 그 블록이 활성
// 블록이 되고(이어서 타이핑/이동/크기조절 가능), 빈 곳을 클릭하면 그 자리에
// 새 블록이 생겨서 바로 타이핑할 수 있다.
// **capture:true를 쓰지 않는다 — 반드시 버블 단계여야 하고, 등록 순서도
// 블랙홀/가지/거품/카우스틱스 핸들러들보다 뒤여야 한다.** 캡처 단계로 두면
// 이 핸들러가 "모든 모드의 모든 클릭"보다 먼저 실행되어, 블랙홀 선 클릭 같은
// 모드 자체의 클릭보다 항상 선수를 쳐서 그 자리에 글자 블록을 만들고 실제
// uiTextInput(투명 textarea, pointer-events:auto)을 그 클릭 좌표에 올려
// 버린다 — 그러면 바로 다음 클릭(예: 블랙홀 편집 손잡이를 잡으려는 클릭)이
// 캔버스가 아니라 그 위에 깔린 textarea로 떨어져서 아무 모드 핸들러도 못
// 받는, "클릭해도 안 되는" 버그가 난다. 버블 단계 + 뒤에 등록하면, 블랙홀
// 처럼 실제로 뭔가를 잡은 클릭은 그 핸들러의 stopPropagation()이 여기로
// 넘어오는 걸 막아줘서 글자 블록이 안 생기고, 빈 곳 클릭만 글자 쪽으로
// 자연스럽게 넘어온다.
canvas.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  if (showStartPage) return; // 시작 페이지에는 글자 레이어가 없다
  if (e.shiftKey || textMoveMode) return; // 이동/크기조절 모드는 전담 핸들러가 처리
  if (textMoveModeJustExited){ textMoveModeJustExited = false; return; } // 이동 모드를 끄기 위한 클릭이었을 뿐, 새 블록을 만들려던 게 아니다
  if (document.activeElement === uiTextInput) uiTextInput.blur(); // 이전 편집 종료(비어 있으면 자동 정리)
  e.preventDefault(); // 캔버스는 포커스를 받을 수 없는 요소라, 안 하면 브라우저 기본 동작이 포커스를 바로 되돌린다
  // **일부러 여기서 uiTextInput.focus()를 주지 않는다.** 블록을 "고르기만"
  // 하고, 실제 포커스(=진짜 textarea가 이 블록의 bbox 위에 깔리는 것)는 실제
  // 타이핑이 시작될 때만(아래 "클릭으로 고른 블록에만 타이핑" 키다운 블록)
  // 일어나게 미룬다. 여기서 바로 focus()를 줬더니, 더블클릭의 "첫 번째
  // 클릭"이 이미 textarea를 이 블록 bbox 위로 옮겨버려서 "두 번째 클릭"이
  // 캔버스가 아니라 그 textarea로 떨어졌고, 그래서 더블클릭 이동/크기조절
  // (그리고 Shift+드래그도 마찬가지 이유로)이 기존에 선택된 블록에서는 전혀
  // 작동하지 않는 버그가 있었다 — "클릭만으로는 포커스 안 줌"이 그 수정이다.
  const hitIdx = hitTestTextObjectIndex(e.clientX, e.clientY);
  if (hitIdx !== -1){
    activeTextIndex = hitIdx;
    uiTextInput.value = textObjects[hitIdx].content; // 다음에 실제로 타이핑이 시작될 때 이 값 뒤에 이어 붙는다
    rebuildUITexture();
    // 모바일은 물리 키보드가 없어 "타이핑이 시작될 때" 포커스를 미루는 위
    // 전략 자체가 성립하지 않는다 — 가상 키보드를 띄우려면 이 pointerdown
    // 처리 안에서(사용자 제스처와 같은 호출 스택) 바로 focus()를 호출해야
    // 한다. 더블클릭 이동/크기조절(바로 위 별도 핸들러)은 pointerdown
    // 타이밍/좌표 기반이라 여기서 focus를 줘도 그대로 동작하므로, 두 번째
    // 탭이 들어오면 그 핸들러가 이동 모드로 전환하면서 키보드를 닫는다.
    if (IS_MOBILE) uiTextInput.focus();
    return;
  }
  const w0 = window.innerWidth || 1, h0 = window.innerHeight || 1;
  textObjects.push({ content: '', fontSize: TEXT_DEFAULT_FONT_SIZE, xFrac: e.clientX / w0, yFrac: e.clientY / h0, bboxDevice: null });
  activeTextIndex = textObjects.length - 1;
  uiTextInput.value = '';
  rebuildTextTexture();
  rebuildUITexture();
  if (IS_MOBILE) uiTextInput.focus(); // 위와 같은 이유 — 새 블록도 탭 한 번에 바로 입력 가능해야 한다
});

rebuildUITexture(); // 초기 상태 그려두기

// ============================================================
// 메인 메뉴(첫 화면) — 레트로 CRT 게임 메뉴 스타일. Text/Color UI와 똑같이
// 2D 오프스크린 캔버스에 그려서 텍스처로 올리고, 자연현상 페이지들과 같은
// 격자(gridCompProg)·스캔라인·그레인을 그대로 거쳐 화면에 나온다(renderStartPage
// 참고 — gridComp에 메뉴 텍스처를 "그래픽"으로 넘겨서, 글자/막대를 그린 자리는
// 격자를 이기고 빈 자리는 격자/배경 톤이 비치는 식으로 자연현상 페이지와 완전히
// 같은 방식으로 합성한다). 글꼴은 메뉴 전용 START_FONT_FAMILY(=
// fonts/VT323-Regular.ttf) — 사용자가 직접 받아온 진짜 픽셀/터미널 서체.
// 글자 레이어(MAIN_TEXT_FONT_FAMILY=chintzy, 사용자가 직접 입력하는 글씨
// 전용)와는 별개다. 실제 모드 화면의 격자 HUD 수치·BACK 버튼도 결국 같은
// START_FONT_FAMILY(VT323)를 쓴다(rebuildHudTexture 참고) — 사용자가 직접
// 입력하는 글씨만 빼고 나머지 글씨는 전부 이 폰트로 통일한다는 요청.
// 색은 고정값이 아니라 현재 컬러 프리셋(computeToneRamp)을 그대로 따라간다
// — 배경(빈 자리)은 프리셋 bg, 글자/강조는 가장 밝은 톤(인덱스 5).
// ============================================================
const START_MENU_ITEMS = MODE_ORDER.map(m => ({ mode: m, label: m.toUpperCase() }));
let startSelectedIndex = 0;
let startHitRegions = [];
let startConfirmActive = false;
let startConfirmStartMs = 0;
let startConfirmTargetMode = null;
const START_BLINK_PERIOD_MS = 90; // 깜빡임 on/off 한 쪽 길이
const START_BLINK_TOGGLES = 6;    // on,off,on,off,on,off = 3번 깜빡임
const START_BLINK_TOTAL_MS = START_BLINK_PERIOD_MS * START_BLINK_TOGGLES;

function confirmStartSelection(idx){
  if (startConfirmActive) return;
  startSelectedIndex = idx;
  startConfirmActive = true;
  startConfirmStartMs = performance.now();
  startConfirmTargetMode = START_MENU_ITEMS[idx].mode;
  rebuildStartTexture(true);
}

// 메뉴 전용 키 처리 — 전역 keydown 핸들러가 showStartPage일 때만 불러준다.
function handleStartMenuKey(e){
  if (startConfirmActive) return;
  if (e.key === 'ArrowDown'){
    startSelectedIndex = (startSelectedIndex + 1) % START_MENU_ITEMS.length;
    rebuildStartTexture();
  } else if (e.key === 'ArrowUp'){
    startSelectedIndex = (startSelectedIndex - 1 + START_MENU_ITEMS.length) % START_MENU_ITEMS.length;
    rebuildStartTexture();
  } else if (e.key === 'ArrowRight' || e.key === 'Enter'){
    confirmStartSelection(startSelectedIndex);
  }
}

// 자연현상 화면에서 메뉴로 돌아갈 때(Esc) — 방금 있던 모드가 선택된 채로.
function returnToMenu(){
  showStartPage = true;
  const idx = MODE_ORDER.indexOf(mode);
  startSelectedIndex = idx >= 0 ? idx : 0;
  startConfirmActive = false;
  startConfirmTargetMode = null;
  clearTrailBuffers();
  syncStartPageVisibility();
  rebuildStartTexture();
}

const startCanvas = document.createElement('canvas');
const startCtx = startCanvas.getContext('2d');
let startGPUTex = null;

// 장식용 바코드 막대 폭 — 한 번만 랜덤으로 고정해서 매 rebuild마다 안 바뀌게.
const START_BARCODE_WIDTHS = Array.from({ length: 24 }, () => 1 + Math.floor(Math.random() * 3));

// blinkOn: 확정 연출 중 선택 막대를 지금 보여줄지(깜빡임). 평소엔 undefined
// 취급(= 항상 보임).
function rebuildStartTexture(blinkOn){
  const w = canvas.width, h = canvas.height;
  if (!w || !h) return;
  if (startCanvas.width !== w || startCanvas.height !== h){ startCanvas.width = w; startCanvas.height = h; }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = window.innerWidth, cssH = window.innerHeight;
  // "모바일은 세로로 보니까" — 세로(모바일만, 데스크톱 창을 세로로 길게 늘여도
  // 안 바뀐다)일 때만 아래에서 레이아웃을 완전히 다시 잡는다.
  const isPortraitMobile = IS_MOBILE && cssH > cssW;

  const ramp = computeToneRamp(); // [bg, t1, t2, t3, t4, t5]
  const bgCss = rgb01ToCss(ramp[0]);
  // 그리드는 안 건드리고 글자 쪽을 그리드 색에 맞춘다. 격자선 대부분(바깥
  // 격자, outerBrightness 기본 0.8)이 toneMap에서 실제로 닿는 색은 tone4다
  // (축선 2개만 tone5) — 화면에서 "그리드 색"으로 보이는 건 사실상 tone4
  // 쪽이라 글자도 tone5 대신 tone4를 쓴다.
  const brightCss = rgb01ToCss(ramp[4]);
  const dimCss = rgb01ToCss(ramp[4], 0.55);
  const faintCss = rgb01ToCss(ramp[4], 0.3);

  // 배경을 직접 칠하지 않고 투명하게 비워둔다 — renderStartPage의 격자 합성
  // 패스가 이 텍스처의 알파를 "그래픽 밝기"로 읽어서, 글자/막대를 그린 자리는
  // (알파가 있으니) 메뉴가 격자를 이기고, 빈 자리는(알파 0) 격자/배경 톤이
  // 그대로 비친다 — 자연현상 페이지들의 그래픽 vs 격자 관계와 똑같다.
  startCtx.clearRect(0, 0, w, h);
  startCtx.save();
  startCtx.scale(dpr, dpr);

  const mainFont = (px) => `${px}px "${START_FONT_FAMILY}"`;
  const hudPx = Math.max(6, params.gridHudFontSize) * 1.3; // 메뉴 안에서만 좀 더 크게(실제 HUD 크기는 그대로)
  const hudPad = 14;

  // ---------- 네 모서리의 작은 계측 정보(기존 HUD와 같은 톤) ----------
  startCtx.font = mainFont(hudPx);
  startCtx.fillStyle = dimCss;
  startCtx.textBaseline = 'top';
  startCtx.textAlign = 'left';
  startCtx.fillText('CYBER NATURE', hudPad, hudPad);
  startCtx.textAlign = 'right';
  startCtx.fillText('PLAY ▶', cssW - hudPad, hudPad);

  // ---------- 큰 제목 "CYBER / NATURE" ----------
  // 첫 화면의 모든 글씨(모서리 HUD, 메뉴 항목, 큰 제목, 태그라인 등)를 메뉴
  // 항목과 같은 폰트(START_FONT_FAMILY, mainFont 헬퍼)로 통일한다.
  // 다른 메뉴 글씨처럼 이 startCtx 캔버스에 그냥 그리기만 하면, 바로 아래
  // uploadStartTexture → renderStartPage의 gridCompProg 합성 → 그 뒤의
  // scanlineProg까지 다른 메뉴 글씨와 완전히 같은 경로를 그대로 타므로
  // 그라데이션 맵(toneMap)/스캔라인을 "똑같이" 받기 위해 따로 할 일이 없다.
  // "모바일은 세로로 보니까, 세로면 제목이 가장 위 + 바로 밑에 모드 선택" —
  // 데스크톱(그리고 모바일이라도 가로)은 기존 그대로(왼쪽 가운데 + 메뉴 오른쪽),
  // 모바일 세로일 때만 레이아웃을 완전히 다시 잡는다. 메뉴 항목 그리기(선택
  // 막대/화살표/구분선/안내/히트 영역)는 전부 listX/listTopY 등 몇 개 변수만
  // 보고 그려지므로, 그 변수들만 조건에 따라 다르게 잡으면 나머지 코드는
  // 그대로 재사용된다.
  let bigTitlePx, bigTitleX, bigTitleLineGap, bigTitleCenterY, listX, listTopY, itemPx, rowH;
  if (isPortraitMobile){
    bigTitlePx = Math.max(28, cssW * 0.16); // 세로는 폭이 기준 — 화면 밖으로 안 넘치게
    // 실제 렌더 폭이 화면 폭을 넘지 않도록 줄여 맞춘다("CYBER"/"NATURE" 중 더
    // 넓은 쪽 기준) — 처음에 cssW*0.16으로 고정폭을 썼더니 이 폰트/글자
    // 조합에서 화면 양쪽으로 잘려 나가는 걸 스크린샷으로 확인해서, 측정
    // 기반으로 다시 줄여 맞추는 쪽으로 바꿨다.
    startCtx.font = mainFont(bigTitlePx);
    const sidePad = cssW * 0.08; // 여유를 더 둬서(6%→8%) 폰트 미세 오차로도 안 잘리게
    while (bigTitlePx > 16 && Math.max(startCtx.measureText('CYBER').width, startCtx.measureText('NATURE').width) > cssW - sidePad*2){
      bigTitlePx -= 1;
      startCtx.font = mainFont(bigTitlePx);
    }
    bigTitleLineGap = bigTitlePx * 1.05;
    const bigTitleTopY = hudPad + hudPx + cssH * 0.03; // 좌상단 작은 HUD 글씨 바로 아래
    bigTitleCenterY = bigTitleTopY + bigTitleLineGap; // 아래 PRESET/메뉴 위치 계산에서 "중심"으로 재사용
    bigTitleX = cssW * 0.5; // 세로에서는 가운데 정렬
    startCtx.font = mainFont(bigTitlePx);
    startCtx.fillStyle = brightCss;
    startCtx.textAlign = 'center';
    startCtx.textBaseline = 'top';
    startCtx.fillText('CYBER', bigTitleX, bigTitleTopY);
    startCtx.fillText('NATURE', bigTitleX, bigTitleTopY + bigTitleLineGap);

    itemPx = Math.max(18, cssW * 0.075);
    rowH = itemPx * 1.55;
    // "선택창을 세로 구도에 어울리게, 가운데 정렬로" -- 제목처럼 메뉴도 화면
    // 가로 중앙에 오도록, 실제 렌더 폭을 미리 재서 listX를 계산한다(왼쪽
    // 고정 오프셋이던 기존 cssW*0.24 대신).
    startCtx.font = mainFont(itemPx);
    let mobileMaxItemW = 0;
    START_MENU_ITEMS.forEach(it => { mobileMaxItemW = Math.max(mobileMaxItemW, startCtx.measureText(it.label).width); });
    listX = (cssW - mobileMaxItemW) / 2;
    listTopY = bigTitleTopY + bigTitleLineGap * 2 + cssH * 0.055; // 제목 바로 밑
  } else {
    bigTitlePx = Math.max(36, cssH * 0.13); // 옛 ARCMATRIX 로고(cssH*0.11)보다 조금 크게
    bigTitleX = cssW * 0.1; // 왼쪽 여백 약 10%(제목만 살짝 오른쪽으로)
    bigTitleLineGap = bigTitlePx * 1.05;
    bigTitleCenterY = cssH * 0.5;
    startCtx.font = mainFont(bigTitlePx);
    startCtx.fillStyle = brightCss;
    startCtx.textAlign = 'left';
    startCtx.textBaseline = 'middle';
    startCtx.fillText('CYBER', bigTitleX, bigTitleCenterY - bigTitleLineGap * 0.5);
    startCtx.fillText('NATURE', bigTitleX, bigTitleCenterY + bigTitleLineGap * 0.5);
    // 좌(제목)·우(메뉴) 2단 레이아웃 — 화면을 넓게 쓰도록 메뉴를 오른쪽
    // 절반 쪽으로 멀리 옮긴다(기존엔 화면 중앙 부근에 몰려 있었다). "CYBER"/
    // "NATURE" 중 더 넓은 쪽의 실제 렌더 폭(현재 폰트로 측정) 기준으로, 제목
    // 폭이 더 넓어지는 극단적인 비율에서도 겹치지 않는 안전장치는 그대로 둔다.
    const bigTitleMaxWidth = Math.max(startCtx.measureText('CYBER').width, startCtx.measureText('NATURE').width);
    listX = Math.max(cssW * 0.6, bigTitleX + bigTitleMaxWidth + cssW * 0.1);
    itemPx = Math.max(20, cssH * 0.072);
    rowH = itemPx * 1.55;
    listTopY = cssH * 0.26; // 글자가 커진 만큼 목록을 살짝 위로 당겨서 아래쪽 로고와 안 겹치게
  }
  startCtx.font = mainFont(itemPx);
  startCtx.textAlign = 'left';
  startCtx.textBaseline = 'middle';

  // 글자 폭을 재서 선택 막대/구분선 폭을 가장 긴 항목에 맞춘다.
  let maxItemW = 0;
  START_MENU_ITEMS.forEach(it => { maxItemW = Math.max(maxItemW, startCtx.measureText(it.label).width); });
  const padX = itemPx * 0.4;
  const skew = itemPx * 0.16; // 선택 막대를 살짝 기울여서 레퍼런스의 삐딱한 느낌을 낸다

  const regions = [];
  START_MENU_ITEMS.forEach((it, i) => {
    const rowY = listTopY + i * rowH;
    const isSelected = i === startSelectedIndex;
    const barVisible = isSelected && (startConfirmActive ? !!blinkOn : true);
    if (barVisible){
      startCtx.beginPath();
      startCtx.moveTo(listX - padX + skew, rowY - rowH*0.4);
      startCtx.lineTo(listX + maxItemW + padX + skew, rowY - rowH*0.4);
      startCtx.lineTo(listX + maxItemW + padX, rowY + rowH*0.4);
      startCtx.lineTo(listX - padX, rowY + rowH*0.4);
      startCtx.closePath();
      startCtx.fillStyle = brightCss;
      startCtx.fill();
      startCtx.textAlign = 'right';
      startCtx.fillText('▶', listX - padX - itemPx*0.3, rowY); // 선택 커서
      startCtx.textAlign = 'left';
    }
    startCtx.fillStyle = barVisible ? bgCss : brightCss; // 선택+막대 보임 = 반전, 아니면 평소 글자색
    startCtx.fillText(it.label, listX, rowY);
    regions.push({ index: i, mode: it.mode, x: listX - padX - itemPx, y: rowY - rowH*0.5, w: maxItemW + padX*2 + itemPx, h: rowH });
  });
  startHitRegions = regions;

  // ---------- 구분선 ----------
  const dividerY = listTopY + START_MENU_ITEMS.length * rowH + rowH * 0.15;
  startCtx.strokeStyle = dimCss;
  startCtx.lineWidth = Math.max(1, cssH * 0.0018);
  startCtx.beginPath();
  startCtx.moveTo(listX - padX, dividerY);
  // 목록이 오른쪽으로 옮겨가면서 화면 밖으로 안 나가게, 끝점을 화면 가장자리
  // 안쪽으로 클램프한다(기존엔 왼쪽에 있어서 여유가 넉넉해 신경 안 썼던 부분).
  startCtx.lineTo(Math.min(listX + maxItemW + padX + cssW*0.08, cssW - hudPad), dividerY);
  startCtx.stroke();

  // ---------- 조작 안내 ----------
  const hintPx = itemPx * 0.46;
  const hintRowH = hintPx * 1.9;
  startCtx.font = mainFont(hintPx);
  startCtx.fillStyle = dimCss;
  startCtx.textAlign = 'left';
  startCtx.textBaseline = 'alphabetic';
  [['SELECT', '▲ ▼ KEY'], ['ENTER', '▶ KEY'], ['BACK', 'ESC']].forEach(([label, value], i) => {
    const hy = dividerY + hintRowH * (i + 1);
    startCtx.fillText(label.padEnd(7, ' ') + ': ' + value, listX, hy);
  });

  // ---------- PRESET 번호 — 큰 ARCMATRIX 로고는 삭제, 번호만 새 제목
  // ("CYBER"/"NATURE") 바로 아래로 옮겨서 유지한다. ----------
  startCtx.font = mainFont(bigTitlePx * 0.25);
  startCtx.fillStyle = dimCss;
  startCtx.textAlign = 'left';
  startCtx.textBaseline = 'top';
  startCtx.fillText('PRESET ' + String(presetIndex + 1).padStart(2, '0'), bigTitleX, bigTitleCenterY + bigTitleLineGap * 0.5 + bigTitlePx * 0.45);

  // ---------- 하단 좌측 태그라인 ----------
  startCtx.font = mainFont(hudPx);
  startCtx.fillStyle = faintCss;
  startCtx.textAlign = 'left';
  startCtx.fillText('FOUR STATES OF FLOW.', hudPad, cssH - hudPad);

  // ---------- 하단 우측 바코드 장식 + 코드 ----------
  const bcH = hudPx * 1.6, bcY = cssH - hudPad - bcH;
  let bx = cssW - hudPad;
  startCtx.fillStyle = dimCss;
  for (let i = START_BARCODE_WIDTHS.length - 1; i >= 0; i--){
    const bw = START_BARCODE_WIDTHS[i];
    bx -= bw;
    if (i % 2 === 0) startCtx.fillRect(bx, bcY, bw, bcH);
    bx -= 1.5;
  }
  startCtx.textAlign = 'right';
  startCtx.fillText('SIG-7F2A91', cssW - hudPad, cssH - hudPad);

  startCtx.restore();
  uploadStartTexture();
}

function uploadStartTexture(){
  if (!startGPUTex){
    startGPUTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, startGPUTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  } else {
    gl.bindTexture(gl.TEXTURE_2D, startGPUTex);
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, startCanvas);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
}

function hitTestStart(clientX, clientY){
  for (let i = startHitRegions.length - 1; i >= 0; i--){
    const r = startHitRegions[i];
    if (clientX >= r.x && clientX <= r.x + r.w && clientY >= r.y && clientY <= r.y + r.h) return r;
  }
  return null;
}

canvas.addEventListener('pointerdown', e => {
  if (!showStartPage) return;
  // 시작 페이지에서는 그 아래 깔린 모드(마지막으로 있던 모드)의 클릭 동작이
  // 전혀 끼어들면 안 되므로, 항목을 맞혔든 안 맞혔든 항상 여기서 막는다.
  e.stopPropagation();
  e.preventDefault();
  if (startConfirmActive) return;
  const hit = hitTestStart(e.clientX, e.clientY);
  if (!hit) return;
  confirmStartSelection(hit.index); // 마우스: 클릭하면 바로 들어간다
}, { capture: true });
canvas.addEventListener('pointermove', e => {
  if (!showStartPage) return;
  e.stopPropagation();
  if (startConfirmActive) return;
  const hit = hitTestStart(e.clientX, e.clientY);
  const idx = hit ? hit.index : -1;
  if (idx >= 0 && idx !== startSelectedIndex){
    startSelectedIndex = idx; // 마우스: 호버하면 그 항목 선택
    rebuildStartTexture();
  }
  canvas.style.cursor = idx >= 0 ? 'pointer' : '';
}, { capture: true });
canvas.addEventListener('pointerup', e => { if (showStartPage) e.stopPropagation(); }, { capture: true });

rebuildStartTexture();
syncStartPageVisibility(); // 새로고침 직후 상태(메뉴면 GUI 패널 등 숨김)에 맞춘다

// 매 프레임 호출 — 그래픽 파이프라인(composite/textComp/uiComp) 전체를 건너뛰고
// scanlineProg/finalProg만 재사용해서 다른 모드와 같은 가로선 분절+그레인을
// 입힌다. 색은 현재 컬러 프리셋 톤을 그대로 따른다(frame()의 메인 분기와 동일).
// 확정 연출(선택 막대가 2~3번 깜빡인 뒤 전환)도 여기서 진행한다.
function renderStartPage(t, w, h){
  let blinkOn = true;
  if (startConfirmActive){
    const elapsed = performance.now() - startConfirmStartMs;
    if (elapsed >= START_BLINK_TOTAL_MS){
      const target = startConfirmTargetMode;
      startConfirmActive = false;
      startConfirmTargetMode = null;
      enterMode(target);
    } else {
      blinkOn = Math.floor(elapsed / START_BLINK_PERIOD_MS) % 2 === 0;
    }
  }
  rebuildStartTexture(blinkOn); // 매 프레임 새로 그려서 프리셋 색 전환도 그래픽처럼 부드럽게 보인다

  const ramp = computeToneRamp();

  // --- 격자 레이어 합성: 자연현상 페이지들과 같은 격자(gridCompProg)를 메뉴
  // 위에도 입힌다. startGPUTex(메뉴 2D 캔버스)를 "그래픽"으로 넘기면, 그
  // 알파 채널이 그대로 graphicsBrightness 역할을 한다 — 글자/막대를 그린
  // 자리는 불투명하니 메뉴가 격자를 이기고, 빈 자리는 투명하니 격자/배경
  // 톤이 그대로 비친다(rebuildStartTexture가 더 이상 배경을 안 칠하는 이유).
  // 트레일 축적에는 들어가지 않는 화면이라 trailFront를 스크래치 출력으로
  // 재사용한다(실제 그래픽 파이프라인의 격자 합성과 같은 재사용 패턴).
  // HUD 숫자(u_hudEnabled)는 메뉴 자체에 이미 모서리 정보가 있어 꺼둔다.
  gl.useProgram(gridCompProg);
  bindFullscreenQuad(gridCompProg);
  gl.bindFramebuffer(gl.FRAMEBUFFER, trailFront.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, startGPUTex);
  gl.uniform1i(gridCompU.u_src, 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, hudGPUTex);
  gl.uniform1i(gridCompU.u_hudTex, 1);
  gl.uniform2f(gridCompU.u_resolution, w, h);
  gl.uniform1f(gridCompU.u_time, t);
  gl.uniform1f(gridCompU.u_enabled, params.gridEnabled ? 1.0 : 0.0);
  gl.uniform1f(gridCompU.u_hudEnabled, 0.0);
  gl.uniform1f(gridCompU.u_hideEdgeCol, 1.0); // 시작 화면에서만 맨 왼쪽 가장자리 점선 숨김
  gl.uniform1f(gridCompU.u_majorCols, params.gridMajorCols);
  // "핸드폰에서는 그리드를 좀 덜해도 될 것 같다" -- 모바일에서만 두께/밝기를
  // 줄인다(MOBILE_GRID_*_SCALE은 데스크톱에서 1이라 거기선 완전히 그대로).
  gl.uniform1f(gridCompU.u_lineThickness, params.gridLineThickness * MOBILE_GRID_THICKNESS_SCALE);
  gl.uniform1f(gridCompU.u_outerLineThickness, params.gridOuterLineThickness * MOBILE_GRID_THICKNESS_SCALE);
  gl.uniform1f(gridCompU.u_dashLen, params.gridDashLen);
  gl.uniform1f(gridCompU.u_dashGap, params.gridDashGap);
  gl.uniform1f(gridCompU.u_tickLen, params.gridTickLen * MOBILE_GRID_TICK_SCALE);
  gl.uniform1f(gridCompU.u_axisTickLen, params.gridAxisTickLen * MOBILE_GRID_TICK_SCALE);
  gl.uniform1f(gridCompU.u_axisBrightness, params.gridAxisBrightness * MOBILE_GRID_BRIGHTNESS_SCALE);
  gl.uniform1f(gridCompU.u_outerBrightness, params.gridOuterBrightness * MOBILE_GRID_BRIGHTNESS_SCALE);
  gl.uniform1f(gridCompU.u_curveStrength, params.gridCurveStrength);
  gl.uniform1f(gridCompU.u_falloff, params.gridFalloff);
  gl.uniform1f(gridCompU.u_glowWidth, params.gridGlowWidth);
  gl.uniform1f(gridCompU.u_arcCount, params.gridArcCount);
  gl.uniform1f(gridCompU.u_edgeBars, params.gridEdgeBars ? 1.0 : 0.0);
  gl.uniform1f(gridCompU.u_glitchFreq, params.gridGlitchFreq);
  gl.uniform1f(gridCompU.u_glitchIntensity, params.gridGlitchIntensity);
  gl.uniform3fv(gridCompU.u_tone0, ramp[0]);
  gl.uniform3fv(gridCompU.u_tone1, ramp[1]);
  gl.uniform3fv(gridCompU.u_tone2, ramp[2]);
  gl.uniform3fv(gridCompU.u_tone3, ramp[3]);
  gl.uniform3fv(gridCompU.u_tone4, ramp[4]);
  gl.uniform3fv(gridCompU.u_tone5, ramp[5]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  gl.bindFramebuffer(gl.FRAMEBUFFER, rtPreGrain.fbo);
  gl.viewport(0, 0, w, h);
  const sl = SCANLINE_BY_MODE.blackhole;
  gl.useProgram(scanlineProg);
  bindFullscreenQuad(scanlineProg);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, trailFront.tex); // 격자까지 합성된 결과
  gl.uniform1i(scanlineU.u_src, 0);
  gl.uniform2f(scanlineU.u_resolution, w, h);
  gl.uniform1f(scanlineU.u_time, t);
  gl.uniform1f(scanlineU.u_enabled, 1.0);
  // "스캔라인같은 것들이 너무 두꺼워 보이지 않게" -- 모바일에서만 줄 높이/두께를
  // 줄인다(MOBILE_SCANLINE_SCALE은 데스크톱에서 1이라 거기선 완전히 그대로).
  gl.uniform1f(scanlineU.u_rowHeight, sl.rowHeight * MOBILE_SCANLINE_SCALE);
  gl.uniform1f(scanlineU.u_lineThickness, sl.lineThickness * MOBILE_SCANLINE_SCALE);
  gl.uniform1f(scanlineU.u_vEdgeSoft, sl.vEdgeSoft);
  gl.uniform1f(scanlineU.u_fragLength, sl.fragLength);
  gl.uniform1f(scanlineU.u_breakupContrast, sl.breakupContrast);
  const scanlineGlitch = tickScanlineGlitch(performance.now(), sl.rowOffsetAmount);
  gl.uniform1f(scanlineU.u_rowOffsetAmount, scanlineGlitch.offset);
  gl.uniform1f(scanlineU.u_glitchSeed, scanlineGlitch.seed);
  gl.uniform1f(scanlineU.u_blurWidth, sl.blurWidth);
  gl.uniform1f(scanlineU.u_endFadeSoft, sl.endFadeSoft);
  gl.uniform1f(scanlineU.u_changeSpeed, sl.changeSpeed);
  gl.uniform3fv(scanlineU.u_bgColor, ramp[0]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  gl.useProgram(finalProg);
  bindFullscreenQuad(finalProg);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rtSharp.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, rtPreGrain.tex);
  gl.uniform1i(finalU.u_trail, 0);
  gl.uniform2f(finalU.u_resolution, w, h);
  gl.uniform1f(finalU.u_time, t);
  gl.uniform1f(finalU.u_grainAmount, params.grainAmount);
  gl.uniform1f(finalU.u_grainSize, params.grainSize);
  gl.uniform1f(finalU.u_bgBrightness, luminance01(ramp[0]));
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  // 그레인까지 끝난 최종 결과를 실제 화면에 블릿.
  drawFinalBlitPass(rtSharp.tex, w, h);
}

window.addEventListener('resize', resize);
resize();

// ============================================================
// 렌더 루프
// ============================================================
const startTime = performance.now();
let hudPrevFrameMs = performance.now();
function frame(){
  if (!rtSharp) return;
  const t = (performance.now() - startTime) / 1000;
  const w = canvas.width, h = canvas.height;

  if (showStartPage){
    renderStartPage(t, w, h);
    requestAnimationFrame(frame);
    return;
  }

  // Grid HUD(모서리 계측 수치)용 fps 추정(지수이동평균) + ~8회/초로 제한된 재생성.
  const hudNowMs = performance.now();
  const hudDtMs = hudNowMs - hudPrevFrameMs;
  hudPrevFrameMs = hudNowMs;
  if (hudDtMs > 0 && hudDtMs < 1000) hudFps = hudFps*0.9 + (1000/hudDtMs)*0.1;
  if (t - hudLastT > 0.12) rebuildHudTexture(t);

  gl.bindFramebuffer(gl.FRAMEBUFFER, rtSharp.fbo);
  gl.viewport(0, 0, w, h);
  gl.clearColor(0,0,0,1);
  gl.clear(gl.COLOR_BUFFER_BIT);

  if (mode === 'caustics'){
    // --- 파문 물결 시뮬레이션: 프레임레이트와 무관하게 "실제 경과 시간"만큼
    // 스텝을 돌린다. 1프레임에 여러 스텝(simSubsteps)을 돌려 체감 속도를
    // 올리되, 감쇠는 스텝 수에 맞춰 보정해서(perStepDamping) 사라지는 데
    // 걸리는 총 시간(실제 초 기준)은 스텝 수와 무관하게 그대로 유지한다.
    const nowSec = performance.now() / 1000;
    if (causticsLastSimTime === null) causticsLastSimTime = nowSec;
    const simDt = Math.min(nowSec - causticsLastSimTime, 0.1);
    causticsLastSimTime = nowSec;
    causticsSimAccum += simDt;
    const substepsParam = Math.max(causticsParams.simSubsteps, 1);
    const stepDuration = (1 / 60) / substepsParam;
    let stepsToRun = Math.min(Math.floor(causticsSimAccum / stepDuration), 16);
    // 막 찍은 물방울이 있는데 아직 쌓인 시간이 한 스텝도 안 됐으면(고프레임레이트
    // 등) 이번 프레임에 묻혀 사라지지 않도록 최소 1스텝은 돌린다.
    if (stepsToRun === 0 && causticsInjectCount > 0) stepsToRun = 1;
    causticsSimAccum -= stepsToRun * stepDuration;
    const perStepDamping = Math.pow(causticsParams.simDamping, 1 / substepsParam);

    gl.useProgram(simProg);
    bindFullscreenQuad(simProg);
    gl.viewport(0, 0, simW, simH);
    for (let s = 0; s < stepsToRun; s++){
      gl.bindFramebuffer(gl.FRAMEBUFFER, simBack.fbo);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, simFront.tex);
      gl.uniform1i(simU.u_simTex, 0);
      gl.uniform2f(simU.u_simRes, simW, simH);
      gl.uniform1f(simU.u_damping, perStepDamping);
      if (s === 0){
        gl.uniform2fv(simU.u_injectPos, causticsInjectPosArr);
        gl.uniform1fv(simU.u_injectStrength, causticsInjectStrengthArr);
        gl.uniform1fv(simU.u_injectRadius, causticsInjectRadiusArr);
        gl.uniform1f(simU.u_injectCount, causticsInjectCount);
      } else {
        gl.uniform1f(simU.u_injectCount, 0);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      { const tmp = simFront; simFront = simBack; simBack = tmp; }
    }
    causticsInjectCount = 0; // 이번 프레임 주입은 끝 — 시뮬레이션이 알아서 퍼뜨리고 감쇠시킨다

    gl.bindFramebuffer(gl.FRAMEBUFFER, rtSharp.fbo);
    gl.viewport(0, 0, w, h);

    gl.useProgram(causticsProg);
    bindFullscreenQuad(causticsProg);
    gl.uniform2f(causticsU.u_resolution, w, h);
    gl.uniform1f(causticsU.u_time, t);
    gl.uniform1f(causticsU.u_waveScale, causticsParams.waveScale);
    gl.uniform1f(causticsU.u_waveCount, causticsParams.waveCount);
    gl.uniform1f(causticsU.u_waveSpeed, causticsParams.waveSpeed);
    gl.uniform1f(causticsU.u_warpAmount, causticsParams.warpAmount);
    gl.uniform1f(causticsU.u_refraction, causticsParams.refraction);
    gl.uniform1f(causticsU.u_densityCompress, causticsParams.densityCompress);
    gl.uniform1f(causticsU.u_centerBrightness, causticsParams.centerBrightness);
    gl.uniform1f(causticsU.u_glowWidth, causticsParams.glowWidth);
    gl.uniform1f(causticsU.u_glowIntensity, causticsParams.glowIntensity);
    gl.uniform1f(causticsU.u_ambientGlow, causticsParams.ambientGlow);
    gl.uniform1f(causticsU.u_flowSpeed, causticsParams.flowSpeed);
    gl.uniform1f(causticsU.u_pulseWidth, params.pulseWidth);
    gl.uniform1f(causticsU.u_baseline, params.baseline);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, simFront.tex); // 방금 swap된, 이번 프레임의 최신 높이
    gl.uniform1i(causticsU.u_simTex, 1);
    gl.uniform2f(causticsU.u_simTexel, 1.0/simW, 1.0/simH);
    gl.uniform1f(causticsU.u_rippleRefraction, causticsParams.rippleRefraction);
    gl.uniform1f(causticsU.u_rippleFocusGain, causticsParams.rippleFocusGain);
    gl.uniform1f(causticsU.u_rippleShading, causticsParams.rippleShading);
    gl.uniform1f(causticsU.u_rippleLightAngle, causticsParams.rippleLightAngle * Math.PI / 180);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  } else {
  gl.useProgram(ribbonProg);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);

  gl.uniform2f(ribbonU.u_origin, ORIGIN_PX[0], ORIGIN_PX[1]);
  gl.uniform2f(ribbonU.u_resolution, w, h);
  gl.uniform1f(ribbonU.u_imageScale, params.imageScale);
  gl.uniform2f(ribbonU.u_imageOffset, params.offsetX, params.offsetY);
  gl.uniform1f(ribbonU.u_lineWidth, params.lineWidth);
  gl.uniform1f(ribbonU.u_time, t);
  gl.uniform1f(ribbonU.u_flowSpeed, params.flowSpeed);
  gl.uniform1f(ribbonU.u_pulseWidth, params.pulseWidth);
  gl.uniform1f(ribbonU.u_baseline, params.baseline);
  gl.uniform1f(ribbonU.u_tipMaxScale, params.tipMaxScale);
  gl.uniform1f(ribbonU.u_tipSharpness, params.tipSharpness);

  if (mode === 'blackhole'){
    gl.uniform1f(ribbonU.u_flowDir, 1.0);
    gl.uniform1f(ribbonU.u_flowSpeedMul, 1.0);
    gl.uniform1f(ribbonU.u_screenSpace, 0.0);

    gl.uniform1f(ribbonU.u_isRedLoop, 1.0);
    redVBOs.forEach((vbo, idx) => {
      gl.uniform1f(ribbonU.u_loopTipMul, params.loopTipMul[idx] !== undefined ? params.loopTipMul[idx] : 1.0);
      bindRibbonVBO(vbo);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, vbo.count);
    });
    gl.uniform1f(ribbonU.u_isRedLoop, 0.0);
    gl.uniform1f(ribbonU.u_loopTipMul, 0.0);
    for (const vbo of greenVBOs){
      bindRibbonVBO(vbo);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, vbo.count);
    }
  } else if (mode === 'bubbles') {
    updateBubbles(t);
    const geo = buildBubbleGeometry();
    const baseWidth = params.lineWidth;

    gl.uniform1f(ribbonU.u_screenSpace, 1.0);
    gl.uniform2f(ribbonU.u_cssResolution, window.innerWidth, window.innerHeight);

    gl.uniform1f(ribbonU.u_isRedLoop, 0.0);
    gl.uniform1f(ribbonU.u_loopTipMul, 0.0);
    for (const c of geo.circleVBOs){
      gl.uniform1f(ribbonU.u_lineWidth, baseWidth*(c.widthMul!==undefined?c.widthMul:1.0));
      gl.uniform1f(ribbonU.u_flowDir, c.flowDir);
      gl.uniform1f(ribbonU.u_flowSpeedMul, c.flowSpeedMul);
      bindRibbonVBO(c.vbo);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, c.vbo.count);
    }

    gl.uniform1f(ribbonU.u_isRedLoop, 1.0);
    for (const m of geo.membraneVBOs){
      gl.uniform1f(ribbonU.u_lineWidth, baseWidth*bubbleParams.membraneWidthRatio*(m.widthMul!==undefined?m.widthMul:1.0));
      gl.uniform1f(ribbonU.u_loopTipMul, 1.0);
      gl.uniform1f(ribbonU.u_flowDir, m.flowDir);
      gl.uniform1f(ribbonU.u_flowSpeedMul, m.flowSpeedMul);
      bindRibbonVBO(m.vbo);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, m.vbo.count);
    }

    gl.uniform1f(ribbonU.u_isRedLoop, 0.0);
    gl.uniform1f(ribbonU.u_flowDir, 1.0);
    gl.uniform1f(ribbonU.u_flowSpeedMul, 1.0);
    for (const j of geo.junctionVBOs){
      gl.uniform1f(ribbonU.u_lineWidth, j.width);
      bindRibbonVBO(j.vbo);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, j.vbo.count);
    }
    gl.uniform1f(ribbonU.u_lineWidth, Math.max(1.0, baseWidth*0.35));
    for (const s of geo.satelliteVBOs){
      bindRibbonVBO(s.vbo);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, s.vbo.count);
    }
  } else {
    // 가지치기 모드: 거품과 같은 CSS 픽셀 스크린스페이스를 쓴다.
    stepBranchGrowth();
    updateBranchPruning(performance.now()/1000);
    const branchVBO = getBranchGeometryCached();

    gl.uniform1f(ribbonU.u_screenSpace, 1.0);
    gl.uniform2f(ribbonU.u_cssResolution, window.innerWidth, window.innerHeight);
    gl.uniform1f(ribbonU.u_flowDir, 1.0); // 뿌리 -> 가지 끝 방향
    gl.uniform1f(ribbonU.u_flowSpeedMul, 1.0);

    if (branchVBO){
      // isRedLoop=1 + tipMaxScale=1 조합: 폭은 바뀌지 않고, theta가 0에
      // 가까운 "자라는 끝" 구간만 블룸(v_blurAmount)이 커져 살짝 더 밝아진다.
      gl.uniform1f(ribbonU.u_isRedLoop, 1.0);
      gl.uniform1f(ribbonU.u_tipMaxScale, 1.0);
      gl.uniform1f(ribbonU.u_tipSharpness, 2.0);
      gl.uniform1f(ribbonU.u_loopTipMul, 1.0);
      gl.uniform1f(ribbonU.u_lineWidth, branchParams.rootWidth);
      bindRibbonVBO(branchVBO);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, branchVBO.count);
    }

    // 꽃(가지가 글자에 닿은 자리) — 가지 지오메트리는 안 건드리고 완전히
    // 별도인 작은 VBO를 매 프레임 새로 만든다(숨쉬듯 흔들리는 애니메이션
    // 때문에 매 프레임 다시 지어야 한다 — 꽃은 최대 3개뿐이라 가볍다).
    // uniform은 바로 위 가지 draw와 완전히 같은 값을 그대로 쓴다(isRedLoop=1,
    // tipMaxScale=1 조합 = 폭은 그대로, theta가 0에 가까운 자리만 더 밝아짐 —
    // 가지의 "밝은 끝" 효과를 꽃 중심에도 똑같이 재사용).
    if (branchFlowerBlooms.length){
      const flowerVBO = buildBranchFlowerGeometry();
      if (flowerVBO){
        bindRibbonVBO(flowerVBO);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, flowerVBO.count);
      }
    }

    if (clickMarkerVisible){
      const markerVBO = buildBranchClickMarkerGeometry();
      if (markerVBO){
        gl.uniform1f(ribbonU.u_isRedLoop, 0.0);
        gl.uniform1f(ribbonU.u_loopTipMul, 0.0);
        gl.uniform1f(ribbonU.u_lineWidth, 2.5);
        bindRibbonVBO(markerVBO);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, markerVBO.count);
      }
    }
  }
  gl.disable(gl.BLEND);
  }

  // 약한(기본) 블룸 + 끝부분용 큰 블룸, 두 번 블러해서 blurAmount로 섞는다.
  gl.useProgram(symBlurProg);
  bindFullscreenQuad(symBlurProg);
  gl.uniform2f(symBlurU.u_texel, 1.0/w, 1.0/h);

  const BASE_BLOOM_RADIUS = 14.0;
  const tipBloomRadius = BASE_BLOOM_RADIUS * params.tipMaxScale;

  gl.uniform1f(symBlurU.u_radius, BASE_BLOOM_RADIUS);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rtTempH.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, rtSharp.tex);
  gl.uniform1i(symBlurU.u_src, 0);
  gl.uniform2f(symBlurU.u_dir, 1.0, 0.0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  gl.bindFramebuffer(gl.FRAMEBUFFER, rtBloom.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, rtTempH.tex);
  gl.uniform1i(symBlurU.u_src, 0);
  gl.uniform2f(symBlurU.u_dir, 0.0, 1.0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  gl.uniform1f(symBlurU.u_radius, tipBloomRadius);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rtTempH.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, rtSharp.tex);
  gl.uniform1i(symBlurU.u_src, 0);
  gl.uniform2f(symBlurU.u_dir, 1.0, 0.0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  gl.bindFramebuffer(gl.FRAMEBUFFER, rtBloomTip.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, rtTempH.tex);
  gl.uniform1i(symBlurU.u_src, 0);
  gl.uniform2f(symBlurU.u_dir, 0.0, 1.0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  gl.useProgram(compositeProg);
  bindFullscreenQuad(compositeProg);
  gl.bindFramebuffer(gl.FRAMEBUFFER, trailBack.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, rtSharp.tex);
  gl.uniform1i(compU.u_sharp, 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, rtBloom.tex);
  gl.uniform1i(compU.u_bloom, 1);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, rtBloomTip.tex);
  gl.uniform1i(compU.u_bloomTip, 2);
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, trailFront.tex);
  gl.uniform1i(compU.u_trailPrev, 3);
  gl.uniform2f(compU.u_resolution, w, h);
  gl.uniform1f(compU.u_bloomAmount, params.bloomAmount);
  gl.uniform1f(compU.u_trailDecay, params.trailDecay);
  const isCaustics = (mode === 'caustics');
  const toneRamp = computeToneRamp(); // 4개 모드 전부 공통 색 설정 하나로 그려진다
  gl.uniform3fv(compU.u_tone0, toneRamp[0]);
  gl.uniform3fv(compU.u_tone1, toneRamp[1]);
  gl.uniform3fv(compU.u_tone2, toneRamp[2]);
  gl.uniform3fv(compU.u_tone3, toneRamp[3]);
  gl.uniform3fv(compU.u_tone4, toneRamp[4]);
  gl.uniform3fv(compU.u_tone5, toneRamp[5]);
  gl.uniform1f(compU.u_causticsActive, isCaustics ? 1.0 : 0.0);
  gl.uniform1f(compU.u_rainbowAmount, causticsParams.rainbowAmount);

  gl.drawArrays(gl.TRIANGLES, 0, 3);

  // --- 격자 레이어 합성: 그래픽+잔상이 끝난 바로 다음 단계, 글자보다 먼저. 이번
  // 프레임의 트레일 스왑에 쓰이는 trailFront/trailBack 자체가 아니라, 이 시점에는
  // 더는 읽히지 않는 trailFront를 스크래치 출력으로 재사용한다(프레임 끝의 swap은
  // 다음 프레임에 compositeProg가 다시 처음부터 덮어쓸 대상을 바꿀 뿐이라 안전하다).
  // 그래서 격자도 글자처럼 잔상 축적 루프에는 전혀 들어가지 않는다. ---
  gl.useProgram(gridCompProg);
  bindFullscreenQuad(gridCompProg);
  gl.bindFramebuffer(gl.FRAMEBUFFER, trailFront.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, trailBack.tex);
  gl.uniform1i(gridCompU.u_src, 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, hudGPUTex);
  gl.uniform1i(gridCompU.u_hudTex, 1);
  gl.uniform2f(gridCompU.u_resolution, w, h);
  gl.uniform1f(gridCompU.u_time, t);
  gl.uniform1f(gridCompU.u_enabled, params.gridEnabled ? 1.0 : 0.0);
  gl.uniform1f(gridCompU.u_hudEnabled, params.gridHudEnabled ? 1.0 : 0.0);
  gl.uniform1f(gridCompU.u_hideEdgeCol, 0.0); // 실제 4개 모드는 항상 그대로 둔다
  gl.uniform1f(gridCompU.u_majorCols, params.gridMajorCols);
  // "핸드폰에서는 그리드를 좀 덜해도 될 것 같다" -- 모바일에서만 두께/밝기를
  // 줄인다(MOBILE_GRID_*_SCALE은 데스크톱에서 1이라 거기선 완전히 그대로).
  gl.uniform1f(gridCompU.u_lineThickness, params.gridLineThickness * MOBILE_GRID_THICKNESS_SCALE);
  gl.uniform1f(gridCompU.u_outerLineThickness, params.gridOuterLineThickness * MOBILE_GRID_THICKNESS_SCALE);
  gl.uniform1f(gridCompU.u_dashLen, params.gridDashLen);
  gl.uniform1f(gridCompU.u_dashGap, params.gridDashGap);
  gl.uniform1f(gridCompU.u_tickLen, params.gridTickLen * MOBILE_GRID_TICK_SCALE);
  gl.uniform1f(gridCompU.u_axisTickLen, params.gridAxisTickLen * MOBILE_GRID_TICK_SCALE);
  gl.uniform1f(gridCompU.u_axisBrightness, params.gridAxisBrightness * MOBILE_GRID_BRIGHTNESS_SCALE);
  gl.uniform1f(gridCompU.u_outerBrightness, params.gridOuterBrightness * MOBILE_GRID_BRIGHTNESS_SCALE);
  gl.uniform1f(gridCompU.u_curveStrength, params.gridCurveStrength);
  gl.uniform1f(gridCompU.u_falloff, params.gridFalloff);
  gl.uniform1f(gridCompU.u_glowWidth, params.gridGlowWidth);
  gl.uniform1f(gridCompU.u_arcCount, params.gridArcCount);
  gl.uniform1f(gridCompU.u_edgeBars, params.gridEdgeBars ? 1.0 : 0.0);
  gl.uniform1f(gridCompU.u_glitchFreq, params.gridGlitchFreq);
  gl.uniform1f(gridCompU.u_glitchIntensity, params.gridGlitchIntensity);
  gl.uniform3fv(gridCompU.u_tone0, toneRamp[0]);
  gl.uniform3fv(gridCompU.u_tone1, toneRamp[1]);
  gl.uniform3fv(gridCompU.u_tone2, toneRamp[2]);
  gl.uniform3fv(gridCompU.u_tone3, toneRamp[3]);
  gl.uniform3fv(gridCompU.u_tone4, toneRamp[4]);
  gl.uniform3fv(gridCompU.u_tone5, toneRamp[5]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  // --- 글자 레이어 합성: 그래픽+잔상+격자가 끝난 바로 다음 단계, 가로선 분절보다
  // 먼저. 잔상 패스와 완전히 분리된 패스라 글자는 잔상/블러를 전혀 타지 않는다
  // (rtSharp는 이 시점에 더는 안 쓰이는 이번 프레임의 스크래치 버퍼로 재사용). ---
  const textActive = textHasContent();
  gl.useProgram(textCompProg);
  bindFullscreenQuad(textCompProg);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rtSharp.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, trailFront.tex);
  gl.uniform1i(textCompU.u_src, 0);
  gl.uniform2f(textCompU.u_resolution, w, h);
  gl.uniform3fv(textCompU.u_tone0, toneRamp[0]);
  gl.uniform3fv(textCompU.u_tone1, toneRamp[1]);
  gl.uniform3fv(textCompU.u_tone2, toneRamp[2]);
  gl.uniform3fv(textCompU.u_tone3, toneRamp[3]);
  gl.uniform3fv(textCompU.u_tone4, toneRamp[4]);
  gl.uniform3fv(textCompU.u_tone5, toneRamp[5]);
  gl.uniform1f(textCompU.u_textActive, textActive ? 1.0 : 0.0);
  if (textActive){
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, textGPUTex);
    gl.uniform1i(textCompU.u_textTex, 4);
    gl.uniform1f(textCompU.u_textBrightness, textParams.brightness);
    const tobCount = textObjUVBounds.length;
    gl.uniform1f(textCompU.u_textObjCount, tobCount);
    if (tobCount > 0){
      const tobFlat = new Float32Array(TEXT_SHADER_MAX_OBJECTS * 4);
      for (let ti = 0; ti < tobCount; ti++){
        const bnd = textObjUVBounds[ti];
        tobFlat[ti*4] = bnd.left; tobFlat[ti*4+1] = bnd.right; tobFlat[ti*4+2] = bnd.top; tobFlat[ti*4+3] = bnd.bottom;
      }
      gl.uniform4fv(textCompU.u_textObjBounds, tobFlat);
    }

    const bubbleLensActive = (mode === 'bubbles');
    gl.uniform1f(textCompU.u_bubbleLensActive, bubbleLensActive ? 1.0 : 0.0);
    if (bubbleLensActive){
      const dprNow = Math.min(window.devicePixelRatio || 1, 2);
      const bCount = Math.min(bubbles.length, 80);
      const centers = new Float32Array(bCount*2);
      const radii = new Float32Array(bCount);
      for (let i=0;i<bCount;i++){
        const fp = bubbleToFragPx(bubbles[i], dprNow, h);
        centers[i*2] = fp.x;
        centers[i*2+1] = fp.y;
        radii[i] = fp.r;
      }
      gl.uniform1f(textCompU.u_bubbleLensStrength, textParams.bubbleLensStrength);
      gl.uniform1f(textCompU.u_bubbleCount, bCount);
      gl.uniform2fv(textCompU.u_bubbleCenters, centers);
      gl.uniform1fv(textCompU.u_bubbleRadii, radii);
    }

    const textRippleActive = isCaustics;
    gl.uniform1f(textCompU.u_textRippleActive, textRippleActive ? 1.0 : 0.0);
    if (textRippleActive){
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, simFront.tex);
      gl.uniform1i(textCompU.u_simTex, 5);
      gl.uniform2f(textCompU.u_simTexel, 1.0/simW, 1.0/simH);
      gl.uniform1f(textCompU.u_textRippleRefraction, textParams.causticsRefraction);
    }
  }
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  // --- Text/Color 캔버스 UI 합성: 글자 레이어 다음, 가로선 분절 전. 이것도
  // 별도 패스라(rtTempH는 블룸 블러용 스크래치, 이 시점엔 다 쓰고 비어있다)
  // 잔상/왜곡을 전혀 타지 않고, 가로선 분절·그레인은 그래픽과 똑같이 받는다. ---
  gl.useProgram(uiCompProg);
  bindFullscreenQuad(uiCompProg);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rtTempH.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, rtSharp.tex);
  gl.uniform1i(uiCompU.u_src, 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, uiGPUTex);
  gl.uniform1i(uiCompU.u_uiTex, 1);
  gl.uniform2f(uiCompU.u_resolution, w, h);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  // 스캔라인 분해 (그레인보다 먼저; 항상 켜짐, 값은 모드별 고정값)
  const sl = SCANLINE_BY_MODE[mode] || SCANLINE_BY_MODE.blackhole;
  gl.useProgram(scanlineProg);
  bindFullscreenQuad(scanlineProg);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rtPreGrain.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, rtTempH.tex);
  gl.uniform1i(scanlineU.u_src, 0);
  gl.uniform2f(scanlineU.u_resolution, w, h);
  gl.uniform1f(scanlineU.u_time, t);
  gl.uniform1f(scanlineU.u_enabled, 1.0);
  // "스캔라인같은 것들이 너무 두꺼워 보이지 않게" -- 모바일에서만 줄 높이/두께를
  // 줄인다(MOBILE_SCANLINE_SCALE은 데스크톱에서 1이라 거기선 완전히 그대로).
  gl.uniform1f(scanlineU.u_rowHeight, sl.rowHeight * MOBILE_SCANLINE_SCALE);
  gl.uniform1f(scanlineU.u_lineThickness, sl.lineThickness * MOBILE_SCANLINE_SCALE);
  gl.uniform1f(scanlineU.u_vEdgeSoft, sl.vEdgeSoft);
  gl.uniform1f(scanlineU.u_fragLength, sl.fragLength);
  gl.uniform1f(scanlineU.u_breakupContrast, sl.breakupContrast);
  const scanlineGlitch = tickScanlineGlitch(performance.now(), sl.rowOffsetAmount);
  gl.uniform1f(scanlineU.u_rowOffsetAmount, scanlineGlitch.offset);
  gl.uniform1f(scanlineU.u_glitchSeed, scanlineGlitch.seed);
  gl.uniform1f(scanlineU.u_blurWidth, sl.blurWidth);
  gl.uniform1f(scanlineU.u_endFadeSoft, sl.endFadeSoft);
  gl.uniform1f(scanlineU.u_changeSpeed, sl.changeSpeed);
  gl.uniform3fv(scanlineU.u_bgColor, toneRamp[0]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  // 그레인은 지금처럼 맨 마지막
  gl.useProgram(finalProg);
  bindFullscreenQuad(finalProg);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rtSharp.fbo);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, rtPreGrain.tex);
  gl.uniform1i(finalU.u_trail, 0);
  gl.uniform2f(finalU.u_resolution, w, h);
  gl.uniform1f(finalU.u_time, t);
  gl.uniform1f(finalU.u_grainAmount, params.grainAmount);
  gl.uniform1f(finalU.u_grainSize, params.grainSize);
  gl.uniform1f(finalU.u_bgBrightness, luminance01(toneRamp[0]));
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  // 그레인까지 끝난 최종 결과를 실제 화면에 블릿.
  drawFinalBlitPass(rtSharp.tex, w, h);

  const tmp = trailFront; trailFront = trailBack; trailBack = tmp;

  drawBlackholeEditOverlay();

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
})();
