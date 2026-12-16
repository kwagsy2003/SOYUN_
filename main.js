(function () {
  'use strict';

  /* ============================================================
     FONTS — local files only (no CDN/fallback-font loading). Filenames
     might not match exactly what ends up in fonts/, so every actual path
     is kept in this one constant rather than scattered across @font-face
     rules -- fix a path here, nothing else needs touching. Each weight
     lists its candidates in woff2 -> otf -> ttf order; a file that
     doesn't exist yet just 404s and the browser moves on to the next
     entry in the same src list, so it's safe to list a woff2 the user
     hasn't dropped in alongside the otf/ttf that actually ship today --
     dropping in a real woff2 later under the same name just starts
     working with no code change.
     ============================================================ */
  var FONT_FILES = {
    'Bebas Neue': {
      400: ['fonts/BebasNeue-Regular.woff2', 'fonts/BebasNeue-Regular.otf', 'fonts/BebasNeue-Regular.ttf']
    },
    'Neue Haas Grotesk': {
      400: ['fonts/NeueHaasGrotesk-Regular.woff2', 'fonts/NeueHaasGrotesk-Regular.otf', 'fonts/NeueHaasGrotesk-Regular.ttf'],
      500: ['fonts/NeueHaasGrotesk-Medium.woff2', 'fonts/NeueHaasGrotesk-Medium.otf', 'fonts/NeueHaasGrotesk-Medium.ttf']
    },
    'LED Light': {
      400: ['fonts/LEDLight.woff2', 'fonts/LEDLight.otf', 'fonts/LEDLight.ttf']
    }
  };
  // canvas text (ring B's own title auto-fit measuring, the orbit-field
  // labels, version B's own sphere-label box width estimate) can't
  // reference a CSS custom property -- these three strings are the canvas-
  // side mirror of --font-display/--font-text/--font-led in style.css, so
  // there's still only one place (FONT_FILES above) that names actual files.
  var FONT_DISPLAY_STACK = "'Bebas Neue', sans-serif";
  var FONT_TEXT_STACK = "'Neue Haas Grotesk', sans-serif";
  var FONT_LED_STACK = "'LED Light', sans-serif";

  /* ============================================================
     THE RECEIPT BOOK -- page gallery image list, in display order.
     File naming: projects/the-receipt-book/pages/page-01.jpg,
     page-02.jpg, ... (png/webp also fine, as used here). Empty array ->
     the gallery falls back to 12 blank bordered placeholder cards (see
     buildReceiptGallery) so the layout is still visible before real pages
     are dropped in.
     ============================================================ */
  var RECEIPT_PAGES = [
    'projects/the-receipt-book/pages/page-01.png',
    'projects/the-receipt-book/pages/page-02.png',
    'projects/the-receipt-book/pages/page-03.png',
    'projects/the-receipt-book/pages/page-04.png',
    'projects/the-receipt-book/pages/page-05.png',
    'projects/the-receipt-book/pages/page-06.png',
    'projects/the-receipt-book/pages/page-07.png',
    'projects/the-receipt-book/pages/page-08.png',
    'projects/the-receipt-book/pages/page-09.png',
    'projects/the-receipt-book/pages/page-10.png',
    'projects/the-receipt-book/pages/page-11.png',
    'projects/the-receipt-book/pages/page-12.png',
    'projects/the-receipt-book/pages/page-13.png',
    'projects/the-receipt-book/pages/page-14.png',
    'projects/the-receipt-book/pages/page-15.png',
    'projects/the-receipt-book/pages/page-16.png',
    'projects/the-receipt-book/pages/page-17.png',
    'projects/the-receipt-book/pages/page-18.png',
    'projects/the-receipt-book/pages/page-19.png',
    'projects/the-receipt-book/pages/page-20.png',
    'projects/the-receipt-book/pages/page-21.png',
    'projects/the-receipt-book/pages/page-22.png',
    'projects/the-receipt-book/pages/page-23.png',
    'projects/the-receipt-book/pages/page-24.png',
    'projects/the-receipt-book/pages/page-25.png',
    'projects/the-receipt-book/pages/page-26.png'
  ];
  // drag: "이동 거리 / (W*0.6)"; friction: momentum decay per ~60fps frame;
  // rubber band: how much an out-of-bounds drag actually moves pos,
  // relative to the raw drag amount; visible range: "±5장만 고해상도로 로드"
  var RECEIPT_DRAG_DIVISOR = 0.6;
  var RECEIPT_FRICTION = 0.92;
  var RECEIPT_SNAP_DUR = 400; // "약 0.4초" spring-to-nearest-page
  var RECEIPT_STEP_DUR = 600; // "0.6초 easeOutCubic" keyboard/click-to-select move
  var RECEIPT_RUBBER_BAND = 0.3;
  var RECEIPT_VISIBLE_RANGE = 5;
  var RECEIPT_DEFAULT_RATIO = 945 / 1831; // fallback width/height ratio before an image's real one is known (placeholders, or a page not loaded yet)

  (function injectFontFaces() {
    var FORMAT_BY_EXT = { woff2: 'woff2', woff: 'woff', otf: 'opentype', ttf: 'truetype' };
    var css = '';
    Object.keys(FONT_FILES).forEach(function (family) {
      var weights = FONT_FILES[family];
      Object.keys(weights).forEach(function (weight) {
        var src = weights[weight].map(function (path) {
          var ext = path.split('.').pop();
          return "url('" + path + "') format('" + FORMAT_BY_EXT[ext] + "')";
        }).join(', ');
        css += '@font-face { font-family: \'' + family + '\'; font-weight: ' + weight + '; font-style: normal; font-display: swap; src: ' + src + '; }\n';
      });
    });
    var styleEl = document.createElement('style');
    styleEl.textContent = css;
    document.head.appendChild(styleEl);
  })();

  /* ============================================================
     PURE MATH / GEOMETRY — angle + path-string helpers, kept free
     of any DOM/SVG calls so they can be unit-tested headlessly.
     ============================================================ */

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function clamp01(v) { return clamp(v, 0, 1); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function deg2rad(d) { return d * Math.PI / 180; }
  function easeOutCubic(x) { return 1 - Math.pow(1 - x, 3); }
  function easeOutBack(x) {
    var c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }
  // deliberately NOT clamped to [0,1] -- fed a slightly-overshot progress value
  // (from the explode release-spring) it extrapolates a little past 0/1 too,
  // which is what lets that overshoot actually show up in the 3D transforms
  function easeInOutCubic(x) { return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }
  // "slow -> fast slug -> slow settle" curve used for the intro's zoom-into-
  // center and (via computeCameraMove below) every camera move between circles
  function easeInOutExpo(x) {
    if (x <= 0) return 0; if (x >= 1) return 1;
    return x < 0.5 ? Math.pow(2, 20 * x - 10) / 2 : (2 - Math.pow(2, -20 * x + 10)) / 2;
  }
  // gentle, no-overshoot alternative used for the intro blob's own size growth
  function easeInOutSine(x) { return -(Math.cos(Math.PI * x) - 1) / 2; }
  // "slow start, sharp middle swing, soft landing" -- used for the intro's
  // satellite-orbit rotation (stage 6)
  function easeInOutQuart(x) { return x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2; }

  // wraps any angle into [0, 360)
  function normalizeDeg(a) { return ((a % 360) + 360) % 360; }

  // shortest signed delta (in (-180, 180]) to rotate `from` into `to`'s
  // equivalence class -- this is what lets continuous dragging/snapping
  // always take the short way around, never the long way
  function shortestDelta(from, to) {
    var d = normalizeDeg(to - from);
    if (d > 180) d -= 360;
    return d;
  }

  // 0deg = straight up (12 o'clock), increasing clockwise -- matches the
  // dial's own stated convention ("1번이 0도=12시, 시계방향")
  function polar(cx, cy, r, angleDeg) {
    var a = deg2rad(angleDeg);
    return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  }

  /* ---------- explode (3-layer exploded-view) interaction math ---------- */

  // movement needed before a pending drag COMMITS to explode/flip -- this
  // must stay comfortably bigger than ordinary click jitter (a real mouse
  // or trackpad click routinely wobbles 5-10px without the user intending
  // any drag at all), or it swallows clicks: a tiny *horizontal* jitter
  // during a click on a dial title, once >= this threshold, unconditionally
  // classifies as 'flip' below (there's no "must move a real distance"
  // guard on that branch the way explode has one for direction) and
  // handleWindowClick never fires, springing silently back to nothing --
  // this was a real, confirmed regression (not a hypothetical) once this
  // was briefly set to 6px to match the click-tolerance figure below,
  // which is a DIFFERENT number measuring a different thing.
  var GESTURE_COMMIT_PX = 14;
  var EXPLODE_DRAG_SPAN_FRAC = 0.45; // progress reaches 1 after dragging up this fraction of screen height
  var EXPLODE_SNAP_THRESHOLD = 0.4; // release above this -> springs open, below -> springs closed
  var EXPLODE_SNAP_DUR = 600;
  // rotateZ removed entirely per explicit request ("rotateZ(-10deg) 삭제 ->
  // rotateZ 0") -- every plate's own center then projects to the exact same
  // screen X regardless of its z (a pure rotateX tilt never shifts X), and
  // with NO perspective divide either (see .explode-scene's own `perspective`
  // removal in the CSS, "정투영으로"), off-center content doesn't get
  // shifted sideways relative to other plates either -- "판들이 위아래로
  // 정확히 수직선 위에 쌓이게."
  var EXPLODE_ROTATE_X_END = 62;
  // ~90% viewport height / ~70% viewport width (was 80%/55%) -- "화면 높이의
  // 약 90%, 화면 너비의 약 70%를 넘지 않는 선에서 최대로... 화면에 꽉 차기
  // 직전 느낌." Deliberately NO LONGER capped at 1x (see targetScale below):
  // the explicit "최대로" framing here supersedes the earlier "지금보다
  // 작게" shrink-only constraint -- on a viewport where the flat dial is
  // small, the scene is now meant to genuinely GROW past its flat size to
  // fill these fractions, not just approach them from below.
  var EXPLODE_FIT_WIDTH_FRAC = 0.70;
  var EXPLODE_FIT_HEIGHT_FRAC = 0.90;
  // the 42%-left-shift from an earlier turn is gone per explicit request
  // ("지난번 42% 왼쪽 이동 삭제") -- the scene's horizontal center is back to
  // dead-center (50%); translateX is always 0 now (kept as a field on the
  // return object purely for API stability with existing debug/test code).

  /* ---------- the 7-plate exploded stack (hidden plate B deleted, item 4):
     bottom (bezel, z=0) to top
     (center text, highest z) -- "작은 것이 위." `g` is the normal gap
     between adjacent plates; the one gap between the text plate and ring-C
     (which used to be a single normal gap) is stretched to 2.5g and holds
     the 3 hidden plates, evenly subdividing that stretched span into 4
     equal steps -- "다른 간격의 약 2.5배로 길게 벌리고, 그 사이에... 판 3개."
     `donut` marks the 3 plates that get an INNER border too (item 4);
     every plate gets an outer border regardless. Content building (which
     SVG group each plate's existing graphics move into) happens in
     build()/the 3 new hidden-plate builders below -- this table is ONLY
     the z-stack + border-radius bookkeeping, kept separate from content so
     the two concerns don't tangle. ---------- */
  var EXPLODE_GAP_FRAC = 0.24; // g = diameter * 0.24 (was 0.2 -- widened ~1.2x further, "지금보다 약 1.2배로")
  // every adjacent pair (hidden plates included) is spaced by the SAME
  // single step g. item 4: hidden plate B (the 3rd layer from the top,
  // dashed circle) is DELETED entirely -- its zMult=5 slot is simply
  // skipped rather than reassigned, so the gap it used to occupy stays an
  // EMPTY span between hiddenA(6) and hiddenC(4): "삭제한 자리는 빈
  // 간격으로 남김, 아래 층을 끌어올리지 말 것." Every other plate keeps its
  // own original zMult unchanged.
  // noBorder: true -- items with text/numbers on them (title text, the
  // project-title ring, the numbered outer bezel) never get a plate-border
  // circle, per explicit request; the text plate in particular is meant to
  // read as copy floating in space with no plate at all.
  // side: which way the hover-explainer line exits (item 3) -- "위에서부터
  // 판 순서대로 오른쪽, 왼쪽, 오른쪽, 왼쪽... 번갈아," counting from the TOP
  // (text) plate down over the REMAINING 7 plates (hidden plate B removed,
  // so this alternation was recomputed from scratch, not just missing one
  // entry -- everything from hiddenC down flips relative to the old 8-plate
  // assignment): text=R, hiddenA=L, hiddenC=R, ringC=L, mid=R, ringB=L,
  // bezel=R.
  var EXPLODE_PLATES = [
    { id: 'bezel', zMult: 0, outerR: 494, innerR: 420, donut: true, noBorder: true, side: 'right' },
    { id: 'ringB', zMult: 1, outerR: 420, innerR: 320, donut: true, noBorder: true, side: 'left' },
    { id: 'mid', zMult: 2, outerR: 300, innerR: 276, donut: true, side: 'right' },
    { id: 'ringC', zMult: 3, outerR: 320, innerR: null, donut: false, side: 'left' },
    { id: 'hiddenC', zMult: 4, outerR: 210, innerR: null, donut: false, side: 'right' },
    { id: 'hiddenA', zMult: 6, outerR: 175, innerR: null, donut: false, side: 'left' },
    { id: 'text', zMult: 7, outerR: 276, innerR: null, donut: false, noBorder: true, side: 'right' }
  ];
  var EXPLODE_TOP_Z_MULT = EXPLODE_PLATES[EXPLODE_PLATES.length - 1].zMult; // 7

  // keyed by plate id, top-to-bottom in the exploded Z-stack (text=topmost
  // .. bezel=bottommost/outermost). The topmost (text) AND bottommost
  // (bezel) plates have NO entry at all -- "맨위 레이어는 설명 안나오는
  // 걸로" joins bezel as the two plates with no explainer whatsoever (no
  // hover, no click-pin) -- every place this object is consulted treats a
  // missing entry as "this plate has no explainer" (hitTestPlateAt skips it
  // entirely, buildPlateExplainers never creates elements for it).
  var LAYER_INFO = {
    hiddenA: { no: '02', title: 'PROFILE', lines: ['2003년생', '국민대학교 공업디자인학과', '디지털 마케팅 부전공'] },
    hiddenC: { no: '03', title: 'INTERESTS', lines: ['BX Design', 'Brand Identity', 'Visual Branding', 'Brand Experience'] },
    ringC: { no: '04', title: 'WORKING STYLE', lines: ['아이디어를 직접 시각화하고 실험하는 과정을 중요하게 생각합니다. 다양한 소재와 제작 방식을 탐구하며, 실험을 통해 새로운 가능성을 발견합니다.'] },
    mid: { no: '05', title: 'DESIGN PREFERENCE', lines: ['미니멀하고 정제된 디자인을 선호합니다. 타이포그래피, 편집 디자인, 여백과 질감 등 작은 시각적 디테일에 관심이 많습니다.'] },
    ringB: { no: '06', title: 'FUTURE DIRECTION', lines: ['브랜드의 본질을 시각적으로 표현하고, 사람들에게 일관된 경험과 인상을 전달할 수 있는 BX 디자이너로 성장하고 싶습니다.'] }
  };
  // "줄마다 한글 포함 여부로 자동 판별해서 클래스 부여" -- a line with ANY
  // Hangul char renders entirely in --font-text (even one with an English
  // word mixed in, e.g. the "BX 디자이너" line -- "문장 안에 섞인 영어 단어는
  // 그 줄의 폰트를 따름", whole-line classification, never per-word).
  var HANGUL_RE = /[가-힣]/;
  function explainerLineLangClass(line) { return HANGUL_RE.test(line) ? 't-ko' : 't-en'; }

  // only one drag gesture exists now (no more drag-to-rotate, and no more
  // drag-to-flip either): a vertical drag is "explode" (3-layer
  // separation), gated by `canExplode` (explode is disabled while flipped
  // to the back, or while version B is showing). `explodeOpen` relaxes
  // explode's "must be moving up" requirement so an already-exploded view
  // can be dragged back down to collapse too. A horizontal drag used to
  // resolve to 'flip' (front/back) here -- removed per explicit request
  // ("스와이프해서 뒤집는 거는 없애줘"); the CD back-face flip is now
  // double-click/tap only again (see registerCenterTap), same as it was
  // before ver-6 changed it to a swipe gesture. A horizontal drag now
  // simply never becomes a gesture at all.
  function classifyDragGesture(dx, dy, explodeOpen, canExplode) {
    var dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < GESTURE_COMMIT_PX) return null; // not yet decided
    if (Math.abs(dy) >= Math.abs(dx)) {
      if (canExplode && (dy < 0 || explodeOpen)) return 'explode';
      return null; // e.g. dragging down without already being open -- no gesture
    }
    return null;
  }

  // the smallest SVG-unit font-size among the "숫자, 작은 글씨" (number/
  // small-text) classes that live inside the explode scene -- used as the
  // worst-case anchor for the shared --explode-text-scale boost below (see
  // .num-label-mini in style.css, 10 units; keeping this in sync with that
  // value is the one manual bit of bookkeeping this trick requires).
  var EXPLODE_MIN_TEXT_UNITS = 10;
  var EXPLODE_MIN_TEXT_PX = 9; // "최소 9px 유지"

  // turns a (possibly slightly-overshot, via the release spring) progress
  // value into every derived visual number the explode scene needs, all run
  // through the same easeInOutCubic shaping curve as the spec asks for.
  //
  // the scale we interpolate TOWARD is computed (not hardcoded) from the fully
  // -exploded geometry: the BOTTOM plate's (bezel) tilted silhouette is an
  // ellipse whose WIDTH stays exactly the original diameter (its left/right
  // points sit ON the rotateX hinge line, so they never move in Z) while its
  // HEIGHT shrinks by cos(rotateX); the TOP plate (text) additionally floats
  // toward the camera by its own z and, once tilted, that Z offset projects
  // onto screen-Y as z*sin(rotateX) of extra lift above the bottom plate's own
  // top edge -- and, since each plate keeps ITS OWN radius rather than
  // sharing the bottom plate's, the scene's vertical span is now measured
  // from the BOTTOM plate's own bottom edge to the TOP plate's own top edge
  // specifically (not approximated as "the full diameter"), matching
  // exactly what item 2's vertical-centering below also measures. Fit
  // whichever of (55% of viewport width / that ellipse width) or (80% of
  // viewport height / that total scene height) is smaller, so the exploded
  // view fills its (now smaller) target box without either edge spilling
  // past it.
  function computeExplodeTransforms(progress, diameter, viewportW, viewportH) {
    var e = easeInOutCubic(progress);
    var rotateX = e * EXPLODE_ROTATE_X_END;
    var rotateZ = 0; // item 2: "rotateZ(-10deg) 삭제 -> rotateZ 0"
    var g = diameter * EXPLODE_GAP_FRAC;
    var pxPerUnit = diameter / D_UNIT;

    var rotXFullRad = deg2rad(EXPLODE_ROTATE_X_END);
    var bottomPlate = EXPLODE_PLATES[0], topPlate = EXPLODE_PLATES[EXPLODE_PLATES.length - 1];
    var topZFull = EXPLODE_TOP_Z_MULT * g; // full (un-eased) gap -- this is the e=1 target geometry
    // bottom plate's own z is always 0 by construction (it's the first/
    // lowest entry), so its bottom edge has no z-lift term of its own.
    var bottomEdgeYFull = bottomPlate.outerR * pxPerUnit * Math.cos(rotXFullRad);
    var topEdgeYFull = -topPlate.outerR * pxPerUnit * Math.cos(rotXFullRad) - topZFull * Math.sin(rotXFullRad);
    var sceneHeightFull = bottomEdgeYFull - topEdgeYFull;
    var scaleByWidth = (viewportW * EXPLODE_FIT_WIDTH_FRAC) / diameter;
    var scaleByHeight = (viewportH * EXPLODE_FIT_HEIGHT_FRAC) / sceneHeightFull;
    // no 1x cap anymore -- "최대로 (둘 중 작은 쪽 기준)": fit AS BIG AS
    // POSSIBLE within the 70%/90% ceilings, even if that means growing past
    // the flat dial's own native size (see EXPLODE_FIT_WIDTH/HEIGHT_FRAC's
    // own comment above for why the earlier shrink-only cap is gone).
    var targetScale = Math.min(scaleByWidth, scaleByHeight);
    var sceneScale = lerp(1, targetScale, e);

    // the per-frame gap itself must scale with eased progress too, same as
    // rotateX -- otherwise the plates would sit pre-separated even at
    // progress=0, breaking the "평면일 때는 지금과 픽셀 단위로 똑같이"
    // requirement (a non-zero translateZ still shows through the ellipse
    // foreshortening the instant rotateX departs from exactly 0).
    var z = {};
    EXPLODE_PLATES.forEach(function (p) { z[p.id] = p.zMult * g * e; });

    // item 2's vertical centering: "맨 위 텍스트 판 위쪽 끝과 맨 아래 베젤
    // 판 아래쪽 끝 사이의 중간점이 화면 정중앙에 오도록" -- the midpoint of
    // (bottom plate's bottom edge, top plate's top edge), evaluated at the
    // FULLY exploded geometry (same bottomEdgeYFull/topEdgeYFull used for
    // the fit-scale above), scaled to screen px by the FULL target scale,
    // then linearly ramped in by e -- exactly the same "0 at flat, full
    // value at e=1" idiom every other derived term here already follows,
    // which is also what keeps this centering from ever snapping: it's
    // always the SAME basis (this one formula), just scaled by the current
    // eased progress -- "같은 기준으로 보간."
    var midpointYFull = (bottomEdgeYFull + topEdgeYFull) / 2;
    var translateYFull = -midpointYFull * targetScale;
    var translateY = translateYFull * e;
    var translateX = 0; // item 2: "장면 가로 중심 = 화면 가로 50%" -- the 42% left-shift is gone

    // item 1's min-9px text floor, same "0 (i.e. factor 1, no-op) at flat,
    // full value at e=1" idiom: at full explode, the smallest number class
    // (EXPLODE_MIN_TEXT_UNITS) would render at EXPLODE_MIN_TEXT_UNITS*
    // pxPerUnit*targetScale screen px; if that's under 9px, boost every
    // number class by the SAME shared factor so the smallest one lands
    // exactly on the floor (and every larger class ends up safely above
    // it too, same shared multiplier applied to a bigger base size).
    var apparentMinTextPxFull = EXPLODE_MIN_TEXT_UNITS * pxPerUnit * targetScale;
    var textScaleFull = apparentMinTextPxFull > 0 ? Math.max(1, EXPLODE_MIN_TEXT_PX / apparentMinTextPxFull) : 1;
    var textScale = lerp(1, textScaleFull, e);

    // item 1's line-thickness fix: vector-effect:non-scaling-stroke only
    // cancels the SVG's OWN internal viewBox CTM, not a CSS transform
    // applied to an ANCESTOR element -- and `sceneScale` above is exactly
    // that, a CSS transform on `#explodeScene` sitting OUTSIDE every plate's
    // own SVG. So every stroke was still visibly thinning out as sceneScale
    // shrank despite already having non-scaling-stroke set. The fix is the
    // same shape as --explode-ink: a shared inverse-scale factor, applied in
    // CSS as `stroke-width: calc(Npx * var(--explode-line-scale))`, which
    // cancels sceneScale's own shrink exactly -- 1 at flat (sceneScale is
    // already exactly 1 there, so no separate e-gating is needed here).
    var lineScale = sceneScale > 0 ? 1 / sceneScale : 1;

    // no more `ink`/`faceOpacity` fields -- the wireframe color transition
    // and the face-fill fade are both gone entirely (color-inversion means
    // there's no face fill left to fade, and the lines are already their
    // final white at every progress, not just once exploded).
    return {
      e: e, rotateX: rotateX, rotateZ: rotateZ, sceneScale: sceneScale, targetScale: targetScale,
      z: z, translateX: translateX, translateY: translateY, textScale: textScale, lineScale: lineScale
    };
  }

  /* ---------- camera move between two world-space points (center<->satellite,
     satellite<->satellite) -- one continuous curve, not two spliced phases:
     position eases via easeInOutCubic the whole way, while scale follows a
     parabola-shaped dip (zero at both ends, deepest at t=0.5) layered on top
     of a straight interpolation between the start/end scale. For every move
     this file actually uses, start and end scale are the SAME value (every
     idle circle -- center or satellite -- is shown at the identical on-screen
     size), so the dip is the only thing scale does: zoom out, pan, zoom back
     in, as one unified "앞으로 쭉 당겨졌다가 다시 들어가는" curve. ---------- */

  // how far the scale dips at its lowest point (t=0.5), as a fraction of
  // base scale -- computed fresh per-move (see computeCameraDipFactor)
  // rather than a fixed constant, since how far the camera needs to pull
  // back to see both circles depends on how far apart they actually are
  // (which itself depends on the current viewport).
  function computeCameraMove(t, fromPt, toPt, fromScale, toScale, dipFactor) {
    if (dipFactor == null) dipFactor = 0.45;
    t = clamp01(t);
    var posT = easeInOutCubic(t);
    var x = lerp(fromPt.x, toPt.x, posT);
    var y = lerp(fromPt.y, toPt.y, posT);
    var baseScale = lerp(fromScale, toScale, posT);
    var dip = Math.sin(Math.PI * t); // 0 at t=0 and t=1, 1 at t=0.5
    var scale = baseScale * (1 - dip * dipFactor);
    return { x: x, y: y, scale: scale };
  }

  // the scale (relative to the idle on-screen size) the camera needs to
  // dip to so that two D-diameter circles spanWorld world-units apart (the
  // move's start+end points) both stay visible, fit to fitFrac of the
  // viewport's shorter side. Clamped so it never dips LESS than the idle
  // scale (factor<=1) nor collapses to an unusable sliver on tiny viewports.
  function computeCameraDipFactor(viewportW, viewportH, idleScale, spanWorld, fitFrac) {
    fitFrac = fitFrac != null ? fitFrac : 0.85;
    var sDip = (Math.min(viewportW, viewportH) * fitFrac) / spanWorld;
    return clamp(sDip / idleScale, 0.1, 1);
  }

  /* ---------- rounded annular sector path (the project "arc window") ---------- */

  function roundedAnnularSectorPath(cx, cy, ri, ro, a0, a1, corner) {
    var maxCorner = Math.max(1, Math.min(corner, (a1 - a0) / 2 * Math.PI / 180 * ri * 0.9, ro - ri) );
    corner = Math.min(corner, maxCorner <= 0 ? corner : corner); // guard, corner stays as given unless degenerate
    var dOuter = clamp((corner / ro) * 180 / Math.PI, 0, (a1 - a0) / 2 - 0.5);
    var dInner = clamp((corner / ri) * 180 / Math.PI, 0, (a1 - a0) / 2 - 0.5);

    var pOuterStart = polar(cx, cy, ro, a0 + dOuter);
    var pOuterEnd = polar(cx, cy, ro, a1 - dOuter);
    var pInnerStart = polar(cx, cy, ri, a1 - dInner);
    var pInnerEnd = polar(cx, cy, ri, a0 + dInner);

    var pEdge1Outer = polar(cx, cy, ro - corner, a1);
    var pEdge1Inner = polar(cx, cy, ri + corner, a1);
    var pEdge2Outer = polar(cx, cy, ro - corner, a0);
    var pEdge2Inner = polar(cx, cy, ri + corner, a0);

    function P(p) { return p[0].toFixed(2) + ' ' + p[1].toFixed(2); }

    var d = '';
    d += 'M ' + P(pOuterStart);
    d += ' A ' + ro.toFixed(2) + ' ' + ro.toFixed(2) + ' 0 0 1 ' + P(pOuterEnd);
    d += ' A ' + corner.toFixed(2) + ' ' + corner.toFixed(2) + ' 0 0 1 ' + P(pEdge1Outer);
    d += ' L ' + P(pEdge1Inner);
    d += ' A ' + corner.toFixed(2) + ' ' + corner.toFixed(2) + ' 0 0 1 ' + P(pInnerStart);
    d += ' A ' + ri.toFixed(2) + ' ' + ri.toFixed(2) + ' 0 0 0 ' + P(pInnerEnd);
    d += ' A ' + corner.toFixed(2) + ' ' + corner.toFixed(2) + ' 0 0 1 ' + P(pEdge2Inner);
    d += ' L ' + P(pEdge2Outer);
    d += ' A ' + corner.toFixed(2) + ' ' + corner.toFixed(2) + ' 0 0 1 ' + P(pOuterStart);
    d += ' Z';
    return d;
  }

  // a full circle as path data (two half-arcs) -- needed (rather than a plain
  // <circle>) so it can be combined with another circle as a second subpath
  // in one <path d="..."> and fill-rule:evenodd punches a hole with it.
  function fullCirclePath(cx, cy, r) {
    return 'M ' + (cx + r) + ' ' + cy + ' A ' + r + ' ' + r + ' 0 1 0 ' + (cx - r) + ' ' + cy +
      ' A ' + r + ' ' + r + ' 0 1 0 ' + (cx + r) + ' ' + cy + ' Z';
  }
  function donutBackgroundPath(cx, cy, outerR, innerR) {
    return fullCirclePath(cx, cy, outerR) + ' ' + fullCirclePath(cx, cy, innerR);
  }

  // clockwise (increasing-angle) arc from a0 to a1, correct even when that
  // span exceeds 180deg (unlike the simpler window/segment arcs elsewhere in
  // this file, whose spans are always known to stay under 180 so they never
  // needed a real large-arc-flag computation). `reverse` retraces the exact
  // same arc backwards (swapped endpoints + opposite sweep) -- used for the
  // one back-face arc that must read upright despite sitting low enough that
  // the naive direction would otherwise turn it upside-down, same technique
  // as the segment-name flip in buildMidPanel() above.
  function clockwiseArcPath(cx, cy, r, a0, a1, reverse) {
    var span = normalizeDeg(a1 - a0);
    if (span === 0) span = 360;
    var large = span > 180 ? 1 : 0;
    var p0 = polar(cx, cy, r, a0), p1 = polar(cx, cy, r, a1);
    function P(p) { return p[0].toFixed(2) + ' ' + p[1].toFixed(2); }
    if (!reverse) {
      return 'M ' + P(p0) + ' A ' + r.toFixed(2) + ' ' + r.toFixed(2) + ' 0 ' + large + ' 1 ' + P(p1);
    }
    return 'M ' + P(p1) + ' A ' + r.toFixed(2) + ' ' + r.toFixed(2) + ' 0 ' + large + ' 0 ' + P(p0);
  }

  // plain (sharp-cornered) annular sector -- 2 arcs + 2 radial edges, no fillets.
  // used for simple solid bands where rounding was never asked for.
  function annularSectorPath(cx, cy, ri, ro, a0, a1) {
    var pO0 = polar(cx, cy, ro, a0), pO1 = polar(cx, cy, ro, a1);
    var pI0 = polar(cx, cy, ri, a0), pI1 = polar(cx, cy, ri, a1);
    function P(p) { return p[0].toFixed(2) + ' ' + p[1].toFixed(2); }
    var d = '';
    d += 'M ' + P(pO0);
    d += ' A ' + ro.toFixed(2) + ' ' + ro.toFixed(2) + ' 0 0 1 ' + P(pO1);
    d += ' L ' + P(pI1);
    d += ' A ' + ri.toFixed(2) + ' ' + ri.toFixed(2) + ' 0 0 0 ' + P(pI0);
    d += ' Z';
    return d;
  }

  // two segments p1-p2 and p3-p4 -> intersection point, or null if parallel
  function segIntersect(p1, p2, p3, p4) {
    var x1 = p1[0], y1 = p1[1], x2 = p2[0], y2 = p2[1];
    var x3 = p3[0], y3 = p3[1], x4 = p4[0], y4 = p4[1];
    var denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
    if (Math.abs(denom) < 1e-9) return null;
    var t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
    return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
  }

  /* ---------- intro blob/metaball math (pure, no canvas calls -- the
     drawing code in the DOM section below just feeds these numbers to a
     2D context) ---------- */

  // ---- intro reveal v2: blob -> donut -> NI_GROUPS bumps -> droplet-
  // separation -> damped settle -> center bubble, as ONE continuous
  // metaball field, no renderer swap ever. Modeled on a reference video
  // (화면 기록 2026-11-25 오후 11.02.08.mov), run at ~1.3x its real-world
  // speed. D_UNIT=1000 is the same world-unit "one circle's diameter"
  // every other circle in this file already uses (dialStage, each
  // satellite div), so this and the final N+1-circle layout share one
  // consistent scale with no conversion.
  //
  // NI_TOTAL_BALLS "ring balls" (NI_GROUPS groups of NI_BALLS_PER_GROUP,
  // 15 = 5x3 as of this project's current 5-satellite lineup) sit on a
  // circle; 1 "hole" ball subtracts from the field (sign=-1) to cut the
  // donut/star shape; NI_GROUPS small "droplet" balls appear at the
  // snapped necks and get absorbed into a neighbor during settle; 1
  // "center bubble" ball grows last, filling in where the hole used to be
  // -- NI_TOTAL_BALLS+NI_GROUPS+2 seeds total (22 currently), every one a
  // continuous function of tMs across every stage boundary by
  // construction (verified directly in test_intro_v9.js, not just
  // assumed -- note: that test file predates the 6->5 group change). ----

  var D_UNIT = 1000;

  // with the (1-(d/r)^2)^2 metaball falloff (see metaballField below), a
  // single ISOLATED seed's field only ever reaches exactly 1.0 at its own
  // center (and 0 at d=r) -- there is no plateau at 1.0 anywhere else, so
  // threshold=1.0 degenerates to a single point, not a usable contour. A
  // small positive threshold instead gives each isolated seed a real
  // rendered radius close to (but a bit smaller than) its nominal r;
  // META_RADIUS_COMPENSATE inflates seed radii before field evaluation to
  // compensate, so the RENDERED edge lands back at the seed's intended
  // nominal radius. Declared up here (rather than down by metaballField
  // itself, where it conceptually belongs) because NI_BALL_R_FINAL below
  // is a top-level CONSTANT, not a function -- it needs a real
  // META_THRESHOLD value the moment ITS OWN declaration line runs, not
  // just by the time something eventually calls metaRadiusForCombined.
  var META_THRESHOLD = 0.015;
  var META_RADIUS_COMPENSATE = 1 / Math.sqrt(1 - Math.sqrt(META_THRESHOLD));

  // the intro's own settle-stage resting distance for satellites -- also
  // needed by the (unrelated, post-intro) "슉" rotation reveal and the zoom
  // stage, so it lives here in the pure section rather than down in WORLD,
  // where a pure (no-DOM) test harness would never see it assigned at all.
  var SAT_DIST_INTRO = 1.15 * D_UNIT;

  // per-seed low-frequency position jitter -- amplitude supplied by the
  // caller per-stage (0 once stage 6's settle fades it out); period/phase
  // vary by seed index so none of the up-to-26 seeds wobble in lockstep.
  function introNoiseOffset(i, tMs, amp) {
    if (amp <= 0) return [0, 0];
    var tSec = tMs / 1000;
    var period = 0.9 + (i % 11) * 0.065; // spreads ~0.9-1.6s across however many seeds exist (22 currently, was 26)
    var w = 2 * Math.PI / period;
    var phase = i * 1.37;
    return [amp * Math.sin(w * tSec + phase), amp * Math.cos(w * tSec * 0.83 + phase * 1.6)];
  }
  // same idea, but perturbs a seed's own RADIUS instead of its position --
  // what makes the blob/bumps look like they're "꿀렁이며" breathing, not
  // just drifting around.
  function introRadiusNoise(i, tMs, amp) {
    if (amp <= 0) return 0;
    var tSec = tMs / 1000;
    var period = 1.05 + (i % 7) * 0.085;
    var w = 2 * Math.PI / period;
    var phase = i * 2.19 + 10;
    return amp * Math.sin(w * tSec + phase);
  }

  var NI_T1 = 400, NI_T2 = 1200, NI_T3 = 1800, NI_T4 = 2600, NI_T5 = 3300, NI_T6 = 4200;
  // NI_GROUPS MUST be kept equal to PROJECTS.length (N, declared later in
  // the DOM section) -- this pure section can't reference N directly (it's
  // evaluated before PROJECTS even exists, and is also exercised standalone
  // by the headless pure-math tests with no DOM/PROJECTS at all), so the two
  // are two independently-set numbers that have to be changed together by
  // hand. Was 6 (matching the original 6-project lineup); now 5 to match
  // DRAWING's removal.
  var NI_GROUPS = 5, NI_BALLS_PER_GROUP = 3;
  var NI_STAGGER = 50; // ms between each group's own separation-start, within stage 5

  // group g's "home" angle -- g*(360/NI_GROUPS) - (360/NI_GROUPS), not
  // g*(360/NI_GROUPS), so that once settled, satellite g's own metaball
  // circle sits EXACTLY where the existing post-intro "슉" rotation (see
  // ROTATION REVEAL in the DOM section -- unchanged in spirit, a
  // (360/NI_GROUPS)° sweep from i*PROJECT_STEP-PROJECT_STEP to
  // i*PROJECT_STEP) expects to START its sweep into g's true final angle --
  // zero jump at that handoff. Computed from NI_GROUPS rather than
  // hardcoded (it was a flat 60 back when NI_GROUPS was always 6) so this
  // stays correct whatever NI_GROUPS is set to above.
  function niGroupAngle(g) { var step = 360 / NI_GROUPS; return g * step - step; }

  // fixed/random (picked once, not re-rolled per frame) ±12% size variance
  // per group's bump, per spec -- active during stage 4, faded back to
  // uniform by the end of stage 5 (every group settles to the identical
  // final radius).
  var NI_GROUP_VARIANCE = [];
  for (var niGv = 0; niGv < NI_GROUPS; niGv++) NI_GROUP_VARIANCE.push(1 + (Math.random() * 2 - 1) * 0.12);

  // an exponentially-damped oscillation: 0 at t=0, overshoots/undershoots
  // around 1 for `cycles` periods with decaying amplitude, settling very
  // close to (never touching exactly, by construction) 1 at t=1 -- lerped
  // against a value's own stage-5-end/true-final pair below to get the
  // "2-3번 흔들림" stage 6 bounce. Deliberately left un-clamped past t=1
  // the same way easeOutBack/the explode spring are elsewhere in this
  // file -- the overshoot IS the point.
  function dampedSettle(t, cycles, decay) {
    t = clamp01(t);
    return 1 - Math.exp(-decay * t) * Math.cos(2 * Math.PI * cycles * t);
  }

  // inverse of "N perfectly-overlapping identical seeds, each inflated by
  // META_RADIUS_COMPENSATE" -> the combined rendered contour's radius --
  // lets a per-seed nominal radius be picked from a DESIRED combined/
  // rendered size. Only an EXACT inverse while seeds truly are coincident
  // (stages 1-3, where all 18 ring balls sit at ringDist=0); past that it's
  // still used as a reasoned starting point for a continuous, hand-tuned
  // curve, not re-derived as an exact inverse once the balls actually
  // spread apart (no simple closed form exists for that) -- treat the
  // exact visual proportions from stage 4 onward as an approximation, not
  // a guarantee, same standing caveat as every other hand-tuned visual
  // constant in this file.
  function metaRadiusForCombined(desiredR, n) {
    // the renderer evaluates seeds pre-inflated by META_RADIUS_COMPENSATE
    // (see metaLoopsForIntro), so this inverse needs to divide that back
    // out too, not just the N-balls-overlapping factor -- missing it was a
    // REAL bug (every combined size this feeds came out ~6.75% too big,
    // uniformly, since META_RADIUS_COMPENSATE itself is a constant ~1.0675
    // regardless of n), caught by test_intro_v9.js measuring an outer
    // loop's actual rendered radius against its intended 0.5D target, not
    // just trusting the formula's own algebra on paper.
    var factor = Math.sqrt(1 - Math.sqrt(META_THRESHOLD / n));
    return desiredR / (factor * META_RADIUS_COMPENSATE);
  }

  // total ring balls across every group (18 back when NI_GROUPS was 6, now
  // 15 with NI_GROUPS=5) -- pulled out as its own constant so the stage-1/2/3
  // combined-size compensation below (which needs "how many coincident
  // seeds are currently overlapping") stays correct automatically if
  // NI_GROUPS is ever changed again, instead of 3 separate hardcoded `18`
  // literals silently going stale.
  var NI_TOTAL_BALLS = NI_GROUPS * NI_BALLS_PER_GROUP;

  // per-group radial distance from the origin (the "home" point each
  // group's 3 balls sit around) -- 0 through the blob/donut stages (all 18
  // balls stay bunched at the origin; the donut comes ONLY from the hole
  // seed subtracting from that single bunched mass, no ball motion needed
  // yet), then grows as bumps form and pull apart (staggered 50ms per
  // group within stage 5), then a damped settle onto the final resting
  // distance.
  function niRingDist(tMs, g) {
    if (tMs < NI_T3) return 0;
    if (tMs < NI_T4) return lerp(0, 0.55 * D_UNIT, easeInOutSine(clamp01((tMs - NI_T3) / (NI_T4 - NI_T3))));
    if (tMs < NI_T5) return lerp(0.55 * D_UNIT, 1.1 * D_UNIT, niStage5Progress(tMs, g));
    return lerp(1.1 * D_UNIT, SAT_DIST_INTRO, dampedSettle(clamp01((tMs - NI_T5) / (NI_T6 - NI_T5)), 2.5, 4.5));
  }

  // group g's own staggered stage-5 progress (0..1) -- shared by
  // niRingDist/niUnitSpread/niBallRBase/niDroplet below so all four track
  // EXACTLY the same per-group timing rather than risking subtly different
  // stagger math drifting apart between them.
  function niStage5Progress(tMs, g) {
    if (tMs < NI_T4) return 0;
    if (tMs >= NI_T5) return 1;
    var t5 = tMs - NI_T4, dur5 = NI_T5 - NI_T4;
    var localDur5 = Math.max(1, dur5 - (NI_GROUPS - 1) * NI_STAGGER);
    return easeInOutCubic(clamp01((t5 - g * NI_STAGGER) / localDur5));
  }

  // angular half-spread of a group's 3 balls around niGroupAngle(g) -- 0
  // (coincident) through the blob/donut stages, opens up to make the 6
  // bumps visually distinct in stage 4, then closes back to 0 (the 3 balls
  // converge onto one point) as stage 5 separates them into what will read
  // as a single clean circle each.
  function niUnitSpread(tMs, g) {
    if (tMs < NI_T3) return 0;
    if (tMs < NI_T4) return lerp(0, 16, easeInOutSine(clamp01((tMs - NI_T3) / (NI_T4 - NI_T3))));
    if (tMs < NI_T5) return lerp(16, 0, niStage5Progress(tMs, g));
    return 0;
  }

  // the shared per-ball nominal radius (before each group's own ±12%
  // variance multiplier) -- ONE continuous scalar through every stage; see
  // metaRadiusForCombined's own comment for why only stages 1-3 (all 18
  // balls still exactly coincident there) can treat this as an exact
  // inverse of a desired combined size.
  // the per-ball radius that renders as a combined 0.5D (diameter d) circle
  // once a group's 3 balls are fully coincident (unitSpread=0, from T5
  // onward) -- NOT 0.5D itself: there are still 3 DISTINCT overlapping
  // seeds there, not 1, so metaRadiusForCombined(...,3) is the right
  // inverse, same reasoning as the N=18 stage-1-3 case above. Using plain
  // 0.5D here was a real bug caught by test_intro_v9.js's own measured-
  // loop-radius check (rendered ~530-532 instead of ~500 -- the 3-ball
  // overlap was quietly inflating every final circle by ~6%).
  var NI_BALL_R_FINAL = metaRadiusForCombined(0.5 * D_UNIT, NI_BALLS_PER_GROUP);

  function niBallRBase(tMs, g) {
    if (tMs < NI_T1) return metaRadiusForCombined(lerp(0, 0.28 * D_UNIT, easeOutCubic(clamp01(tMs / NI_T1))), NI_TOTAL_BALLS);
    if (tMs < NI_T2) return metaRadiusForCombined(lerp(0.28 * D_UNIT, 1.15 * D_UNIT, easeInOutSine(clamp01((tMs - NI_T1) / (NI_T2 - NI_T1)))), NI_TOTAL_BALLS);
    var R_T3 = metaRadiusForCombined(1.15 * D_UNIT, NI_TOTAL_BALLS); // outer edge holds steady through stage 3 -- only the hole grows that stage
    if (tMs < NI_T3) return R_T3;
    if (tMs < NI_T4) return lerp(R_T3, 0.62 * D_UNIT, easeInOutSine(clamp01((tMs - NI_T3) / (NI_T4 - NI_T3))));
    // a deliberate small overshoot past NI_BALL_R_FINAL (8% over) -- lerping
    // straight to the true final value here would leave stage 6's damped
    // settle below nothing real to visibly oscillate around.
    if (tMs < NI_T5) return lerp(0.62 * D_UNIT, NI_BALL_R_FINAL * 1.08, niStage5Progress(tMs, g));
    return lerp(NI_BALL_R_FINAL * 1.08, NI_BALL_R_FINAL, dampedSettle(clamp01((tMs - NI_T5) / (NI_T6 - NI_T5)), 2.5, 4.5));
  }

  // noise amplitude as a FRACTION of each seed's own current nominal ball
  // radius (NOT a flat world-unit amount) -- 8% per spec, fading to 0 over
  // roughly the first 40% of stage 6 (the damped macro settle carries the
  // rest of that stage's motion on its own). Using a fraction of each
  // seed's own size, rather than one shared absolute amplitude, matters a
  // lot here: all the ring balls are supposed to read as "coincident" during
  // the tiny stage-1 blob (target combined radius ~0.28D), and a flat 0.08D
  // (=80 world units, comparable to the whole blob's own ~266-unit ball
  // radius there) scattered their positions/radii enough to measurably
  // inflate the rendered blob WELL past its intended size (measured ~417-
  // 432 vs the intended 280, a real bug caught by test_intro_v9.js
  // measuring the actual rendered contour, not just trusting the target
  // numbers on paper) -- a fraction scales down naturally with whatever is
  // still tiny, instead of applying a grown-up blob's wobble to a seed-
  // sized one.
  function niNoiseFrac(tMs) {
    if (tMs < NI_T5) return 0.08;
    return lerp(0.08, 0, clamp01((tMs - NI_T5) / (0.4 * (NI_T6 - NI_T5))));
  }

  // how hard the hole seed subtracts (see its own comment at the push()
  // call in computeIntroLayout for why this isn't just -1) -- picked with
  // real margin above the ~18 combined positive field measured numerically
  // at the origin during the donut/bump stages. Note the RENDERED hole
  // (checked directly in test_intro_v9.js, not just trusted on paper) ends
  // up noticeably smaller than niHoleR's own nominal number -- with weight
  // this much bigger than 1, the hole's (1-d²/r²)² term is still strongly
  // negative well short of its own nominal radius, so the net-zero
  // crossing (where it actually stops beating the surrounding positive
  // field) lands closer to the origin than the nominal radius would
  // suggest. An exact per-stage compensation (mirroring
  // metaRadiusForCombined's own role for ordinary seeds) is possible in
  // principle, but the LOCAL positive field the hole is competing against
  // changes with the ring balls' own spread (strong/coincident during the
  // donut stage, much weaker once stage 4 spreads them into bumps) -- a
  // single fixed compensation factor calibrated for one of those regimes
  // badly OVER-corrects in the other (tried it: a factor tuned for the
  // donut stage inflated the hole enough to wipe out the entire bump-stage
  // shape a moment later). Left uncompensated rather than risk that;
  // niHoleR's own schedule is treated as a nominal/approximate shaping
  // parameter, not a literal rendered-radius target -- flagged for visual
  // tuning, same as this file's other hand-tuned, not-pixel-verified
  // constants.
  var NI_HOLE_WEIGHT = 24;

  // hole seed radius -- 0 through the blob stage, grows to make the donut
  // in stage 3, holds while the star-shaped bumps form in stage 4 (the
  // star shape is an EMERGENT property of a round hole subtracting from
  // NI_GROUPS unevenly-clustered bumps, not separately scripted here --
  // confirmed against a reference-video frame showing exactly this when
  // NI_GROUPS was 6; the resulting point-count naturally follows NI_GROUPS
  // now), then shrinks away during separation so nothing is left to
  // subtract from once the center bubble starts growing in the same spot
  // during stage 6.
  function niHoleR(tMs) {
    if (tMs < NI_T2) return 0;
    if (tMs < NI_T3) return lerp(0, 0.45 * D_UNIT, easeInOutSine(clamp01((tMs - NI_T2) / (NI_T3 - NI_T2))));
    if (tMs < NI_T4) return 0.45 * D_UNIT;
    if (tMs < NI_T5) return lerp(0.45 * D_UNIT, 0, easeInOutCubic(clamp01((tMs - NI_T4) / (NI_T5 - NI_T4))));
    return 0;
  }

  // droplet g sits in the gap between group g and group g+1 (angle =
  // niGroupAngle(g) + half the inter-group angular step) -- appears as that
  // specific neck visually snaps (reusing group g's own staggered
  // niStage5Progress, so the droplet "맺히는" moment lines up with its own
  // neck's snap, not a shared/generic timing), then during stage 6 is
  // pulled into (absorbed by) group g's own final position while shrinking
  // to nothing. The half-step offset was a flat 30 (half of 60) back when
  // NI_GROUPS was 6; now computed from NI_GROUPS so it stays centered in
  // the gap regardless.
  function niDroplet(tMs, g) {
    var ang = niGroupAngle(g) + (360 / NI_GROUPS) / 2;
    if (tMs < NI_T5) {
      var pt = polar(0, 0, niRingDist(tMs, g) * 0.7, ang);
      return { x: pt[0], y: pt[1], r: lerp(0, 0.125 * D_UNIT, niStage5Progress(tMs, g)) };
    }
    var pullE = easeInOutCubic(clamp01((tMs - NI_T5) / (NI_T6 - NI_T5))); // accelerating "pulled toward its neighbor"
    var startPt = polar(0, 0, niRingDist(NI_T5, g) * 0.7, ang); // exactly where it was sitting right as stage 5 ended
    var targetPt = polar(0, 0, SAT_DIST_INTRO, niGroupAngle(g)); // absorbed into group g's own final circle
    return {
      x: lerp(startPt[0], targetPt[0], pullE),
      y: lerp(startPt[1], targetPt[1], pullE),
      r: lerp(0.125 * D_UNIT, 0, pullE)
    };
  }

  // the new center circle -- doesn't exist at all until stage 6, then
  // grows (with a slight easeOutBack overshoot, per spec) to fill exactly
  // where the hole used to be.
  function niCenterBubbleR(tMs) {
    if (tMs < NI_T5) return 0;
    return lerp(0, 0.5 * D_UNIT, easeOutBack(clamp01((tMs - NI_T5) / (NI_T6 - NI_T5))));
  }

  // the complete seed list (NI_TOTAL_BALLS ring balls + 1 hole + NI_GROUPS
  // droplets + 1 center bubble = NI_TOTAL_BALLS+NI_GROUPS+2 = 22 currently)
  // at any instant tMs in [0, NI_T6] -- continuous across every stage
  // boundary by construction (every helper above is itself built that way;
  // verified directly, not just assumed, in
  // test_intro_v9.js).
  function computeIntroLayout(tMs) {
    var seeds = [];
    var frac = niNoiseFrac(tMs);
    for (var g = 0; g < NI_GROUPS; g++) {
      var dist = niRingDist(tMs, g);
      var spread = niUnitSpread(tMs, g);
      var variance = lerp(NI_GROUP_VARIANCE[g], 1, niStage5Progress(tMs, g));
      var baseR = niBallRBase(tMs, g) * variance;
      var posAmp = frac * baseR, radAmp = frac * baseR * 0.625;
      for (var k = 0; k < NI_BALLS_PER_GROUP; k++) {
        var ballIndex = g * NI_BALLS_PER_GROUP + k;
        var ang = niGroupAngle(g) + (k - 1) * spread;
        var base = polar(0, 0, dist, ang);
        var off = introNoiseOffset(ballIndex, tMs, posAmp);
        var rNoise = introRadiusNoise(ballIndex, tMs, radAmp);
        seeds.push({ x: base[0] + off[0], y: base[1] + off[1], r: Math.max(0, baseR + rNoise), sign: 1 });
      }
    }
    // the hole's weight is NOT -1 -- with up to 18 heavily-overlapping ring
    // balls (each an individually huge, N=18-compensated radius) stacked
    // near the origin during the donut/bump stages, the COMBINED positive
    // field there measures ~18 (confirmed numerically, not assumed), far
    // beyond what a single seed capped at -1 could ever punch through. A
    // single metaball seed's own per-point contribution never exceeds 1
    // regardless of its radius (the (1-d²/r²)² falloff always peaks at
    // exactly 1 at its own center) -- `sign` is the one way to scale that
    // past ±1, and NI_HOLE_WEIGHT is picked with real margin above that
    // measured ~18 so the hole reliably cuts all the way through.
    seeds.push({ x: 0, y: 0, r: niHoleR(tMs), sign: -NI_HOLE_WEIGHT });
    for (var g2 = 0; g2 < NI_GROUPS; g2++) {
      var d = niDroplet(tMs, g2);
      seeds.push({ x: d.x, y: d.y, r: d.r, sign: 1 });
    }
    // same shared niNoiseFrac(tMs) every other seed uses (continuous
    // through T5 by construction), scaled by the bubble's OWN final size
    // (NI_BALL_R_FINAL is as reasonable a scale as any for a seed that's
    // either zero-radius or approaching it -- its position barely matters
    // either way while r~0, but see the comment below for why the scale
    // factor still needs to be well-defined and continuous even then) --
    // an EARLIER version of this line special-cased "0 before stage 6,
    // since the bubble has no radius yet anyway," reasoning that seemed
    // harmless but actually introduced a real discontinuity (amplitude
    // jumping 0->full exactly at T5, moving the zero-radius seed's
    // invisible-but-still-computed position in one frame) -- caught by
    // test_intro_v9.js's own boundary-continuity check, not just assumed
    // safe because the radius was 0 there.
    var cOff = introNoiseOffset(25, tMs, frac * NI_BALL_R_FINAL);
    seeds.push({ x: cOff[0], y: cOff[1], r: niCenterBubbleR(tMs), sign: 1 });
    return { seeds: seeds };
  }

  // (META_THRESHOLD/META_RADIUS_COMPENSATE themselves now declared up near
  // D_UNIT -- NI_BALL_R_FINAL, a top-level CONSTANT rather than a function,
  // needs a real META_THRESHOLD value available the moment its own
  // declaration line runs, not just by the time anything calls
  // metaRadiusForCombined later; a real bug, caught by test_intro_v9.js
  // getting NaN out of niBallRBase at exactly NI_T4, not just reasoned
  // about in advance.)

  // classic "soft object" metaball falloff: each seed contributes
  // (1-(d/r)^2)^2 inside its own radius, 0 outside -- sum >= META_THRESHOLD
  // is "inside" the blended shape.
  // `s.sign` (default +1) lets a seed SUBTRACT from the field instead of
  // adding to it -- the intro's single "hole" seed (sign=-1) is what cuts
  // the donut/star shape out of the ring balls' otherwise-solid mass, via
  // the exact same marching-squares pass as everything else (a negative
  // dip below threshold produces its own separate contour loop for free,
  // no special-casing needed anywhere past this function).
  function metaballField(x, y, seeds) {
    var sum = 0;
    for (var i = 0; i < seeds.length; i++) {
      var s = seeds[i];
      var dx = x - s.x, dy = y - s.y;
      var r2 = s.r * s.r;
      var d2 = dx * dx + dy * dy;
      if (d2 < r2) {
        var f = 1 - d2 / r2;
        sum += (s.sign || 1) * f * f;
      }
    }
    return sum;
  }

  // marching squares over a square grid covering [-boundsHalf,boundsHalf]^2,
  // returning the threshold contour as a flat list of [p1,p2] segments
  // (not yet stitched into loops -- see stitchContourLoops below). Saddle
  // cases (5/10) are resolved with a single fixed diagonal choice; a visual
  // seam preference there is a cosmetic, not correctness, concern.
  // `fieldBuffer`, if given (and big enough), is written into directly
  // instead of allocating a fresh array -- the intro reveal calls this
  // every single animation frame, and the field grid (up to ~100x100
  // floats) is by far the biggest per-frame allocation in that loop, so
  // reusing one preallocated buffer there avoids churning the GC every
  // frame. Indexing always uses the CURRENT gridN, so a larger buffer
  // left over from a bigger previous frame is simply partially reused,
  // never read past what this call actually writes.
  function marchMetaballs(seeds, boundsHalf, gridN, fieldBuffer) {
    var n = gridN || 90;
    var cell = (2 * boundsHalf) / n;
    var size = (n + 1) * (n + 1);
    var field = (fieldBuffer && fieldBuffer.length >= size) ? fieldBuffer : new Array(size);
    for (var j = 0; j <= n; j++) {
      for (var i = 0; i <= n; i++) {
        var x = -boundsHalf + i * cell, y = -boundsHalf + j * cell;
        field[j * (n + 1) + i] = metaballField(x, y, seeds);
      }
    }
    function val(i, j) { return field[j * (n + 1) + i]; }
    function pos(i, j) { return [-boundsHalf + i * cell, -boundsHalf + j * cell]; }
    function interp(p1, v1, p2, v2) {
      var t = (META_THRESHOLD - v1) / (v2 - v1);
      t = clamp01(t);
      return [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t];
    }
    var segs = [];
    for (var j2 = 0; j2 < n; j2++) {
      for (var i2 = 0; i2 < n; i2++) {
        var v00 = val(i2, j2), v10 = val(i2 + 1, j2), v11 = val(i2 + 1, j2 + 1), v01 = val(i2, j2 + 1);
        var c00 = v00 >= META_THRESHOLD, c10 = v10 >= META_THRESHOLD, c11 = v11 >= META_THRESHOLD, c01 = v01 >= META_THRESHOLD;
        var caseIdx = (c00 ? 1 : 0) | (c10 ? 2 : 0) | (c11 ? 4 : 0) | (c01 ? 8 : 0);
        if (caseIdx === 0 || caseIdx === 15) continue;
        var p00 = pos(i2, j2), p10 = pos(i2 + 1, j2), p11 = pos(i2 + 1, j2 + 1), p01 = pos(i2, j2 + 1);
        var eBottom = interp(p00, v00, p10, v10);
        var eRight = interp(p10, v10, p11, v11);
        var eTop = interp(p01, v01, p11, v11);
        var eLeft = interp(p00, v00, p01, v01);
        switch (caseIdx) {
          case 1: segs.push([eLeft, eBottom]); break;
          case 2: segs.push([eBottom, eRight]); break;
          case 3: segs.push([eLeft, eRight]); break;
          case 4: segs.push([eRight, eTop]); break;
          case 5: segs.push([eLeft, eBottom]); segs.push([eRight, eTop]); break;
          case 6: segs.push([eBottom, eTop]); break;
          case 7: segs.push([eLeft, eTop]); break;
          case 8: segs.push([eTop, eLeft]); break;
          case 9: segs.push([eTop, eBottom]); break;
          case 10: segs.push([eBottom, eRight]); segs.push([eTop, eLeft]); break;
          case 11: segs.push([eTop, eRight]); break;
          case 12: segs.push([eRight, eLeft]); break;
          case 13: segs.push([eRight, eBottom]); break;
          case 14: segs.push([eBottom, eLeft]); break;
        }
      }
    }
    return segs;
  }

  // stitches marchMetaballs' unordered [p1,p2] segments into closed point
  // loops (by chaining matching endpoints within a small tolerance) ready
  // to hand to a canvas fill/smoothing pass.
  function stitchContourLoops(segs) {
    var TOL = 1e-3;
    function closeEnough(a, b) { return Math.abs(a[0] - b[0]) < TOL && Math.abs(a[1] - b[1]) < TOL; }
    var used = [];
    for (var u = 0; u < segs.length; u++) used.push(false);
    var loops = [];
    for (var s = 0; s < segs.length; s++) {
      if (used[s]) continue;
      used[s] = true;
      var loop = [segs[s][0], segs[s][1]];
      var guard = 0;
      while (guard++ < segs.length + 5) {
        var last = loop[loop.length - 1];
        var found = -1, flip = false;
        for (var k = 0; k < segs.length; k++) {
          if (used[k]) continue;
          if (closeEnough(segs[k][0], last)) { found = k; flip = false; break; }
          if (closeEnough(segs[k][1], last)) { found = k; flip = true; break; }
        }
        if (found === -1) break;
        used[found] = true;
        loop.push(flip ? segs[found][0] : segs[found][1]);
        if (closeEnough(loop[loop.length - 1], loop[0])) break;
      }
      if (loop.length >= 3) loops.push(loop);
    }
    return loops;
  }

  // Chaikin corner-cutting: each pair of consecutive points is replaced by
  // two new points at 25%/75% along their segment -- a couple of passes
  // turns the coarse marching-squares polyline into a visually smooth
  // contour with no sharp grid-aligned corners.
  function chaikinSmooth(loop, iterations) {
    iterations = iterations != null ? iterations : 2;
    var pts = loop;
    for (var it = 0; it < iterations; it++) {
      var next = [];
      var n = pts.length;
      for (var i = 0; i < n; i++) {
        var p0 = pts[i], p1 = pts[(i + 1) % n];
        next.push([p0[0] * 0.75 + p1[0] * 0.25, p0[1] * 0.75 + p1[1] * 0.25]);
        next.push([p0[0] * 0.25 + p1[0] * 0.75, p0[1] * 0.25 + p1[1] * 0.75]);
      }
      pts = next;
    }
    return pts;
  }

  /* ---------- version-B sphere: orthographic 3D helpers (pure) ----------
     a single shared "tumble" rotation (yaw around Y, pitch around X, roll
     around Z, composed Rz*Ry*Rx) is applied to every point the sphere scene
     draws -- the wireframe grid, both pairs of orbits, the dashed axes --
     so they all visibly belong to one rigid rotating body. Orthographic
     projection is trivial (just drop z), but z is kept and returned too
     since it's what callers use to dim a label that's rotated onto the
     sphere's far side. */
  function rotate3(p, yaw, pitch, roll) {
    var x = p[0], y = p[1], z = p[2];
    // pitch: rotate around X
    var cp = Math.cos(pitch), sp = Math.sin(pitch);
    var y1 = y * cp - z * sp, z1 = y * sp + z * cp, x1 = x;
    // yaw: rotate around Y
    var cy = Math.cos(yaw), sy = Math.sin(yaw);
    var x2 = x1 * cy + z1 * sy, z2 = -x1 * sy + z1 * cy, y2 = y1;
    // roll: rotate around Z
    var cr = Math.cos(roll), sr = Math.sin(roll);
    var x3 = x2 * cr - y2 * sr, y3 = x2 * sr + y2 * cr, z3 = z2;
    return [x3, y3, z3];
  }

  // a point at `angleDeg` around a circle of the given radius, lying flat in
  // the local XY plane (z=0) before any tilt/tumble is applied -- the common
  // starting point every orbit/wireframe-ring point below is built from
  function circlePoint3(radius, angleDeg) {
    var a = deg2rad(angleDeg);
    return [radius * Math.cos(a), radius * Math.sin(a), 0];
  }

  // Rodrigues' rotation formula -- rotates `p` by `angle` radians around a
  // fixed unit `axis`, used (instead of the yaw/pitch/roll Euler composition
  // above) for the center sphere's own whole-body spin: a single constant
  // axis + one accumulating angle is the natural representation of
  // "일정한 회전축을 중심으로 등속 회전," where rotate3's 3-angle composition
  // would need its own on-the-fly Euler decomposition to express the same
  // thing. `axis` must already be a unit vector (callers normalize once).
  function rotateAroundAxis(p, axis, angle) {
    var cosA = Math.cos(angle), sinA = Math.sin(angle);
    var dot = p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
    var crossX = axis[1] * p[2] - axis[2] * p[1];
    var crossY = axis[2] * p[0] - axis[0] * p[2];
    var crossZ = axis[0] * p[1] - axis[1] * p[0];
    return [
      p[0] * cosA + crossX * sinA + axis[0] * dot * (1 - cosA),
      p[1] * cosA + crossY * sinA + axis[1] * dot * (1 - cosA),
      p[2] * cosA + crossZ * sinA + axis[2] * dot * (1 - cosA)
    ];
  }

  // radially rescales `p` (toward the origin, same angle) by the SMALLEST
  // amount needed so that `p + offset` (offset a FIXED 2D screen-space
  // vector, e.g. a label box's reach from its anchor dot to its farthest
  // corner) lands within `maxDist` of the origin -- an exact per-position
  // solve (the quadratic in s for |s*p + offset| = maxDist), not a flat
  // worst-case-over-every-angle bound, so a point already safely inside
  // only gets pulled in exactly as far as its OWN current angle actually
  // requires (most positions need no pullback at all), rather than being
  // conservatively parked at one fixed "safe radius" forever regardless of
  // where it currently sits. Used to keep a sphere label's box inside the
  // dial's edge without needlessly shrinking its whole orbit.
  function clampPointToReach(p, offset, maxDist) {
    var cx = p[0] + offset[0], cy = p[1] + offset[1];
    if (cx * cx + cy * cy <= maxDist * maxDist) return p; // already safe
    var a = p[0] * p[0] + p[1] * p[1];
    if (a < 1e-6) return p; // p is basically at the origin -- nothing sensible to scale
    var b = 2 * (p[0] * offset[0] + p[1] * offset[1]);
    var c = offset[0] * offset[0] + offset[1] * offset[1] - maxDist * maxDist;
    var disc = b * b - 4 * a * c;
    if (disc < 0) return p; // shouldn't happen given the check above, but never propagate NaN
    var s = clamp01((-b + Math.sqrt(disc)) / (2 * a));
    return [p[0] * s, p[1] * s, p[2]];
  }

  // expose the pure layer for the headless test harness (no effect in the browser)
  if (typeof module !== 'undefined') {
    module.exports = {
      clamp: clamp, clamp01: clamp01, lerp: lerp, deg2rad: deg2rad,
      easeOutCubic: easeOutCubic, easeOutBack: easeOutBack, easeInOutExpo: easeInOutExpo,
      easeInOutSine: easeInOutSine, easeInOutQuart: easeInOutQuart,
      normalizeDeg: normalizeDeg, shortestDelta: shortestDelta, polar: polar,
      roundedAnnularSectorPath: roundedAnnularSectorPath,
      annularSectorPath: annularSectorPath, segIntersect: segIntersect,
      fullCirclePath: fullCirclePath, donutBackgroundPath: donutBackgroundPath,
      easeInOutCubic: easeInOutCubic, classifyDragGesture: classifyDragGesture,
      computeExplodeTransforms: computeExplodeTransforms, clockwiseArcPath: clockwiseArcPath,
      EXPLODE_PLATES: EXPLODE_PLATES, LAYER_INFO: LAYER_INFO,
      EXPLODE_TOP_Z_MULT: EXPLODE_TOP_Z_MULT, EXPLODE_GAP_FRAC: EXPLODE_GAP_FRAC,
      EXPLODE_MIN_TEXT_UNITS: EXPLODE_MIN_TEXT_UNITS, EXPLODE_MIN_TEXT_PX: EXPLODE_MIN_TEXT_PX,
      computeCameraMove: computeCameraMove, computeCameraDipFactor: computeCameraDipFactor,
      introNoiseOffset: introNoiseOffset, introRadiusNoise: introRadiusNoise,
      computeIntroLayout: computeIntroLayout, D_UNIT: D_UNIT, SAT_DIST_INTRO: SAT_DIST_INTRO,
      metaballField: metaballField, marchMetaballs: marchMetaballs, stitchContourLoops: stitchContourLoops,
      chaikinSmooth: chaikinSmooth,
      META_THRESHOLD: META_THRESHOLD, META_RADIUS_COMPENSATE: META_RADIUS_COMPENSATE,
      rotate3: rotate3, circlePoint3: circlePoint3, clampPointToReach: clampPointToReach,
      rotateAroundAxis: rotateAroundAxis,
      NI_T1: NI_T1, NI_T2: NI_T2, NI_T3: NI_T3, NI_T4: NI_T4, NI_T5: NI_T5, NI_T6: NI_T6,
      NI_GROUPS: NI_GROUPS, niGroupAngle: niGroupAngle, dampedSettle: dampedSettle,
      metaRadiusForCombined: metaRadiusForCombined, niRingDist: niRingDist,
      niStage5Progress: niStage5Progress, niUnitSpread: niUnitSpread, niBallRBase: niBallRBase,
      niHoleR: niHoleR, niDroplet: niDroplet, niCenterBubbleR: niCenterBubbleR, niNoiseFrac: niNoiseFrac,
      NI_HOLE_WEIGHT: NI_HOLE_WEIGHT, NI_BALL_R_FINAL: NI_BALL_R_FINAL
    };
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  /* ============================================================
     DATA
     ============================================================ */

  // period/category are the satellite circle's own (placeholder) text, per
  // this turn's spec -- year/field are the project-PAGE's own (separately
  // placeholder) meta line, left alone since this turn didn't ask to
  // change the detail page's own content.
  var PROJECTS = [
    { id: 'anox', title: 'ANOX', period: '2026.03-06', category: 'Brand Identity', year: '', field: '', cover: 'images/anox-cover.jpg', images: ['images/anox-01.jpg', 'images/anox-02.jpg', 'images/anox-03.jpg', 'images/anox-04.jpg', 'images/anox-05.jpg', 'images/anox-06.jpg'], desc: [], oneLine: 'A brand identity built from a single object.' },
    { id: 'post-script', title: 'POST SCRIPT', period: '2026.07-08', category: 'Brand Identity', year: '', field: '', cover: 'images/post-script-cover.jpg', images: ['images/post-script-01.jpg', 'images/post-script-02.jpg', 'images/post-script-03.jpg', 'images/post-script-04.jpg', 'images/post-script-05.jpg', 'images/post-script-06.jpg'], desc: [], oneLine: 'Typography for the words left after the letter.' },
    { id: 'spora', title: 'ECO', period: '2026.10-12', category: 'Brand Identity', year: '', field: '', cover: 'images/spora-cover.jpg', images: ['images/spora-01.jpg', 'images/spora-02.jpg', 'images/spora-03.jpg', 'images/spora-04.jpg', 'images/spora-05.jpg', 'images/spora-06.jpg', 'images/spora-07.jpg', 'images/spora-08.jpg', 'images/spora-09.jpg', 'images/spora-10.jpg'], desc: [], oneLine: 'A living object that spreads joy like spores.' },
    { id: 'the-receipt-book', title: 'THE RECEIPT BOOK', period: '2026.11-12', category: 'Brand Identity', year: '', field: '', cover: 'images/the-receipt-book-cover.jpg', images: ['images/the-receipt-book-01.jpg', 'images/the-receipt-book-02.jpg'], desc: [], oneLine: 'Everyday receipts turned into an editorial book.' },
    { id: 'material-study', title: 'MATERIAL STUDY', period: '2026.09 – 2026.12', category: 'Brand Identity', year: '', field: '', cover: 'images/material-study-cover.jpg', images: ['images/material-study-01.jpg', 'images/material-study-02.jpg', 'images/material-study-03.jpg', 'images/material-study-04.jpg', 'images/material-study-05.jpg', 'images/material-study-06.jpg', 'images/material-study-07.jpg', 'images/material-study-08.jpg', 'images/material-study-09.jpg', 'images/material-study-10.jpg', 'images/material-study-11.jpg'], desc: [], oneLine: 'Experiments that start from texture, not form.' }
    // DRAWING deliberately commented out, not deleted, per explicit request
    // -- down to 5 projects for the new wheel navigation; restore by
    // uncommenting if DRAWING ever comes back.
    // , { id: 'drawing', title: 'DRAWING', period: '2025.03 — 2025.06', category: 'Brand Identity', year: '', field: '', cover: '', images: [], desc: [], oneLine: 'Hand drawings collected between projects.' }
  ];

  // structured detail content for the 3 projects that have it -- matched by
  // lookup (not a hardcoded array index) so a missing/renamed entry just
  // warns instead of silently touching the wrong project or throwing.
  // { no, title, type, category, headline, body, researchFocus } -- used by
  // renderProjectPage to build the new text block in place of the old
  // 6-line placeholder desc (see .proj-detail* in style.css).
  var PROJECT_DETAILS = [
    {
      match: function (p) { return p.id === 'spora' || p.title === 'ECO'; },
      data: {
        no: '01',
        title: 'ECO',
        type: 'Team Project',
        category: 'Product Design / Sensory Interaction',
        headline: '소리를 물리적인 형태로 경험하고 조형하는 새로운 감각 경험 제안',
        body: '소리를 단순히 듣는 청각적 경험에서 벗어나, 물리적인 방울 형태로 시각화하고 직접 만지며 조형할 수 있는 새로운 인터랙션을 제안한 프로젝트입니다. 소리의 진동과 전달 방식에 대한 리서치를 바탕으로 소리를 포집하고, 투명한 젤 형태의 방울로 변환하는 제품을 구상했습니다. 외부 환경의 소리를 수집하는 Collect Mode와 사용자의 목소리를 입력하는 Voice Mode를 통해 소리를 촉각적이고 창의적인 표현의 대상으로 확장합니다.',
        researchFocus: [
          '소리의 진동 및 전달 원리',
          '소리 포집과 집중을 위한 구조 연구',
          '청각과 촉각을 연결하는 감각적 인터랙션'
        ]
      }
    },
    {
      match: function (p) { return p.id === 'anox'; },
      data: {
        no: '02',
        title: 'ANOX',
        type: 'Team Project',
        category: 'Medical Device / Human-centered Design',
        headline: '치과 진료에 대한 통증과 불안을 완화하는 웨어러블 TENS 디바이스',
        body: '치과 진료 과정에서 발생하는 통증과 심리적 불안으로 인해 진료를 회피하는 사용자의 문제를 해결하기 위한 웨어러블 의료기기 프로젝트입니다. Gate Control Theory를 기반으로 교근 주변에 전기적 자극을 전달하여 통증을 완화하고 심리적 안정감을 제공하는 솔루션을 제안했습니다. 하악각 주변 피부의 움직임과 인장 방향을 모션 트레이싱으로 분석하고, 이를 바탕으로 타공 구조와 실리콘 밴드, 하이드로겔 패치를 설계했습니다. 또한 진료 단계에 따라 저주파와 고주파 자극 모드를 구분하여 사용자에게 적합한 진료 경험을 제공하고자 했습니다.',
        researchFocus: [
          '치과 진료에 대한 통증 및 불안 요인 분석',
          '하악각 주변 피부의 움직임과 인장 방향 분석',
          '생체 신호 및 TENS 기반 통증 완화 원리 연구'
        ]
      }
    },
    {
      match: function (p) { return p.id === 'post-script'; },
      data: {
        no: '03',
        title: 'POSTSCRIPT',
        type: 'Individual Project',
        category: 'BX & Branding',
        headline: '하루의 마지막을 기록하고 감정을 정리하는 홈 드링킹 브랜드',
        body: '혼자 보내는 시간과 홈 드링킹을 단순한 음주가 아닌 하루를 돌아보고 감정을 정리하는 하나의 라이프스타일 경험으로 재해석한 브랜드 프로젝트입니다. 20~30대 라이프스타일 소비자의 홈 드링킹 문화와 소비 성향을 바탕으로, 음료 자체보다 분위기와 경험을 중요하게 생각하는 소비자 인사이트를 도출했습니다. 이를 바탕으로 하루의 마지막에 덧붙이는 추신이라는 의미의 POSTSCRIPT를 기획하고, 칵테일과 캔들, 플레이리스트, 페어링 가이드 등을 결합한 감성적인 브랜드 경험을 설계했습니다. 기록과 편집 디자인에서 착안한 타이포그래피, 패키지, 그래픽 시스템을 통해 브랜드의 정체성을 시각화했습니다.',
        researchFocus: [
          '20~30대 홈 드링킹 라이프스타일 및 소비 성향',
          '혼자 보내는 시간과 감정적 경험에 대한 소비자 인사이트',
          '기록과 편집 디자인을 활용한 BX 시스템 구축'
        ]
      }
    },
    {
      match: function (p) { return p.id === 'the-receipt-book'; },
      data: {
        no: '04',
        title: 'THE RECEIPT BOOK',
        type: 'Individual Project',
        category: 'Editorial Design / Data Visualization',
        headline: '일상의 소비 데이터를 영수증 형식으로 기록하고 시각화한 아카이빙 북',
        body: '20일간의 개인 소비 내역을 수집하고 분석하여 일상 속 소비 패턴을 시각적으로 기록한 에디토리얼 디자인 프로젝트입니다. 날짜별 지출 금액과 소비 항목을 분류하고, 전체 지출에서 각 항목이 차지하는 비율과 소비 규모를 데이터로 정리했습니다. 영수증의 레이아웃과 타이포그래피, 종이 질감 및 앞뒷면의 구성 방식을 디자인 모티브로 활용했으며, 하루의 지출 규모를 4단계로 구분한 바코드 형태의 그래픽 시스템을 개발했습니다. 개인의 소비 데이터를 단순한 숫자의 나열이 아닌 읽고 해석할 수 있는 시각적 기록물로 재구성하고, 소비 습관을 돌아보는 아카이빙 북을 제작했습니다.',
        researchFocus: [
          '20일간의 개인 소비 데이터 수집 및 분류',
          '소비 항목별 지출 비율과 패턴 분석',
          '바코드 형태의 데이터 시각화 시스템 개발',
          '영수증의 시각적 요소를 활용한 에디토리얼 디자인'
        ]
      }
    },
    {
      match: function (p) { return p.id === 'material-study'; },
      data: {
        no: '05',
        title: 'MATERIAL STUDY',
        type: 'Individual Project',
        category: 'Material Research / Experimental Design',
        headline: '소재의 물리적 특성 변화를 탐구하고 새로운 조형적 가능성을 발견하는 재료 실험 프로젝트',
        body: 'MDF와 스펀지를 중심으로 열과 수분 등 외부 환경에 따른 소재의 물성 변화를 실험하고, 기존 소재가 가진 물리적 특성에서 벗어나는 새로운 조형적 가능성을 탐구한 프로젝트입니다. MDF는 수분에 의한 팽윤 현상을 활용하여 표면의 부피감과 단차, 굴곡을 형성하고, 스펀지는 금속 금형을 이용한 열압착으로 탄성과 복원력을 변화시켜 입체적인 패턴과 타일 형태로 재구성했습니다. 소재가 가진 기존의 기능과 형태를 넘어, 물성의 변화가 새로운 시각적 경험과 조형 언어로 이어질 수 있는 가능성을 실험했습니다.',
        researchFocus: [
          '수분과 열에 따른 소재의 물리적 변화 분석',
          'MDF의 수분 팽윤을 활용한 부피감과 표면 굴곡 형성',
          '스펀지의 열압착을 통한 탄성 및 복원력 변화 실험',
          '소재의 물성 변화를 활용한 새로운 조형적 표현 탐구'
        ]
      }
    }
  ];
  PROJECT_DETAILS.forEach(function (entry) {
    var target = null;
    for (var pi = 0; pi < PROJECTS.length; pi++) {
      if (entry.match(PROJECTS[pi])) { target = PROJECTS[pi]; break; }
    }
    if (!target) {
      console.warn('[PROJECT_DETAILS] no matching PROJECTS entry for detail "' + entry.data.title + '" -- left existing project data untouched.');
      return;
    }
    target.no = entry.data.no;
    target.detailTitle = entry.data.title; // own field -- "제목 표기는 원문대로 POSTSCRIPT" for the new block, without renaming the existing p.title used by the page's main header/nav
    target.type = entry.data.type;
    target.detailCategory = entry.data.category;
    target.headline = entry.data.headline;
    target.body = entry.data.body;
    target.researchFocus = entry.data.researchFocus;
  });

  var N = PROJECTS.length;
  var PROJECT_STEP = 360 / N; // was hardcoded 72 (for N=5) -- now follows PROJECTS.length directly

  // ---- small center circle content, pulled out as constants so the
  // wording can change without touching the layout code below ----
  var CENTER_TITLE = 'PORTFOLIO';
  var CENTER_SUBTITLE = 'Works from objects to graphic';
  var CENTER_META = 'Brand designer, 2026, Seoul';
  var CENTER_NAME = 'Kwag so yun';

  // ---- back face (CD-label reference layout) copy -- every string lives
  // here so the layout code below never needs to change just to edit words ----
  var BACK_TEXT = {
    titleLines: [
      'From objects to graphics, I design brands you can hold and remember.',
      'Speculative products, material studies, type and interactive web',
      'Brand Designer, Seoul'
    ],
    numberLabelBefore: 'About Nº',
    number: '01',
    numberLabelAfter: 'Title',
    name: 'Kwag So Yun',
    nameLabel: 'Designer',
    innerArcs: [
      'Selected Works 01—06 · Objects and Graphics',
      'Identity, Product, Material, Print, Drawing',
      'Portfolio 2026'
    ],
    edgeTexts: [
      'New Portfolio',
      'Kwag So Yun Studio',
      'Brand Designer, Seoul',
      'From Objects to Graphics'
    ]
  };

  /* ============================================================
     SVG BUILD
     ============================================================ */

  var SVGNS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs, parent) {
    var el = document.createElementNS(SVGNS, tag);
    if (attrs) for (var k in attrs) el.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(el);
    return el;
  }

  var CX = 500, CY = 500;
  var isMobileBuild = innerWidth < 700;

  // 8-plate explode stack content refs -- see EXPLODE_PLATES/LAYER_INFO for
  // the z-order/border-radius table these feed into. Each of the 5 "real"
  // (always-visible-when-flat) plates has its own *Fixed content group and
  // *Bg background group; the 3 hidden plates (built from scratch further
  // down) have no background of their own -- pure line art, invisible
  // except while exploded.
  var bezelFixed = document.getElementById('bezelFixed');
  var ringAFixed = document.getElementById('ringAFixed');
  var layerBezelBg = document.getElementById('layerBezelBg');
  var ringBFixed = document.getElementById('ringBFixed');
  var layerRingBBg = document.getElementById('layerRingBBg');
  var midPanelFixed = document.getElementById('midPanelFixed');
  var layerMidBg = document.getElementById('layerMidBg');
  var ringCFixed = document.getElementById('ringCFixed');
  var layerRingCBg = document.getElementById('layerRingCBg');
  var centerFixed = document.getElementById('centerFixed');
  var layerTextBg = document.getElementById('layerTextBg');
  var hiddenCFixed = document.getElementById('hiddenCFixed');
  var hiddenAFixed = document.getElementById('hiddenAFixed');
  // back face (CD-label layout), its own separate SVG entirely outside the
  // explode scene -- see buildBackFace() below
  var backFixed = document.getElementById('backFixed');

  var projWindowEls = [], projTitleEls = [], projNumEls = [], projUnderlineEls = [];

  /* ---------- 1. fixed bezel ---------- */

  // bezel's circles pulled in 6px (500/488 -> 494/482) to reclaim the outer
  // margin that's no longer needed now that its numbers moved IN rather than
  // sitting outside the bezel. Tick lengths are untouched, so the major
  // (10-multiple) tick now reaches
  // 458 (482-24) -- still comfortably clear of ring A's own (shrunk, see
  // RING_A_OUTER below) outer edge at 444, a 14-unit gap at every angle.
  // Numbers moved IN from outside the bezel (505) to the middle of that same
  // gap, at 451 -- clear of ring A's edge on one side and the bezel's own
  // major tick on the other, so they don't cross any tick line.
  // (451 = (444 + 458) / 2, hardcoded here since RING_A_OUTER isn't declared
  // until the ring-A section below.)
  var BEZEL_OUTER1 = 494, BEZEL_OUTER2 = 482;
  var BEZEL_TICK_MAJOR = 24, BEZEL_TICK_MED = 14, BEZEL_TICK_MINOR = 8;
  var BEZEL_NUM_R = 451;

  function buildBezel() {
    // item 1: the outermost of the bezel's own double ring is one of the 2
    // deleted circles -- "바깥 베젤 이중 원 중 바깥쪽."
    if (!isDialCircleDeleted(BEZEL_OUTER1)) svgEl('circle', { cx: CX, cy: CY, r: BEZEL_OUTER1, class: 'stroke-main' }, bezelFixed);
    svgEl('circle', { cx: CX, cy: CY, r: BEZEL_OUTER2, class: 'stroke-main' }, bezelFixed);

    var numStep = isMobileBuild ? 20 : 10;
    for (var d = 0; d < 360; d++) {
      var len = (d % 10 === 0) ? BEZEL_TICK_MAJOR : (d % 5 === 0) ? BEZEL_TICK_MED : BEZEL_TICK_MINOR;
      var p0 = polar(CX, CY, BEZEL_OUTER2, d);
      var p1 = polar(CX, CY, BEZEL_OUTER2 - len, d);
      svgEl('line', {
        x1: p0[0].toFixed(2), y1: p0[1].toFixed(2), x2: p1[0].toFixed(2), y2: p1[1].toFixed(2),
        class: 'tick'
      }, bezelFixed);

      if (d % numStep === 0) {
        var pn = polar(CX, CY, BEZEL_NUM_R, d);
        var t = svgEl('text', {
          x: pn[0].toFixed(2), y: pn[1].toFixed(2), class: 'num-label',
          'text-anchor': 'middle', 'dominant-baseline': 'middle',
          transform: 'rotate(' + d + ' ' + pn[0].toFixed(2) + ' ' + pn[1].toFixed(2) + ')'
        }, bezelFixed);
        t.textContent = String(d);
      }
    }
    // (the 12-o'clock selection-arrow triangle + index line that used to live
    // here were removed -- there is no more "currently selected via rotation"
    // concept now that the rotor never turns; each project window is
    // independently hover/click-able instead, see the interaction code below)
  }

  /* ---------- 2a. ring A: fine slide-rule scale ---------- */

  // whole ring (ticks + numbers) shifted inward by RING_A_SHIFT as one rigid
  // unit -- tick lengths, 0.5deg spacing, and number radius-offset/font-size
  // are untouched, only the base radius moves. RING_A_SHIFT is the MAXIMUM
  // safe shift: ring A's innermost drawn element (its own numbers, which sit
  // closer to center than its tick ends) must stay >=10px outside ring B's
  // own outer reach (RB_OUTER=420) -- that hard clearance rule is what
  // actually pins this number, not the "~8-10%" figure from the request, since
  // honoring a full 8-10% off RING_A_OUTER's prior 462 would have pushed the
  // numbers past that 420+10 floor. 18 is the most it can move while still
  // clearing it with a couple px to spare (was ~4% of 462, smaller than asked
  // for, but a bigger shift just isn't geometrically possible here).
  var RING_A_SHIFT = 18;
  var RING_A_OUTER = 462 - RING_A_SHIFT; // 444
  var RING_A_NUM_R = 450 - RING_A_SHIFT; // 432 (clears RB_OUTER=420 by 12px)

  function buildRingA(g) {
    var numStep = isMobileBuild ? 30 : 15;
    for (var h = 0; h < 720; h++) {
      var d = h * 0.5;
      var isMajor = Math.abs(d % 15) < 1e-6;
      var len = isMajor ? 8 : 4;
      var p0 = polar(CX, CY, RING_A_OUTER, d);
      var p1 = polar(CX, CY, RING_A_OUTER - len, d);
      svgEl('line', {
        x1: p0[0].toFixed(2), y1: p0[1].toFixed(2), x2: p1[0].toFixed(2), y2: p1[1].toFixed(2),
        class: 'tick'
      }, g);
    }
    for (var d2 = 0; d2 < 360; d2 += numStep) {
      var pn = polar(CX, CY, RING_A_NUM_R, d2);
      var t = svgEl('text', {
        x: pn[0].toFixed(2), y: pn[1].toFixed(2), class: 'num-label-mini',
        'text-anchor': 'middle', 'dominant-baseline': 'middle',
        transform: 'rotate(' + d2 + ' ' + pn[0].toFixed(2) + ' ' + pn[1].toFixed(2) + ')'
      }, g);
      t.textContent = String(d2);
    }
  }

  /* ---------- 2b. ring B: project windows ---------- */

  var RB_OUTER = 420, RB_INNER = 330;
  var RB_WIN_WIDTH = 410 - 335; // 75 -- the click/hover band's own width
  // every project's own vertex dot sits at this SAME fixed radius -- just
  // outside (10px above) ring C's own 320 boundary, "안쪽에서 두번째 원 거의
  // 바로 위" per spec -- so all 5 dots land on one shared circle instead of
  // each drifting to its own radius (see RB_DOT_R below, declared once
  // measureCapHeightPx exists).
  var RB_CORNER = 14;
  // bugfix: textPath lays glyphs with their BASELINE on the arc -- for a
  // vertex in the upper half of the dial (where the arc's own clockwise
  // direction reads left-to-right normally), the glyphs grow OUTWARD from
  // that baseline by their own cap-height, poking into ring A's ticks;
  // for the lower half (where the naive clockwise direction reads
  // backwards, so the glyphs render upside-down/inward instead), they
  // grow INWARD and were never actually touching ring A at all. Whether a
  // vertex is "upper" or "lower" falls out of polar()'s own convention
  // (x=cx+r*sin,y=cy-r*cos, 0deg=top, clockwise): the arc's tangent at
  // angle `a` has x-component r*cos(a), so cos(a)>=0 (angle within 90deg
  // of straight-up) is exactly the "글자가 바깥으로 자라는" upper half --
  // confirmed this lines up exactly with the reported ANOX/POST SCRIPT/
  // MATERIAL STUDY (0/72/288deg, cos>=0) vs. SPORA/THE RECEIPT BOOK
  // (144/216deg, cos<0) grouping, not just asserted by title name.
  var TITLE_SHRINK = 0.85; // "글자 크기를 지금의 0.85배로"
  var TITLE_TICK_GAP = 16; // "r_tickInner - 16px"
  var TITLE_CAP_HEIGHT_FRAC = 0.72; // "capHeight = 실제 폰트 크기 x 0.72"
  var TITLE_CLEARANCE_CHECK_GAP = 12; // the getBBox verification floor, "r_tickInner - 12px 이하인지"
  var RING_A_INNER_REACH = RING_A_OUTER - 8; // 436 -- ring A's own deepest (major-tick) reach, read from the SAME length (8) buildRingA actually draws with, "실제 그려진 값을 코드에서 읽어서"
  var RB_TICK_INNER_R = RING_A_INNER_REACH; // "r_tickInner"
  // the invisible click/tap/hover zone's own angular half-width -- a flat
  // value now (not derived from a "window width" formula, since there's no
  // visible box left to size it against) per spec's explicit "±25°, 제목이
  // 있는 링 두께"
  var TITLE_HIT_HALFWIDTH = 25;
  var RB_TITLE_ARC_DEG = 52; // fixed title auto-shrink budget (angular), independent of the hit-zone width
  var RB_TITLE_PATH_HALFSPAN = 80; // the textPath itself is built MUCH longer than the readable/hit area so textPath never clips long titles at its own endpoints -- text-anchor:middle + startOffset:50% still centers the glyphs exactly on the vertex angle
  var RB_TITLE_GEOM = []; // per-project {vertexAngle,midR,fontSize,capHeight,winInner,winOuter,vertexDotR}, filled in by buildRingB, reused by hitTestProjectWindow for each project's own click/hover radius band
  var RB_TITLE_BASE_FONT = 38; // "크기 조금만 키워줘" -- was 34. Shared with RB_TITLE_R's own worst-case clearance calc below so the two never drift apart.

  var measureCanvas = document.createElement('canvas');
  var measureCtx = measureCanvas.getContext('2d');
  // base/floor both grown ~1.3x per spec (26->34, 11->14) now that the
  // title is the ONLY visible thing in the window (no more box to share
  // space with)
  function fitTitleFontSize(title, arcLen) {
    var base = RB_TITLE_BASE_FONT;
    // must match .proj-title's actual rendered font (var(--font-display), now
    // Bebas Neue) -- measuring against the wrong family would size titles
    // off their real width
    measureCtx.font = '500 ' + base + 'px ' + FONT_DISPLAY_STACK;
    var w = measureCtx.measureText(title).width;
    if (w <= 0) return base;
    var avail = arcLen * 0.88;
    var size = base * Math.min(1, avail / w);
    return clamp(size, 14, base);
  }

  // generalized version of fitTitleFontSize for the back-face arcs: each
  // caller supplies its own base/min/family/style so the one shrink-to-fit
  // routine can serve the italic title lines, the plain name, etc. alike --
  // fitting each line to ITS OWN arc length independently is exactly what
  // makes three lines of very different lengths/radii end up visually
  // near-equal once each has filled its own available space.
  function fitArcFontSize(text, arcLen, opts) {
    opts = opts || {};
    var base = opts.base || 26;
    var min = opts.min != null ? opts.min : 10;
    var weight = opts.weight || 400;
    var style = opts.italic ? 'italic ' : '';
    var family = opts.family || 'Inter, -apple-system, sans-serif';
    measureCtx.font = style + weight + ' ' + base + 'px ' + family;
    var w = measureCtx.measureText(text).width;
    if (w <= 0) return base;
    var avail = arcLen * (opts.fillFrac != null ? opts.fillFrac : 0.92);
    var size = base * Math.min(1, avail / w);
    return clamp(size, min, base);
  }

  // capHeight, measured directly off an isolated, UN-rotated reference
  // glyph at the given font-size when a real browser is available, rather
  // than always trusting the 0.72 fraction -- "capHeight = 실제 폰트 크기
  // x 0.72 (또는 getBBox로 측정)." Deliberately NOT measured on the actual
  // multi-character title once it's laid out along its curved textPath:
  // confirmed by direct testing (rendered screenshots + logged values)
  // that getBBox() on a WIDE title curving across a tilted vertex angle
  // returns a bounding box far larger than the glyphs' own ink -- the
  // union of many DIFFERENTLY-ROTATED individual glyph boxes inflates
  // well past any single glyph's true extent, worse for longer titles at
  // more tilted angles (e.g. "POST SCRIPT" at 72deg measured ~470-- a
  // rendered height of ~185 for an ~29px font, vs. this isolated
  // reference glyph's own correctly-scoped bbox). A single reference
  // character has no such rotation to union away, so its own getBBox is
  // trustworthy.
  function measureCapHeightPx(fontSizePx) {
    var fallback = fontSizePx * TITLE_CAP_HEIGHT_FRAC;
    if (typeof ringBFixed.appendChild !== 'function') return fallback;
    var ref = svgEl('text', { 'font-size': fontSizePx.toFixed(2), x: -9999, y: -9999, class: 'proj-title' }, ringBFixed);
    if (typeof ref.getBBox !== 'function') { ringBFixed.removeChild(ref); return fallback; }
    ref.textContent = 'H'; // a flat-top/flat-bottom cap-height reference glyph, no ascender/descender overshoot
    var h = 0;
    try { h = ref.getBBox().height; } catch (e) { /* no layout available (headless) */ }
    ringBFixed.removeChild(ref);
    return h > 0 ? h : fallback;
  }

  var RB_DOT_R = RB_INNER; // 330 -- every project's dot, fixed

  // ONE shared title radius for every project (not per-vertex anymore).
  // Previously a vertex in the "upper half" of the dial (cos(vertexAngle)>=0,
  // where a textPath's glyphs grow OUTWARD from their baseline toward ring A)
  // got its own midR = r_tickInner-16-capHeight, while a "lower half" vertex
  // (glyphs grow INWARD, never actually reaching ring A) just got
  // r_tickInner-16 -- two different radii, so the 5 titles (and the dots
  // anchored to them) never actually sat at one consistent distance from
  // ring C's 320 boundary, which is exactly what made some project's title
  // crowd ring A's ticks while another's didn't.
  // "점들과 좀더 가깝게" -- anchored off RB_DOT_R (the dot's own radius) now,
  // not off RB_TICK_INNER_R (ring A's ticks). TITLE_DOT_GAP is a flat,
  // screenshot-tuned distance rather than measureCapHeightPx-derived: Bebas
  // Neue's own measured single-glyph bbox height came back ~1.2x its font
  // size (vs. the usual ~0.7x cap-height ratio most fonts have), which would
  // have put titles almost exactly as far from the dots as before -- clearly
  // not what a real screenshot of the glyphs themselves shows is actually
  // needed. Ring A's own tick clearance (applyTitleClearanceShrink below)
  // still uses the real measured capHeight as its safety margin, same as
  // always, and has a huge amount of slack to spare at this radius either
  // way -- only the dot-side gap itself is now a flat tuned number.
  var TITLE_DOT_GAP = 28;
  var RB_TITLE_R = RB_DOT_R + TITLE_DOT_GAP;

  // "글자 최외곽 반지름이 r_tickInner - 12px 이하인지" -- shared by the
  // initial build (buildRingB) AND recomputeRbTitleFontSizes (re-run once
  // document.fonts.ready resolves), so the two never drift apart.
  function applyTitleClearanceShrink(i, titleText, geom) {
    var reach = geom.midR + geom.capHeight;
    var clearanceLimit = RB_TICK_INNER_R - TITLE_CLEARANCE_CHECK_GAP;
    console.log('[title clearance] ' + PROJECTS[i].title + ': outermost r=' + reach.toFixed(1) + ' (limit ' + clearanceLimit.toFixed(1) + ')' + (reach > clearanceLimit ? ' -- OVER, shrinking' : ' -- OK'));
    for (var guard = 0; guard < 6 && reach > clearanceLimit; guard++) {
      var shrunkSize = parseFloat(titleText.getAttribute('font-size')) * 0.95;
      titleText.setAttribute('font-size', shrunkSize.toFixed(1));
      geom.fontSize = shrunkSize;
      geom.capHeight = measureCapHeightPx(shrunkSize);
      reach = geom.midR + geom.capHeight;
      console.log('[title clearance] ' + PROJECTS[i].title + ': outermost r=' + reach.toFixed(1) + ' (limit ' + clearanceLimit.toFixed(1) + ')' + (reach > clearanceLimit ? ' -- OVER, shrinking' : ' -- OK'));
    }
  }

  // re-run once document.fonts.ready resolves (see the hook near the end of
  // the file): fitTitleFontSize/measureCapHeightPx measure via canvas, which
  // may have run against the fallback sans-serif if Bebas Neue hadn't
  // actually finished loading yet when buildRingB first ran -- this redoes
  // just each title's font-size/capHeight (not a full SVG rebuild) now that
  // the real font metrics are available. midR/winInner/winOuter/vertexDotR
  // are all fixed radii, untouched by font metrics, so nothing else here
  // needs to change.
  function recomputeRbTitleFontSizes() {
    for (var i = 0; i < N; i++) {
      var geom = RB_TITLE_GEOM[i];
      var arcLen = deg2rad(RB_TITLE_ARC_DEG) * geom.midR;
      geom.fontSize = fitTitleFontSize(PROJECTS[i].title, arcLen) * TITLE_SHRINK;
      geom.capHeight = measureCapHeightPx(geom.fontSize);
      var titleText = projTitleEls[i];
      titleText.setAttribute('font-size', geom.fontSize.toFixed(1));
      applyTitleClearanceShrink(i, titleText, geom);
    }
  }

  function computeRbTitleGeom(i) {
    var vertexAngle = i * PROJECT_STEP;
    var midR = RB_TITLE_R;
    var arcLen = deg2rad(RB_TITLE_ARC_DEG) * midR;
    var fontSize = fitTitleFontSize(PROJECTS[i].title, arcLen) * TITLE_SHRINK;
    var capHeight = measureCapHeightPx(fontSize);
    return {
      vertexAngle: vertexAngle, midR: midR, fontSize: fontSize, capHeight: capHeight,
      winInner: midR - RB_WIN_WIDTH / 2, winOuter: midR + RB_WIN_WIDTH / 2,
      vertexDotR: RB_DOT_R
    };
  }

  function buildRingB(g) {
    var pathDefsParent = svgEl('defs', null, g);

    for (var i = 0; i < N; i++) {
      var geom = computeRbTitleGeom(i);
      RB_TITLE_GEOM[i] = geom;
      var vertexAngle = geom.vertexAngle;
      var a0 = vertexAngle - TITLE_HIT_HALFWIDTH, a1 = vertexAngle + TITLE_HIT_HALFWIDTH;

      // invisible hit zone -- a flat +/-25deg band now (not derived from the
      // old visible box's width), per spec: "박스가 없으니 각 제목 구간에
      // 투명 클릭 영역을 따로 둘 것". Width stays RB_WIN_WIDTH, recentered
      // on THIS vertex's own (possibly cap-height-shifted) midR.
      var winD = roundedAnnularSectorPath(CX, CY, geom.winInner, geom.winOuter, a0, a1, RB_CORNER);
      var win = svgEl('path', { d: winD, class: 'proj-window', 'data-index': i }, g);
      projWindowEls.push(win);

      // vertex reference tick + dot -- the tick LINE itself stays anchored
      // to ring B's own fixed outer edge (RB_OUTER), only the DOT tracks
      // the title's own per-vertex radius.
      var vp0 = polar(CX, CY, RB_OUTER, vertexAngle), vp1 = polar(CX, CY, RB_OUTER - 30, vertexAngle);
      svgEl('line', {
        x1: vp0[0].toFixed(2), y1: vp0[1].toFixed(2), x2: vp1[0].toFixed(2), y2: vp1[1].toFixed(2),
        class: 'stroke-main', 'stroke-width': 2
      }, g);
      var vdot = polar(CX, CY, geom.vertexDotR, vertexAngle);
      svgEl('circle', { cx: vdot[0].toFixed(2), cy: vdot[1].toFixed(2), r: 4, class: 'dot' }, g);

      // number, at the window's outer edge
      var np = polar(CX, CY, geom.winOuter - 10, vertexAngle);
      var numText = svgEl('text', {
        x: np[0].toFixed(2), y: np[1].toFixed(2), class: 'proj-num', 'data-index': i,
        'text-anchor': 'middle', 'dominant-baseline': 'middle',
        transform: 'rotate(' + vertexAngle + ' ' + np[0].toFixed(2) + ' ' + np[1].toFixed(2) + ')'
      }, g);
      numText.textContent = ('0' + (i + 1)).slice(-2);
      projNumEls.push(numText);

      // title along an arc, via textPath. The PATH ITSELF spans a generous
      // +/-80deg around the vertex -- far more than any title actually
      // needs -- specifically so textPath never clips a long title at the
      // path's own endpoints (the real bug behind "MATERIAL STUDY" showing
      // as "ATERIAL STU": the OLD path only spanned the ~32deg hit-zone
      // width, too short for its own text). text-anchor:middle + startOffset
      // 50% still centers the glyphs exactly on vertexAngle regardless of
      // how long the underlying path is.
      var midR = geom.midR;
      var tp0 = polar(CX, CY, midR, vertexAngle - RB_TITLE_PATH_HALFSPAN), tp1 = polar(CX, CY, midR, vertexAngle + RB_TITLE_PATH_HALFSPAN);
      var pathId = 'projArcPath' + i;
      var arcPath = svgEl('path', {
        id: pathId,
        d: 'M ' + tp0[0].toFixed(2) + ' ' + tp0[1].toFixed(2) + ' A ' + midR.toFixed(2) + ' ' + midR.toFixed(2) + ' 0 0 1 ' + tp1[0].toFixed(2) + ' ' + tp1[1].toFixed(2),
        style: 'fill:none;stroke:none'
      }, pathDefsParent);

      var titleText = svgEl('text', { class: 'proj-title', 'data-index': i, 'font-size': geom.fontSize.toFixed(1) }, g);
      var textPathEl = svgEl('textPath', { 'href': '#' + pathId, startOffset: '50%', 'text-anchor': 'middle' }, titleText);
      textPathEl.textContent = PROJECTS[i].title;
      projTitleEls.push(titleText);

      // verification: log each title's outermost reach against r_tickInner
      // -12, converted to polar distance from the dial center --
      // "글자 최외곽 반지름이 r_tickInner - 12px 이하인지 콘솔에 출력해
      // 체크." This is the title's GLYPH reach, not a getBBox() reading on
      // the actual curved multi-character title -- that approach was
      // tried first and found to be unreliable: getBBox() on a title once
      // laid out along a tilted textPath returns the union of many
      // DIFFERENTLY-ROTATED individual glyph boxes, which inflates far
      // past the real ink for a wide title at a tilted vertex angle (e.g.
      // "POST SCRIPT" at 72deg measured a bounding height of ~185 for a
      // ~29px font -- confirmed by direct testing, both the inflated
      // numbers themselves and a rendered screenshot showing no actual
      // overlap at the font size that raw check kept rejecting). getBBox
      // is still used, just scoped correctly: measureCapHeightPx (above)
      // reads it off an ISOLATED, un-rotated single reference glyph, which
      // has no such rotation-union inflation to worry about. RB_TITLE_R was
      // already built from this SAME worst-case-font capHeight (see above),
      // so for the worst-case font size reach==midR+capHeight equals exactly
      // r_tickInner-16 -- 4px inside the r_tickInner-12 check below -- and
      // every OTHER (smaller) font size clears with even more room. Always
      // checked as "outward growth" (midR+capHeight) here regardless of
      // which half of the dial vertex i is in, since that's the same worst
      // case RB_TITLE_R itself was picked against. "하나라도 넘으면 글자
      // 크기를 더 줄일 것": the shrink guard below still exists for
      // completeness/future-proofing (e.g. if TITLE_TICK_GAP/
      // TITLE_CLEARANCE_CHECK_GAP ever change relative to each other), even
      // though it cannot trigger today.
      applyTitleClearanceShrink(i, titleText, geom);

      // underline arc -- spans the same ~52deg readable budget (half each
      // side of the vertex), sitting just inside (below) the title's own
      // baseline; this is the hover/selected feedback now that there's no
      // box to invert
      var underlineR = midR - 8;
      var underlineHalf = RB_TITLE_ARC_DEG / 2;
      var up0 = polar(CX, CY, underlineR, vertexAngle - underlineHalf), up1 = polar(CX, CY, underlineR, vertexAngle + underlineHalf);
      var underline = svgEl('path', {
        d: 'M ' + up0[0].toFixed(2) + ' ' + up0[1].toFixed(2) + ' A ' + underlineR.toFixed(2) + ' ' + underlineR.toFixed(2) + ' 0 0 1 ' + up1[0].toFixed(2) + ' ' + up1[1].toFixed(2),
        class: 'proj-underline', 'data-index': i
      }, g);
      projUnderlineEls.push(underline);
      // (the 2deg gap ticks that used to fill the empty space between windows
      // here were removed per spec -- window/vertex-tick/dot/number stay)
    }
  }

  /* ---------- 2c. ring C: orbit / grid graphics ---------- */

  function buildRingC(g) {
    // only the outermost ring (just inside the project arc windows) survives --
    // everything that used to fill the inside of it (inner circles, orbit
    // ellipses, dashed spokes, pentagon/star, intersection dots, arrowheads)
    // was removed per spec, leaving the dial's center empty but for the label.
    // item 1: this circle is the OTHER element coinciding with ring B's own
    // inner-hole edge at the same radius -- both deleted together (see
    // isDialCircleDeleted above), since removing just one left the line
    // visually unchanged while flat.
    if (!isDialCircleDeleted(320)) svgEl('circle', { cx: CX, cy: CY, r: 320, class: 'stroke-sub' }, g);
  }

  /* ---------- 2d. fixed inner panel: circular-slide-rule reference's
     innermost disc, copied in as a non-rotating layer so its text always
     reads upright no matter how far the rotor has turned ---------- */

  var IP_R = 300; // panel radius (320 outer circle minus a 20 margin)
  var IP_TICK_LONG = 12;
  // the small center circle's own radius -- grown from the old bracket
  // ring's 220 up to the scale ring's own inward tick reach (IP_R -
  // IP_TICK_LONG = 288) minus another 12px of clearance = 276 (~25% bigger
  // than 220, and matches "눈금 링 안쪽 끝에서 약 12px 안쪽" exactly)
  var INNER_CIRCLE_R = IP_R - IP_TICK_LONG - 12;

  // ---- layer 2 content: the scale ring itself (baseline + ticks), plus
  // the black band. Segment names/ring title/bracket arrows were all
  // removed per spec -- this ring is now just ticks + the band.
  function buildMidPanel() {
    var g = svgEl('g', { id: 'innerPanel' }, midPanelFixed);

    svgEl('circle', { cx: CX, cy: CY, r: IP_R, class: 'stroke-sub' }, g);

    // scale ticks: every 2deg short(6), every 10deg long(12), pointing inward
    for (var d = 0; d < 360; d += 2) {
      var len = (d % 10 === 0) ? IP_TICK_LONG : 6;
      var p0 = polar(CX, CY, IP_R, d), p1 = polar(CX, CY, IP_R - len, d);
      svgEl('line', {
        x1: p0[0].toFixed(2), y1: p0[1].toFixed(2), x2: p1[0].toFixed(2), y2: p1[1].toFixed(2),
        class: 'tick'
      }, g);
    }

    // (the solid black band that used to sit near the bottom here was
    // removed per spec -- ticks are now the only thing on this ring)
  }

  /* ---------- 3. fixed center (layer 3): bracket ring + arrows, then all the
     center text, then (via buildCenter() right after) the click zone + label ---------- */

  // natural (unscaled) layout constants for the center content block, per
  // the new spec -- title pinned 0.12*INNER_CIRCLE_R above center, every
  // other row flowing downward from it via explicit gaps.
  var CENTER_TITLE_SIZE0 = isMobileBuild ? 66 : 84; // "portfolio 글씨 더 키워" -- was 57/72
  var CENTER_SUBTITLE_SIZE0 = isMobileBuild ? 16 : 21; // "밑에 문장... 크기좀 줄여" -- was 20/26
  var CENTER_META_SIZE0 = isMobileBuild ? 16 : 20;
  var CENTER_NAME_SIZE0 = isMobileBuild ? 13 : 16;
  var CENTER_TITLE_OFFSET0 = 0.16 * INNER_CIRCLE_R; // above center -- nudged up a little from 0.12 per feedback
  var CENTER_SUBTITLE_GAP0 = 20, CENTER_GROUP_GAP0 = 70, CENTER_NAME_GAP0 = 6;

  // lays out all 5 rows at a given uniform scale -- called once at scale=1
  // to measure the natural extent, then again at the derived textScale to
  // get the actual final positions (same "measure unscaled, shrink if it
  // would overflow the circle, redo scaled" pattern this file has always
  // used for this text block).
  function layoutCenterContent(scale) {
    var titleSize = CENTER_TITLE_SIZE0 * scale;
    var subtitleSize = CENTER_SUBTITLE_SIZE0 * scale;
    var metaSize = CENTER_META_SIZE0 * scale;
    var nameSize = CENTER_NAME_SIZE0 * scale;
    var titleY = CY - CENTER_TITLE_OFFSET0 * scale;
    var subtitleY = titleY + titleSize * 0.55 + CENTER_SUBTITLE_GAP0 * scale + subtitleSize * 0.5;
    var metaY = subtitleY + subtitleSize * 0.5 + CENTER_GROUP_GAP0 * scale + metaSize * 0.5;
    var nameY = metaY + metaSize * 0.5 + CENTER_NAME_GAP0 * scale + nameSize * 0.5;
    return {
      titleY: titleY, titleSize: titleSize,
      subtitleY: subtitleY, subtitleSize: subtitleSize,
      metaY: metaY, metaSize: metaSize,
      nameY: nameY, nameSize: nameSize
    };
  }

  // the exact title/subtitle position+size version B's own fixed text reuses
  // below (see CENTER VERSION B) -- stored here, once, rather than
  // recomputed from scratch a second time, so the two versions can never
  // silently drift apart from each other.
  var centerContentLayout = null;

  function buildCenterContent() {
    var g = svgEl('g', { id: 'centerContent' }, centerFixed);

    var natural = layoutCenterContent(1);
    var topExtent = Math.abs(natural.titleY - CY) + natural.titleSize * 0.5;
    var bottomExtent = Math.abs(natural.nameY - CY) + natural.nameSize * 0.5;
    var neededExtent = Math.max(topExtent, bottomExtent);
    var textScale = neededExtent > INNER_CIRCLE_R ? INNER_CIRCLE_R / neededExtent : 1;
    var L = layoutCenterContent(textScale);
    centerContentLayout = L;

    var rows = [
      { y: L.titleY, size: L.titleSize, cls: 'inner-title', text: CENTER_TITLE },
      { y: L.subtitleY, size: L.subtitleSize, cls: 'inner-subtitle', text: CENTER_SUBTITLE },
      { y: L.metaY, size: L.metaSize, cls: 'inner-meta', text: CENTER_META },
      { y: L.nameY, size: L.nameSize, cls: 'inner-name', text: CENTER_NAME }
    ];
    rows.forEach(function (row) {
      var t = svgEl('text', {
        x: CX, y: row.y.toFixed(1), class: row.cls,
        'font-size': row.size.toFixed(2), 'text-anchor': 'middle', 'dominant-baseline': 'middle'
      }, g);
      t.textContent = row.text;
    });
  }

  var CENTER_HIT_R = 60; // invisible click/tap zone, unchanged -- no center click action is currently wired up, but the zone itself is left in place

  function buildCenter() {
    svgEl('circle', { cx: CX, cy: CY, r: CENTER_HIT_R, id: 'centerHit', fill: 'transparent' }, centerFixed);
  }

  /* ---------- back face: CD-label reference layout, concentric arcs only
     (no Archimedean spiral) -- its own flat disc, entirely separate from the
     3 explode layers, so it needs no donut-punch background of its own ---------- */

  var BACK_R = BEZEL_OUTER1; // same visual radius as the front dial's own outer edge
  var BACK_GREY_OUTER_R = 0.36 * BACK_R;
  var BACK_GREY_INNER_R = 0.15 * BACK_R;

  // builds one invisible arc path (clockwise a0->a1, or its reverse) plus the
  // <text>/<textPath> that rides it -- the one shared primitive every back-
  // face arc item below is built from.
  function buildBackArcText(parent, defsParent, idBase, r, a0, a1, reverse, className, content, fontSizeOverride) {
    var d = clockwiseArcPath(CX, CY, r, a0, a1, reverse);
    svgEl('path', { id: idBase, d: d, style: 'fill:none;stroke:none' }, defsParent);
    var t = svgEl('text', { class: className }, parent);
    if (fontSizeOverride != null) t.setAttribute('font-size', fontSizeOverride.toFixed(2));
    var tp = svgEl('textPath', { href: '#' + idBase, startOffset: '50%', 'text-anchor': 'middle' }, t);
    tp.textContent = content;
    return t;
  }

  function buildBackFace() {
    var g = backFixed;
    var defs = svgEl('defs', null, g);

    // color-inversion: the paper-fill backing circle is gone entirely, and
    // the center grey donut ("가운데 회색 도넛") is now just its own two
    // border circles (outer, hole) instead of a filled ring -- "채움 없이
    // 흰 테두리 원 2개로."
    svgEl('circle', { cx: CX, cy: CY, r: BACK_GREY_OUTER_R, class: 'stroke-main' }, g);
    svgEl('circle', { cx: CX, cy: CY, r: BACK_GREY_INNER_R, class: 'stroke-main' }, g);
    svgEl('circle', { cx: CX, cy: CY, r: BACK_R, class: 'stroke-main' }, g);

    // 1. main title, 3 lines, outer -> inner. Naive (uncorrected) arc
    // direction everywhere here -- a CD label's radial text is conventionally
    // "upright" relative to OUTWARD, not relative to the viewer, so letting
    // glyph-up point away from center all the way around is the correct,
    // intentional look, not a bug (unlike the dial-front segment names, which
    // DO want viewer-upright reading since those sit flat and still).
    var titleSpecs = [
      { r: 0.86 * BACK_R, a0: 300, a1: 170 },
      { r: 0.77 * BACK_R, a0: 300, a1: 95 },
      { r: 0.68 * BACK_R, a0: 305, a1: 20 }
    ];
    titleSpecs.forEach(function (spec, i) {
      var span = normalizeDeg(spec.a1 - spec.a0); if (span === 0) span = 360;
      var arcLen = deg2rad(span) * spec.r;
      var text = BACK_TEXT.titleLines[i];
      var fs = fitArcFontSize(text, arcLen, { base: 28, min: 15, italic: true, fillFrac: 0.94 });
      buildBackArcText(g, defs, 'backTitleArc' + i, spec.r, spec.a0, spec.a1, false, 'back-title', text, fs);
    });

    // 2. number block near 293deg/0.80R -- label/number/label as 3 short
    // point-texts a few degrees apart along the same radius, each
    // individually radial-rotated (same rotate(d,x,y) technique as the
    // bezel/ring-A numbers) so the stack reads as one unit tilted to follow
    // the arc, without needing a true curved textPath for such short labels.
    var numBaseAngle = 293, numR = 0.80 * BACK_R;
    [
      { d: numBaseAngle - 7, text: BACK_TEXT.numberLabelBefore, cls: 'back-num-label' },
      { d: numBaseAngle, text: BACK_TEXT.number, cls: 'back-num' },
      { d: numBaseAngle + 9, text: BACK_TEXT.numberLabelAfter, cls: 'back-num-label' }
    ].forEach(function (item) {
      var p = polar(CX, CY, numR, item.d);
      var t = svgEl('text', {
        x: p[0].toFixed(2), y: p[1].toFixed(2), class: item.cls,
        'text-anchor': 'middle', 'dominant-baseline': 'middle',
        transform: 'rotate(' + item.d + ' ' + p[0].toFixed(2) + ' ' + p[1].toFixed(2) + ')'
      }, g);
      t.textContent = item.text;
    });

    // 3. name ("upper-right down to lower-right") + its small label just
    // before it -- naive direction, which is already consistent with that
    // description (not past the point of looking upside-down yet)
    var nameR = 0.60 * BACK_R, nameA0 = 30, nameA1 = 140;
    buildBackArcText(g, defs, 'backNameLabelArc', nameR, nameA0 - 16, nameA0 - 4, false, 'back-num-label', BACK_TEXT.nameLabel);
    buildBackArcText(g, defs, 'backNameArc', nameR, nameA0, nameA1, false, 'back-name', BACK_TEXT.name);

    // 4. small inner-arc texts
    var ia0R = 0.50 * BACK_R;
    buildBackArcText(g, defs, 'backInnerArc0', ia0R, 290, 350, false, 'back-inner-arc', BACK_TEXT.innerArcs[0]);

    var ia1R = 0.46 * BACK_R;
    // explicitly must read normally/outward despite sitting low enough (down
    // to a1=150) that the naive direction would otherwise turn it upside-down
    buildBackArcText(g, defs, 'backInnerArc1', ia1R, 60, 150, true, 'back-inner-arc', BACK_TEXT.innerArcs[1]);
    // deliberately left upside-down/reversed (naive, uncorrected) -- the one
    // spot the spec calls for the "wrong" reading on purpose
    buildBackArcText(g, defs, 'backInnerArc2', ia1R, 170, 230, false, 'back-inner-arc', BACK_TEXT.innerArcs[2]);

    // 5. 4 small edge texts, just inside the border -- plain point-texts
    // rotated radially (same rotate(d,x,y) technique as the bezel/ring-A
    // numbers), which alone produces the described horizontal / vertical-
    // reading-up / vertical-reading-down / flipped variety with no per-item
    // special-casing at all
    var edgeR = 0.94 * BACK_R;
    var edgeAngles = [30, 285, 105, 215];
    edgeAngles.forEach(function (d, i) {
      var p = polar(CX, CY, edgeR, d);
      var t = svgEl('text', {
        x: p[0].toFixed(2), y: p[1].toFixed(2), class: 'back-edge',
        'text-anchor': 'middle', 'dominant-baseline': 'middle',
        transform: 'rotate(' + d + ' ' + p[0].toFixed(2) + ' ' + p[1].toFixed(2) + ')'
      }, g);
      t.textContent = BACK_TEXT.edgeTexts[i];
    });
  }

  /* ---------- per-layer background -- color-inversion removed the fill
     entirely ("원판 면 채움... 전부 삭제 -> 투명", the black page background
     shows through); only a donut layer's INNER hole edge still needs its
     own stroke here (a non-donut layer's outer boundary is always already
     drawn by some OTHER graphic on the same layer -- layer1's outer=bezel's
     own circles, layer2's outer=ringC's own circle, layer3's inner-hole IS
     the center plate's own outer edge -- so there's nothing left for this
     function to draw for a non-donut layer at all). ---------- */

  function buildLayerBg(container, outerR, innerR) {
    // item 1: ring B's own inner-hole edge (innerR=320) is the other of the
    // 2 deleted circles -- see isDialCircleDeleted above.
    if (innerR != null && !isDialCircleDeleted(innerR)) {
      svgEl('circle', { cx: CX, cy: CY, r: innerR, class: 'stroke-main' }, container);
    }
  }

  // 3 new line-art-only plates, hidden entirely while flat (opacity 0,
  // driven purely by explode progress -- see applyExplodeTransforms), no
  // background fill of their own at all.
  function buildHiddenPlateA(g) {
    var r = 0.35 * D_UNIT / 2; // "지름 0.35D"
    svgEl('circle', { cx: CX, cy: CY, r: r, class: 'stroke-sub' }, g);
    for (var d = 0; d < 360; d += 15) { // "안쪽 15° 간격 짧은 눈금 24개"
      var p0 = polar(CX, CY, r, d), p1 = polar(CX, CY, r - 10, d);
      svgEl('line', { x1: p0[0].toFixed(2), y1: p0[1].toFixed(2), x2: p1[0].toFixed(2), y2: p1[1].toFixed(2), class: 'tick' }, g);
    }
  }
  // hidden plate B (the dashed circle) was deleted entirely per item 4 --
  // buildHiddenPlateB and its call are gone; #hiddenBFixed/#layerGroupHiddenB
  // stay as orphaned, unpopulated DOM elements (same precedent as the
  // earlier removed #guideLines/#centerAxis), never referenced by JS again.
  function buildHiddenPlateC(g) {
    var r = 0.42 * D_UNIT / 2; // "지름 0.42D 이중 원"
    svgEl('circle', { cx: CX, cy: CY, r: r, class: 'stroke-sub' }, g);
    svgEl('circle', { cx: CX, cy: CY, r: r - 15, class: 'stroke-sub' }, g);
    for (var i = 0; i < N; i++) { // "5개 프로젝트 방향(72° 간격)에 작은 점"
      var p = polar(CX, CY, r - 7, i * PROJECT_STEP);
      svgEl('circle', { cx: p[0].toFixed(2), cy: p[1].toFixed(2), r: 3, class: 'dot' }, g);
    }
  }

  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function setBorderCircle(id, r, suffix) {
    var el = document.getElementById('border' + cap(id) + suffix);
    el.setAttribute('cx', CX); el.setAttribute('cy', CY); el.setAttribute('r', r);
  }

  /* ---------- item 1: every CIRCLE-shaped stroke in the flat version-A dial
     (ticks/dots/text excluded -- "원 선" only), printed to the console in
     radius order BEFORE any deletion, so the two removed below are picked
     from a visible, honest list rather than guessed from memory. Two
     entries land on the SAME radius (320) -- ring B's own donut inner-hole
     edge and ring C's own independent boundary circle -- a pre-existing
     redundancy in how this file is built (they only coincide while FLAT;
     once exploded the two plates separate in Z and these become two
     visibly different rings on two different layers). Picking "the 3rd
     circle from inside" by RADIUS (not by raw list position) and removing
     every entry at that radius is deliberate: removing only one of the two
     would leave the other still drawing the exact same line, making the
     deletion invisible while flat. This is scoped to the ORIGINAL dial
     graphics only, entirely separate from the exploded-state plate-border
     rule (item 4, an unrelated overlay) -- that stays untouched. ---------- */
  var DIAL_STROKE_CIRCLES = [
    { plate: 'bezel', desc: 'bezel outer rim (outer of the bezel double ring)', radius: BEZEL_OUTER1 },
    { plate: 'bezel', desc: 'bezel inner rim (inner of the bezel double ring)', radius: BEZEL_OUTER2 },
    { plate: 'bezel', desc: "bezel's own inner-hole edge (== ring B's outer boundary)", radius: 420 },
    { plate: 'ringB', desc: "ring B's own inner-hole edge (== ring C's outer boundary)", radius: 320 },
    { plate: 'ringC', desc: "ring C's own boundary circle (coincides with the ring B line above while flat)", radius: 320 },
    { plate: 'mid', desc: "mid panel's own scale-ring baseline", radius: IP_R },
    { plate: 'mid', desc: "mid panel's own inner-hole edge (== text plate's outer boundary)", radius: 276 }
  ];
  var dialCirclesByRadius = DIAL_STROKE_CIRCLES.slice().sort(function (a, b) { return a.radius - b.radius; });
  console.log('[dial circles, inside -> out]');
  dialCirclesByRadius.forEach(function (c, i) {
    console.log('  ' + (i + 1) + '. r=' + c.radius + '  (' + c.plate + ') ' + c.desc);
  });
  // outermost (last in ascending order) + 3rd from inside -- "가장 바깥쪽
  // 원 1개... 안쪽에서부터 3번째 원 1개"
  var DIAL_DELETE_RADII = [
    dialCirclesByRadius[dialCirclesByRadius.length - 1].radius,
    dialCirclesByRadius[2].radius
  ];
  console.log('[dial circles] deleting radius ' + DIAL_DELETE_RADII.join(' and '));
  function isDialCircleDeleted(radius) { return DIAL_DELETE_RADII.indexOf(radius) >= 0; }

  function build() {
    // 5 "real" plates (visible when flat, unchanged pixel-for-pixel) --
    // each now its own SVG layer-group instead of 3 combined ones, split
    // exactly at the content's own existing natural boundaries so nothing
    // about the flat rendering itself changes.
    buildLayerBg(layerBezelBg, 494, 420);
    buildBezel();
    buildRingA(ringAFixed);

    buildLayerBg(layerRingBBg, 420, 320);
    buildRingB(ringBFixed);

    buildLayerBg(layerMidBg, 300, 276);
    buildMidPanel();

    buildLayerBg(layerRingCBg, 320, null);
    buildRingC(ringCFixed);

    buildLayerBg(layerTextBg, 276, null);
    buildCenterContent();
    buildCenter();

    // hidden plates -- line art only, no background fill, invisible
    // except while exploded (item 3) -- hidden plate B deleted (item 4).
    buildHiddenPlateA(hiddenAFixed);
    buildHiddenPlateC(hiddenCFixed);

    // plate border circles (item 4) -- outer for every plate, inner too
    // for the 3 donut plates -- geometry pulled straight from
    // EXPLODE_PLATES so this can never drift out of sync with the z-table.
    EXPLODE_PLATES.forEach(function (p) {
      setBorderCircle(p.id, p.outerR, 'Outer');
      if (p.donut) setBorderCircle(p.id, p.innerR, 'Inner');
    });

    buildBackFace();
  }
  build();

  /* ---------- outer-ring drag-to-rotate (bezel + ring A + ring B only;
     ring C/mid/center and the center text never move) --------------------
     ringRotationDeg is the one persistent state value -- applied via a
     plain SVG `transform="rotate(deg cx cy)"` directly on the three
     content groups (none of them has any other transform, confirmed by
     grep, so this never fights the explode animation which only ever
     transforms their parent .layer-group divs). Since #world's own camera
     transform is the only thing that changes for the scroll-out overview,
     and these three groups+their rotation state are untouched by that,
     the rotated angle automatically stays visible (just smaller) in the
     overview too -- no extra code needed for that requirement. ---------- */
  var ringRotationDeg = 0;
  function applyRingRotation() {
    var t = 'rotate(' + ringRotationDeg.toFixed(3) + ' ' + CX + ' ' + CY + ')';
    bezelFixed.setAttribute('transform', t);
    ringAFixed.setAttribute('transform', t);
    ringBFixed.setAttribute('transform', t);
  }
  applyRingRotation();

  /* ============================================================
     WORLD: the center dial + 6 surrounding "satellite" circles, one per
     project, all living in a single shared coordinate plane (world-space
     units == the same 1000-unit scale as the dial's own SVG viewBox). The
     camera (see CAMERA below) is the only thing that ever moves -- every
     circle's own position/size in world-space is fixed forever, set once
     here at build time.
     ============================================================ */

  var worldEl = document.getElementById('world');
  var satellitesContainer = document.getElementById('satellites');

  // SAT_DIST_FINAL is the permanent world-space center-to-center distance
  // every satellite sits at forever, index-aligned with PROJECTS and NEVER
  // touched again once build() runs -- per the camera-based navigation
  // rework, this is now DELIBERATELY the exact same value as SAT_DIST_INTRO
  // ("중심 거리 r = 1.15D... 인트로에서 갈라졌을 때 모습 그대로"): the close,
  // tight spacing the intro's own separation stage already ends on IS the
  // permanent layout now, not a wider "idle" spacing the intro used to zoom
  // out to. The only thing that still moves after build() is the CAMERA
  // (#world's own translate/rotate/scale) -- see the CAMERA section below.
  var SAT_DIST_FINAL = SAT_DIST_INTRO;
  var SAT_POS = []; // world-space {x,y} of each satellite at rest (SAT_DIST_FINAL), index-aligned with PROJECTS
  var satEls = [];

  // satContentEls[i] is the TEXT wrapper only -- .sat-circle itself (the
  // border+background "face") is never touched by the intro's content-
  // fade anymore, see the ROTATION REVEAL section below for why that split
  // matters (keeps the face a constant #F2F1EC throughout, instead of the
  // whole circle -- face included -- fading in via one shared opacity).
  var satContentEls = [];
  // name overlaid on the cover photo (inside .sat-circle, so it gets
  // clipped/tilts with the circle like the photo does) and period/field
  // the cover photo's own wrapper -- NOT pre-rotated per-project angle
  // anymore ("기존에 각 원 각도만큼 미리 돌려 두던 회전값은 삭제"). Instead,
  // `frame()` sets this wrapper's rotation to the AMBIENT camera's own
  // `rot` (not its negative) every single frame, for every satellite, in
  // every phase -- composed with #world's own `rotate(-rot)`, the two
  // cancel to net zero, so the photo always reads screen-upright no matter
  // where the camera is pointed or how it's moving ("항상 화면 기준
  // 정방향"). `.satellite` itself still never rotates (it's the real
  // click-hit box, positioned in world-space by SAT_POS).
  var satRotWrapEls = [];

  function buildSatellites() {
    for (var i = 0; i < N; i++) {
      var p = polar(0, 0, SAT_DIST_FINAL, i * PROJECT_STEP);
      SAT_POS.push({ x: p[0], y: p[1] });

      var div = document.createElement('div');
      div.className = 'satellite';
      div.setAttribute('data-index', i);
      div.style.left = (p[0] - 500) + 'px';
      div.style.top = (p[1] - 500) + 'px';

      var rotWrap = document.createElement('div');
      rotWrap.className = 'sat-rotate';
      div.appendChild(rotWrap);

      var circle = document.createElement('div');
      circle.className = 'sat-circle';

      // "주위 원들이 가운데 원이랑 똑같이 흰 선에... 프로젝트 이름... 호버링
      // 하면 썸네일로 원판이 빙글 도는 것처럼" -- a 3D flip card, same
      // perspective/backface-visibility/pre-rotated-back-face technique as
      // the dial's own front/back flip (see .flip-stage/.back-face). Front
      // face = name + white border (dial-style), back face = the cover
      // photo. Which one is actually FACING the viewer is controlled
      // entirely by .sat-flip's own rotateY, which defaults to 180deg
      // (photo showing) everywhere except "resting in overview" -- see
      // .overview-resting in style.css and enterOverviewFromDial/
      // leaveOverviewToDial/the hover handlers further down, which are the
      // only things that ever toggle that one class.
      var flip = document.createElement('div');
      flip.className = 'sat-flip';

      var nameFace = document.createElement('div');
      nameFace.className = 'sat-face sat-face-name';
      var nameFaceText = document.createElement('div');
      nameFaceText.className = 'sat-face-name-text';
      nameFaceText.textContent = PROJECTS[i].title;
      nameFace.appendChild(nameFaceText);
      if (PROJECTS[i].period) { // "날짜를... 원 안에 이미 써져있는 제목 밑에" -- same face, right under the title; "빈 값이면 표시 안 함" still applies
        var nameFacePeriod = document.createElement('div');
        nameFacePeriod.className = 'sat-face-period-text';
        nameFacePeriod.textContent = PROJECTS[i].period;
        nameFace.appendChild(nameFacePeriod);
      }

      var photoFace = document.createElement('div');
      photoFace.className = 'sat-face sat-face-photo';
      // optional full-bleed cover photo, filling the circle completely
      // (object-fit:cover + .sat-face-photo's own overflow:hidden clip it
      // to the circular shape). A project with no cover (e.g. MATERIAL
      // STUDY) just leaves this face empty -- the plain dial-style face
      // underneath (border + paper background) still shows either way.
      if (PROJECTS[i].cover) {
        var cover = document.createElement('img');
        cover.className = 'sat-cover';
        cover.src = PROJECTS[i].cover;
        cover.alt = '';
        photoFace.appendChild(cover);
      }

      flip.appendChild(nameFace);
      flip.appendChild(photoFace);
      circle.appendChild(flip);

      var content = document.createElement('div');
      content.className = 'sat-content';

      // top -> bottom, per spec: number, title (dial font, centered),
      // period + category (placeholder), "VIEW PROJECT ->"
      var num = document.createElement('div');
      num.className = 'sat-num';
      num.textContent = ('0' + (i + 1)).slice(-2);

      var name = document.createElement('div');
      name.className = 'sat-name';
      name.textContent = PROJECTS[i].title;

      var period = document.createElement('div');
      period.className = 'sat-period';
      period.textContent = PROJECTS[i].period;

      var category = document.createElement('div');
      category.className = 'sat-category';
      category.textContent = PROJECTS[i].category;

      var view = document.createElement('div');
      view.className = 'sat-view';
      view.textContent = 'VIEW PROJECT →';

      content.appendChild(num); content.appendChild(name);
      content.appendChild(period); content.appendChild(category); content.appendChild(view);
      // this generic "dial-era" content block stays text-free (never
      // attached) -- only the center dial shows text while idle-center.
      // `content` is still built and still pushed into satContentEls below
      // (keeping it index-aligned with every other satellite, for
      // getSatContentOpacity/the intro's own fade logic), it's just never
      // actually attached to the DOM.

      rotWrap.appendChild(circle);

      satellitesContainer.appendChild(div);
      satEls.push(div);
      satContentEls.push(content);
      satRotWrapEls.push(rotWrap);
    }
  }
  buildSatellites();

  // moves a satellite's REAL div to an arbitrary (dist,angle) -- used only
  // during the intro's own orbit/separation/spread stages (6 and 7); at
  // every other time satellite position is fixed forever at SAT_POS[i]
  // (set once above) and only the camera itself ever moves, per this file's
  // established world/camera architecture.
  function setSatellitePosition(i, dist, angleDeg) {
    var p = polar(0, 0, dist, angleDeg);
    satEls[i].style.left = (p[0] - 500) + 'px';
    satEls[i].style.top = (p[1] - 500) + 'px';
  }

  /* ============================================================
     THEME: removed entirely per spec -- the page background is now a
     permanent #0B0B0B (--page-bg) that never brightens, and the dial/
     satellite faces are a permanent off-white/#111 (--ink/--paper), so
     there is nothing left to crossfade. (Previously this section animated
     --ink/--paper from dark to light as the intro zoomed in.)
     ============================================================ */

  /* ============================================================
     INTERACTION STATE
     ============================================================ */

  var dialStage = document.getElementById('dialStage');
  var flipStage = document.getElementById('flipStage');
  var backFace = document.getElementById('backFace');
  var explodeScene = document.getElementById('explodeScene');
  var layerGroupEls = {}; // plate id -> its .layer-group div, for translateZ/hover-dim
  var hiddenPlateContentEls = { hiddenA: hiddenAFixed, hiddenC: hiddenCFixed };
  var plateBorderEls = {}; // plate id -> {outer, inner|null}
  EXPLODE_PLATES.forEach(function (p) {
    layerGroupEls[p.id] = document.getElementById('layerGroup' + cap(p.id));
    plateBorderEls[p.id] = {
      outer: document.getElementById('border' + cap(p.id) + 'Outer'),
      inner: p.donut ? document.getElementById('border' + cap(p.id) + 'Inner') : null
    };
  });
  var cameraViewport = document.getElementById('cameraViewport');

  // all on-screen text outside the sphere/dial faces was removed per
  // explicit request (corner metas, the hover/wheel readout counter, the
  // scroll hint) -- rather than hunting down and deleting every scattered
  // call site that writes to these (several sit deep in the camera/wheel
  // logic, which stays untouched), each is now a harmless no-op sink: every
  // existing `.textContent = ...`/`.classList.*` call against them still
  // runs exactly as before, it just has nothing left to actually display.
  function makeTextSink() {
    var sink = { classList: { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } } };
    Object.defineProperty(sink, 'textContent', { get: function () { return ''; }, set: function () {} });
    return sink;
  }
  var angleReadout = makeTextSink();
  var selectReadout = makeTextSink();
  var scrollHint = makeTextSink();

  /* ---------- camera: a single translate+scale on #world, computed fresh
     every frame from whichever world-space point it's currently centered
     on (dial center, a satellite, or a live move between two points) ---------- */

  function idleDialPx() { return Math.min(0.99 * innerWidth, 0.98 * innerHeight); } // "원들이 있는 영역 자체를 화면에 거의 꽉차게" -- was 0.94/0.92, before that 0.88/0.86

  // 'intro' | 'idle-center' | 'entering-wheel' | 'wheel' | 'leaving-wheel'
  // -- the old 'moving-to-sat'/'idle-sat'/'moving-to-center'/
  // 'moving-to-neighbor' states (and the camera-move machinery that drove
  // them) are gone entirely, replaced by the wheel system below.
  var globalPhase = 'intro';
  var camTargetX = 0, camTargetY = 0; // world point the camera rests on while idle-center (unused by the wheel phases, which freeze the camera at a flat identity -- see currentCameraFrame)

  /* ---------- additional easing curves needed for the new entry/wheel
     motion (none of this project's existing curves matched these shapes). ---------- */
  function easeInCubic(x) { return x * x * x; }
  // fast start, slow/smooth arrival -- "처음엔 빠르게 출발, 끝날 때쯔 느려지며
  // 부드럽게 도착" -- the one easing curve every camera move in the CAMERA
  // section below now shares (dial<->project, project<->project, dial<->overview).
  function easeOutQuart(x) { return 1 - Math.pow(1 - x, 4); }
  // a MUCH smaller overshoot than the standard easeOutBack (which is
  // deliberately calibrated to exactly 10%) -- this formula's overshoot
  // scales linearly with c1, so c1=0.3 gives ~1.8%, comfortably inside the
  // spec's "오버슈트 2% 이내" ask.
  function easeOutBackMild(x) {
    var c1 = 0.3, c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }

  /* ============================================================
     CAMERA: project navigation is now "the circles never move, only the
     camera moves" -- REPLACES the previous flat screen-pixel carousel
     entirely (which faked motion by overriding each satellite's transform
     directly, layered on a frozen ambient camera). Every satellite's real
     world position is fixed forever at SAT_POS[i] (set once in
     buildSatellites, never touched again); the three "camera viewpoints"
     below (dial / overview / a given project) are just {x,y,rot,s} values
     fed into the SAME #world transform frame() already builds for
     idle-center/intro -- see currentCameraFrame's dispatch further down,
     which now also handles 'entering-wheel'/'wheel'/'leaving-wheel' through
     this one shared mechanism instead of a separate screen-pixel system.
     ============================================================ */

  // viewpoint 1, "다이얼 화면": centered on the dial, unrotated, at the
  // dial's own idle on-screen size -- identical to idle-center's own
  // camera (see currentCameraFrame's final fallback branch). dialScale/
  // extraPush (see the "overview" constants below) are both neutral here --
  // the dial is its normal size and satellites sit at their normal push.
  function dialCamera() { return { x: 0, y: 0, rot: 0, s: idleDialPx() / D_UNIT, dialScale: 1, extraPush: 0 }; }

  // "가운데 원은 둘레 원보다 약 1.15배 크게" (dialScale) / "둘레 원 사이 최소
  // 간격 = 둘레 원 지름의 6%" (extraPush, solved so the gap between the
  // enlarged dial's edge and a satellite's edge is exactly that minimum --
  // at this ratio the satellites' own normal SAT_DIST_FINAL already clears
  // more than 6%, so this actually pulls them slightly INWARD, tightening
  // the whole bundle so it can fill more of the screen). Both are carried
  // as plain fields on the camera object so they ride the exact same
  // lerpCamera/tickCameraMove tween as x/y/rot/s (dial<->overview already
  // shares one easeOutQuart move; this piggybacks on it instead of running
  // a second, separately-timed animation).
  var DIAL_OVERVIEW_SCALE = 1.15;
  var OVERVIEW_MIN_GAP = 0.06 * D_UNIT; // "둘레 원 지름의 6%"
  var OVERVIEW_EXTRA_PUSH = (D_UNIT / 2) + (D_UNIT / 2) * DIAL_OVERVIEW_SCALE + OVERVIEW_MIN_GAP - SAT_DIST_FINAL;

  // viewpoint 2, "전체 보기 (ALL WORKS)": still centered on the dial/unrotated,
  // zoomed so the whole dial+satellite bundle's own true bounding box (every
  // circle's own far edge, dial included, NOT just a circumscribed-circle
  // approximation) fits the viewport -- height basis at ~94% of the
  // viewport's height, unless that would push the bundle's WIDTH past 94%
  // of the viewport's width, in which case width basis wins instead (taking
  // the smaller of the two resulting scales is exactly that rule). Computed
  // generically over however many satellites there actually are (not
  // hardcoded to a pentagon), so it keeps working if N ever changes. Reached
  // only via scroll from the dial, as its own resting phase ('overview') --
  // NOT a waypoint inside the dial<->project move anymore (that move no
  // longer zooms at all, see viewpoint 3).
  function overviewCamera() {
    var dialReach = (D_UNIT / 2) * DIAL_OVERVIEW_SCALE;
    var satReach = D_UNIT / 2;
    var satDist = SAT_DIST_FINAL + OVERVIEW_EXTRA_PUSH;
    var minX = -dialReach, maxX = dialReach, minY = -dialReach, maxY = dialReach;
    for (var i = 0; i < N; i++) {
      var ang = deg2rad(i * PROJECT_STEP);
      var cx = satDist * Math.sin(ang), cy = -satDist * Math.cos(ang);
      minX = Math.min(minX, cx - satReach); maxX = Math.max(maxX, cx + satReach);
      minY = Math.min(minY, cy - satReach); maxY = Math.max(maxY, cy + satReach);
    }
    var sH = 0.94 * innerHeight / (maxY - minY);
    var sW = 0.94 * innerWidth / (maxX - minX);
    return { x: 0, y: 0, rot: 0, s: Math.min(sH, sW), dialScale: DIAL_OVERVIEW_SCALE, extraPush: OVERVIEW_EXTRA_PUSH };
  }

  // viewpoint 3, "프로젝트 화면": centered on satellite i, rotated to match
  // its own pre-rotated content (see buildSatellites) so that content reads
  // upright -- scale is now the EXACT SAME as the dial's own idle size
  // ("프로젝트 화면의 확대값을 다이얼 화면과 똑같이 맞춤"), not a separate zoomed-in
  // value, so moving from the dial to a project never changes the camera's
  // zoom level at all, only its position/rotation.
  function projectScale() { return idleDialPx() / D_UNIT; }
  // + ringRotationDeg: a project's title can now sit anywhere on the
  // rotated/snapped ring, not just its own original i*PROJECT_STEP slot --
  // the project-view camera (position AND rotation) must target wherever
  // it CURRENTLY is, not its pre-rotation position, or the transition flies
  // off toward the wrong spot (exactly the bug this fixes). SAT_POS[i]
  // itself stays untouched/unrotated (it's the deep navigation anchor other
  // code still reads), so the camera's (x,y) target is now computed fresh
  // from the rotated angle instead of reading that fixed point directly.
  function projectAngle(i) { return i * PROJECT_STEP + ringRotationDeg; }
  function projectCamera(i) {
    var p = polar(0, 0, SAT_DIST_FINAL, projectAngle(i));
    return { x: p[0], y: p[1], rot: projectAngle(i), s: projectScale(), dialScale: 1, extraPush: 0 };
  }

  // straight per-field interpolation between two camera states -- rotation
  // always takes the shortest direction (shortestDelta), exactly like every
  // other angle interpolation in this file.
  function lerpCamera(a, b, e) {
    return {
      x: lerp(a.x, b.x, e), y: lerp(a.y, b.y, e), s: lerp(a.s, b.s, e),
      rot: a.rot + shortestDelta(a.rot, b.rot) * e,
      dialScale: lerp(a.dialScale, b.dialScale, e),
      extraPush: lerp(a.extraPush, b.extraPush, e)
    };
  }

  /* ---------- generic one-shot camera move, reused by EVERY transition in
     this file (dial<->project, dial<->overview, overview->project) -- each
     trigger just supplies its own {fromCam,toCam,dur} and an onDone
     callback; the easing is always easeOutQuart, per spec ("같은
     easeOutQuart로 통일"). This replaces the old two-stage, dial-drop-
     specific wheelEntryFrame/applyEntryExitDomFrame machinery entirely --
     the dial itself needs no special per-transition handling anymore
     (point 1: "다이얼 원은 따로 아래로 빠지거나 페이드아웃시키지 말고 월드에
     그대로 둠"), so there is nothing left to do here but move the camera. ---------- */
  var camMoveMode = 'idle'; // 'idle' | 'animating'
  var camMoveStart = 0, camMoveFromCam = null, camMoveToCam = null, camMoveDur = 1000;
  var camMoveOnDone = null;

  function startCameraMove(fromCam, toCam, dur, onDone) {
    camMoveMode = 'animating';
    camMoveStart = performance.now();
    camMoveFromCam = fromCam; camMoveToCam = toCam;
    camMoveDur = dur;
    camMoveOnDone = onDone;
  }
  function tickCameraMove(now) {
    var t = clamp01((now - camMoveStart) / camMoveDur);
    var cam = lerpCamera(camMoveFromCam, camMoveToCam, easeOutQuart(t));
    if (t >= 1) {
      camMoveMode = 'idle';
      var cb = camMoveOnDone; camMoveOnDone = null;
      if (cb) cb();
    }
    return cam;
  }

  /* ---------- satellite "push": a per-satellite radial offset, added on
     top of each satellite's own permanent SAT_POS (never itself touched --
     this is a purely additive local transform, same established pattern as
     every other local override in this file). amt=0 is "in place" (visible,
     normal position); amt=PUSH_MAX (2.5) is pushed far enough along its own
     outward direction to be off-screen. REPLACES opacity-based hiding for
     satellites at the dial screen entirely -- satellites are now ALWAYS
     opacity 1 ("원은... opacity 1"); whether they're actually visible is
     purely a function of where this push puts them. ---------- */
  var PUSH_MAX = 2.5;
  // extraWorldUnits: an additional flat radial offset (world units, NOT a
  // multiple of SAT_DIST_FINAL like `amt` is) layered on top of the normal
  // amt-based push -- used for the overview-only "+0.15D 더 밀어냄" so the
  // enlarged dial and the satellites never overlap (see OVERVIEW_EXTRA_PUSH).
  // Reads `ringRotationDeg` directly (added for outer-ring rotate-snap): a
  // satellite's rendered position is now always the ring's CURRENT rotated
  // angle, not its own fixed SAT_POS angle -- needed not just for the
  // overview (item 2 of that feature) but for the dial<->project transition
  // too (entering/leaving wheel), so the satellite visually grows in from/
  // shrinks back to wherever its title actually sits, matching the camera's
  // own now-rotated target (see projectAngle/projectCamera). Reduces to the
  // exact original formula when ringRotationDeg is 0. SAT_POS itself (the
  // base position) and the deep camPhi navigation stay untouched -- only
  // this render-time additive offset is affected.
  function pushVectorFor(i, amt, extraWorldUnits) {
    var baseAngle = i * PROJECT_STEP;
    var targetAngle = baseAngle + ringRotationDeg;
    var dist = SAT_DIST_FINAL + amt * SAT_DIST_FINAL + (extraWorldUnits || 0);
    var baseAng = deg2rad(baseAngle), targetAng = deg2rad(targetAngle);
    var targetX = dist * Math.sin(targetAng), targetY = -dist * Math.cos(targetAng);
    var baseX = SAT_DIST_FINAL * Math.sin(baseAng), baseY = -SAT_DIST_FINAL * Math.cos(baseAng);
    return { x: targetX - baseX, y: targetY - baseY };
  }
  function applyPushToSatellites(amt, extraWorldUnits) {
    for (var i = 0; i < N; i++) {
      var v = pushVectorFor(i, amt, extraWorldUnits);
      satEls[i].style.transform = 'translate(' + v.x.toFixed(2) + 'px,' + v.y.toFixed(2) + 'px)';
    }
  }
  // shared (non-staggered) push amount for every satellite at once -- used
  // everywhere EXCEPT the intro's own closing flourish, which staggers each
  // satellite's push individually (see introPushProgress, computed directly
  // inside currentCameraFrame's intro branch, bypassing this state machine).
  var satPushAmt = 0;
  var pushAnimMode = 'idle'; // 'idle' | 'animating'
  var pushAnimStart = 0, pushAnimFrom = 0, pushAnimTo = 0, pushAnimDur = 500, pushAnimEaseFn = easeInCubic;

  function startPushAnim(to, dur, easeFn) {
    pushAnimMode = 'animating';
    pushAnimStart = performance.now();
    pushAnimFrom = satPushAmt;
    pushAnimTo = to;
    pushAnimDur = dur;
    pushAnimEaseFn = easeFn;
  }
  function updatePushAnim(now) {
    if (pushAnimMode !== 'animating') return;
    var t = clamp01((now - pushAnimStart) / pushAnimDur);
    satPushAmt = lerp(pushAnimFrom, pushAnimTo, pushAnimEaseFn(t));
    if (t >= 1) { satPushAmt = pushAnimTo; pushAnimMode = 'idle'; }
  }

  // the intro's own closing push-out, staggered per satellite ("원마다
  // 0.02초씩 엇갈림") -- a pure function of how long the intro's zoom stage
  // has been running and this satellite's own index, NOT routed through the
  // shared pushAnim state machine above (which has only one shared amount).
  // Stays at 0 (satellites sit still while the ambient zoom alone grows/
  // pushes them toward the edges) until the zoom reaches
  // INTRO_PUSH_START_FRAC (75%) of its own total duration, THEN rushes out
  // over PUSH_OUT_DUR -- "줌인 진행도가 약 75%에 도달했을 때... 둘레 원이
  // 바깥 방향으로 빠르게 슉."
  var PUSH_OUT_DUR = 300, PUSH_STAGGER = 20; // ms, "0.3초" / "0.02초씩"
  var INTRO_PUSH_START_FRAC = 0.75; // "줌인 진행도 약 75%"
  function introPushProgress(tSinceZoomStart, i) {
    var startMs = INTRO_PUSH_START_FRAC * INTRO_ZOOM_DUR + i * PUSH_STAGGER;
    var t = clamp01((tSinceZoomStart - startMs) / PUSH_OUT_DUR);
    return PUSH_MAX * easeInCubic(t);
  }

  // continuous camera angle while resting/navigating "on the wheel" --
  // NOT wrapped back into 0..360 ("φ를 0~360으로 되감지 말고 누적값으로"), so
  // repeatedly stepping past the 5th project keeps turning the SAME
  // direction instead of snapping backward. The camera's own world
  // position for a given camPhi is exactly polar(0,0,SAT_DIST_FINAL,camPhi)
  // -- the same formula SAT_POS itself was built from, just evaluated at a
  // continuous angle instead of a discrete i*PROJECT_STEP.
  var camPhi = 0;
  var camPhiMode = 'idle'; // 'idle' | 'dragging' | 'snapping'
  var camPhiSnapStart = 0, camPhiSnapFrom = 0, camPhiSnapTo = 0;
  var CAM_STEP_DUR = 900; // ms, "한 칸 0.9초" -- per single step; a multi-step snap (clicking a circle 2 slots away) scales this up rather than rushing the same duration over a bigger turn
  var camPhiSnapDur = CAM_STEP_DUR;

  function canUseWheelNav() { return globalPhase === 'wheel' && currentProjectIndex === -1; }
  // camPhi now lives in the ring-rotated frame too (camPhi is always set
  // from projectAngle(i), which bakes ringRotationDeg in) -- subtract it
  // back out before rounding to recover the plain 0..N-1 project index.
  function currentProjectIndexFromPhi() { return ((Math.round((camPhi - ringRotationDeg) / PROJECT_STEP) % N) + N) % N; }

  // screen px one full PROJECT_STEP turn covers, at the current project
  // viewing scale -- the arc length between two adjacent satellites (chord
  // of their shared circle, since the camera orbits the SAME circle they
  // sit on) converted through projectScale(). Used to tie drag/flick
  // sensitivity to the circles' own current on-screen layout, the same way
  // the old carousel's drag sensitivity tracked its own spacing().
  function cameraStepScreenPx() { return SAT_DIST_FINAL * deg2rad(PROJECT_STEP) * projectScale(); }

  function startCamPhiSnap(toPhi) {
    camPhiMode = 'snapping';
    camPhiSnapStart = performance.now();
    camPhiSnapFrom = camPhi;
    camPhiSnapTo = toPhi;
    camPhiSnapDur = CAM_STEP_DUR * Math.max(1, Math.abs(toPhi - camPhi) / PROJECT_STEP);
  }
  // a discrete +-1 step (keyboard, edge buttons, mouse/trackpad wheel) --
  // always moves by exactly one more PROJECT_STEP in the given direction,
  // continuing to accumulate rather than wrapping.
  function cameraStep(steps) {
    if (!canUseWheelNav()) return;
    if (camPhiMode === 'snapping') return; // "이동 중 입력은 무시"
    startCamPhiSnap(camPhi + steps * PROJECT_STEP);
  }
  // the shortest-path target angle for jumping straight to project index --
  // used when clicking a visible-but-not-centered neighbor circle, which
  // should converge directly to whichever one was clicked, not necessarily
  // by a plain +-1 step.
  function wheelTargetPhiFor(index) {
    var targetMod = normalizeDeg(projectAngle(index));
    var curMod = normalizeDeg(camPhi);
    return camPhi + shortestDelta(curMod, targetMod);
  }

  function updateCamPhi(now) {
    if (camPhiMode !== 'snapping') return;
    var t = clamp01((now - camPhiSnapStart) / camPhiSnapDur);
    camPhi = lerp(camPhiSnapFrom, camPhiSnapTo, easeOutQuart(t)); // "같은 easeOutQuart로 통일"
    if (t >= 1) {
      camPhi = camPhiSnapTo;
      camPhiMode = 'idle';
      updateSelectReadoutForWheel();
    }
  }

  /* ---------- wheel navigation inputs: drag/swipe (live), edge buttons +
     ArrowLeft/Right (discrete, see cameraStep), mouse/trackpad wheel
     (discrete), click on a non-centered circle (discrete, see
     handleSatelliteClick further down). ---------- */

  var camDragActivePointerId = null;
  var camDragPending = false;
  var camDragDownX = 0, camDragDownY = 0;
  var camDragStartX = 0, camDragStartPhi = 0;
  var camDragLastX = 0, camDragLastT = 0, camDragVelocity = 0; // clientX px/ms at release, for the "flick for one more" nudge

  cameraViewport.addEventListener('pointerdown', function (e) {
    if (!canUseWheelNav()) return;
    camDragActivePointerId = e.pointerId;
    camDragPending = true;
    camDragDownX = e.clientX; camDragDownY = e.clientY;
    camDragStartX = e.clientX; camDragStartPhi = camPhi;
    camDragLastX = e.clientX; camDragLastT = performance.now(); camDragVelocity = 0;
  });
  cameraViewport.addEventListener('pointermove', function (e) {
    if (e.pointerId !== camDragActivePointerId) return;
    if (camDragPending) {
      var dx0 = e.clientX - camDragDownX, dy0 = e.clientY - camDragDownY;
      if (Math.sqrt(dx0 * dx0 + dy0 * dy0) < GESTURE_COMMIT_PX) return;
      if (Math.abs(dx0) < Math.abs(dy0)) { camDragActivePointerId = null; return; } // vertical-ish drag isn't a wheel swipe -- let go of it entirely
      camDragPending = false;
      camPhiMode = 'dragging';
    }
    if (camPhiMode !== 'dragging') return;
    var now = performance.now();
    var dtMs = now - camDragLastT;
    if (dtMs > 0) camDragVelocity = (e.clientX - camDragLastX) / dtMs;
    camDragLastX = e.clientX; camDragLastT = now;
    // dragging LEFT (clientX decreasing) reveals NEXT, matching
    // cameraStep's own sign convention (positive steps = NEXT) -- "φ가
    // 손가락을 실시간으로 따라오고." One step's own screen-px span of drag
    // moves camPhi by exactly one PROJECT_STEP.
    var movedPx = camDragStartX - e.clientX;
    camPhi = camDragStartPhi + movedPx / cameraStepScreenPx() * PROJECT_STEP;
  });
  function endCamDrag(e) {
    if (e.pointerId !== camDragActivePointerId) return;
    camDragActivePointerId = null;
    camDragPending = false;
    if (camPhiMode !== 'dragging') return;
    camPhiMode = 'idle';
    // "빠르게 튕기면 한 칸 더" -- nudges the rounding by the release
    // velocity before snapping to the nearest whole step. Velocity is in
    // clientX px/ms (rightward positive); camPhi grows as the user drags
    // LEFT, so a rightward flick nudges the rounding toward PREV (negative).
    var velocityPhiPerMs = -camDragVelocity / cameraStepScreenPx() * PROJECT_STEP;
    var FLICK_WINDOW_MS = 60; // a flick sustained for ~60ms of its own release velocity shifts the rounding by that much extra phi
    var target = Math.round((camPhi + velocityPhiPerMs * FLICK_WINDOW_MS) / PROJECT_STEP) * PROJECT_STEP;
    startCamPhiSnap(target);
  }
  cameraViewport.addEventListener('pointerup', endCamDrag);
  cameraViewport.addEventListener('pointercancel', endCamDrag);

  // mouse wheel / trackpad scroll, either axis -- "한 번에 한 칸, 이동 중
  // 입력은 무시" (cameraStep itself already no-ops while mid-snap).
  var lastCamScrollAt = -Infinity;
  var CAM_SCROLL_COOLDOWN = 150; // same trackpad-residual-tick guard the old overview/carousel features used
  cameraViewport.addEventListener('wheel', function (e) {
    if (!canUseWheelNav()) return;
    var delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (!delta) return;
    var now = performance.now();
    if (now - lastCamScrollAt < CAM_SCROLL_COOLDOWN) return;
    lastCamScrollAt = now;
    e.preventDefault();
    cameraStep(delta > 0 ? 1 : -1);
  }, { passive: false });

  /* ---------- dial <-> overview toggle: mouse/trackpad wheel + a FAST
     swipe only (never a slow deliberate drag, which stays reserved for the
     dial's own 3-layer separation -- "3층 분리는 다이얼 위에서 시작한 드래그
     만"). The swipe listener explicitly ignores any gesture that started
     inside #dialStage, so it can never compete with that drag at all --
     the two are mutually exclusive by WHERE they start, not just by phase. ---------- */
  var lastOverviewScrollAt = -Infinity;
  var OVERVIEW_SCROLL_COOLDOWN = 500; // the move itself takes 900ms -- block repeats until well clear of it
  cameraViewport.addEventListener('wheel', function (e) {
    if (globalPhase !== 'idle-center' && globalPhase !== 'overview') return;
    var delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (!delta) return;
    var now = performance.now();
    if (now - lastOverviewScrollAt < OVERVIEW_SCROLL_COOLDOWN) return;
    if (globalPhase === 'idle-center' && delta > 0) { lastOverviewScrollAt = now; e.preventDefault(); enterOverviewFromDial(); }
    else if (globalPhase === 'overview' && delta < 0) { lastOverviewScrollAt = now; e.preventDefault(); leaveOverviewToDial(); }
  }, { passive: false });

  var ovSwipeActivePointerId = null;
  var ovSwipeStartX = 0, ovSwipeStartY = 0, ovSwipeStartT = 0;
  var OVERVIEW_SWIPE_MAX_MS = 350; // must be a quick flick, not a slow deliberate drag
  var OVERVIEW_SWIPE_MIN_PX = 40;
  cameraViewport.addEventListener('pointerdown', function (e) {
    if (globalPhase !== 'idle-center' && globalPhase !== 'overview') return;
    if (e.target && e.target.closest && e.target.closest('.dial-stage')) return; // let the dial's own drag gesture own this
    ovSwipeActivePointerId = e.pointerId;
    ovSwipeStartX = e.clientX; ovSwipeStartY = e.clientY; ovSwipeStartT = performance.now();
  });
  cameraViewport.addEventListener('pointerup', function (e) {
    if (e.pointerId !== ovSwipeActivePointerId) return;
    ovSwipeActivePointerId = null;
    var dt = performance.now() - ovSwipeStartT;
    if (dt > OVERVIEW_SWIPE_MAX_MS) return; // too slow to count as a swipe
    var dx = e.clientX - ovSwipeStartX, dy = e.clientY - ovSwipeStartY;
    if (Math.abs(dy) < OVERVIEW_SWIPE_MIN_PX || Math.abs(dy) < Math.abs(dx)) return; // not a real, mostly-vertical swipe
    if (globalPhase === 'idle-center' && dy < 0) enterOverviewFromDial(); // swipe UP = "모바일 위로 스와이프"
    else if (globalPhase === 'overview' && dy > 0) leaveOverviewToDial();
  });
  cameraViewport.addEventListener('pointercancel', function (e) { if (e.pointerId === ovSwipeActivePointerId) ovSwipeActivePointerId = null; });

  function updateSelectReadoutForWheel() {
    var idx = currentProjectIndexFromPhi();
    selectReadout.textContent = ('0' + (idx + 1)).slice(-2) + ' / ' + ('0' + N).slice(-2) + ' ' + PROJECTS[idx].title;
  }

  /* ---------- intro: the blob -> donut -> 6 bumps -> droplet-separation ->
     damped settle stage (see computeIntroLayout above) is skipped on every
     load -- every visit starts straight at the rotation reveal (NI_T6),
     landing immediately on the final N+1-circle layout, then plays the
     "슉" rotation reveal, then one continuous zoom into the center circle.
     This is done by offsetting introStart backward by NI_T6 in the
     globalPhase='intro' setup below, NOT by compressing every stage
     proportionally. INTRO_REVEAL_DUR itself is declared down by the
     rotation-reveal code, right after INTRO_ROTATE_DUR, so the two stay
     visibly next to each other. ---------- */

  var INTRO_ZOOM_DUR = 1600; // the zoom stage, after the reveal

  var introStart = 0;
  var introDone = false;

  function introRevealScale() {
    // d (one circle's diameter) = D_UNIT world units; per spec this reads
    // as ~8.5% of the screen's shorter side -- this is also exactly the
    // camera's scale throughout the whole blob+rotation reveal (both read
    // this same function's return value, not a separate constant), and the
    // starting point the zoom stage eases away from afterward.
    return (0.085 * Math.min(innerWidth, innerHeight)) / D_UNIT;
  }

  function markMetaVisible() {
    var metas = document.querySelectorAll('.meta');
    for (var i = 0; i < metas.length; i++) metas[i].classList.add('visible');
  }

  /* ---------- intro canvas: ONE metaball system, start to finish (see
     computeIntroLayout above) -- no blob renderer, no shape crossfade.
     Lives inside #world (world-space units, like dialStage/satellites), so
     the ambient camera transform scales/positions it automatically -- no
     separate screen-space math needed here at all. ---------- */

  var introCanvas = document.getElementById('introCanvas');
  var introCtx = introCanvas.getContext('2d');
  // world units, centered on world origin -- the new intro's own max seed
  // reach measures ~1691 at its most extreme (a droplet mid-separation,
  // t~3260ms), uncomfortably close to the old 3400 (half=1700) value, so
  // this was bumped up with real margin to spare rather than just barely
  // enough -- confirmed via a dedicated measurement sweep, not assumed safe.
  var CANVAS_SIZE = 4200;
  var INTRO_FILL_COLOR = '#F2F1EC'; // == --paper (the permanent dial/satellite face color), written literally since canvas can't read a CSS var
  var introCanvasHidden = false;

  // reused every frame instead of allocating a fresh field array each time
  // (the field grid is by far the biggest per-frame allocation in this
  // loop) -- sized for the worst case (full spread, ~1.58*D_UNIT reach,
  // cell=0.04*D_UNIT -> ~80 cells across); marchMetaballs only ever reads/
  // writes the first (gridN+1)^2 entries of whatever buffer it's given, so
  // a buffer sized for the largest frame is always safe for smaller ones too.
  var INTRO_MAX_GRID_N = 100;
  var introFieldBuffer = new Array((INTRO_MAX_GRID_N + 1) * (INTRO_MAX_GRID_N + 1));

  function setupIntroCanvas() {
    var dpr = (typeof devicePixelRatio !== 'undefined' && devicePixelRatio) ? devicePixelRatio : 1;
    introCanvas.width = CANVAS_SIZE * dpr;
    introCanvas.height = CANVAS_SIZE * dpr;
    introCanvas.style.width = CANVAS_SIZE + 'px';
    introCanvas.style.height = CANVAS_SIZE + 'px';
    introCanvas.style.left = (-CANVAS_SIZE / 2) + 'px';
    introCanvas.style.top = (-CANVAS_SIZE / 2) + 'px';
    introCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function toCanvasXY(wx, wy) { return [wx + CANVAS_SIZE / 2, wy + CANVAS_SIZE / 2]; }

  // Chaikin-smoothed, straight-line-through-dense-points fill -- a couple
  // of corner-cutting passes turn the coarse marching-squares polyline
  // into a visually smooth contour with no sharp grid-aligned corners.
  // fills ALL of a frame's contour loops in ONE path with fill-rule
  // evenodd -- required now that a frame can have more than one loop
  // nested inside another (the donut/star stages: an outer ring boundary
  // AND a separate inner hole-boundary loop, both produced by the SAME
  // marching-squares pass thanks to the hole seed's sign=-1). Filling each
  // loop independently (the old per-loop approach) would just paint the
  // hole's interior the same color a second time on top of the
  // already-filled outer region -- no visible hole at all. evenodd doesn't
  // care which way each loop winds (unlike nonzero), so it's robust
  // regardless of marching-squares' own winding convention for inner vs.
  // outer contours.
  function fillLoopsEvenOdd(loops, alpha) {
    if (!loops.length) return;
    introCtx.beginPath();
    loops.forEach(function (loop) {
      var pts = chaikinSmooth(loop, 2).map(function (p) { return toCanvasXY(p[0], p[1]); });
      introCtx.moveTo(pts[0][0], pts[0][1]);
      for (var i = 1; i < pts.length; i++) introCtx.lineTo(pts[i][0], pts[i][1]);
      introCtx.closePath();
    });
    introCtx.globalAlpha = alpha;
    introCtx.fillStyle = INTRO_FILL_COLOR;
    introCtx.fill('evenodd');
    introCtx.globalAlpha = 1;
  }

  // the grid's world-space extent and resolution both track the CURRENT
  // blob size every frame (bounds = tight fit around the actual seeds right
  // now, cell size pinned to ~4% of D_UNIT per spec) -- this is what keeps
  // the contour from ever looking blocky while small AND keeps the grid
  // from being needlessly huge while the blob is still tiny early on.
  function metaLoopsForIntro(seeds) {
    var maxReach = 0;
    for (var i = 0; i < seeds.length; i++) {
      var reach = Math.sqrt(seeds[i].x * seeds[i].x + seeds[i].y * seeds[i].y) + seeds[i].r;
      if (reach > maxReach) maxReach = reach;
    }
    var boundsHalf = maxReach + 0.1 * D_UNIT;
    var cell = 0.04 * D_UNIT;
    var gridN = Math.min(INTRO_MAX_GRID_N, Math.max(8, Math.ceil((2 * boundsHalf) / cell)));
    var compSeeds = seeds.map(function (s) { return { x: s.x, y: s.y, r: s.r * META_RADIUS_COMPENSATE, sign: s.sign }; });
    var segs = marchMetaballs(compSeeds, boundsHalf, gridN, introFieldBuffer);
    return stitchContourLoops(segs).filter(function (loop) { return loop.length >= 6; }); // drop degenerate grid-seam specks
  }

  function drawIntroBlob(tMs) {
    var layout = computeIntroLayout(tMs);
    fillLoopsEvenOdd(metaLoopsForIntro(layout.seeds), 1);
  }

  function hideIntroCanvas() {
    if (introCanvasHidden) return;
    introCanvasHidden = true;
    introCanvas.style.display = 'none';
  }

  function updateIntroReveal(tMs) {
    if (introCanvasHidden) return;
    introCtx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    drawIntroBlob(tMs);
  }

  /* ---------- rotation reveal: the post-blob "슉" 60° swish (unchanged in
     spirit/duration/easing from before) + the real dial/satellite content
     fading in -- but now rendered ENTIRELY via the real DOM, not canvas.
     Fixes the "circle dims to gray mid-transition" bug: the old version
     crossfaded a canvas-drawn SOLID disc into a stroke-only OUTLINE while
     the real content (face AND text together, one shared opacity) faded
     in underneath -- two independently-translucent white layers stacked
     over the dark page background don't sum to white, they read as a
     grayish smear for most of the transition. Fixed by never letting the
     face itself be translucent at all: the canvas hands off to the real
     DOM in one instant, pixel-matched (same position/size/color -- the
     face groups, see buildLayerBg/.sat-circle, are hard-coded #F2F1EC and
     were never touched by the old crossfade's alpha either), and ONLY
     THEN does the CONTENT (dial graphics/text, a separate opacity from the
     face) fade in on top of an already-fully-opaque, correctly-colored
     face -- never two superimposed translucent layers at once. ---------- */

  var INTRO_ROTATE_DUR = 700; // unchanged duration from the old stage-6 rotation
  var DIAL_CONTENT_GROUPS = [bezelFixed, ringAFixed, ringBFixed, midPanelFixed, ringCFixed, centerFixed]; // the 5 real plates' own content -- excludes the always-opaque *Bg face groups AND the 3 hidden plates (those stay at opacity=explodeProgress always, set every frame by applyExplodeTransforms regardless of this)
  function setDialContentOpacity(v, withTransition) {
    var tf = withTransition ? ('opacity ' + INTRO_ROTATE_DUR + 'ms ease') : 'none';
    DIAL_CONTENT_GROUPS.forEach(function (el) { el.style.transition = tf; el.style.opacity = String(v); });
  }
  function setSatContentOpacity(v, withTransition) {
    var tf = withTransition ? ('opacity ' + INTRO_ROTATE_DUR + 'ms ease') : 'none';
    satContentEls.forEach(function (el) { el.style.transition = tf; el.style.opacity = String(v); });
  }

  var rotationRevealStarted = false;
  // tMsIntoReveal: elapsed time since NI_T6 (this sub-stage's own t=0), in [0, INTRO_ROTATE_DUR]
  function updateRotationReveal(tMsIntoReveal) {
    if (!rotationRevealStarted) {
      rotationRevealStarted = true;
      hideIntroCanvas(); // the blob/field rendering is done -- everything from here is real DOM
      for (var i = 0; i < N; i++) setSatellitePosition(i, SAT_DIST_INTRO, i * PROJECT_STEP - PROJECT_STEP);
      // faces pop in INSTANTLY, at full opacity, no transition -- this is
      // the actual fix: there is no frame where a face is translucent.
      dialStage.style.transition = 'none'; dialStage.style.opacity = '1';
      satEls.forEach(function (el) { el.style.transition = 'none'; el.style.opacity = '1'; });
      setDialContentOpacity(0, false);
      setSatContentOpacity(0, false);
      // double-rAF: forces the browser to actually paint the "content
      // opacity 0, no transition" state above before the transition below
      // is allowed to kick in -- without this the two opacity writes can
      // coalesce into one paint and the fade never visibly plays at all.
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          setDialContentOpacity(1, true);
          setSatContentOpacity(1, true);
        });
      });
    }
    var e = easeInOutQuart(clamp01(tMsIntoReveal / INTRO_ROTATE_DUR));
    for (var i2 = 0; i2 < N; i2++) setSatellitePosition(i2, SAT_DIST_INTRO, lerp(i2 * PROJECT_STEP - PROJECT_STEP, i2 * PROJECT_STEP, e));
  }

  // initial hidden state for the real dial/satellite content -- the
  // rotation reveal above is what brings it back (face instantly, content
  // via its own fade), in lockstep with the canvas disappearing.
  function initIntroHidden() {
    dialStage.style.transition = 'none'; dialStage.style.opacity = '0';
    satEls.forEach(function (el) { el.style.transition = 'none'; el.style.opacity = '0'; });
    setDialContentOpacity(0, false);
    setSatContentOpacity(0, false);
  }

  function finishIntro() {
    introDone = true;
    globalPhase = 'idle-center';
    camTargetX = 0; camTargetY = 0;
    // settle the shared push amount to exactly where the intro's own
    // staggered per-satellite push-out (see introPushProgress, applied
    // below in the zoom-stage branch) already left every satellite --
    // continuity, not a visual jump: by this point each satellite's own
    // staggered timeline has long since finished (last one ends at
    // INTRO_PUSH_START_FRAC*INTRO_ZOOM_DUR + (N-1)*PUSH_STAGGER + PUSH_OUT_DUR
    // =~ 1200+80+300 = 1580ms into the 1600ms zoom).
    satPushAmt = PUSH_MAX;
    markMetaVisible();
    applyStoredCenterVersionIfNeeded();
  }

  // clicking/tapping during the reveal skips straight to the start of the
  // zoom stage -- the zoom itself still plays out normally, per this
  // file's long-standing "확대만 재생" rule (not an instant finish).
  function skipIntro() {
    if (globalPhase !== 'intro') return;
    var tSince = performance.now() - introStart;
    if (tSince >= INTRO_REVEAL_DUR) return; // already zooming -- nothing left to skip
    hideIntroCanvas();
    for (var i = 0; i < N; i++) setSatellitePosition(i, SAT_DIST_INTRO, i * PROJECT_STEP);
    dialStage.style.transition = 'none'; dialStage.style.opacity = '1';
    satEls.forEach(function (el) { el.style.transition = 'none'; el.style.opacity = '1'; });
    setDialContentOpacity(1, false);
    setSatContentOpacity(1, false);
    rotationRevealStarted = true;
    introStart = performance.now() - INTRO_REVEAL_DUR;
  }
  cameraViewport.addEventListener('pointerdown', function () {
    if (globalPhase === 'intro') skipIntro();
  });

  // total reveal duration = the blob/field system (0..NI_T6) + the
  // rotation reveal (NI_T6..+INTRO_ROTATE_DUR) -- then the zoom stage below.
  var INTRO_REVEAL_DUR = NI_T6 + INTRO_ROTATE_DUR;

  // single shared camera transform for BOTH the dial and the satellites --
  // `s` here is the ONLY scale either one is ever drawn at (applied to
  // #world as a whole in frame()); satellite DISTANCE-from-origin and this
  // scale are interpolated through the exact same eased progress `e`, so
  // there is no way for "the ring spreads faster/slower than the camera
  // zooms" to happen -- fixes the earlier "둘레 원은 크게, 가운데 다이얼은
  // 작게 따로 노는" bug, which traced back to the two no longer being
  // computed from one shared progress value. dialStage's own SVG content
  // is sized to the dial's final diameter from build() onward and is never
  // resized/rebuilt here or anywhere else -- the zoom only ever changes
  // #world's transform, never dialStage's own content.
  function currentCameraFrame(now) {
    if (globalPhase === 'intro') {
      var tSince = now - introStart;
      if (tSince < NI_T6) {
        updateIntroReveal(tSince);
        return { x: 0, y: 0, rot: 0, s: introRevealScale(), dialScale: 1, extraPush: 0 };
      }
      if (tSince < INTRO_REVEAL_DUR) {
        updateRotationReveal(tSince - NI_T6);
        return { x: 0, y: 0, rot: 0, s: introRevealScale(), dialScale: 1, extraPush: 0 };
      }
      if (!rotationRevealStarted) updateRotationReveal(INTRO_ROTATE_DUR); // defensive: guarantee the handoff ran even if a frame jumped straight past this whole window
      var zt = clamp01((tSince - INTRO_REVEAL_DUR) / INTRO_ZOOM_DUR);
      var e = easeInOutExpo(zt);
      var s = lerp(introRevealScale(), idleDialPx() / 1000, e);
      var dist = lerp(SAT_DIST_INTRO, SAT_DIST_FINAL, e);
      // the satellites' own closing flourish: instead of fading out, each
      // one rushes outward along its own radial direction (staggered 30ms
      // apart), synced to start the instant this zoom stage begins --
      // "가운데 원 확대와 동시에 진행". Plain opacity-based hiding is gone
      // entirely now; this push transform is what actually puts them
      // off-screen by the time idle-center settles.
      var tSinceZoom = tSince - INTRO_REVEAL_DUR;
      for (var i = 0; i < N; i++) {
        setSatellitePosition(i, dist, i * PROJECT_STEP);
        var v = pushVectorFor(i, introPushProgress(tSinceZoom, i), 0);
        satEls[i].style.transform = 'translate(' + v.x.toFixed(2) + 'px,' + v.y.toFixed(2) + 'px)';
      }
      if (zt >= 1) finishIntro();
      return { x: 0, y: 0, rot: 0, s: s, dialScale: 1, extraPush: 0 };
    }

    // every other phase: the satellites' push is driven by the shared,
    // non-staggered state machine (see startPushAnim/updatePushAnim above)
    // -- ticked here, once, regardless of which phase is active; APPLIED
    // further down, once `cf` (and so `cf.extraPush`, the overview-only
    // extra outward offset baked into the camera frame itself, see
    // dialCamera/overviewCamera/projectCamera) is actually known.
    updatePushAnim(now);

    var cf;
    // the four transitional phases all share the exact same generic
    // "move the camera from A to B" tracker (see startCameraMove/
    // tickCameraMove above) -- whichever trigger function started the move
    // (enterWheelFromDial/enterWheelFromOverview/leaveWheelToDial/
    // enterOverviewFromDial/leaveOverviewToDial) already supplied its own
    // {fromCam,toCam,dur,onDone}, so there is nothing phase-specific left
    // to do here at all; the dial itself needs no handling either, since it
    // simply sits in the world and goes wherever the camera's motion
    // naturally takes it off-screen (point 1).
    if (globalPhase === 'entering-wheel' || globalPhase === 'leaving-wheel' ||
      globalPhase === 'entering-overview' || globalPhase === 'leaving-overview') {
      cf = tickCameraMove(now);
    } else if (globalPhase === 'wheel') {
      updateCamPhi(now);
      var pp = polar(0, 0, SAT_DIST_FINAL, camPhi);
      cf = { x: pp[0], y: pp[1], rot: camPhi, s: projectScale(), dialScale: 1, extraPush: 0 };
    } else if (globalPhase === 'overview') {
      cf = overviewCamera();
    } else {
      cf = { x: camTargetX, y: camTargetY, rot: 0, s: idleDialPx() / 1000, dialScale: 1, extraPush: 0 };
    }
    applyPushToSatellites(satPushAmt, cf.extraPush);
    return cf;
  }

  /* ---------- explode (3-layer exploded view) state ---------- */

  var explodeProgress = 0; // 0 = flat, 1 = fully exploded (may transiently overshoot during the release spring)
  var explodeSnapMode = 'idle'; // 'idle' | 'snapping'
  var explodeSnapStart = 0, explodeSnapFrom = 0, explodeSnapTo = 0;

  function startExplodeSnap(target) {
    explodeSnapMode = 'snapping';
    explodeSnapStart = performance.now();
    explodeSnapFrom = explodeProgress;
    explodeSnapTo = target;
  }

  /* ---------- flip (front/back) state -- double-click/tap triggered again
     (see registerCenterTap) now that the swipe gesture has been removed
     entirely per explicit request. Mutually exclusive with explode: the
     two are the dial's only "alternate states" and never run at once. ---------- */

  var flipProgress = 0; // 0 = front, 1 = back (may run mid-animation at any value in between)
  var flipAnimMode = 'idle'; // 'idle' | 'animating'
  var flipAnimStart = 0, flipAnimFrom = 0, flipAnimTo = 0;
  var FLIP_DUR = 700;

  function startFlipAnim(target) {
    flipAnimMode = 'animating';
    flipAnimStart = performance.now();
    flipAnimFrom = flipProgress;
    flipAnimTo = target;
  }

  function toggleFlip() {
    if (globalPhase !== 'idle-center') return; // flip only makes sense at the flat center dial
    if (explodeProgress > 0.02) return; // mutual exclusion with the exploded view
    startFlipAnim(flipProgress < 0.5 ? 1 : 0);
  }

  // the back face has no equivalent click zone -- a plain double-click
  // anywhere on it flips back to the front.
  backFace.addEventListener('dblclick', function () {
    toggleFlip();
  });

  /* ---------- unified pointer-gesture handling: a single pointerdown/move/up
     sequence resolves (after GESTURE_COMMIT_PX of movement) into explode
     (vertical drag) -- a horizontal drag no longer does anything, the flip
     gesture having been removed entirely in favor of double-click/tap (see
     registerCenterTap). A short tap/click (movement<CLICK_SLOP_PX AND
     held<CLICK_MAX_MS) instead fires handleWindowClick on whichever
     project arc window it landed on.
     CLICK_SLOP_PX (6) and GESTURE_COMMIT_PX (14) are deliberately different
     numbers for two different questions ("was this basically a stationary
     click" vs "has the user clearly started dragging") -- collapsing them
     into one shared threshold is exactly what caused the real regression
     documented above GESTURE_COMMIT_PX's own declaration. ---------- */

  var CLICK_SLOP_PX = 6; // movement tolerance for still counting as a click, checked at release
  var CLICK_MAX_MS = 300;

  // which project window (if any) a screen point falls inside -- computed
  // GEOMETRICALLY (angle+radius from the dial's own live on-screen
  // bounding box, same `rect.width/1000` scale trick applyExplodeTransforms
  // already relies on) instead of asking the browser to hit-
  // test through e.target/closest('.proj-window'). This replaces the DOM-
  // target approach entirely: the title text and underline sitting on top
  // of the (invisible) window path, each one stacked inside its own
  // separately-transformed `.layer-group` (3D `preserve-3d`/`will-change:
  // transform` context), is exactly the kind of setup where different
  // browsers' pointer-events hit-testing through transparent/`pointer-
  // events:none` SVG content can disagree -- geometric hit-testing has no
  // such dependency at all, so it can't be broken by it.
  // raw (un-offset) polar position of a screen point relative to the dial's
  // own live on-screen center -- same rect/scale math as hitTestProjectWindow,
  // factored out so the outer-ring drag-to-rotate code below can track the
  // angle the mouse itself has swept without hitTestProjectWindow's
  // ringRotationDeg correction (that correction is only for matching a click
  // to the title it's visually sitting on, not for measuring mouse movement).
  function pointerPolar(clientX, clientY) {
    var rect = dialStage.getBoundingClientRect();
    if (!rect.width) return { radius: 0, angle: 0 };
    var cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    var scale = rect.width / 1000;
    var dx = clientX - cx, dy = clientY - cy;
    return {
      radius: Math.sqrt(dx * dx + dy * dy) / scale,
      angle: normalizeDeg(Math.atan2(dx, -dy) * 180 / Math.PI),
    };
  }

  function hitTestProjectWindow(clientX, clientY) {
    var rect = dialStage.getBoundingClientRect();
    if (!rect.width) return -1;
    var cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    var scale = rect.width / 1000;
    var dx = clientX - cx, dy = clientY - cy;
    var radius = Math.sqrt(dx * dx + dy * dy) / scale;
    // outer rings can be rotated by the user (drag-to-rotate, see below) --
    // subtract that same offset so a click still lands on the title it's
    // visually sitting on, not the title's original un-rotated position.
    var angle = normalizeDeg(Math.atan2(dx, -dy) * 180 / Math.PI - ringRotationDeg);
    for (var i = 0; i < N; i++) {
      if (Math.abs(shortestDelta(i * PROJECT_STEP, angle)) <= TITLE_HIT_HALFWIDTH) {
        // item 1 follow-up: each project's own click/hover radius band now
        // tracks ITS OWN title geometry (upper-half titles sit closer in,
        // see computeRbTitleGeom), not one shared RB_WIN_INNER/OUTER pair.
        var geom = RB_TITLE_GEOM[i];
        return (radius >= geom.winInner && radius <= geom.winOuter) ? i : -1;
      }
    }
    return -1;
  }

  var activePointerId = null;
  var gesturePhase = 'none'; // 'none' | 'pending' | 'explode' | 'rotate'
  var pendingDownX = 0, pendingDownY = 0, pendingDownTime = 0;
  var dragDownTargetIndex = -1; // which project window (if any) the gesture started on
  var explodeDragStartY = 0, explodeDragStartProgress = 0;

  // outer-ring drag-to-rotate: a press that starts at/beyond RB_INNER (the
  // title ring's own inner radius -- i.e. anywhere on the title ring or the
  // outer tick rings outside it, never inside the fixed center) can resolve
  // into 'rotate' instead of 'explode'/a click, once it's moved
  // RING_ROTATE_COMMIT_PX. Deliberately smaller than GESTURE_COMMIT_PX (14):
  // rotate has no competing gesture at that radius (explode only ever
  // starts from a vertical drag, checked only when the press was INSIDE
  // RB_INNER), so there's no ambiguity to protect against by waiting longer.
  var RING_ROTATE_COMMIT_PX = 5;
  var RING_ROTATE_MIN_RADIUS = RB_INNER;
  var dragDownRadius = 0; // radius (dial units) the current gesture started at
  var ringRotVelocity = 0; // deg/ms, decays after release for inertia coast
  var ringRotLastAngle = 0, ringRotLastT = 0; // previous frame's raw pointer angle/time while rotating
  var RING_ROT_FRICTION = 0.0035; // per-ms exponential decay rate for the inertia coast
  var RING_ROT_MIN_DT = 4; // ms -- below this, skip the velocity update rather than divide by a near-zero dt
  var RING_ROT_MAX_VELOCITY = 3; // deg/ms (3000deg/s) -- generous ceiling over any plausible human drag speed, guards the inertia coast against a runaway value

  // outer-ring snap-to-slot: after release, inertia coasts first (if any),
  // THEN settles into the nearest PROJECT_STEP(72deg)-multiple angle, same
  // two-stage "coast, then snap" shape as this file's own camPhi wheel-nav
  // snapping (see startCamPhiSnap/updateCamPhi) -- mirrored here rather than
  // reusing that one directly since it drives a different variable
  // (ringRotationDeg, not camPhi) on a different trigger (release, not a
  // discrete step/click).
  var ringSnapMode = 'idle'; // 'idle' | 'coasting' | 'snapping'
  var ringSnapStart = 0, ringSnapFrom = 0, ringSnapTo = 0;
  var RING_SNAP_DUR = 450; // ms -- quicker than CAM_STEP_DUR(900), a snappier "착 붙는" feel than a full wheel-nav step
  var RING_ROT_VELOCITY_STOP = 0.0005; // deg/ms -- below this (or if there was never any velocity to begin with), inertia is considered finished and the snap starts immediately

  dialStage.addEventListener('pointerdown', function (e) {
    if (globalPhase !== 'idle-center') return; // gestures only make sense flat, at the center dial
    dialStage.setPointerCapture(e.pointerId);
    activePointerId = e.pointerId;
    gesturePhase = 'pending';

    pendingDownX = e.clientX; pendingDownY = e.clientY; pendingDownTime = performance.now();

    dragDownTargetIndex = hitTestProjectWindow(e.clientX, e.clientY);
    if (dragDownTargetIndex >= 0) setHover(dragDownTargetIndex); // mobile: invert instantly at tap-down

    explodeDragStartY = e.clientY; explodeDragStartProgress = explodeProgress;

    var downPolar = pointerPolar(e.clientX, e.clientY);
    dragDownRadius = downPolar.radius;
    ringRotLastAngle = downPolar.angle;
    ringRotLastT = pendingDownTime;
    ringRotVelocity = 0; // grabbing the ring again always stops any in-flight inertia coast
    ringSnapMode = 'idle'; // ...and cancels any in-flight snap-to-slot too
  });

  dialStage.addEventListener('pointermove', function (e) {
    if (e.pointerId !== activePointerId) return;

    if (gesturePhase === 'pending') {
      // outer-ring rotate takes priority over explode/click, but only for a
      // press that started on/outside the title ring's inner edge -- a press
      // that started inside that (on the fixed center dial) falls through to
      // the existing explode/click resolution below, completely unchanged.
      if (dragDownRadius >= RING_ROTATE_MIN_RADIUS) {
        var rotDist = Math.sqrt((e.clientX - pendingDownX) * (e.clientX - pendingDownX) + (e.clientY - pendingDownY) * (e.clientY - pendingDownY));
        if (rotDist < RING_ROTATE_COMMIT_PX) return;
        gesturePhase = 'rotate';
        dialStage.classList.add('grabbing');
      } else {
        // explode is a version-A-only gesture (see CENTER VERSION B) -- while
        // version B is showing, a drag starting inside the dial never
        // resolves into it (classifyDragGesture just keeps returning null,
        // so gesturePhase stays 'pending' and a short tap/click on a ring
        // title still works normally at release).
        var canExplode = flipProgress <= 0.02 && currentVersion === 'A';
        var decided = classifyDragGesture(e.clientX - pendingDownX, e.clientY - pendingDownY, explodeProgress > 0, canExplode);
        if (decided === null) return;
        gesturePhase = decided;
        dialStage.classList.add('grabbing');
      }
    }

    if (gesturePhase === 'explode') {
      var movedUp = explodeDragStartY - e.clientY; // positive = moved up
      explodeProgress = clamp01(explodeDragStartProgress + movedUp / (innerHeight * EXPLODE_DRAG_SPAN_FRAC));
      explodeSnapMode = 'idle'; // a live drag always overrides any in-flight snap
    }

    if (gesturePhase === 'rotate') {
      var nowT = performance.now();
      var p = pointerPolar(e.clientX, e.clientY);
      var delta = shortestDelta(ringRotLastAngle, p.angle);
      ringRotationDeg += delta;
      applyRingRotation();
      var dt = nowT - ringRotLastT;
      // two pointermove events can land within the same (or a near-zero)
      // millisecond -- e.g. coalesced/high-polling-rate input, or two
      // events dispatched back-to-back in the same tick -- and delta/dt
      // blows up into an absurd instantaneous velocity right as the user
      // releases, which the inertia coast below then amplifies into a
      // multi-thousand-degree jump on the very next animation frame.
      // RING_ROT_MIN_DT skips the update on a too-small dt (keeping the
      // previous, still-reasonable velocity estimate instead); the clamp
      // is a second guard against any other source of a runaway value.
      if (dt >= RING_ROT_MIN_DT) {
        ringRotVelocity = clamp(delta / dt, -RING_ROT_MAX_VELOCITY, RING_ROT_MAX_VELOCITY);
      }
      ringRotLastAngle = p.angle;
      ringRotLastT = nowT;
    }
  });

  function endPointerGesture(e) {
    if (e.pointerId !== activePointerId) return;
    dialStage.classList.remove('grabbing');
    try { dialStage.releasePointerCapture(activePointerId); } catch (err) { /* ignore */ }
    var endedPhase = gesturePhase;
    activePointerId = null; gesturePhase = 'none';

    if (endedPhase === 'rotate') {
      // ringRotVelocity is already up to date from the last pointermove --
      // 'coasting' lets the frame() loop decay it (if there's any left) and
      // then fall straight into the nearest-72deg snap on its own; starting
      // in 'coasting' even with velocity already at/near 0 is deliberate --
      // frame() detects that immediately and snaps right away, so a slow/
      // deliberate release with no fling still always ends up snapped.
      ringSnapMode = 'coasting';
      return;
    }

    if (endedPhase === 'pending') {
      // never committed to a drag gesture (movement stayed under
      // GESTURE_COMMIT_PX the whole time, which already covers the
      // "<CLICK_SLOP_PX-ish" click tolerance with margin to spare) --
      // only the time check is still needed here, to rule out a long,
      // mostly-stationary press
      var heldMs = performance.now() - pendingDownTime;
      // mobile tap-to-show for item 6's plate explainers: only meaningful
      // once exploded, and takes priority over the flat-dial click/tap
      // targets below (which are themselves only live near progress 0).
      if (heldMs < CLICK_MAX_MS && explodeProgress > EXPLODE_HOVER_MIN_PROGRESS) { togglePlatePin(pendingDownX, pendingDownY); return; }
      if (dragDownTargetIndex >= 0 && heldMs < CLICK_MAX_MS) { handleWindowClick(dragDownTargetIndex); return; }
      // double-click/double-tap (A<->B version toggle, see CENTER VERSION
      // B): deliberately built on this SAME pointerdown/up click resolution
      // rather than the browser's native 'dblclick' event, since a native
      // dblclick isn't reliably synthesized for two fast taps on every
      // mobile browser (especially with the custom pointer-capture gesture
      // handling and site-wide touch-action:none already in play here) --
      // this way mouse double-click and a 300ms two-tap go through the
      // exact same code, both already time/slop-gated by the time this
      // click resolves at all.
      if (dragDownTargetIndex < 0 && heldMs < CLICK_MAX_MS) registerCenterTap(pendingDownX, pendingDownY);
      return;
    }
    if (endedPhase === 'explode') {
      startExplodeSnap(explodeProgress > EXPLODE_SNAP_THRESHOLD ? 1 : 0);
    }
  }
  dialStage.addEventListener('pointerup', endPointerGesture);
  dialStage.addEventListener('pointercancel', endPointerGesture);

  /* ---------- hover (desktop) / tap (mobile, via pointerdown above) on a
     project arc window -- inverts that window to black/white and updates
     the bottom-right readout. Click/tap itself is handled in
     endPointerGesture -> handleWindowClick, not here. ---------- */

  var hoveredIndex = -1;
  function setHover(i) {
    if (hoveredIndex === i) return;
    hoveredIndex = i;
    for (var k = 0; k < N; k++) {
      var sel = k === i;
      projWindowEls[k].classList.toggle('selected', sel);
      projTitleEls[k].classList.toggle('selected', sel);
      projNumEls[k].classList.toggle('selected', sel);
      projUnderlineEls[k].classList.toggle('selected', sel);
    }
    selectReadout.textContent = i >= 0
      ? ('0' + (i + 1)).slice(-2) + ' / ' + ('0' + N).slice(-2) + ' ' + PROJECTS[i].title
      : '— / ' + ('0' + N).slice(-2);
  }
  // hover is now also computed geometrically (same hitTestProjectWindow as
  // the click target) via a plain mouse-move listener, rather than per-
  // element pointerenter/pointerleave on the SVG window paths -- for the
  // same reason the click target moved off e.target/closest(): robustness
  // against pointer-events hit-testing quirks through the layered/3D-
  // transformed SVG stack, not just DOM convenience. `mousemove` (not
  // `pointermove`) deliberately, so this never fights the active-gesture
  // pointermove listener above, and naturally only ever fires for an
  // actual mouse (never a touch tap, matching the old pointerType==
  // 'touch' guard this replaces).
  dialStage.addEventListener('mousemove', function (e) {
    if (globalPhase !== 'idle-center') { if (hoveredIndex !== -1) setHover(-1); return; }
    setHover(hitTestProjectWindow(e.clientX, e.clientY));
  });
  dialStage.addEventListener('mouseleave', function () { setHover(-1); });

  function handleWindowClick(index) {
    if (globalPhase !== 'idle-center') return;
    if (explodeProgress > 0.02 || flipProgress > 0.02) return; // "평면 앞면일 때만"
    enterWheelFromDial(index);
  }

  window.addEventListener('keydown', function (e) {
    if (!projectPageEl.hidden) {
      // the-receipt-book's own gallery gets first crack at arrows/ESC
      // (stepping a page, or closing its lightbox) -- only an UNconsumed
      // Escape (gallery has nothing open) falls through to closeProject.
      if (receiptGalleryCtl && receiptGalleryCtl.handleKey(e)) return;
      if (e.key === 'Escape') { closeProject(); }
      return;
    }
    if (e.key === 'Escape' && flipProgress > 0.02) { toggleFlip(); return; }
    // pins take priority over the flat-snap: "고정이 있으면 먼저 전부 해제,
    // 고정이 없을 때만 평면 복귀" -- a first ESC only clears pins and stays
    // exploded, a second ESC (now with nothing pinned) snaps back to flat.
    if (e.key === 'Escape' && explodeProgress > 0.02 && pinnedPlateIds.size > 0) { pinnedPlateIds.clear(); return; }
    if (e.key === 'Escape' && explodeProgress > 0.02) { startExplodeSnap(0); return; }
    if (globalPhase === 'wheel') {
      if (e.key === 'Escape') { leaveWheelToDial(); return; }
      if (e.key === 'Enter') { handleSatelliteClick(currentProjectIndexFromPhi()); return; }
      if (e.key === 'ArrowLeft') { goToNeighborSatellite(-1); return; }
      if (e.key === 'ArrowRight') { goToNeighborSatellite(1); return; }
    }
  });

  // the 0/120/240deg layer-seam guide lines and the single vertical center
  // axis (both dashed lines standing up along Z via translateZ+
  // rotateX(90deg)) are REMOVED per explicit request ("직선 전부 삭제") --
  // only the hover-explainer lines (a separate, screen-flat system below)
  // remain. #guideLines/#centerAxis stay in the DOM as empty, unused
  // containers (harmless) rather than touching index.html for this.

  var lastExplodeT = null; // last computed transform data, for the hover-explainer projection + debug inspection

  function applyExplodeTransforms() {
    var rect = dialStage.getBoundingClientRect();
    var diameter = rect.width || 1;
    var t = computeExplodeTransforms(explodeProgress, diameter, innerWidth, innerHeight);
    lastExplodeT = t;

    // explainerFitScale (see updatePlateExplainers) is an extra multiplier
    // on top of the scene's own scale, computed from LAST frame's explainer
    // block positions -- "공간이 부족하면 장면 scale을 조금 줄여서 맞춤".
    explodeScene.style.transform =
      'translateY(' + t.translateY.toFixed(2) + 'px) translateX(' + t.translateX.toFixed(2) + 'px) scale(' + (t.sceneScale * explainerFitScale).toFixed(4) + ') ' +
      'rotateX(' + t.rotateX.toFixed(3) + 'deg) rotateZ(' + t.rotateZ.toFixed(3) + 'deg)';
    // counter-scale stroke-width/font-size against the scene's own shrink
    // (the color transition this used to sit alongside is gone entirely --
    // color-inversion means the lines are already their final white at
    // every progress, nothing left to lerp).
    explodeScene.style.setProperty('--explode-line-scale', t.lineScale.toFixed(4));
    explodeScene.style.setProperty('--explode-text-scale', t.textScale.toFixed(4));

    // "평면으로 되돌아가면(progress가 0.4 아래로 내려가면) 모든 고정 해제" --
    // checked once per frame here, right alongside every other explode-
    // progress-driven thing, rather than adding a second place that watches
    // explodeProgress.
    if (explodeProgress < EXPLAINER_PIN_CLEAR_PROGRESS && pinnedPlateIds.size > 0) pinnedPlateIds.clear();

    EXPLODE_PLATES.forEach(function (p) {
      layerGroupEls[p.id].style.transform = 'translateZ(' + t.z[p.id].toFixed(2) + 'px)';
      // item 6's "hover된 판만 1, 나머지는 0.4" emphasis -- a plain opacity
      // multiplier on the whole plate div. Once anything is pinned, the rule
      // changes to "pinned plates + the currently hovered plate stay sharp,
      // everything else dims" (hover alone no longer un-dims the OTHER
      // plates the way it did with nothing pinned).
      var dimmed = pinnedPlateIds.size > 0
        ? !(pinnedPlateIds.has(p.id) || hoveredPlateId === p.id)
        : !!(hoveredPlateId && hoveredPlateId !== p.id);
      layerGroupEls[p.id].style.opacity = dimmed ? '0.4' : '1';
      // item 4 (now refined): plates carrying text/numbers (bezel/ringB/text,
      // flagged noBorder) never get a border circle at all, even exploded --
      // everything else still fades its border in with the explode progress.
      var borderOp = p.noBorder ? '0' : t.e.toFixed(3);
      plateBorderEls[p.id].outer.style.opacity = borderOp;
      if (plateBorderEls[p.id].inner) plateBorderEls[p.id].inner.style.opacity = borderOp;
      if (hiddenPlateContentEls[p.id]) hiddenPlateContentEls[p.id].style.opacity = t.e.toFixed(3); // item 3: "분리될 때만 나타남, opacity 0 -> 1" -- these have no background face to piggyback a fade on, so their own line-art opacity IS the fade
    });

    updatePlateExplainers(t);
  }

  /* ============================================================
     ITEM 6: hover-explainer lines. Projects a LOCAL point (dial SVG units,
     plus that plate's own current Z) through the exact same transform
     chain `explodeScene`'s own CSS composes (translateZ on the plate ->
     rotateZ -> rotateX -> scale -> translateX -> translateY), landing on a
     plain 2D screen-pixel point -- orthographic (Z is tracked for hit-
     testing's own "topmost wins" but never affects the X/Y result itself,
     same approximation this file's sphere code already uses elsewhere).
     Every parameter is explicit (no reliance on CX/innerWidth/etc. as free
     variables) so this is directly unit-testable via module.exports with
     no DOM involved at all.
     ============================================================ */
  function explodeProjectLocalPoint(lx, ly, zLocal, t, diameter, viewportW, viewportH, centerX, centerY) {
    var pxPerUnit = diameter / D_UNIT;
    var dx = (lx - centerX) * pxPerUnit, dy = (ly - centerY) * pxPerUnit, dz = zLocal;
    var rz = deg2rad(t.rotateZ), rx = deg2rad(t.rotateX);
    var dx1 = dx * Math.cos(rz) - dy * Math.sin(rz);
    var dy1 = dx * Math.sin(rz) + dy * Math.cos(rz);
    var dy2 = dy1 * Math.cos(rx) - dz * Math.sin(rx);
    var dz2 = dy1 * Math.sin(rx) + dz * Math.cos(rx);
    var dx3 = dx1 * t.sceneScale, dy3 = dy2 * t.sceneScale;
    return {
      x: viewportW / 2 + dx3 + t.translateX,
      y: viewportH / 2 + dy3 + t.translateY,
      z: dz2
    };
  }

  var EXPLODE_HOVER_MIN_PROGRESS = 0.5; // hover-explainers only engage once "분리 상태" is meaningfully reached
  // item 2 bugfix (2nd pass): the previous getBoundingClientRect()-based
  // anchor still wasn't landing on the plate's actual edge in practice.
  // Rather than keep re-deriving the edge point from the plate's overall
  // bounding box (which can include ticks/hit-zones/text reaching further
  // than the plate's own outer circle, or for the text plate, isn't even
  // circular), this now places a literal, physically-positioned 1x1px
  // anchor DIV at the EXACT local point (cx+-R, cy) inside each plate's own
  // `.layer-group` -- a plain HTML element living in that SAME 3D-
  // transformed ancestor chain, so the browser's own compositor computes
  // its real screen position with zero manual 3D math on this end at all.
  // Every frame, only that one div's getBoundingClientRect() center is
  // read -- "CSS 3D 변환이 자동 반영됨." R = that plate's own EXPLODE_PLATES
  // outerR, EXCEPT the text plate, whose R is half its own rendered text-
  // block width (getBBox-measured; falls back to its nominal outerR in a
  // headless/no-SVG-layout context, same as item 1's own getBBox guard).
  var EXPLAINER_OUT1 = 24; // "바깥 방향 수평으로 24px"
  var EXPLAINER_DIAG_LEN = 30; // "위쪽 대각선 30px" -- 45deg, so dx=dy=30/sqrt(2)
  var EXPLAINER_DIAG_DX = EXPLAINER_DIAG_LEN / Math.SQRT2, EXPLAINER_DIAG_DY = EXPLAINER_DIAG_LEN / Math.SQRT2;
  var EXPLAINER_OUT2 = 80; // "수평 80px" -- this segment's far end IS the text start point
  var EXPLAINER_ANCHOR_DOT_R = 2; // 4px diameter -- "시작점에 지름 4px 흰 점"
  var EXPLAINER_PINNED_DOT_R = 3; // 6px diameter -- pinned plate's own dot, "6px로 키우고 채움 유지"
  var EXPLAINER_MIN_ROW_GAP = 36; // "판끼리 텍스트가 겹치지 않게 최소 세로 간격 36px"
  var EXPLAINER_IN_DUR = 200, EXPLAINER_OUT_DUR = 150; // "등장 0.2초... 0.15초 페이드아웃"
  var EXPLAINER_PIN_CLEAR_PROGRESS = 0.4; // "평면으로 되돌아가면(progress가 0.4 아래로 내려가면) 모든 고정 해제"
  var FIXED_TAIL = EXPLAINER_OUT1 + EXPLAINER_DIAG_DX + EXPLAINER_OUT2; // anchor -> text-start distance, used by updatePlateExplainers' own fit-scale solve below
  var EXPLAINER_FIT_MARGIN = 16; // px -- min gap kept between any explainer block's far edge and the viewport edge
  var EXPLAINER_FIT_MIN_SCALE = 0.6; // never shrink the scene past this just to fit explainer text

  function explodePlateById(id) {
    for (var i = 0; i < EXPLODE_PLATES.length; i++) if (EXPLODE_PLATES[i].id === id) return EXPLODE_PLATES[i];
    return null;
  }

  function getPlateAnchorR(plateId) {
    if (plateId === 'text') {
      if (typeof centerFixed.getBBox === 'function') {
        try { var bb = centerFixed.getBBox(); if (bb && bb.width > 0) return bb.width / 2; } catch (e) { /* headless/no-layout environment -- fall through */ }
      }
      return explodePlateById('text').outerR; // headless-safe fallback
    }
    return explodePlateById(plateId).outerR;
  }

  var leftAnchorEls = {}, rightAnchorEls = {}; // plate id -> invisible 1x1px anchor div, one per side
  function makeAnchorDiv(localX, localY) {
    var el = document.createElement('div');
    el.className = 'plate-anchor';
    el.style.left = localX.toFixed(2) + 'px';
    el.style.top = localY.toFixed(2) + 'px';
    return el;
  }
  function buildPlateExplainerAnchors() {
    EXPLODE_PLATES.forEach(function (p) {
      var R = getPlateAnchorR(p.id);
      var leftEl = makeAnchorDiv(CX - R, CY), rightEl = makeAnchorDiv(CX + R, CY);
      layerGroupEls[p.id].appendChild(leftEl);
      layerGroupEls[p.id].appendChild(rightEl);
      leftAnchorEls[p.id] = leftEl;
      rightAnchorEls[p.id] = rightEl;
    });
  }

  // the plate's real on-screen anchor point -- read directly off the
  // physically-positioned anchor div for that side, every frame. No
  // analytical projection math at all here anymore.
  function getPlateRealAnchor(plateId, side) {
    var el = side === 'right' ? rightAnchorEls[plateId] : leftAnchorEls[plateId];
    var rect = el.getBoundingClientRect();
    return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
  }

  // builds a partial-length polyline path string across an arbitrary
  // sequence of points, revealing `drawT` (0..1) of its TOTAL length --
  // generalizes the old 2-segment "diagonal then horizontal" drawing to
  // this item's new 3-segment shape without hand-rolled per-segment branches.
  function partialPolylinePath(points, drawT) {
    var segLens = [], totalLen = 0;
    for (var i = 1; i < points.length; i++) {
      var dx = points[i].x - points[i - 1].x, dy = points[i].y - points[i - 1].y;
      var len = Math.sqrt(dx * dx + dy * dy);
      segLens.push(len);
      totalLen += len;
    }
    var remaining = totalLen * clamp01(drawT);
    var d = 'M ' + points[0].x.toFixed(1) + ' ' + points[0].y.toFixed(1);
    for (var s = 0; s < segLens.length; s++) {
      if (remaining <= 0) break;
      if (segLens[s] <= 0 || remaining >= segLens[s]) {
        d += ' L ' + points[s + 1].x.toFixed(1) + ' ' + points[s + 1].y.toFixed(1);
        remaining -= segLens[s];
      } else {
        var frac = remaining / segLens[s];
        var px = points[s].x + (points[s + 1].x - points[s].x) * frac;
        var py = points[s].y + (points[s + 1].y - points[s].y) * frac;
        d += ' L ' + px.toFixed(1) + ' ' + py.toFixed(1);
        remaining = 0;
      }
    }
    return d;
  }

  function explodeProjectPoint(lx, ly, zLocal, t, diameter) {
    return explodeProjectLocalPoint(lx, ly, zLocal, t, diameter, innerWidth, innerHeight, CX, CY);
  }

  // topmost (highest live z) plate whose projected outer-boundary ELLIPSE
  // contains the given screen point -- "판 외곽 타원 영역 기준 판정, 위에
  // 있는 판이 우선". The ellipse falls out for free from the same
  // projection: a flat circle of radius R, rotated by rotateX, projects
  // (orthographically) to radiusX=R (unchanged) / radiusY=R*cos(rotateX).
  function hitTestPlateAt(clientX, clientY) {
    if (!lastExplodeT || explodeProgress <= EXPLODE_HOVER_MIN_PROGRESS) return null;
    var t = lastExplodeT;
    var rect = dialStage.getBoundingClientRect();
    var diameter = rect.width || 1;
    var pxPerUnit = diameter / D_UNIT;
    var best = null, bestZ = -Infinity;
    EXPLODE_PLATES.forEach(function (p) {
      // bezel has no LAYER_INFO entry -- "맨 아래 바깥 베젤 판은 설명 없음
      // (hover, 클릭해도 설명선 안 나옴)" -- excluded from hit-testing
      // entirely so hovering/clicking it can never set hoveredPlateId or
      // get pinned.
      if (!LAYER_INFO[p.id]) return;
      var center = explodeProjectPoint(CX, CY, t.z[p.id], t, diameter);
      var rx = p.outerR * pxPerUnit * t.sceneScale;
      var ry = rx * Math.cos(deg2rad(t.rotateX));
      if (rx < 1 || ry < 1) return;
      var nx = (clientX - center.x) / rx, ny = (clientY - center.y) / ry;
      if (nx * nx + ny * ny <= 1 && t.z[p.id] > bestZ) { bestZ = t.z[p.id]; best = p.id; }
    });
    return best;
  }

  var hoveredPlateId = null;
  var pinnedPlateIds = new Set(); // plate ids pinned open via click/tap -- independent of hover, several can be pinned at once
  var explainerFitScale = 1; // additional multiplier on the explode scene's own scale, see updatePlateExplainers' fit-scale solve
  var plateExplainerEls = {}; // plate id -> {path, nameEl, descEl, textWrap}
  var plateExplainerState = {}; // plate id -> {progress: 0..1}
  var explainerLinesSvg = document.getElementById('explainerLinesSvg');
  var plateExplainersContainer = document.getElementById('plateExplainers');

  // plate id -> measured px height of its whole explainer text block (title
  // + lines), used by computeExplainerRows below so the "판끼리 겹치지 않게"
  // stacking rule reacts to each plate's REAL rendered height instead of a
  // flat guess -- now that body text can run to several wrapped lines, a
  // flat gap alone isn't enough.
  var plateExplainerBoxHeight = {};
  function recomputeExplainerBoxHeights() {
    EXPLODE_PLATES.forEach(function (p) {
      if (!LAYER_INFO[p.id]) return;
      plateExplainerBoxHeight[p.id] = plateExplainerEls[p.id].textWrap.offsetHeight;
    });
  }

  function buildPlateExplainers() {
    EXPLODE_PLATES.forEach(function (p) {
      var info = LAYER_INFO[p.id];
      if (!info) return; // bezel: no explainer at all
      var path = svgEl('path', { class: 'explainer-line', d: '' }, explainerLinesSvg);
      // "시작점에 작은 점(지름 4px) 하나 찍어서 판과 선이 확실히 이어져
      // 보이게" -- a separate circle, positioned at the anchor every frame
      // right alongside the line itself.
      var dot = svgEl('circle', { class: 'explainer-dot', r: EXPLAINER_ANCHOR_DOT_R, cx: 0, cy: 0 }, explainerLinesSvg);
      var wrap = document.createElement('div');
      wrap.className = 'plate-explainer-text';
      var nameEl = document.createElement('div');
      nameEl.className = 'plate-explainer-name';
      nameEl.textContent = info.title; // "제목에 숫자는 쓰지마" -- info.no is kept in the data (still a useful ordering reference) but no longer rendered
      var linesWrap = document.createElement('div');
      linesWrap.className = 'plate-explainer-lines';
      info.lines.forEach(function (line) {
        var lineEl = document.createElement('div');
        lineEl.className = 'plate-explainer-desc ' + explainerLineLangClass(line);
        lineEl.textContent = line;
        linesWrap.appendChild(lineEl);
      });
      wrap.appendChild(nameEl); wrap.appendChild(linesWrap);
      plateExplainersContainer.appendChild(wrap);
      plateExplainerEls[p.id] = { path: path, dot: dot, textWrap: wrap, nameEl: nameEl, linesWrap: linesWrap };
      plateExplainerState[p.id] = { progress: 0 };
    });
    recomputeExplainerBoxHeights();
  }
  buildPlateExplainers();
  buildPlateExplainerAnchors();

  // item 2: each plate's hover-explainer ANCHOR is now its own REAL anchor
  // DIV position (getPlateRealAnchor, see above -- a physical element
  // living in that plate's own 3D-transformed ancestor chain, read via
  // getBoundingClientRect() every frame; no analytical projection at all).
  // The row's Y (the height the diagonal rises to) is precomputed once per
  // frame for all plates so the "최소 세로 간격 36px" rule can be enforced
  // BETWEEN plates sharing a side -- processed top-to-bottom (highest z
  // first), pushing a cramped natural gap apart rather than letting two
  // rows ever land within 36px of each other. Left/right plates never need
  // to check against each other: their text sits near their OWN opposite
  // plate edges, far enough apart horizontally to ever visually collide
  // regardless of row Y.
  // "블록 실제 높이 기준으로 재계산" -- since the text block is vertically
  // CENTERED on rowY (see .plate-explainer-text's translate(0,-50%)), the
  // real gap between two stacked blocks' rendered edges is
  // rowY_b - rowY_a - halfHeight_a - halfHeight_b, not just rowY_b - rowY_a
  // -- a flat 36px between CENTERS stopped being enough the moment body
  // text could run to several wrapped lines (up to ~340px wide, 16px/1.6
  // line-height Korean paragraphs).
  function computeExplainerRows(t) {
    var rows = {};
    ['left', 'right'].forEach(function (side) {
      var plates = EXPLODE_PLATES.filter(function (p) { return p.side === side && LAYER_INFO[p.id]; })
        .slice().sort(function (a, b) { return t.z[b.id] - t.z[a.id]; });
      var prevY = null, prevHalfH = 0;
      plates.forEach(function (p) {
        var anchor = getPlateRealAnchor(p.id, side);
        var halfH = (plateExplainerBoxHeight[p.id] || 0) / 2;
        var naturalY = anchor.y - EXPLAINER_DIAG_DY;
        var rowY = (prevY === null) ? naturalY : Math.max(naturalY, prevY + prevHalfH + EXPLAINER_MIN_ROW_GAP + halfH);
        rows[p.id] = { anchor: anchor, rowY: rowY };
        prevY = rowY; prevHalfH = halfH;
      });
    });
    return rows;
  }

  var explainerLastNow = null;
  function updatePlateExplainers(t) {
    var now = performance.now();
    var dtMs = explainerLastNow === null ? 0 : Math.max(0, now - explainerLastNow);
    explainerLastNow = now;
    var rows = computeExplainerRows(t);
    var screenCenterX = innerWidth / 2;
    var fitRatio = 1; // "공간이 부족하면 장면 scale을 조금 줄여서" -- most
      // restrictive ratio across every currently-visible explainer this
      // frame; applied to explainerFitScale once, after the loop below

    EXPLODE_PLATES.forEach(function (p) {
      if (!LAYER_INFO[p.id]) return; // bezel: no explainer elements exist at all
      var st = plateExplainerState[p.id];
      var isPinned = pinnedPlateIds.has(p.id);
      var target = (hoveredPlateId === p.id || isPinned) ? 1 : 0;
      var dur = target > st.progress ? EXPLAINER_IN_DUR : EXPLAINER_OUT_DUR;
      var step = dur > 0 ? dtMs / dur : 1;
      if (st.progress < target) st.progress = Math.min(target, st.progress + step);
      else if (st.progress > target) st.progress = Math.max(target, st.progress - step);

      var els = plateExplainerEls[p.id];
      if (st.progress <= 0) { els.path.style.opacity = '0'; els.dot.style.opacity = '0'; els.textWrap.style.opacity = '0'; return; }

      var isRight = p.side === 'right';
      var sign = isRight ? 1 : -1;
      var row = rows[p.id];
      var anchor = row.anchor;
      // "바깥 방향 수평으로 24px -> 위쪽 대각선 30px -> 수평 80px -> 텍스트"
      var p1 = { x: anchor.x + sign * EXPLAINER_OUT1, y: anchor.y };
      var p2 = { x: p1.x + sign * EXPLAINER_DIAG_DX, y: row.rowY };
      var p3 = { x: p2.x + sign * EXPLAINER_OUT2, y: row.rowY }; // text start point
      var endX = p3.x;

      // "선이 그어지듯 길이 0->1, 그 뒤 텍스트 페이드인" -- both within the
      // SAME overall 0.2s window: the line finishes drawing by the first
      // half of that window, the text then fades in across the rest of it.
      var drawT = clamp01(st.progress * 2);
      var textOp = clamp01(st.progress * 2 - 1);
      els.path.setAttribute('d', partialPolylinePath([anchor, p1, p2, p3], drawT));
      // item 6's hover-dim ("hover된 판의 선만 opacity 1, 나머지는 0.4") --
      // only one explainer line is ever drawing-in at a time in practice
      // (its own hoveredPlateId match), so its own opacity always resolves
      // to 1 while visible; this is really just the plain fade envelope.
      els.path.style.opacity = '1';
      // "시작점에 지름 4px 흰 점" -- pinned to the REAL anchor div's own
      // position, fading in alongside the line (not waiting for the later
      // text-fade half).
      els.dot.setAttribute('cx', anchor.x.toFixed(1));
      els.dot.setAttribute('cy', anchor.y.toFixed(1));
      els.dot.setAttribute('r', isPinned ? EXPLAINER_PINNED_DOT_R : EXPLAINER_ANCHOR_DOT_R);
      els.dot.style.opacity = drawT.toFixed(3);
      // right side: text starts AT endX, left-aligned ("왼쪽 정렬"). left
      // side: text ENDS at endX, right-aligned ("오른쪽 정렬") -- anchored
      // via CSS `right` (not `left`) so the block grows leftward from its
      // own measured width instead of needing that width known here.
      els.textWrap.classList.toggle('align-right', !isRight);
      if (isRight) {
        els.textWrap.style.left = (endX + 10) + 'px';
        els.textWrap.style.right = 'auto';
      } else {
        els.textWrap.style.right = (innerWidth - endX + 10) + 'px';
        els.textWrap.style.left = 'auto';
      }
      els.textWrap.style.top = row.rowY + 'px';
      els.textWrap.style.opacity = textOp.toFixed(3);

      // "화면 좌우 밖으로 나가지 않게 clamp, 공간이 부족하면 장면 scale을
      // 조금 줄여서 맞춤" -- #plateExplainers sits OUTSIDE .explode-scene
      // (see its own CSS comment), so this text block's width/position is
      // never itself affected by explainerFitScale -- only the ANCHOR
      // (read from the real, scene-scaled anchor div) moves when that scale
      // changes. Since anchor.x scales linearly around screenCenterX (the
      // same translate+scale chain that already keeps the whole exploded
      // stack visually centered at every progress), the exact ratio needed
      // to pull a specific overflowing block back on-screen can be solved
      // directly -- no need to iterate/guess and re-check next frame.
      var anchorDx = anchor.x - screenCenterX;
      if (Math.abs(anchorDx) >= 1) {
        var blockW = els.textWrap.offsetWidth || 0;
        if (isRight) {
          var farEdge = endX + 10 + blockW;
          var avail = innerWidth - EXPLAINER_FIT_MARGIN;
          if (farEdge > avail) {
            var neededDx = (avail - FIXED_TAIL - 10 - blockW) - screenCenterX;
            fitRatio = Math.min(fitRatio, anchorDx > 0 ? clamp(neededDx / anchorDx, EXPLAINER_FIT_MIN_SCALE, 1) : EXPLAINER_FIT_MIN_SCALE);
          }
        } else {
          var farEdgeL = endX - 10 - blockW;
          if (farEdgeL < EXPLAINER_FIT_MARGIN) {
            var neededDxL = (EXPLAINER_FIT_MARGIN + FIXED_TAIL + 10 + blockW) - screenCenterX;
            fitRatio = Math.min(fitRatio, anchorDx < 0 ? clamp(neededDxL / anchorDx, EXPLAINER_FIT_MIN_SCALE, 1) : EXPLAINER_FIT_MIN_SCALE);
          }
        }
      }
    });

    // shrink immediately/exactly (never want even one visible frame of
    // off-screen text); recover toward 1 gradually when nothing's
    // overflowing (re-shrinks right away again if that recovery itself
    // starts overflowing on a later frame).
    explainerFitScale = (fitRatio < 1)
      ? clamp(explainerFitScale * fitRatio, EXPLAINER_FIT_MIN_SCALE, 1)
      : Math.min(1, explainerFitScale + (1 - explainerFitScale) * 0.15);
  }

  // desktop hover: mousemove on dialStage while meaningfully exploded;
  // mobile: a tap toggles the SAME state (tap a plate to show it, tap
  // elsewhere to close) -- "탭하면 설명선 표시, 다른 곳 탭하면 닫힘".
  dialStage.addEventListener('mousemove', function (e) {
    if (explodeProgress <= EXPLODE_HOVER_MIN_PROGRESS) { if (hoveredPlateId !== null) hoveredPlateId = null; return; }
    hoveredPlateId = hitTestPlateAt(e.clientX, e.clientY);
  });
  dialStage.addEventListener('mouseleave', function () {
    hoveredPlateId = null;
  });
  // the explode-gesture's own pointerdown/up already classify a short,
  // low-movement press as a "click" (see endPointerGesture, the 'pending'
  // branch: movement never left GESTURE_COMMIT_PX AND heldMs<CLICK_MAX_MS)
  // -- hook into that SAME resolved-click moment for the pin toggle, for
  // both desktop click and mobile tap alike, rather than adding a second
  // competing listener. Because this sits behind that branch's own early
  // `return`, a plate click here never also falls through to
  // handleWindowClick/registerCenterTap below it -- no separate
  // stopPropagation needed.
  // "여러 판을 동시에 고정할 수 있음": pinnedPlateIds is a Set, so this just
  // adds/removes this one plate's id, leaving every other plate's own
  // pinned state untouched. Clicking empty space (hit===null) does nothing
  // -- only ESC and dropping back below EXPLAINER_PIN_CLEAR_PROGRESS clear
  // pins (see the keydown handler and applyExplodeTransforms).
  function togglePlatePin(clientX, clientY) {
    if (explodeProgress <= EXPLODE_HOVER_MIN_PROGRESS) return;
    var hit = hitTestPlateAt(clientX, clientY);
    if (!hit) return;
    if (pinnedPlateIds.has(hit)) pinnedPlateIds.delete(hit);
    else pinnedPlateIds.add(hit);
  }

  /* ============================================================
     CENTER VERSION B -- an alternate "orbit sphere" view for the center
     portfolio circle only. Version A (the existing PORTFOLIO/subtitle/
     meta/name text built above) is untouched; this just adds a second
     thing that can occupy the same spot, toggled by double-clicking the
     empty area inside the small center circle (never the outer ring-B
     project titles, which live at a completely different radius and keep
     working exactly as before in either version).

     The "flip" between them is a 2D scaleX squash-to-a-sliver-and-back
     illusion (NOT a real CSS 3D rotateY) -- it reads the same visually for
     a flat circle this size, pivots around a well-defined, explicit origin
     on both the SVG side (#centerContent, see transform-box/transform-
     origin in style.css) and the HTML side (this plain div's own natural
     center), and sidesteps every cross-browser quirk around mixing real
     CSS 3D perspective with SVG content.
     ============================================================ */

  var centerContentEl = document.getElementById('centerContent');
  var centerV2El = document.getElementById('centerV2');
  var centerV2Canvas = document.getElementById('centerV2Canvas');
  var centerV2Ctx = centerV2Canvas.getContext('2d');
  var centerV2LabelsContainer = document.getElementById('centerV2Labels');

  // the version-B center text ("PORTFOLIO" + "Works from objects to
  // Graphics") was removed entirely per explicit request -- version A's
  // own center text (a completely separate SVG/`centerContentEl` element)
  // is untouched.

  var CENTER_VERSION_KEY = 'npCenterVersion';
  var currentVersion = 'A'; // 'A' | 'B' -- the SETTLED version (mid-flip, see versionAnimFrom/To instead)
  var pendingStoredVersionB = false;
  try { pendingStoredVersionB = sessionStorage.getItem(CENTER_VERSION_KEY) === 'B'; } catch (e) { /* ignore */ }
  function persistCenterVersion(v) {
    try { sessionStorage.setItem(CENTER_VERSION_KEY, v); } catch (e) { /* ignore */ }
  }

  var VERSION_FLIP_DUR = 700;
  var versionAnimMode = 'idle'; // 'idle' | 'animating'
  var versionAnimStart = 0, versionAnimFrom = 'A', versionAnimTo = 'A', versionAnimSwapped = false;

  // shows exactly one of (A's SVG text) / (B's canvas+labels), with an
  // optional scaleX squash applied to whichever one is currently showing --
  // scaleX===1 means "settled, no transform at all" (cheaper + avoids any
  // stray sub-pixel blur from a no-op CSS transform sitting on the element).
  // every other version-A dial graphic besides the center text itself --
  // the outer bezel (ticks/numbers), ring A's fine scale, ring B (the 5
  // project titles/windows/dots/numbers), ring C's circle, and the mid
  // panel's own tick ring. All of it hides while version B is up (the
  // sphere now occupies the exact same full-dial real estate) and comes
  // back exactly as it was -- these groups are never touched otherwise, so
  // simply toggling `display` is lossless. The 3 hidden explode-only plates
  // need no entry here -- they're already invisible (opacity 0) whenever
  // not exploding, which is always true while version B shows (explode is
  // version-A-only, gated elsewhere), and centerFixed/layerTextBg are left
  // alone too, same as before -- version B's own opaque sphere disc already
  // fully covers that area regardless.
  function setOuterDialVisible(show) {
    var d = show ? '' : 'none';
    layerBezelBg.style.display = d; bezelFixed.style.display = d; ringAFixed.style.display = d;
    layerRingBBg.style.display = d; ringBFixed.style.display = d;
    layerMidBg.style.display = d; midPanelFixed.style.display = d;
    layerRingCBg.style.display = d; ringCFixed.style.display = d;
  }
  function applyVersionTransform(which, scaleX) {
    var tf = (scaleX === 1) ? '' : ('scaleX(' + scaleX.toFixed(4) + ')');
    if (which === 'A') {
      centerContentEl.style.display = '';
      centerContentEl.style.transform = tf;
      centerV2El.style.display = 'none';
    } else {
      centerV2El.style.display = '';
      centerV2El.style.transform = tf;
      centerContentEl.style.display = 'none';
    }
    setOuterDialVisible(currentVersion === 'A');
  }
  function applyVersionVisibility() { applyVersionTransform(currentVersion, 1); }
  applyVersionVisibility(); // baseline: version A, no transform, B hidden

  function startVersionFlip(toVersion) {
    if (toVersion === currentVersion && versionAnimMode === 'idle') return;
    if (globalPhase !== 'idle-center') return;
    if (explodeProgress > 0.02 || flipProgress > 0.02) return; // flat front-face only, same guard as handleWindowClick
    versionAnimMode = 'animating';
    versionAnimStart = performance.now();
    versionAnimFrom = currentVersion;
    versionAnimTo = toVersion;
    versionAnimSwapped = false;
  }
  function toggleCenterVersion() { startVersionFlip(currentVersion === 'A' ? 'B' : 'A'); }

  // instant switch, no animation -- used once, right as the intro finishes,
  // to silently restore whatever version this session last left B in.
  function setCenterVersionInstant(v) {
    currentVersion = v;
    versionAnimMode = 'idle';
    applyVersionVisibility();
  }
  function applyStoredCenterVersionIfNeeded() {
    if (pendingStoredVersionB && currentVersion === 'A') setCenterVersionInstant('B');
  }

  function updateVersionFlip(now) {
    if (versionAnimMode !== 'animating') return;
    var t = clamp01((now - versionAnimStart) / VERSION_FLIP_DUR);
    var e = easeInOutCubic(t);
    var triangle = 1 - Math.abs(2 * e - 1); // 0 at e=0/1, 1 at e=0.5 -- the "edge-on" instant
    var scaleX = Math.cos(deg2rad(90 * triangle));
    if (!versionAnimSwapped && e >= 0.5) {
      currentVersion = versionAnimTo; // commit the content swap exactly at the sliver (scaleX==0 at this instant, so it's invisible)
      persistCenterVersion(currentVersion);
      versionAnimSwapped = true;
    }
    applyVersionTransform(e < 0.5 ? versionAnimFrom : versionAnimTo, scaleX);
    if (t >= 1) {
      versionAnimMode = 'idle';
      currentVersion = versionAnimTo;
      applyVersionVisibility();
    }
  }

  // a click anywhere in the empty center circle (radius <= INNER_CIRCLE_R,
  // deliberately far inside even the smallest per-vertex RB_TITLE_GEOM
  // winInner, so a ring-B project-title click can never reach here) -- two
  // of them within CLICK_MAX_MS toggles
  // A<->B. Called from endPointerGesture, once a tap has ALREADY resolved
  // as "not on a ring title" and "short enough to be a click/tap at all."
  // the dial-face radius (world units) a screen point falls at, or -1 if
  // it's off the dial entirely -- doesn't care whether that radius is
  // "inside the empty center circle," "inside a ring title," or "out in
  // the empty band near the bezel"; registerCenterTap below is what
  // actually dispatches on the radius once it also knows the point isn't
  // on a ring title.
  function dialFaceRadiusAt(clientX, clientY) {
    var rect = dialStage.getBoundingClientRect();
    if (!rect.width) return -1;
    var cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    var scale = rect.width / 1000;
    var dx = clientX - cx, dy = clientY - cy;
    return Math.sqrt(dx * dx + dy * dy) / scale;
  }
  function hitTestCenterEmpty(clientX, clientY) {
    var r = dialFaceRadiusAt(clientX, clientY);
    return r >= 0 && r <= INNER_CIRCLE_R;
  }
  var lastCenterTapAt = -Infinity;
  // a double-click/double-tap ANYWHERE on the empty dial face (never on a
  // ring title -- registerCenterTap is only ever called when
  // dragDownTargetIndex<0, see endPointerGesture) dispatches on WHICH
  // empty area it landed in:
  //  - inside the small center circle (<=INNER_CIRCLE_R): toggles the
  //    center version A/B sphere, unrelated to the flip below.
  //  - anywhere else on the dial face, out to the bezel's own outer edge
  //    (the gap before/after the ring titles): flips to the CD back face
  //    -- restored to double-click/tap (not a native 'dblclick', same
  //    mobile-reliability reasoning as the version toggle above) per
  //    explicit request to remove the swipe-to-flip gesture entirely.
  //    Version-A-only, same as the swipe gesture it replaces.
  function registerCenterTap(clientX, clientY) {
    if (globalPhase !== 'idle-center') return;
    if (hitTestProjectWindow(clientX, clientY) >= 0) return; // never on a ring title (redundant with the caller's own check, kept explicit)
    var radius = dialFaceRadiusAt(clientX, clientY);
    if (radius < 0 || radius > BEZEL_OUTER1) return; // off the dial entirely
    var now = performance.now();
    if (now - lastCenterTapAt < CLICK_MAX_MS) {
      lastCenterTapAt = -Infinity; // consume -- a 3rd rapid tap starts a fresh pair, not an immediate 3rd toggle
      if (radius <= INNER_CIRCLE_R) toggleCenterVersion();
      else if (currentVersion === 'A') toggleFlip();
    } else {
      lastCenterTapAt = now;
    }
  }

  /* ---------- sphere scene: orbit/label layout + orthographic draw ---------- */

  // the sphere now fills the WHOLE dial -- same radius as version A's own
  // outermost bezel circle, not the small inner panel anymore (the double-
  // click hit-zone in hitTestCenterEmpty() above is unrelated and stays on
  // INNER_CIRCLE_R deliberately, per spec -- only the sphere's own size changed).
  var SPHERE_R = BEZEL_OUTER1;
  var CANVAS_B_SIZE = SPHERE_R * 2 + 8;
  var SPHERE_INK = '#F2F1EC'; // == --ink (the permanent dial/sphere line color), written literally since canvas can't read a CSS var -- color-inversion: version B's face/border/orbits/labels/ship all draw in this one color now (no more '#111111'/'#FFFFFF' face fill)
  var SPHERE_LARGE_TILTS = [
    { pitch: deg2rad(58), roll: deg2rad(12) },
    { pitch: deg2rad(-48), roll: deg2rad(100) }
  ];
  var SPHERE_SMALL_TILT = { pitch: deg2rad(22), roll: deg2rad(-15) };
  var SPHERE_LARGE_SPEED = 6; // deg/sec -- full revolution ~60s ("천천히 공전")
  var SPHERE_SMALL_SPEED = 30; // deg/sec -- small orbits move faster, per spec
  // the 2 small orbits' own radii, as a fraction of SPHERE_R -- grown from
  // the original [0.45, 0.22] so the dots/labels/field-names sitting on
  // them clear the center PORTFOLIO text ("가운데 PORTFOLIO 텍스트에
  // 가려지지 않도록"). Everything else about the sphere's proportions
  // (large orbits, wireframe, bezel) is untouched.
  var SPHERE_SMALL_RADIUS_FRACS = [0.6, 0.4];

  // one field assigned per orbit -- 2 large (great-circle) orbits + 2 small
  // (concentric) orbits, 4 total. `idx` indexes into SPHERE_LARGE_TILTS (for
  // kind:'large') or SPHERE_SMALL_RADIUS_FRACS (for kind:'small'). `basePhase`
  // is both the field-name text's own anchor angle AND the first listed
  // project's fixed orbit position -- see the SPHERE_LABELS build below,
  // which spreads multiple projects sharing one orbit evenly (180 apart for
  // 2, as PRODUCT DESIGN's ANOX/SPORA are here).
  var ORBITS = [
    { name: 'PRODUCT DESIGN', projects: ['anox', 'spora'], kind: 'large', idx: 0, basePhase: 20 },
    { name: 'EDITORIAL DESIGN', projects: ['the-receipt-book'], kind: 'large', idx: 1, basePhase: 260 },
    { name: 'BRAND DESIGN', projects: ['post-script'], kind: 'small', idx: 0, basePhase: 70 },
    { name: 'CMF DESIGN', projects: ['material-study'], kind: 'small', idx: 1, basePhase: 150 }
  ];
  ORBITS.forEach(function (o) { o.key = o.kind + '-' + o.idx; });
  function sphereOrbitTilt(kind, idx) { return kind === 'large' ? SPHERE_LARGE_TILTS[idx] : SPHERE_SMALL_TILT; }
  function sphereOrbitRadius(kind, idx) { return kind === 'large' ? SPHERE_R : SPHERE_R * SPHERE_SMALL_RADIUS_FRACS[idx]; }

  // 6 project labels, 3 per large orbit, evenly-ish spread -- project index
  // order matches PROJECTS/the ring-B titles exactly (ANOX...DRAWING), so
  // clicking label i moves the camera exactly like clicking ring title i.
  // Label box size/font stay fixed relative to the DIAL (not scaled up
  // further just because SPHERE_R grew) -- but per this turn's spec they're
  // themselves now ~2.5x bigger than before (font 15->32, padding 3px 6px
  // -> 8px 16px, point-to-box gap 8px -> 10px), so a label sitting right
  // out on the R-radius orbit can still stick out past the now-bigger-box's
  // own reach; see each entry's own `maxRadius` below.
  var SPHERE_LABEL_FONT = 32; // world units
  var SPHERE_LABEL_PAD_V = 8, SPHERE_LABEL_PAD_H = 16;
  var SPHERE_LABEL_GAP = 10; // point -> box placement offset (both x and y)
  // fixed per-project dot diameter (was 7-9px random) -- "지금보다 조금 크게,
  // 서로 조금씩 다르게 (고정값)", index-aligned with PROJECTS (ANOX/POST
  // SCRIPT/SPORA/THE RECEIPT BOOK/MATERIAL STUDY).
  var SPHERE_PROJECT_DOT_SIZE = [11, 9, 12, 10, 8];

  // built from ORBITS, not hand-listed per project anymore -- each project
  // sits at a FIXED angle (`phase`) on its assigned orbit (never advances
  // over time; see updateCenterVersionB) and, when its orbit holds more than
  // one project, those projects are spread evenly around it starting at
  // `basePhase` (180 apart for PRODUCT DESIGN's 2).
  var SPHERE_LABELS = [];
  ORBITS.forEach(function (orbit) {
    var n = orbit.projects.length;
    orbit.projects.forEach(function (pid, pidx) {
      var projIndex = PROJECTS.findIndex(function (p) { return p.id === pid; });
      SPHERE_LABELS.push({
        project: projIndex,
        orbitKind: orbit.kind,
        orbitIdx: orbit.idx,
        orbitKey: orbit.key,
        phase: orbit.basePhase + pidx * (360 / n)
      });
    });
  });
  // each label's own box WIDTH -- real canvas-measured text width (matching
  // .sphere-label's actual font, var(--font-led)/LED Light) plus the same
  // 8px/16px padding + border the real CSS box uses, rather than a flat
  // "charCount * fontSize * ratio" guess -- that guess was tuned by eye
  // against whichever font happened to be active at the time, so it goes
  // wrong (over- or under-estimating the real rendered width) the moment
  // the font changes. Real measurement adapts automatically to any font,
  // including re-running after document.fonts.ready below once the real
  // LED Light metrics are actually available (see
  // recomputeSphereLabelBoxSizes). Only used for the layout math that keeps
  // a label off the dial's edge (clampPointToReach) -- the box's own ON-
  // SCREEN width is unrelated CSS auto-sizing (padding + content, no fixed
  // width), already exactly "글자에 맞춰 자동 조정" regardless of this value.
  function computeSphereLabelBoxWidth(title) {
    measureCtx.font = SPHERE_LABEL_FONT + 'px ' + FONT_LED_STACK;
    var w = measureCtx.measureText(title).width;
    if (w <= 0) w = title.length * SPHERE_LABEL_FONT * 0.62; // headless/no-canvas-text fallback
    return w + 2 * SPHERE_LABEL_PAD_H + 2;
  }
  // each label's own estimated box size (used both to keep it off the
  // dial's edge -- see clampPointToReach in updateCenterVersionB, an EXACT
  // per-current-position pullback, not a flat worst-case radius, so a short
  // title's orbit isn't needlessly shrunk just because a longer one shares
  // the array) and its own fixed dot diameter.
  SPHERE_LABELS.forEach(function (lbl) {
    var title = PROJECTS[lbl.project].title;
    lbl.boxW = computeSphereLabelBoxWidth(title);
    lbl.boxH = SPHERE_LABEL_FONT * 1.3 + 2 * SPHERE_LABEL_PAD_V + 2; // ~line height + v-padding + border
    lbl.dotSize = SPHERE_PROJECT_DOT_SIZE[lbl.project];
  });
  // [로딩 후 재계산] -- re-run once document.fonts.ready resolves (see the
  // hook near the end of the file): the measurement above may have run
  // against the fallback sans-serif if LED Light hadn't finished loading
  // yet. boxH's formula is a generic line-height estimate, not tied to any
  // specific font's metrics, so it doesn't need re-deriving here.
  function recomputeSphereLabelBoxSizes() {
    SPHERE_LABELS.forEach(function (lbl) {
      lbl.boxW = computeSphereLabelBoxWidth(PROJECTS[lbl.project].title);
    });
  }
  var SPHERE_DECOR = [
    { kind: 'large', orbitIdx: 0, phase: 95, shape: 'dot' },
    { kind: 'large', orbitIdx: 1, phase: 260, shape: 'triangle' },
    { kind: 'small', radiusFrac: 0.6, phase: 10, shape: 'dot' },
    { kind: 'small', radiusFrac: 0.6, phase: 190, shape: 'triangle' },
    { kind: 'small', radiusFrac: 0.4, phase: 70, shape: 'dot' },
    { kind: 'small', radiusFrac: 0.4, phase: 250, shape: 'triangle' }
  ];
  // plain decorative dots (not the labeled project ones) get a fixed/random
  // diameter in 3-9px, picked once at build time rather than every frame.
  // Unlike the project points (now fixed in place), these keep drifting
  // around their orbit over time, unchanged -- "프로젝트가 아닌 작은 점들은
  // 지금처럼 궤도를 따라 움직여도 됨".
  SPHERE_DECOR.forEach(function (d) { if (d.shape === 'dot') d.dotSize = 3 + Math.random() * 6; });

  /* ---------- orbit field-name text ("PRODUCT DESIGN" etc.), drawn letter
     by letter directly along each orbit's own 3D curve -- see
     orbitFieldLetterPositions/drawOrbitFieldLabel, called from
     drawSphereFrame. ---------- */
  var ORBIT_FIELD_FONT = 16; // world units/px -- "9px -> 16px"
  var ORBIT_FIELD_LETTER_SPACING_EM = 0.08; // "0.08em"
  var ORBIT_FIELD_GAP = 5; // "글자가 커졌으니 선에서 띄우는 간격 3px -> 5px"
  var ORBIT_FIELD_START_OFFSET_DEG = 40; // "그 궤도 프로젝트 점에서 약 40° 떨어진 구간"

  // one letter's own projected anchor + the SAME small ANGLE STEP used to
  // place every letter, all evaluated in the orbit's own local plane before
  // tilt/tumble (so "3px outside the line" means 3 local radius-units
  // further out, carried through the exact same 3D rotation as the orbit
  // itself, not a screen-space guess) -- degPerChar is derived from the
  // orbit's OWN radius so the actual on-screen letter spacing stays roughly
  // constant regardless of which orbit (large or small) the text sits on.
  function orbitFieldLetterPositions(text, anchorAngleDeg, radius, tilt, ang) {
    var charArcLen = ORBIT_FIELD_FONT * (1 + ORBIT_FIELD_LETTER_SPACING_EM) * 0.62;
    var degPerChar = charArcLen / radius * (180 / Math.PI);
    var startAngle = anchorAngleDeg + ORBIT_FIELD_START_OFFSET_DEG;
    var n = text.length;
    var raw = [];
    for (var i = 0; i < n; i++) {
      var a = startAngle + i * degPerChar;
      raw.push({ a: a, w: orbitWorldPoint(radius + ORBIT_FIELD_GAP, a, tilt, ang) });
    }
    // if walking the letters in increasing-angle order moves RIGHT to LEFT
    // on screen, the word would otherwise render backwards -- fixed by
    // reading the string in reverse at these same positions (so the
    // leftmost screen position still gets the word's own first letter),
    // and flipping each individual glyph's own rotation by 180 deg so no
    // single letter itself ends up upside-down/mirrored either -- "글자가
    // 투영상 뒤집혀 읽히는 구간에서는 글자 순서와 방향을 반대로".
    var reversed = n > 1 && (raw[n - 1].w[0] < raw[0].w[0]);
    var chars = reversed ? text.split('').reverse() : text.split('');
    return raw.map(function (p, i) {
      var w2 = orbitWorldPoint(radius + ORBIT_FIELD_GAP, p.a + 0.5, tilt, ang);
      var rot = Math.atan2(w2[1] - p.w[1], w2[0] - p.w[0]);
      if (reversed) rot += Math.PI;
      return { ch: chars[i], x: p.w[0], y: p.w[1], rot: rot, behind: p.w[2] < 0 };
    });
  }
  function drawOrbitFieldLabel(ctx, text, anchorAngleDeg, radius, tilt, ang, highlightAmt) {
    var letters = orbitFieldLetterPositions(text, anchorAngleDeg, radius, tilt, ang);
    ctx.save();
    ctx.font = '500 ' + ORBIT_FIELD_FONT + 'px ' + FONT_TEXT_STACK; // "분야 이름" -- Neue Haas Grotesk Medium
    ctx.fillStyle = SPHERE_INK;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    letters.forEach(function (L) {
      var baseOp = L.behind ? 0.2 : 0.6; // "투명도 0.4 -> 0.6 (뒤쪽 0.2)"
      ctx.globalAlpha = lerp(baseOp, 1, highlightAmt); // hover: "분야 이름만 opacity 1"
      ctx.save();
      ctx.translate(L.x, L.y);
      ctx.rotate(L.rot);
      ctx.fillText(L.ch, 0, 0);
      ctx.restore();
    });
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  // fixed spin axis -- "화면 수직에서 약 25° 기울고, 화면 안쪽으로 약 20° 기운
  // 고정 벡터": start from straight-down screen-vertical (0,1,0), tilt 25°
  // within the screen's own XY plane, then tilt another 20° toward the
  // viewer (+Z). Already unit length by construction (cos^2*sin^2+cos^2*cos^2+sin^2=1).
  var SPHERE_AXIS = (function () {
    var a1 = deg2rad(25), a2 = deg2rad(20);
    return [Math.sin(a1) * Math.cos(a2), Math.cos(a1) * Math.cos(a2), Math.sin(a2)];
  })();
  var SPHERE_ROT_SPEED = 2 * Math.PI / 24; // rad/sec, "한 바퀴 약 24초"

  // constant-rate spin around ONE fixed axis, always the same direction --
  // REPLACES the old multi-sine yaw/pitch/roll composition entirely (that
  // was the literal cause of the "멈췄다 방향이 바뀌는" look). Purely a
  // function of `tSec`, so "각도는 속도를 적분해서 누적" and never jumps --
  // see updateSphereTimeScale for how `tSec`'s own rate (not the angle
  // formula here) is what actually eases smoothly around a hover change.
  function sphereTumbleAngles(tSec) {
    return { axis: SPHERE_AXIS, angle: tSec * SPHERE_ROT_SPEED };
  }
  // a point at `angleDeg` around a circle of `radius`, tilted by `tilt`
  // (fixed on the sphere's own body) then carried by the shared whole-body
  // spin (`ang`, see sphereTumbleAngles) -- the one thing every rotating
  // element below is built from.
  function orbitWorldPoint(radius, angleDeg, tilt, ang) {
    var local = circlePoint3(radius, angleDeg);
    var tilted = rotate3(local, 0, tilt.pitch, tilt.roll);
    return rotateAroundAxis(tilted, ang.axis, ang.angle);
  }

  function setupCenterV2Canvas() {
    var dpr = (typeof devicePixelRatio !== 'undefined' && devicePixelRatio) ? devicePixelRatio : 1;
    centerV2Canvas.width = CANVAS_B_SIZE * dpr;
    centerV2Canvas.height = CANVAS_B_SIZE * dpr;
    centerV2Canvas.style.width = CANVAS_B_SIZE + 'px';
    centerV2Canvas.style.height = CANVAS_B_SIZE + 'px';
    centerV2Canvas.style.left = (-CANVAS_B_SIZE / 2) + 'px';
    centerV2Canvas.style.top = (-CANVAS_B_SIZE / 2) + 'px';
    centerV2Ctx.setTransform(dpr, 0, 0, dpr, (CANVAS_B_SIZE / 2) * dpr, (CANVAS_B_SIZE / 2) * dpr);
  }
  setupCenterV2Canvas();

  // pure geometry for the 3 fixed (never-rotating) screen-space axes + the
  // 4 arrowheads on the two diagonal ones -- exposed separately from the
  // actual canvas drawing so it's directly testable (and so drawSphereFrame
  // itself doesn't have to re-derive the per-arrow direction logic inline).
  function sphereFixedAxisArrow(dir, sign, pointInward, R) {
    var mid = [dir[0] * sign * R * 0.5, dir[1] * sign * R * 0.5];
    var pointDir = pointInward ? -sign : sign;
    var tip = [mid[0] + dir[0] * pointDir, mid[1] + dir[1] * pointDir];
    return { mid: mid, tip: tip };
  }
  function sphereFixedAxisGeometry(R) {
    var axAngle1 = deg2rad(14), dir1 = [Math.cos(axAngle1), Math.sin(axAngle1)]; // upper-left -> lower-right, "-14deg"
    var axAngle2 = deg2rad(12), dir2 = [Math.cos(axAngle2), -Math.sin(axAngle2)]; // lower-left -> upper-right, "+12deg"
    return {
      vertical: { from: [0, -R], to: [0, R] },
      diag1: { dir: dir1, from: [-dir1[0] * R, -dir1[1] * R], to: [dir1[0] * R, dir1[1] * R] },
      diag2: { dir: dir2, from: [-dir2[0] * R, -dir2[1] * R], to: [dir2[0] * R, dir2[1] * R] },
      arrows: [
        sphereFixedAxisArrow(dir1, -1, true, R),  // -14deg axis, left half, points toward center
        sphereFixedAxisArrow(dir1, 1, true, R),   // -14deg axis, right half, points toward center
        sphereFixedAxisArrow(dir2, 1, false, R),  // +12deg axis, right half, points outward
        sphereFixedAxisArrow(dir2, -1, false, R)  // +12deg axis, left half, points outward
      ]
    };
  }

  function drawArrowhead(ctx, pA, pB, size) {
    var dx = pB[0] - pA[0], dy = pB[1] - pA[1];
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var ux = dx / len, uy = dy / len, px = -uy, py = ux;
    ctx.beginPath();
    ctx.moveTo(pA[0] + ux * size, pA[1] + uy * size);
    ctx.lineTo(pA[0] - ux * size * 0.5 + px * size * 0.5, pA[1] - uy * size * 0.5 + py * size * 0.5);
    ctx.lineTo(pA[0] - ux * size * 0.5 - px * size * 0.5, pA[1] - uy * size * 0.5 - py * size * 0.5);
    ctx.closePath();
    ctx.fillStyle = SPHERE_INK;
    ctx.fill();
  }

  function drawSphereFrame(tSec, ang, labelPts, orbitHighlightAmt, dotPts) {
    var ctx = centerV2Ctx, R = SPHERE_R;
    ctx.clearRect(-CANVAS_B_SIZE / 2, -CANVAS_B_SIZE / 2, CANVAS_B_SIZE, CANVAS_B_SIZE);

    // face fill removed entirely per color-inversion ("원판 면 채움... 전부
    // 삭제 -> 투명") -- the black page background shows through; only the
    // border outline survives, so the circle's shape still reads ("원판
    // 외곽 테두리는 1px #F2F1EC로 남겨서 원 형태가 보이게").
    ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2);
    ctx.lineWidth = 1; ctx.strokeStyle = SPHERE_INK; ctx.stroke();

    // fixed screen-space axes -- REPLACES the old SPHERE_AXES, which
    // rotated along with the sphere's own tumble; these 3 never move at
    // all, regardless of rotation ("구가 돌아도 절대 움직이지 않음"). Drawn
    // right after the face/before the orbits so the orbits paint on top of
    // them at any crossing point ("레이어는 궤도보다 아래"); clipped to the
    // disc itself so they never poke past its own edge.
    ctx.save();
    ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.clip();
    ctx.strokeStyle = SPHERE_INK; ctx.lineWidth = 0.75; ctx.globalAlpha = 0.7;
    ctx.setLineDash([4, 4]);

    var axes = sphereFixedAxisGeometry(R);
    [axes.vertical, axes.diag1, axes.diag2].forEach(function (line) {
      ctx.beginPath(); ctx.moveTo(line.from[0], line.from[1]); ctx.lineTo(line.to[0], line.to[1]); ctx.stroke();
    });

    ctx.setLineDash([]);

    // 4 small filled arrowheads, one per half-segment of the two diagonal
    // axes -- the -14deg axis points INWARD on both halves, the +12deg axis
    // points OUTWARD on both halves (per the reference image).
    var AXIS_ARROW_SIZE = 8;
    axes.arrows.forEach(function (arrow) { drawArrowhead(ctx, arrow.mid, arrow.tip, AXIS_ARROW_SIZE); });

    ctx.globalAlpha = 1;
    ctx.restore();

    // 3. two large tilted orbits (crossing great circles) -- line width
    // boosts 0.75->1.5 while that SPECIFIC orbit is hover-highlighted
    // ("프로젝트 라벨 hover 시 그 프로젝트 궤도... 선 1.5px로 강조").
    ORBITS.filter(function (o) { return o.kind === 'large'; }).forEach(function (orbit) {
      ctx.lineWidth = lerp(0.75, 1.5, orbitHighlightAmt[orbit.key] || 0);
      ctx.beginPath();
      for (var a = 0; a <= 360; a += 7.5) {
        var w = orbitWorldPoint(R, a, SPHERE_LARGE_TILTS[orbit.idx], ang);
        if (a === 0) ctx.moveTo(w[0], w[1]); else ctx.lineTo(w[0], w[1]);
      }
      ctx.stroke();
    });

    // 4. two small concentric orbits, same plane -- grown radii
    // (SPHERE_SMALL_RADIUS_FRACS), same hover line-width boost as the large
    // orbits above.
    ORBITS.filter(function (o) { return o.kind === 'small'; }).forEach(function (orbit) {
      ctx.lineWidth = lerp(0.75, 1.5, orbitHighlightAmt[orbit.key] || 0);
      var radius = R * SPHERE_SMALL_RADIUS_FRACS[orbit.idx];
      ctx.beginPath();
      for (var a2 = 0; a2 <= 360; a2 += 10) {
        var w2 = orbitWorldPoint(radius, a2, SPHERE_SMALL_TILT, ang);
        if (a2 === 0) ctx.moveTo(w2[0], w2[1]); else ctx.lineTo(w2[0], w2[1]);
      }
      ctx.stroke();
    });

    // 4.5 orbit field-name text, letter by letter along each orbit's own
    // curve, anchored ~40deg from that orbit's own (fixed) first project.
    ORBITS.forEach(function (orbit) {
      var radius = sphereOrbitRadius(orbit.kind, orbit.idx);
      var tilt = sphereOrbitTilt(orbit.kind, orbit.idx);
      drawOrbitFieldLabel(ctx, orbit.name, orbit.basePhase, radius, tilt, ang, orbitHighlightAmt[orbit.key] || 0);
    });

    // 4.7 the wandering ship + its fading dotted trail -- above the
    // axes/orbits/field-text, below the (DOM, always-on-top) label boxes;
    // ages trail dots on the ship's OWN paused clock (shipElapsedMs), never
    // raw wall-clock time, so they genuinely freeze while invisible too.
    shipTrail.forEach(function (dot) {
      var age = shipElapsedMs - dot.bornMs;
      ctx.globalAlpha = age <= SHIP_TRAIL_LIFE_MS ? 1 : clamp01(1 - (age - SHIP_TRAIL_LIFE_MS) / SHIP_TRAIL_FADE_MS);
      if (ctx.globalAlpha <= 0) return;
      ctx.beginPath(); ctx.arc(dot.x, dot.y, SHIP_TRAIL_DOT_R, 0, Math.PI * 2); ctx.fillStyle = SPHERE_INK; ctx.fill();
    });
    ctx.globalAlpha = 1;
    drawShip(ctx, shipPos, shipHeadingCurrent);

    // 6. center "sun" marker
    ctx.beginPath(); ctx.arc(0, 0, R * 0.05, 0, Math.PI * 2); ctx.stroke();
    for (var k = 0; k < 6; k++) {
      var a2 = deg2rad(k * 60);
      ctx.beginPath();
      ctx.moveTo(R * 0.05 * Math.cos(a2), R * 0.05 * Math.sin(a2));
      ctx.lineTo(R * 0.09 * Math.cos(a2), R * 0.09 * Math.sin(a2));
      ctx.stroke();
    }

    // 7. decorative dots + a few directional arrowheads -- a point rotated
    // onto the sphere's far side (z<0, viewer looks down +z) shrinks to 0.8x
    // its own diameter and dims to 0.35 opacity, same rule as the labeled
    // points below and the DOM label boxes' own `.behind` class.
    SPHERE_DECOR.forEach(function (d) {
      var speed = d.kind === 'large' ? SPHERE_LARGE_SPEED : SPHERE_SMALL_SPEED;
      var a = d.phase + speed * tSec;
      var tilt = d.kind === 'large' ? SPHERE_LARGE_TILTS[d.orbitIdx] : SPHERE_SMALL_TILT;
      var radius = d.kind === 'large' ? R : R * d.radiusFrac;
      var w = orbitWorldPoint(radius, a, tilt, ang);
      var behind = w[2] < 0;
      ctx.globalAlpha = behind ? 0.35 : 1;
      if (d.shape === 'dot') {
        var r = (d.dotSize / 2) * (behind ? 0.8 : 1);
        ctx.beginPath(); ctx.arc(w[0], w[1], r, 0, Math.PI * 2); ctx.fillStyle = SPHERE_INK; ctx.fill();
      } else {
        var w2 = orbitWorldPoint(radius, a + 2, tilt, ang);
        drawArrowhead(ctx, w, w2, 6 * (behind ? 0.8 : 1));
      }
      ctx.globalAlpha = 1;
    });

    // 8. the labeled project points themselves -- drawn from `dotPts`, the
    // RAW (never radially pulled-in) position exactly on the orbit circle
    // ("점 3D 좌표는 반드시 그 궤도 원 위의 점으로 계산"); `labelPts` (passed
    // separately, possibly pulled in to keep the label BOX on-screen) is
    // only ever used for positioning the DOM box itself, right after this
    // call returns, never for where the dot is actually drawn.
    dotPts.forEach(function (w, idx) {
      var behind = w[2] < 0;
      var r = (SPHERE_LABELS[idx].dotSize / 2) * (behind ? 0.8 : 1);
      ctx.globalAlpha = behind ? 0.35 : 1;
      ctx.beginPath(); ctx.arc(w[0], w[1], r, 0, Math.PI * 2); ctx.fillStyle = SPHERE_INK; ctx.fill();
      ctx.globalAlpha = 1;
    });
  }

  var sphereLabelEls = [];
  var sphereDescPosEls = [], sphereDescEls = [];
  var sphereHoveredLabel = -1;
  // 0.3 while any label is hovered, per spec -- the TARGET snaps instantly
  // on hover/unhover, but the actual `sphereTimeScale` used to advance the
  // clock eases toward it over SPHERE_TIME_SCALE_DUR (see
  // updateSphereTimeScale) so the sphere's own rotation SPEED changes
  // smoothly rather than snapping -- "속도 변화는 0.3초에 걸쳐 부드럽게."
  // Since the rotation angle itself is just `tSec*SPHERE_ROT_SPEED` (a
  // plain integral of this rate), easing the rate here is what keeps the
  // angle itself from ever jumping -- "각도는 속도를 적분해서 누적."
  var sphereTimeScale = 1;
  var sphereTimeScaleTarget = 1;
  var sphereTimeScaleAnimFrom = 1, sphereTimeScaleAnimStart = 0;
  var SPHERE_TIME_SCALE_DUR = 300;
  function setSphereTimeScaleTarget(target) {
    if (target === sphereTimeScaleTarget) return;
    sphereTimeScaleTarget = target;
    sphereTimeScaleAnimFrom = sphereTimeScale;
    sphereTimeScaleAnimStart = performance.now();
  }
  function updateSphereTimeScale(now) {
    var t = clamp01((now - sphereTimeScaleAnimStart) / SPHERE_TIME_SCALE_DUR);
    sphereTimeScale = lerp(sphereTimeScaleAnimFrom, sphereTimeScaleTarget, t);
  }

  /* ---------- tiny wandering ship + its fading dotted trail -- entirely
     independent of the sphere's own rotation ("구 회전과는 무관"), 2D in the
     disc's own screen plane. Everything here runs on the ship's OWN
     elapsed-time accumulator (`shipElapsedMs`), paused/resumed by
     updateCenterVersionB exactly like the sphere's own clock, but
     deliberately NEVER scaled by sphereTimeScale -- hovering a label slows
     the sphere's spin, not the ship. ---------- */
  var shipPos = [0, 0];
  var shipHeadingCurrent = 0;
  var shipCurrentSpeed = 0; // debug/test inspection only
  var shipElapsedMs = 0, shipLastNow = null;
  var shipTrailDropAcc = 0; // accumulated travel distance since the last dropped trail dot
  var shipTrail = []; // [{x,y,bornMs}], bornMs in shipElapsedMs units (not wall-clock)
  var SHIP_LEN = 12;
  var SHIP_SPEED_MIN = 40, SHIP_SPEED_MAX = 70; // px/s, "약 40~70px/초"
  var SHIP_BOOST_MULT = 1.6, SHIP_BOOST_DUR_MS = 400;
  var SHIP_BOOST_MIN_GAP_MS = 4000, SHIP_BOOST_MAX_GAP_MS = 8000; // "4~8초에 한 번"
  var SHIP_EDGE_R_FRAC = 0.9, SHIP_EDGE_SOFTEN_FRAC = 0.1; // steer inward starting at 0.9R, fully committed by 1.0R
  var SHIP_TRAIL_SPACING = 6; // px, "6px 간격"
  var SHIP_TRAIL_LIFE_MS = 2500, SHIP_TRAIL_FADE_MS = 1000; // "2.5초 그대로... 1초에 걸쳐 opacity 0"
  var SHIP_TRAIL_MAX = 300;
  var SHIP_TRAIL_DOT_R = 0.75; // 1.5px diameter

  // low-frequency, closed-form heading drift -- a sum of a few slow sines
  // (periods long enough, and amplitudes big enough relative to each
  // other, that the combined curve occasionally spikes into a sharper
  // turn or an S-curve rather than ever looking perfectly smooth/circular).
  function shipHeadingNoise(t) {
    return -(0.9 / 0.17) * Math.cos(t * 0.17 + 0.4) - (0.5 / 0.41) * Math.cos(t * 0.41 + 2.1) - (0.3 / 0.07) * Math.cos(t * 0.07 + 4.0);
  }
  function shipBaseSpeed(t) {
    var mid = (SHIP_SPEED_MIN + SHIP_SPEED_MAX) / 2, half = (SHIP_SPEED_MAX - SHIP_SPEED_MIN) / 2;
    return mid + half * Math.sin(t * 0.13 + 1.7);
  }
  // shortest-direction angle interpolation (plain lerp can go the long way
  // around past +-180deg) -- used to blend the wander heading toward
  // "straight back to center" near the disc edge.
  function lerpAngle(a, b, t) {
    var diff = ((b - a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    return a + diff * t;
  }
  var shipNextBoostAtMs = 4000, shipBoostUntilMs = -Infinity;

  function updateShip(now) {
    if (shipLastNow === null) { shipLastNow = now; return; } // first frame back -- no catch-up jump
    var dtMs = now - shipLastNow;
    shipLastNow = now;
    shipElapsedMs += dtMs; // real-time rate, NOT scaled by sphereTimeScale
    var t = shipElapsedMs / 1000, dtSec = dtMs / 1000;

    if (shipElapsedMs >= shipNextBoostAtMs) {
      shipBoostUntilMs = shipElapsedMs + SHIP_BOOST_DUR_MS;
      shipNextBoostAtMs = shipElapsedMs + SHIP_BOOST_MIN_GAP_MS + Math.random() * (SHIP_BOOST_MAX_GAP_MS - SHIP_BOOST_MIN_GAP_MS);
    }
    var boosted = shipElapsedMs < shipBoostUntilMs;
    var speed = shipBaseSpeed(t) * (boosted ? SHIP_BOOST_MULT : 1);
    shipCurrentSpeed = speed; // debug/test inspection only

    var desiredHeading = shipHeadingNoise(t);
    var distFromCenter = Math.sqrt(shipPos[0] * shipPos[0] + shipPos[1] * shipPos[1]);
    var edgeAvoid = clamp01((distFromCenter - SHIP_EDGE_R_FRAC * SPHERE_R) / (SHIP_EDGE_SOFTEN_FRAC * SPHERE_R));
    var headingToward = Math.atan2(-shipPos[1], -shipPos[0]); // straight back to the disc's own center
    shipHeadingCurrent = edgeAvoid > 0 ? lerpAngle(desiredHeading, headingToward, edgeAvoid) : desiredHeading;

    shipPos = [
      shipPos[0] + Math.cos(shipHeadingCurrent) * speed * dtSec,
      shipPos[1] + Math.sin(shipHeadingCurrent) * speed * dtSec
    ];

    shipTrailDropAcc += speed * dtSec;
    if (shipTrailDropAcc >= SHIP_TRAIL_SPACING) {
      shipTrailDropAcc = 0;
      shipTrail.push({ x: shipPos[0], y: shipPos[1], bornMs: shipElapsedMs });
      if (shipTrail.length > SHIP_TRAIL_MAX) shipTrail.shift();
    }
    while (shipTrail.length && shipElapsedMs - shipTrail[0].bornMs > SHIP_TRAIL_LIFE_MS + SHIP_TRAIL_FADE_MS) shipTrail.shift();
  }

  // simple rocket silhouette (nose + body + 2 small flared wings), local
  // +X = "forward" -- translated/rotated to the ship's live position and
  // heading. One single filled path, same style as drawArrowhead elsewhere.
  function drawShip(ctx, pos, heading) {
    var L = SHIP_LEN;
    ctx.save();
    ctx.translate(pos[0], pos[1]);
    ctx.rotate(heading);
    ctx.beginPath();
    ctx.moveTo(L * 0.5, 0);
    ctx.lineTo(L * 0.15, -L * 0.18);
    ctx.lineTo(L * 0.1, -L * 0.42);
    ctx.lineTo(-L * 0.1, -L * 0.22);
    ctx.lineTo(-L * 0.5, -L * 0.12);
    ctx.lineTo(-L * 0.5, L * 0.12);
    ctx.lineTo(-L * 0.1, L * 0.22);
    ctx.lineTo(L * 0.1, L * 0.42);
    ctx.lineTo(L * 0.15, L * 0.18);
    ctx.closePath();
    ctx.fillStyle = SPHERE_INK;
    ctx.fill();
    ctx.restore();
  }
  // which label's one-line description is currently showing -- desktop
  // hover sets this directly (so the very first click, while already
  // hovered, navigates immediately like before); on mobile (no real hover)
  // the first tap on a box sets it and shows the description, and a SECOND
  // tap on that SAME box (now that it matches) navigates instead.
  var sphereActiveDescIndex = -1;

  function showSphereDesc(idx) {
    // a tap on a different box while one description is already showing
    // (the mobile path -- no mouseleave ever fires to clean it up on its
    // own) must hide that PREVIOUS one, not just track the new index while
    // leaving the old description visibly stuck on screen.
    if (sphereActiveDescIndex !== -1 && sphereActiveDescIndex !== idx) {
      var prev = sphereDescEls[sphereActiveDescIndex];
      prev.style.transitionDuration = '0.12s';
      prev.classList.remove('visible');
    }
    sphereActiveDescIndex = idx;
    var d = sphereDescEls[idx];
    d.style.transitionDuration = '0.18s';
    d.classList.add('visible');
  }
  function hideSphereDesc(idx) {
    if (sphereActiveDescIndex === idx) sphereActiveDescIndex = -1;
    var d = sphereDescEls[idx];
    d.style.transitionDuration = '0.12s';
    d.classList.remove('visible');
  }
  function hideAllSphereDesc() {
    sphereDescEls.forEach(function (d) { d.style.transitionDuration = '0.12s'; d.classList.remove('visible'); });
    sphereActiveDescIndex = -1;
  }

  SPHERE_LABELS.forEach(function (lbl, idx) {
    var el = document.createElement('div');
    el.className = 'sphere-label';
    el.textContent = PROJECTS[lbl.project].title;
    el.style.fontSize = SPHERE_LABEL_FONT + 'px';
    el.style.padding = SPHERE_LABEL_PAD_V + 'px ' + SPHERE_LABEL_PAD_H + 'px';
    el.style.letterSpacing = '0.04em';
    centerV2LabelsContainer.appendChild(el);
    sphereLabelEls.push(el);

    // one-line description: a position-only outer wrapper (updated every
    // frame, no transition of its own -- transitioning a value that moves
    // every single frame would never settle) wrapping the actual fade/
    // slide-in content, whose CSS transition only ever reacts to the
    // `.visible` class toggling, never to the positioner's own movement.
    var descPos = document.createElement('div');
    descPos.className = 'sphere-desc-pos';
    var desc = document.createElement('div');
    desc.className = 'sphere-desc';
    desc.textContent = PROJECTS[lbl.project].oneLine || '';
    descPos.appendChild(desc);
    centerV2LabelsContainer.appendChild(descPos);
    sphereDescPosEls.push(descPos);
    sphereDescEls.push(desc);

    el.addEventListener('mouseenter', function () {
      sphereHoveredLabel = idx; setSphereTimeScaleTarget(0.3);
      el.classList.add('hovered');
      el.style.zIndex = '10'; // a hovered box always comes to front, even under heavy overlap
      showSphereDesc(idx);
    });
    el.addEventListener('mouseleave', function () {
      if (sphereHoveredLabel === idx) { sphereHoveredLabel = -1; setSphereTimeScaleTarget(1); }
      el.classList.remove('hovered');
      el.style.zIndex = '';
      hideSphereDesc(idx);
    });
    el.addEventListener('click', function (e) {
      e.stopPropagation();
      if (globalPhase !== 'idle-center' || currentVersion !== 'B') return;
      if (explodeProgress > 0.02 || flipProgress > 0.02) return;
      // mobile two-tap: first tap on a box shows its description and stops
      // there; a second tap on the SAME (already-showing) box navigates.
      // Desktop never actually hits the "show" branch on click at all --
      // mouseenter already called showSphereDesc before any click landed.
      if (sphereActiveDescIndex !== idx) { showSphereDesc(idx); return; }
      enterWheelFromDial(lbl.project);
    });
  });

  // [로딩 후 재계산] -- re-run everything that measured text against canvas
  // or real DOM layout at build() time, which may have run before its real
  // font finished loading:
  // - ring B's project titles (fitTitleFontSize/measureCapHeightPx, Bebas
  //   Neue)
  // - version B's sphere-label box-width estimate (computeSphereLabelBoxWidth,
  //   LED Light) -- SPHERE_LABELS is read fresh every frame by
  //   updateCenterVersionB, so updating lbl.boxW in place here is all that's
  //   needed; no separate "redraw" step.
  // - the exploded-view explainer blocks' own cached heights
  //   (plateExplainerBoxHeight, Bebas Neue title + Haas Grotesk/system-
  //   Hangul body lines) -- unlike the explainer's POSITION (recomputed
  //   every frame by updatePlateExplainers regardless), this height is only
  //   measured once and cached, since it feeds computeExplainerRows' own
  //   min-row-gap stacking math.
  // Every OTHER font-width-dependent thing in this file (the hover-explainer
  // lines' position/shape, the orbit-field "분야 이름" label arc layout,
  // version B's hover-description position) is already recomputed every
  // single frame regardless (updatePlateExplainers/drawOrbitFieldLabel/
  // updateCenterVersionB's own position code all run continuously), so
  // there's nothing else that needs a one-time redo here.
  try {
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        recomputeRbTitleFontSizes();
        recomputeSphereLabelBoxSizes();
        recomputeExplainerBoxHeights();
      });
    }
  } catch (e) { /* ignore */ }

  var versionBElapsedMs = 0, versionBLastNow = null;
  // per-orbit (keyed by orbit.key) 0..1 hover-highlight ramp, 0.2s linear
  // either direction -- runs on REAL wall-clock time, deliberately NOT
  // scaled by sphereTimeScale (that's the sphere's own rotation slowing
  // down while hovering, a separate concept from how fast this highlight
  // itself fades in/out).
  var orbitHighlightAmt = {};
  var ORBIT_HIGHLIGHT_DUR = 200;
  var lastDotPts = []; // the last frame's raw (always-exactly-on-orbit) project points -- debug/test inspection only

  // runs the sphere's own simulated clock + redraw -- only while it's
  // actually possible to see (idle-center, and either B is the settled
  // version or a flip animation involving B is in flight); otherwise the
  // clock is explicitly paused (not just skipped-and-caught-up) so coming
  // back to it later resumes from exactly where it left off.
  function updateCenterVersionB(now) {
    var relevant = globalPhase === 'idle-center' && (currentVersion === 'B' || versionAnimMode === 'animating');
    if (!relevant) {
      versionBLastNow = null;
      shipLastNow = null; // "버전 B가 화면에 안 보일 때는 일시정지" -- same no-catch-up-jump pattern as the sphere's own clock
      if (sphereActiveDescIndex !== -1) hideAllSphereDesc(); // don't leave a description stuck visible off-screen
      return;
    }
    if (versionBLastNow === null) { versionBLastNow = now; return; } // first frame back -- no catch-up jump
    var rawDtMs = now - versionBLastNow;
    updateSphereTimeScale(now); // ease sphereTimeScale toward its target BEFORE using it to advance the clock below
    versionBElapsedMs += rawDtMs * sphereTimeScale;
    versionBLastNow = now;
    updateShip(now); // real-time rate, deliberately NOT scaled by sphereTimeScale -- "구 회전과는 무관"

    var tSec = versionBElapsedMs / 1000;
    var ang = sphereTumbleAngles(tSec);

    var hoveredOrbitKey = sphereHoveredLabel >= 0 ? SPHERE_LABELS[sphereHoveredLabel].orbitKey : null;
    var highlightStep = rawDtMs / ORBIT_HIGHLIGHT_DUR;
    ORBITS.forEach(function (orbit) {
      var target = (orbit.key === hoveredOrbitKey) ? 1 : 0;
      var cur = orbitHighlightAmt[orbit.key] || 0;
      if (cur < target) cur = Math.min(target, cur + highlightStep);
      else if (cur > target) cur = Math.max(target, cur - highlightStep);
      orbitHighlightAmt[orbit.key] = cur;
    });

    // each project point sits at its own FIXED phase -- "궤도를 따라 공전하지
    // 않고 그 자리에 붙어 있음. 구가 회전하면 궤도와 함께만 움직임" -- so,
    // unlike before, there is no time-dependent angle term here at all; the
    // sphere's own whole-body spin (ang.axis/ang.angle, baked into orbitWorldPoint)
    // is the ONLY thing that ever moves these points from frame to frame.
    var dotPts = SPHERE_LABELS.map(function (lbl) {
      var tilt = sphereOrbitTilt(lbl.orbitKind, lbl.orbitIdx);
      var radius = sphereOrbitRadius(lbl.orbitKind, lbl.orbitIdx);
      return orbitWorldPoint(radius, lbl.phase, tilt, ang);
    });
    lastDotPts = dotPts;
    // the label BOX's own anchor -- pulled radially inward from the dot's
    // true (always-on-orbit) position, exactly as far as THIS frame's own
    // angle actually requires (not a flat worst-case-for-every-angle
    // radius), whenever the box's far corner (GAP+boxW right, GAP+boxH up
    // from the dot) would otherwise cross the dial's edge. This affects
    // ONLY where the box is drawn, never the dot itself (see dotPts above
    // and drawSphereFrame's own section 8).
    var labelPts = dotPts.map(function (p, idx) {
      var lbl = SPHERE_LABELS[idx];
      var offset = [SPHERE_LABEL_GAP + lbl.boxW, -(SPHERE_LABEL_GAP + lbl.boxH)];
      return clampPointToReach(p, offset, SPHERE_R);
    });

    drawSphereFrame(tSec, ang, labelPts, orbitHighlightAmt, dotPts);

    labelPts.forEach(function (w, idx) {
      var bx = w[0] + SPHERE_LABEL_GAP, by = w[1] - SPHERE_LABEL_GAP; // box's own bottom-left corner, in world space
      var el = sphereLabelEls[idx];
      el.style.transform = 'translate(' + bx.toFixed(1) + 'px,' + by.toFixed(1) + 'px) translateY(-100%)';
      el.classList.toggle('behind', w[2] < 0); // rotated onto the sphere's far side (viewer looks down +z)
      // description sits DESC_GAP (6px) below the box's own bottom edge,
      // left-aligned to the box's own left edge -- follows it every frame
      // regardless of whether it's currently showing.
      sphereDescPosEls[idx].style.transform = 'translate(' + bx.toFixed(1) + 'px,' + (by + 6).toFixed(1) + 'px)';
    });
  }

  /* ============================================================
     MAIN LOOP -- the only things this ever touches per frame are #world's
     transform, the --ink/--paper theme vars (only while the intro's zoom
     is in progress), and the existing explode/flip transforms. The SVG
     content itself is built once and never redrawn.
     ============================================================ */

  function frame(now) {
    // outer-ring rotate inertia + snap-to-slot: while NOT actively dragging
    // the ring (gesturePhase 'rotate' handles its own update live in
    // pointermove above), 'coasting' decays ringRotVelocity by exponential
    // decay same as before ("마우스 떼면 관성으로 부드럽게 멈추게") -- the
    // instant that velocity is spent (or there never was any), it falls
    // straight into 'snapping', easing ringRotationDeg to the nearest
    // PROJECT_STEP-multiple angle so a project always ends up exactly at
    // the top ("가장 가까운 각도로 부드럽게 착 붙게").
    if (ringSnapMode === 'coasting') {
      var ringDt = ringRotLastT ? now - ringRotLastT : 16.7;
      ringDt = Math.min(ringDt, 64); // guard against a huge dt after a tab was backgrounded
      if (Math.abs(ringRotVelocity) >= RING_ROT_VELOCITY_STOP) {
        ringRotationDeg += ringRotVelocity * ringDt;
        ringRotVelocity *= Math.exp(-RING_ROT_FRICTION * ringDt);
        applyRingRotation();
        ringRotLastT = now;
      } else {
        ringRotVelocity = 0;
        ringSnapMode = 'snapping';
        ringSnapStart = now;
        ringSnapFrom = ringRotationDeg;
        ringSnapTo = Math.round(ringRotationDeg / PROJECT_STEP) * PROJECT_STEP;
      }
    } else if (ringSnapMode === 'snapping') {
      var snapT = clamp01((now - ringSnapStart) / RING_SNAP_DUR);
      ringRotationDeg = lerp(ringSnapFrom, ringSnapTo, easeOutQuart(snapT)); // "같은 easeOutQuart로 통일" -- same curve as every other camera/snap move in this file
      applyRingRotation();
      if (snapT >= 1) { ringRotationDeg = ringSnapTo; ringSnapMode = 'idle'; applyRingRotation(); }
    }

    var cf = currentCameraFrame(now); // also runs every phase's own per-frame update as a side effect (intro reveal, camPhi snap/drag, the entry/exit choreography) -- see currentCameraFrame's own dispatch
    var vw = innerWidth, vh = innerHeight;
    // translate(screen center) rotate(-rot) scale(s) translate(-x,-y) --
    // world point (cf.x,cf.y) ends up at screen center, rotated/zoomed by
    // rot/s. Every satellite's REAL world position (SAT_POS) never changes;
    // only this one shared transform does ("원은 절대 안 움직이고 카메라만
    // 움직이는 방식").
    worldEl.style.transform =
      'translate(' + (vw / 2).toFixed(2) + 'px,' + (vh / 2).toFixed(2) + 'px) ' +
      'rotate(' + (-cf.rot).toFixed(3) + 'deg) ' +
      'scale(' + cf.s.toFixed(5) + ') ' +
      'translate(' + (-cf.x).toFixed(2) + 'px,' + (-cf.y).toFixed(2) + 'px)';
    // counter-rotate every satellite's own content wrapper by the SAME
    // `rot` the ambient camera just applied (not its negative) -- composed
    // with #world's own rotate(-rot), the two cancel to net zero for every
    // circle, every frame, regardless of phase or which project (if any)
    // is centered -- "항상 화면 기준 정방향(수직)으로 보이게".
    var satRotStr = 'rotate(' + cf.rot.toFixed(3) + 'deg)';
    for (var sri = 0; sri < N; sri++) satRotWrapEls[sri].style.transform = satRotStr;
    // "전체 보기에서만 가운데 다이얼 원을 1.35배로" -- dialStage's own base CSS
    // (left:-500px/top:-500px, width/height:1000px) already centers it
    // exactly on world-origin (0,0), so the default transform-origin
    // (50% 50%) scales it around that same point for free -- "중심 고정".
    dialStage.style.transform = 'scale(' + cf.dialScale.toFixed(4) + ')';
    updateSatUI();
    updateScrollHint();

    if (explodeSnapMode === 'snapping') {
      var et = clamp01((now - explodeSnapStart) / EXPLODE_SNAP_DUR);
      // easeOutBack is left un-clamped on purpose -- its own overshoot above 1
      // (or below 0) is exactly the "살짝 오버슈트" bounce the explode/collapse
      // spring is supposed to have, and it carries through computeExplodeTransforms
      explodeProgress = lerp(explodeSnapFrom, explodeSnapTo, easeOutBack(et));
      if (et >= 1) { explodeProgress = explodeSnapTo; explodeSnapMode = 'idle'; }
    }
    applyExplodeTransforms();

    if (flipAnimMode === 'animating') {
      var ft = clamp01((now - flipAnimStart) / FLIP_DUR);
      flipProgress = lerp(flipAnimFrom, flipAnimTo, easeInOutCubic(ft));
      if (ft >= 1) { flipProgress = flipAnimTo; flipAnimMode = 'idle'; }
    }
    flipStage.style.transform = 'rotateY(' + (flipProgress * 180).toFixed(3) + 'deg)';

    updateVersionFlip(now);
    updateCenterVersionB(now);

    requestAnimationFrame(frame);
  }

  /* ============================================================
     PROJECT PAGE + ROUTING + CAMERA-INTEGRATED ENTER/CLOSE/PREV/NEXT
     ============================================================ */

  var projectPageEl = document.getElementById('projectPage');
  var projectInner = document.getElementById('projectInner');
  var closeBtn = document.getElementById('closeBtn');
  var backBtn = document.getElementById('backBtn');
  var satPrevBtn = document.getElementById('satPrevBtn');
  var satNextBtn = document.getElementById('satNextBtn');
  var currentProjectIndex = -1;
  var PAGE_FADE_MS = 400; // matches .project-page's own CSS transition duration
  var receiptGalleryCtl = null; // the-receipt-book's own gallery controller, see buildReceiptGallery -- null whenever any other project (or nothing) is open

  /* ============================================================
     ENTRY/EXIT TRANSITIONS -- every move between the dial, a project, and
     the overview is now just one call to the generic startCameraMove +
     (where push changes) startPushAnim helpers declared in the CAMERA
     section above; there is no dial-specific choreography left at all
     (point 1: the dial just sits in the world and goes wherever the
     camera's own motion naturally takes it off-screen).
     ============================================================ */

  var entryTargetIndex = -1; // which project is centered once 'wheel' settles -- also what BACK snaps away from
  var ENTRY_DUR = 1000; // ms, "약 1.0초" -- dial<->project AND project<->project (via updateCamPhi) share this easeOutQuart feel
  var OVERVIEW_DUR = 900; // ms, "0.9초" -- dial<->overview
  var PUSH_BACK_DUR = 500; // ms, "0.5초" -- BACK's own push timing, independent of the 1.0s camera move (matches the intro's own closing push)

  // dial -> project (dial title click) or overview -> project (satellite
  // click while in overview, see handleSatelliteClick) -- same camera move,
  // same push-in, just a different `fromCam`/`fromPush` captured at the
  // call site.
  function beginEnterWheel(fromCam, fromPush, index) {
    entryTargetIndex = index;
    globalPhase = 'entering-wheel';
    startCameraMove(fromCam, projectCamera(index), ENTRY_DUR, function () {
      globalPhase = 'wheel';
      camPhi = projectAngle(index);
      camPhiMode = 'idle';
      updateSelectReadoutForWheel();
    });
    startPushAnim(0, ENTRY_DUR, easeOutQuart); // synced with the camera move -- "카메라 이동과 같은 1.0초 easeOutQuart로 동시에"
  }
  function enterWheelFromDial(index) {
    if (globalPhase !== 'idle-center') return;
    if (explodeProgress > 0.02 || flipProgress > 0.02) return; // "평면 앞면일 때만"
    beginEnterWheel(dialCamera(), PUSH_MAX, index);
  }
  function enterWheelFromOverview(index) {
    if (globalPhase !== 'overview') return;
    // leaving overview (even straight into a project, not back to the dial)
    // -- satellites go back to their photo face, same as leaveOverviewToDial.
    satEls.forEach(function (el) { el.classList.remove('overview-resting'); });
    beginEnterWheel(overviewCamera(), 0, index);
  }

  // BACK/ESC from the wheel: always returns to the plain dial (never back
  // to the overview, even if that's where entry originally came from).
  // Camera: 1.0s easeOutQuart, same feel as entering. Push: its OWN
  // shorter, independent 0.5s easeInCubic -- "카메라 회전과 상관없이" was the
  // old asymmetry; the new one is "push finishes faster than the camera
  // move," explicitly spec'd as a separate timing, not a mirror of it.
  function leaveWheelToDial() {
    if (globalPhase !== 'wheel' || currentProjectIndex !== -1) return;
    if (camPhiMode !== 'idle') return; // don't start an exit out from under a live drag/snap
    globalPhase = 'leaving-wheel';
    startCameraMove(projectCamera(currentProjectIndexFromPhi()), dialCamera(), ENTRY_DUR, function () {
      globalPhase = 'idle-center';
      camTargetX = 0; camTargetY = 0;
    });
    startPushAnim(PUSH_MAX, PUSH_BACK_DUR, easeInCubic);
  }
  backBtn.addEventListener('click', leaveWheelToDial);

  // dial <-> overview ("전체 보기"), triggered by scroll/swipe (see the
  // CAMERA section's own listeners) or by clicking the dial/a satellite
  // while already in overview (see handleSatelliteClick and the dialStage
  // click wiring further down). Camera and push share the SAME 0.9s
  // easeOutQuart in both directions -- no asymmetry here, unlike BACK.
  function enterOverviewFromDial() {
    if (globalPhase !== 'idle-center') return;
    if (explodeProgress > 0.02 || flipProgress > 0.02) return;
    globalPhase = 'entering-overview';
    // "주위 원들이 가운데 원이랑 똑같이... 프로젝트 이름이 적혀있고" -- every
    // satellite rests on its name face throughout the zoom out (not just
    // once it arrives), see .overview-resting/.sat-flip in style.css.
    satEls.forEach(function (el) { el.classList.add('overview-resting'); });
    startCameraMove(dialCamera(), overviewCamera(), OVERVIEW_DUR, function () { globalPhase = 'overview'; });
    startPushAnim(0, OVERVIEW_DUR, easeOutQuart);
  }
  function leaveOverviewToDial() {
    if (globalPhase !== 'overview') return;
    globalPhase = 'leaving-overview';
    // back to the photo face everywhere outside overview, same as before
    // this feature existed.
    satEls.forEach(function (el) { el.classList.remove('overview-resting'); });
    startCameraMove(overviewCamera(), dialCamera(), OVERVIEW_DUR, function () {
      globalPhase = 'idle-center';
      camTargetX = 0; camTargetY = 0;
    });
    startPushAnim(PUSH_MAX, OVERVIEW_DUR, easeOutQuart);
  }
  // "가운데 원 클릭 → 다이얼 화면으로" -- any click on the dial while in
  // overview returns to the dial (the whole (tiny, in this mode) dial area
  // is treated as one "go back" target, not just its own invisible
  // PORTFOLIO hit-circle -- nothing else on it has a defined action while
  // in overview anyway).
  wireSimpleClick(dialStage, function () {
    if (globalPhase === 'overview') leaveOverviewToDial();
  });

  /* ============================================================
     THE RECEIPT BOOK -- page gallery (CSS-3D carousel). Entirely self-
     contained: builds its own DOM (appended into `container`, its
     lightbox appended to <body> so .project-inner's max-width/padding
     never clips it), runs its own rAF loop, and returns a small
     controller ({handleKey, destroy}) for renderProjectPage/the keydown
     handler to drive. Nothing here is referenced by, or touches, any
     other project's page.
     ============================================================ */
  function buildReceiptGallery(container) {
    var pages = RECEIPT_PAGES.length ? RECEIPT_PAGES : null;
    var count = pages ? pages.length : 12; // "페이지가 아직 없으면... 12장 표시"
    var maxIndex = count - 1;

    var root = document.createElement('div');
    root.className = 'receipt-gallery';
    var viewport = document.createElement('div');
    viewport.className = 'receipt-gallery-viewport';
    var stage = document.createElement('div');
    stage.className = 'receipt-gallery-stage';
    viewport.appendChild(stage);
    root.appendChild(viewport);

    var footer = document.createElement('div');
    footer.className = 'receipt-gallery-footer';
    var pageNumEl = document.createElement('div');
    pageNumEl.className = 'receipt-gallery-pagenum';
    var progressEl = document.createElement('div');
    progressEl.className = 'receipt-gallery-progress';
    var progressFillEl = document.createElement('div');
    progressFillEl.className = 'receipt-gallery-progress-fill';
    progressEl.appendChild(progressFillEl);
    footer.appendChild(pageNumEl); footer.appendChild(progressEl);
    root.appendChild(footer);

    var lightbox = document.createElement('div');
    lightbox.className = 'receipt-gallery-lightbox';
    lightbox.hidden = true;
    var lightboxImg = document.createElement('img');
    lightboxImg.alt = '';
    lightbox.appendChild(lightboxImg);
    document.body.appendChild(lightbox);

    container.appendChild(root);

    var cards = [];
    for (var i = 0; i < count; i++) {
      var el = document.createElement('div');
      el.className = 'receipt-card';
      el.dataset.index = String(i);
      var card = { el: el, ratio: RECEIPT_DEFAULT_RATIO, loaded: false, src: pages ? pages[i] : null };
      if (pages) {
        var img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        el.appendChild(img);
        card.imgEl = img;
        (function (cardRef) {
          cardRef.imgEl.addEventListener('load', function () {
            if (cardRef.imgEl.naturalWidth && cardRef.imgEl.naturalHeight) {
              cardRef.ratio = cardRef.imgEl.naturalWidth / cardRef.imgEl.naturalHeight;
            }
          });
        })(card);
      } else {
        var ph = document.createElement('div');
        ph.className = 'receipt-card-placeholder';
        ph.textContent = ('0' + (i + 1)).slice(-2);
        el.appendChild(ph);
      }
      stage.appendChild(el);
      cards.push(card);
    }

    var pos = 0;
    var mode = 'idle'; // idle | dragstart | dragging | momentum | snapping | stepping
    var vel = 0;
    var snapFrom = 0, snapTo = 0, snapStart = 0;
    var stepFrom = 0, stepTo = 0, stepStart = 0;
    var dragStartX = 0, dragStartPos = 0, dragDownCardIndex = -1, dragDownTime = 0;
    var dragSamples = [];
    var destroyed = false;
    var lightboxOpen = false, lightboxIndex = 0;
    var wheelStopTimer = null;

    function clampIdx(v) { return clamp(v, 0, maxIndex); }
    function rubberBand(raw) {
      if (raw < 0) return raw * RECEIPT_RUBBER_BAND;
      if (raw > maxIndex) return maxIndex + (raw - maxIndex) * RECEIPT_RUBBER_BAND;
      return raw;
    }
    function beginSnap(target) {
      mode = 'snapping';
      snapFrom = pos;
      snapTo = clampIdx(target);
      snapStart = performance.now();
    }
    function stepToIndex(target) {
      mode = 'stepping';
      stepFrom = pos;
      stepTo = clampIdx(target);
      stepStart = performance.now();
    }

    function updateLightboxImg() {
      if (pages) lightboxImg.src = pages[lightboxIndex];
      pos = lightboxIndex;
      mode = 'idle';
    }
    function openLightbox(idx) {
      lightboxOpen = true;
      lightboxIndex = clampIdx(idx);
      updateLightboxImg();
      lightbox.hidden = false;
    }
    function closeLightbox() {
      lightboxOpen = false;
      lightbox.hidden = true;
    }
    function lightboxStep(dir) {
      lightboxIndex = clampIdx(lightboxIndex + dir);
      updateLightboxImg();
    }
    lightbox.addEventListener('click', function (e) {
      if (e.target === lightbox) closeLightbox(); // "바깥 클릭으로 닫기" -- not the image itself
    });

    function handleCardClick(idx) {
      if (clampIdx(Math.round(pos)) === idx) openLightbox(idx);
      else stepToIndex(idx); // "옆 카드 클릭: 그 카드가 가운데로"
    }

    function centerCardHeight() { return root.clientHeight * 0.85; }
    function centerCardWidth() {
      var ci = clampIdx(Math.round(pos));
      return centerCardHeight() * (cards[ci] ? cards[ci].ratio : RECEIPT_DEFAULT_RATIO);
    }

    root.addEventListener('pointerdown', function (e) {
      if (lightboxOpen) return;
      if (wheelStopTimer) { clearTimeout(wheelStopTimer); wheelStopTimer = null; }
      try { root.setPointerCapture(e.pointerId); } catch (err) { /* ignore -- still track the gesture below either way */ }
      mode = 'dragstart';
      dragStartX = e.clientX;
      dragStartPos = pos;
      dragDownTime = performance.now();
      var cardEl = e.target.closest && e.target.closest('.receipt-card');
      dragDownCardIndex = cardEl ? parseInt(cardEl.dataset.index, 10) : -1;
      dragSamples = [{ t: dragDownTime, pos: pos }];
    });
    root.addEventListener('pointermove', function (e) {
      if (mode !== 'dragstart' && mode !== 'dragging') return;
      var dx = e.clientX - dragStartX;
      if (mode === 'dragstart') {
        if (Math.abs(dx) < CLICK_SLOP_PX) return;
        mode = 'dragging';
        root.classList.add('dragging');
      }
      var W = centerCardWidth();
      pos = rubberBand(dragStartPos - dx / (W * RECEIPT_DRAG_DIVISOR));
      var now = performance.now();
      dragSamples.push({ t: now, pos: pos });
      if (dragSamples.length > 6) dragSamples.shift();
    });
    function endDrag(e) {
      if (mode !== 'dragging' && mode !== 'dragstart') return;
      root.classList.remove('dragging');
      try { root.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (mode === 'dragstart') {
        // never exceeded CLICK_SLOP_PX -- a genuine click, not a drag
        mode = 'idle';
        var heldMs = performance.now() - dragDownTime;
        if (heldMs < CLICK_MAX_MS && dragDownCardIndex >= 0) handleCardClick(dragDownCardIndex);
        return;
      }
      var a = dragSamples[0], b = dragSamples[dragSamples.length - 1];
      var dt = b.t - a.t;
      vel = dt > 0 ? (b.pos - a.pos) / dt : 0;
      mode = 'momentum';
    }
    root.addEventListener('pointerup', endDrag);
    root.addEventListener('pointercancel', endDrag);

    // "트랙패드 가로 스크롤, 마우스 휠(가로/세로 모두)도 pos를 연속적으로
    // 움직이고 멈추면 스냅" -- a plain debounce (150ms of no wheel events)
    // stands in for "멈추면"; guarded so a drag/step that starts during
    // that debounce window doesn't get stomped by a stale snap.
    root.addEventListener('wheel', function (e) {
      if (lightboxOpen) return;
      e.preventDefault();
      var delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      pos = rubberBand(pos + delta / (centerCardWidth() * 0.9));
      mode = 'idle';
      if (wheelStopTimer) clearTimeout(wheelStopTimer);
      wheelStopTimer = setTimeout(function () {
        if (mode === 'idle') beginSnap(Math.round(pos));
      }, 150);
    }, { passive: false });

    function render() {
      var centerH = centerCardHeight();
      var clampedPos = clampIdx(pos);
      var lo = Math.floor(clampedPos), hi = Math.ceil(clampedPos), frac = clampedPos - lo;
      var loRatio = cards[lo] ? cards[lo].ratio : RECEIPT_DEFAULT_RATIO;
      var hiRatio = cards[hi] ? cards[hi].ratio : RECEIPT_DEFAULT_RATIO;
      var W = centerH * lerp(loRatio, hiRatio, frac);

      cards.forEach(function (card, i) {
        var d = i - pos;
        var ad = Math.abs(d);
        var sign = d === 0 ? 0 : (d > 0 ? 1 : -1);
        var x = sign * W * 0.62 * (1 - Math.exp(-ad * 0.9)) * 2.4;
        var rotY = -clamp(d * 28, -70, 70);
        var tz = -ad * 180;
        var sc = 1 - Math.min(ad * 0.08, 0.35);
        var op = ad <= 3 ? 1 : (ad >= 4.5 ? 0 : 1 - (ad - 3) / 1.5);
        var w = centerH * card.ratio;
        card.el.style.height = centerH.toFixed(2) + 'px';
        card.el.style.width = w.toFixed(2) + 'px';
        card.el.style.transform =
          'translate(-50%,-50%) translateX(' + x.toFixed(2) + 'px) translateZ(' + tz.toFixed(2) + 'px) rotateY(' + rotY.toFixed(2) + 'deg) scale(' + sc.toFixed(4) + ')';
        card.el.style.opacity = op.toFixed(3);
        card.el.style.zIndex = String(1000 - Math.round(ad * 10));
        card.el.style.visibility = op > 0.01 ? 'visible' : 'hidden';
        // "가운데 ±5장만 고해상도로 로드" -- the real <img> src is only ever
        // attached once a card comes within range, not all at build time
        if (ad <= RECEIPT_VISIBLE_RANGE && !card.loaded && card.src) {
          card.loaded = true;
          card.imgEl.src = card.src;
        }
      });

      var centerIdxDisplay = clampIdx(Math.round(pos));
      pageNumEl.textContent = ('0' + (centerIdxDisplay + 1)).slice(-2) + ' / ' + ('0' + count).slice(-2);
      progressFillEl.style.left = (maxIndex > 0 ? (clampedPos / maxIndex) * 200 : 0).toFixed(1) + 'px';
    }

    var lastT = performance.now();
    function tick(now) {
      if (destroyed) return;
      var dt = Math.min(now - lastT, 48);
      lastT = now;
      if (mode === 'momentum') {
        var next = pos + vel * dt;
        if (next < 0 || next > maxIndex) {
          pos = clampIdx(next);
          beginSnap(Math.round(pos));
        } else {
          pos = next;
          vel *= Math.pow(RECEIPT_FRICTION, dt / 16.667);
          if (Math.abs(vel) < 0.0003) beginSnap(Math.round(pos));
        }
      } else if (mode === 'snapping') {
        var t = clamp01((now - snapStart) / RECEIPT_SNAP_DUR);
        pos = lerp(snapFrom, snapTo, easeOutCubic(t));
        if (t >= 1) { pos = snapTo; mode = 'idle'; }
      } else if (mode === 'stepping') {
        var t2 = clamp01((now - stepStart) / RECEIPT_STEP_DUR);
        pos = lerp(stepFrom, stepTo, easeOutCubic(t2));
        if (t2 >= 1) { pos = stepTo; mode = 'idle'; }
      }
      render();
      if (!destroyed) requestAnimationFrame(tick);
    }
    render(); // paint once immediately -- avoids a blank frame if the page is already visible (e.g. PREV/NEXT between open project pages)
    requestAnimationFrame(tick);

    var ctl = {
      handleKey: function (e) {
        if (lightboxOpen) {
          if (e.key === 'Escape') { closeLightbox(); return true; }
          if (e.key === 'ArrowLeft') { lightboxStep(-1); return true; }
          if (e.key === 'ArrowRight') { lightboxStep(1); return true; }
          return true;
        }
        if (e.key === 'ArrowLeft') { stepToIndex(clampIdx(Math.round(pos) - 1)); return true; }
        if (e.key === 'ArrowRight') { stepToIndex(clampIdx(Math.round(pos) + 1)); return true; }
        return false;
      },
      getDebugState: function () { return { pos: pos, mode: mode, dragDownCardIndex: dragDownCardIndex, maxIndex: maxIndex }; },
      destroy: function () {
        destroyed = true;
        if (wheelStopTimer) clearTimeout(wheelStopTimer);
        if (lightbox.parentNode) lightbox.parentNode.removeChild(lightbox);
      }
    };
    return ctl;
  }

  // `ratio` (width/height, same convention as CSS aspect-ratio and
  // naturalWidth/naturalHeight) is optional and only ever used to seed the
  // box's shape immediately, before the image itself has loaded --
  // PROJECTS data can supply one (`{ src, ratio }`) for a known image, but
  // even with none given, the box still ends up at the image's real ratio
  // the instant it loads (see the img 'load' listener below), just with a
  // 0.2s transition instead of being right from the first frame.
  function makeMedia(src, label, ratio) {
    var div = document.createElement('div');
    div.className = 'proj-media';
    if (src) {
      if (ratio) div.style.aspectRatio = String(ratio);
      var img = document.createElement('img');
      img.addEventListener('load', function () {
        if (img.naturalWidth && img.naturalHeight) {
          div.style.aspectRatio = String(img.naturalWidth / img.naturalHeight);
        }
      });
      img.src = src;
      div.appendChild(img);
    } else {
      // "이미지가 비어 있는 칸은 지금처럼 14:9 빈 칸 + 번호" -- untouched:
      // no inline aspect-ratio ever gets set here, so the CSS default
      // (14:9) just stands forever for a placeholder slot.
      var num = document.createElement('span');
      num.className = 'proj-media-num';
      num.textContent = label;
      div.appendChild(num);
    }
    return div;
  }

  // resolves project `i`'s own cover/images[i] entry, which may be a plain
  // path string (every existing project so far) or a { src, ratio } object
  // (new, optional -- "선택적으로 ratio를 적을 수 있게").
  function resolveMediaEntry(p, i) {
    var entry = p.images && p.images[i];
    if (entry) {
      if (typeof entry === 'string') return { src: entry, ratio: null };
      return { src: entry.src || '', ratio: entry.ratio || null };
    }
    if (i === 0 && p.cover) return { src: p.cover, ratio: null };
    return { src: '', ratio: null };
  }

  // shrinks (never grows) an already-laid-out .proj-head-title's own
  // font-size, in whole px steps, until its real rendered width (measured
  // via the shared canvas `measureCtx`, same technique as ring B's own
  // title auto-fit) fits within its container -- clamp(40px,7vw,110px)
  // alone has no notion of how long the title STRING is, so a long enough
  // title can still wrap or overflow it at plenty of ordinary viewport
  // widths. `white-space:nowrap` (see .proj-head-centered in style.css) is
  // what turns "would wrap" into "would overflow" instead, which this then
  // closes the gap on.
  function fitHeadTitleToOneLine(h1) {
    var container = h1.closest('.project-inner') || h1.parentElement;
    var available = container.clientWidth;
    if (!available) return; // not laid out yet (page still hidden) -- nothing reliable to measure against
    var style = getComputedStyle(h1);
    var family = style.fontFamily, weight = style.fontWeight;
    var letterSpacingPx = parseFloat(style.letterSpacing) || 0;
    var text = h1.textContent;
    function widthAt(px) {
      measureCtx.font = weight + ' ' + px + 'px ' + family;
      return measureCtx.measureText(text).width + letterSpacingPx * Math.max(0, text.length - 1);
    }
    var size = parseFloat(style.fontSize);
    var minSize = 24;
    while (size > minSize && widthAt(size) > available) size -= 1;
    h1.style.fontSize = size + 'px';
  }

  function renderProjectPage(index) {
    var p = PROJECTS[index];
    if (receiptGalleryCtl) { receiptGalleryCtl.destroy(); receiptGalleryCtl = null; }
    projectInner.innerHTML = '';

    // "제목 전부 가운데 정렬로" -- every project's header, not just
    // THE RECEIPT BOOK's, now centers (see .proj-head in style.css).
    var head = document.createElement('div');
    head.className = 'proj-head';
    var h1 = document.createElement('h1');
    h1.className = 'proj-head-title';
    h1.textContent = p.title;
    var meta = document.createElement('div');
    meta.className = 'proj-head-meta';
    var l1 = document.createElement('div');
    l1.textContent = ('0' + (index + 1)).slice(-2) + ' / ' + ('0' + N).slice(-2);
    var l2 = document.createElement('div');
    l2.textContent = [p.year, p.field].filter(Boolean).join(' · ') || '—';
    meta.appendChild(l1); meta.appendChild(l2);
    head.appendChild(h1); head.appendChild(meta);
    projectInner.appendChild(head);
    // CSS centering alone only centers things -- this shrink-to-fit is what
    // actually guarantees no wrap/no cutoff at any viewport width, for any
    // project's title, since clamp(40px,7vw,110px) has no notion of how
    // long the title STRING itself is. Deferred one frame so the page
    // (still `hidden` at this exact point in openProjectPageNow) has real
    // layout to measure against.
    requestAnimationFrame(function () { fitHeadTitleToOneLine(h1); });

    // "책 페이지 갤러리 -> 설명 텍스트 블록 -> 기존 이미지 칸" -- THE RECEIPT
    // BOOK only: its 3D page gallery now goes right after the header, ABOVE
    // its own description block (every other project has no gallery at all,
    // so this is a no-op for them).
    if (p.id === 'the-receipt-book') {
      receiptGalleryCtl = buildReceiptGallery(projectInner);
    }

    // "제목 다음에 바로 포트폴리오 설명이 오도록" -- every page, the
    // description now comes right after the header (and, for THE RECEIPT
    // BOOK, right after its gallery above), before the media images (it
    // used to sit after them). ECO/ANOX/POSTSCRIPT/THE RECEIPT BOOK have
    // real structured content (see PROJECT_DETAILS above) and get the
    // richer block instead of the plain placeholder paragraph -- same slot,
    // same position.
    if (p.researchFocus) {
      var detail = document.createElement('div');
      detail.className = 'proj-detail';

      var headno = document.createElement('div');
      headno.className = 'proj-detail-headno';
      headno.textContent = p.detailTitle; // "05." 같은 번호 접두어 삭제 -- 메인 원형 화면의 01~05 눈금 번호와는 별개
      detail.appendChild(headno);

      var dmeta = document.createElement('div');
      dmeta.className = 'proj-detail-meta';
      dmeta.textContent = p.type + ' · ' + p.detailCategory;
      detail.appendChild(dmeta);

      if (p.period) { // "빈 값이면 표시 안 함"
        var dperiod = document.createElement('div');
        dperiod.className = 'proj-detail-period-line';
        dperiod.textContent = p.period;
        detail.appendChild(dperiod);
      }

      var headline = document.createElement('div');
      headline.className = 'proj-detail-headline';
      headline.textContent = p.headline;
      detail.appendChild(headline);

      var body = document.createElement('p');
      body.className = 'proj-detail-body';
      body.textContent = p.body;
      detail.appendChild(body);

      var research = document.createElement('div');
      research.className = 'proj-detail-research';
      var researchTitle = document.createElement('div');
      researchTitle.className = 'proj-detail-research-title';
      researchTitle.textContent = 'RESEARCH FOCUS';
      research.appendChild(researchTitle);
      var researchList = document.createElement('ul');
      researchList.className = 'proj-detail-research-list';
      p.researchFocus.forEach(function (item) {
        var li = document.createElement('li');
        li.className = 'proj-detail-research-item';
        var dash = document.createElement('span');
        dash.className = 'proj-detail-research-dash';
        var text = document.createElement('span');
        text.textContent = item;
        li.appendChild(dash); li.appendChild(text);
        researchList.appendChild(li);
      });
      research.appendChild(researchList);
      detail.appendChild(research);

      projectInner.appendChild(detail);
    } else {
      var desc = document.createElement('p');
      desc.className = 'proj-desc';
      var lines = (p.desc && p.desc.length) ? p.desc : [
        '프로젝트 설명이 곧 추가됩니다.',
        '임시 텍스트입니다.',
        '임시 텍스트입니다.',
        '임시 텍스트입니다.',
        '임시 텍스트입니다.',
        '임시 텍스트입니다.'
      ];
      desc.innerHTML = lines.join('<br>');
      projectInner.appendChild(desc);
    }

    // most projects still have an empty `images` array (placeholder numbered
    // boxes after the cover) -- keep that exact look (4 slots) for those.
    // A project with its own real images (SPORA) renders all of them, not
    // just the first 4 -- this loop bound used to be hardcoded to 4
    // regardless, which would have silently dropped 6 of SPORA's 10 photos.
    var mediaCount = (p.images && p.images.length) ? p.images.length : 4;
    for (var i = 0; i < mediaCount; i++) {
      var m = resolveMediaEntry(p, i);
      projectInner.appendChild(makeMedia(m.src, ('0' + (index + 1)).slice(-2) + '-' + (i + 1), m.ratio));
    }

    var nav = document.createElement('div');
    nav.className = 'proj-nav';
    var prev = document.createElement('button');
    prev.type = 'button';
    prev.textContent = '← PREV';
    prev.addEventListener('click', function () { navigateProject(-1); });
    var next = document.createElement('button');
    next.type = 'button';
    next.textContent = 'NEXT →';
    next.addEventListener('click', function () { navigateProject(1); });
    nav.appendChild(prev); nav.appendChild(next);
    projectInner.appendChild(nav);
  }

  function navigateProject(dir) {
    var idx = (currentProjectIndex + dir + N) % N;
    location.hash = PROJECTS[idx].id;
  }

  function openProjectPageNow(index) {
    currentProjectIndex = index;
    renderProjectPage(index);
    projectPageEl.hidden = false;
    requestAnimationFrame(function () { projectPageEl.classList.add('visible'); });
  }

  // dial-title click -- starts the whole entry transition (see
  // enterWheelFromDial above); where the old moveCameraToSatellite stopped
  // at a 2-stage "fly there, then click again" model, the new choreography
  // runs straight through to the resting wheel in one unbroken motion.

  // click the wheel's CURRENTLY-CENTERED circle (or press Enter) -- just
  // opens the project page overlay on top via the existing hash-routing
  // ("기존 방식"): the camera is already looking straight at this project at
  // ~70% of the viewport height, so there's no separate fill-zoom animation
  // needed anymore -- only the project page's own fade in/out.
  function enterProjectDetail(index) {
    try { location.hash = PROJECTS[index].id; } catch (e) { openProjectPageNow(index); }
  }
  function handleSatelliteClick(index) {
    // "둘레 원 클릭 → 그 프로젝트 화면으로" while resting in the overview --
    // a direct overview->project move, never through the dial.
    if (globalPhase === 'overview') { enterWheelFromOverview(index); return; }
    if (!canUseWheelNav()) return;
    if (camPhiMode === 'snapping') return;
    if (index === currentProjectIndexFromPhi()) { enterProjectDetail(index); return; }
    // "옆에 걸쳐 있는 원을 클릭하면 그 원이 가운데로 오도록" -- moves the
    // camera to bring IT to center via the shortest rotation direction,
    // same mechanism as any other discrete step, just possibly more than
    // +-1 step when a further neighbor is the one clicked.
    startCamPhiSnap(wheelTargetPhiFor(index));
  }

  // click/tap-vs-drag disambiguation for the satellite divs themselves --
  // same 6px/300ms rule as the dial titles, but simpler (no explode/flip
  // competing for the gesture here, so no need for the full pending/
  // explode/flip state machine). Also doubles as each circle's own click
  // target while on the wheel -- a real drag (see the WHEEL section's own
  // pointer listeners on cameraViewport, an ancestor) exceeds CLICK_SLOP_PX
  // and so never reaches onClick here, so the two systems never conflict.
  function wireSimpleClick(el, onClick) {
    var downX = 0, downY = 0, downTime = 0, down = false;
    el.addEventListener('pointerdown', function (e) { downX = e.clientX; downY = e.clientY; downTime = performance.now(); down = true; });
    el.addEventListener('pointerup', function (e) {
      if (!down) return;
      down = false;
      var dist = Math.sqrt(Math.pow(e.clientX - downX, 2) + Math.pow(e.clientY - downY, 2));
      if (dist < CLICK_SLOP_PX && performance.now() - downTime < CLICK_MAX_MS) onClick(e);
    });
    el.addEventListener('pointercancel', function () { down = false; });
  }
  satEls.forEach(function (el, i) {
    wireSimpleClick(el, function () { handleSatelliteClick(i); });
  });

  // "원 hover 시 테두리 2px" + the flip-to-photo reveal are both pure CSS
  // :hover now (see .satellite.overview-resting:hover in style.css) --
  // deliberately NOT JS pointerenter/pointerleave. Those only fire on actual
  // pointer movement, so if a satellite is still animating under an
  // already-stationary cursor (e.g. mid zoom into/out of overview) no event
  // would fire and the flip could get stuck in the wrong state; :hover is
  // re-evaluated by the browser every frame against the real cursor
  // position regardless of what moved, so it can't get out of sync.

  // satellite-view PREV/NEXT: a plain +-1 camera step -- distinct from the
  // project PAGE's own PREV/NEXT (navigateProject below), which still moves
  // between satellites WITH their pages open via the hash. Kept under its
  // original name since the keydown handler (ArrowLeft/Right) and
  // window.__dialDebug already reference it.
  function goToNeighborSatellite(dir) { cameraStep(dir); }
  satPrevBtn.addEventListener('click', function () { goToNeighborSatellite(-1); });
  satNextBtn.addEventListener('click', function () { goToNeighborSatellite(1); });

  // visible only while truly "parked" on the wheel with nothing covering
  // it -- updated every frame (cheap: class toggles) so it's always in
  // sync with whatever just happened, rather than needing every call site
  // above to remember to call it.
  function updateSatUI() {
    var show = globalPhase === 'wheel' && currentProjectIndex === -1;
    backBtn.classList.toggle('visible', show);
    satPrevBtn.classList.toggle('visible', show);
    satNextBtn.classList.toggle('visible', show);
  }

  // bottom-center status hint -- only at the two resting phases this
  // toggle actually applies to; hidden everywhere else (intro, any
  // transition, the project wheel, an open project page).
  function updateScrollHint() {
    if (globalPhase === 'idle-center') { scrollHint.textContent = 'SCROLL ↓ ALL WORKS'; scrollHint.classList.add('hint-visible'); }
    else if (globalPhase === 'overview') { scrollHint.textContent = 'SCROLL ↑ BACK'; scrollHint.classList.add('hint-visible'); }
    else { scrollHint.classList.remove('hint-visible'); }
  }

  function closeProjectNow() {
    currentProjectIndex = -1; // back to "parked on the wheel," NOT all the way to the dial (that's BACK's job) -- the camera itself doesn't move at all, only the page overlay fades out
    projectPageEl.classList.remove('visible');
    if (receiptGalleryCtl) { receiptGalleryCtl.destroy(); receiptGalleryCtl = null; } // stop its rAF loop rather than leaving it ticking behind a hidden page
    setTimeout(function () {
      projectPageEl.hidden = true;
    }, PAGE_FADE_MS);
  }

  function closeProject() {
    try { history.back(); } catch (e) { closeProjectNow(); }
  }
  closeBtn.addEventListener('click', closeProject);

  window.addEventListener('hashchange', function () {
    var h = location.hash.replace(/^#/, '');
    if (!h) { if (currentProjectIndex !== -1) closeProjectNow(); return; }
    var idx = PROJECTS.findIndex(function (p) { return p.id === h; });
    if (idx === -1) { if (currentProjectIndex !== -1) closeProjectNow(); return; }
    if (idx === currentProjectIndex) return;

    if (!projectPageEl.hidden) {
      // PREV/NEXT INSIDE the open project page: fade it out, move the
      // camera directly to the neighbor (no dial visit), then re-open the
      // page -- the camera jump here is an instant snap (camPhiMode stays
      // 'idle'), since the page's own fade covers the cut.
      projectPageEl.classList.remove('visible');
      setTimeout(function () {
        projectPageEl.hidden = true;
        currentProjectIndex = -1; // so cameraStep's/startCamPhiSnap's own currentProjectIndex===-1 guard doesn't block this
        camPhi = projectAngle(idx); camPhiMode = 'idle';
        updateSelectReadoutForWheel();
        // hash already equals idx (that's why we're here) -- setting it
        // again wouldn't fire another hashchange, so open directly
        openProjectPageNow(idx);
      }, PAGE_FADE_MS);
    } else {
      // page not open yet -- either enterProjectDetail's own hash set
      // (wheel/focus ALREADY correct) or a hash typed/pasted directly:
      // either way just open, snapping the camera straight to idx with no
      // transition of its own here (direct-entry's own jump is handled in
      // INIT; a same-session hash edit while already on the wheel just
      // snaps instantly, which is an acceptable, rare edge case).
      globalPhase = 'wheel';
      camPhi = projectAngle(idx); camPhiMode = 'idle';
      updateSelectReadoutForWheel();
      openProjectPageNow(idx);
    }
  });

  /* ============================================================
     INIT
     ============================================================ */

  var initialHash = location.hash.replace(/^#/, '');
  var initialIndex = PROJECTS.findIndex(function (p) { return p.id === initialHash; });

  if (initialIndex !== -1) {
    // direct hash entry (#spora etc.): no intro, land straight on the
    // wheel with that project's page already open and the camera already
    // centered/rotated to look at it.
    globalPhase = 'wheel';
    camPhi = projectAngle(initialIndex); camPhiMode = 'idle';
    satPushAmt = 0; // at rest on the wheel, satellites sit in their normal (unpushed) position
    updateSelectReadoutForWheel();
    markMetaVisible();
    applyStoredCenterVersionIfNeeded();
    dialStage.style.transition = 'none';
    satEls.forEach(function (el) { el.style.transition = 'none'; el.style.opacity = '1'; });
    applyPushToSatellites(0);
    setDialContentOpacity(1, false);
    setSatContentOpacity(1, false);
    rotationRevealStarted = true;
    introCanvas.style.display = 'none';
    // paint the correct camera position before the very first real frame,
    // so there's no flash of the plain idle-center layout.
    var pc0 = projectCamera(initialIndex);
    worldEl.style.transform =
      'translate(' + (innerWidth / 2).toFixed(2) + 'px,' + (innerHeight / 2).toFixed(2) + 'px) ' +
      'rotate(' + (-pc0.rot).toFixed(3) + 'deg) scale(' + pc0.s.toFixed(5) + ') ' +
      'translate(' + (-pc0.x).toFixed(2) + 'px,' + (-pc0.y).toFixed(2) + 'px)';
    openProjectPageNow(initialIndex);
  } else {
    globalPhase = 'intro';
    // every load skips straight to the rotation reveal (NI_T6) instead of
    // playing the blob-formation stage -- offsetting introStart backward
    // is enough, since every per-frame function below already just reacts
    // to "how far past introStart are we," with no other special-casing
    // needed
    introStart = performance.now() - NI_T6;
    setupIntroCanvas();
    initIntroHidden();
  }

  window.__dialDebug = {
    projects: PROJECTS,
    satPositions: SAT_POS,
    getGlobalPhase: function () { return globalPhase; },
    forcePhase: function (p) { globalPhase = p; }, // test-only escape hatch past the intro's own real-rAF timing, which headless virtual-time can't reliably fast-forward through
    getDialScale: function () { var m = /scale\(([-\d.]+)\)/.exec(dialStage.style.transform || ''); return m ? parseFloat(m[1]) : null; },
    getCamTarget: function () { return { x: camTargetX, y: camTargetY }; },
    getHoveredIndex: function () { return hoveredIndex; },
    setHover: setHover,
    hitTestProjectWindow: hitTestProjectWindow,
    getRbTitleGeom: function (i) { return RB_TITLE_GEOM[i]; },
    getRingAInnerReach: function () { return RING_A_INNER_REACH; },
    getRbTickInnerR: function () { return RB_TICK_INNER_R; },
    titleShrink: function () { return TITLE_SHRINK; },
    titleTickGap: function () { return TITLE_TICK_GAP; },
    titleCapHeightFrac: function () { return TITLE_CAP_HEIGHT_FRAC; },
    titleClearanceCheckGap: function () { return TITLE_CLEARANCE_CHECK_GAP; },
    rbWinWidth: function () { return RB_WIN_WIDTH; },
    rbDotR: function () { return RB_DOT_R; },
    rbTitleR: function () { return RB_TITLE_R; },
    isDialCircleDeleted: isDialCircleDeleted,
    getDialStrokeCircles: function () { return DIAL_STROKE_CIRCLES; },
    handleWindowClick: handleWindowClick,
    enterWheelFromDial: enterWheelFromDial,
    leaveWheelToDial: leaveWheelToDial,
    handleSatelliteClick: handleSatelliteClick,
    goToNeighborSatellite: goToNeighborSatellite,
    cameraStep: cameraStep,
    getCamPhi: function () { return camPhi; },
    getCurrentProjectIndexFromPhi: currentProjectIndexFromPhi,
    getCamPhiMode: function () { return camPhiMode; },
    getOverviewScale: function () { return overviewCamera().s; },
    getProjectScale: projectScale,
    getProjectCamera: projectCamera,
    getDialCamera: dialCamera,
    getOverviewCamera: overviewCamera,
    fireCameraDrag: function (startX, endX) {
      cameraViewport._fire('pointerdown', { pointerId: 77, clientX: startX, clientY: 300 });
      cameraViewport._fire('pointermove', { pointerId: 77, clientX: endX, clientY: 300 });
      cameraViewport._fire('pointerup', { pointerId: 77, clientX: endX, clientY: 300 });
    },
    fireCameraScroll: function (deltaY) { cameraViewport._fire('wheel', { deltaY: deltaY, preventDefault: function () {} }); },
    getEntryTargetIndex: function () { return entryTargetIndex; },
    getSatOpacity: function (i) { return satEls[i].style.opacity || ''; },
    getSatRotationDeg: function (i) { var m = /rotate\(([-\d.]+)deg\)/.exec(satEls[i].children[0].style.transform || ''); return m ? parseFloat(m[1]) : 0; }, // now reads the PER-FRAME camera-counter rotation (same value for every i), not a static per-project angle
    getDialTransform: function () { return dialStage.style.transform || ''; },
    getWorldTransform: function () { return worldEl.style.transform || ''; },
    getSatPushAmt: function () { return satPushAmt; },
    getCamMoveMode: function () { return camMoveMode; },
    getSatPushTransform: function (i) { return satEls[i].style.transform || ''; },
    getIntroPushProgress: introPushProgress,
    introZoomDur: function () { return INTRO_ZOOM_DUR; },
    introPushStartFrac: function () { return INTRO_PUSH_START_FRAC; },
    pushOutDur: function () { return PUSH_OUT_DUR; },
    pushStagger: function () { return PUSH_STAGGER; },
    getSatContentRotTransform: function (i) { return satEls[i].children[0].style.transform || ''; },
    enterOverviewFromDial: enterOverviewFromDial,
    leaveOverviewToDial: leaveOverviewToDial,
    enterWheelFromOverview: enterWheelFromOverview,
    clickDialStage: function () { dialStage._fire('pointerdown', { pointerId: 88, clientX: 10, clientY: 10 }); dialStage._fire('pointerup', { pointerId: 88, clientX: 10, clientY: 10 }); },
    fireOverviewScroll: function (deltaY) { cameraViewport._fire('wheel', { deltaY: deltaY, preventDefault: function () {} }); },
    fireOverviewSwipe: function (startY, endY) {
      cameraViewport._fire('pointerdown', { pointerId: 99, clientX: 500, clientY: startY, target: cameraViewport });
      cameraViewport._fire('pointerup', { pointerId: 99, clientX: 500, clientY: endY, target: cameraViewport });
    },
    isHoverEmphasis: function (i) { return satEls[i].matches('.overview-resting:hover'); }, // now pure CSS :hover-driven, see style.css
    isSatUIVisible: function () { return backBtn._classes ? backBtn._classes.indexOf('visible') >= 0 : backBtn.classList.contains('visible'); },
    projWindowCount: function () { return projWindowEls.length; },
    navigateProject: navigateProject,
    closeProject: closeProject,
    closeProjectNow: closeProjectNow,
    currentProjectIndex: function () { return currentProjectIndex; },
    getExplodeProgress: function () { return explodeProgress; },
    getExplodeSnapMode: function () { return explodeSnapMode; },
    getGesturePhase: function () { return gesturePhase; },
    startExplodeSnap: startExplodeSnap,
    getFlipProgress: function () { return flipProgress; },
    getFlipAnimMode: function () { return flipAnimMode; },
    toggleFlip: toggleFlip,
    skipIntro: skipIntro,
    getCenterVersion: function () { return currentVersion; },
    getCenterContentLayout: function () { return centerContentLayout; },
    getVersionAnimMode: function () { return versionAnimMode; },
    getVersionAnimFrom: function () { return versionAnimFrom; },
    getVersionAnimTo: function () { return versionAnimTo; },
    toggleCenterVersion: toggleCenterVersion,
    hitTestCenterEmpty: hitTestCenterEmpty,
    getVersionBElapsedMs: function () { return versionBElapsedMs; },
    getSphereHoveredLabel: function () { return sphereHoveredLabel; },
    getSphereTimeScale: function () { return sphereTimeScale; },
    getSphereTimeScaleTarget: function () { return sphereTimeScaleTarget; },
    sphereTimeScaleDur: function () { return SPHERE_TIME_SCALE_DUR; },
    getShipPos: function () { return shipPos; },
    getShipHeading: function () { return shipHeadingCurrent; },
    getShipElapsedMs: function () { return shipElapsedMs; },
    getShipTrail: function () { return shipTrail; },
    getShipCurrentSpeed: function () { return shipCurrentSpeed; },
    getShipHeadingNoise: shipHeadingNoise,
    getShipBaseSpeed: shipBaseSpeed,
    shipLen: function () { return SHIP_LEN; },
    shipSpeedRange: function () { return [SHIP_SPEED_MIN, SHIP_SPEED_MAX]; },
    shipBoostMult: function () { return SHIP_BOOST_MULT; },
    shipBoostGapRange: function () { return [SHIP_BOOST_MIN_GAP_MS, SHIP_BOOST_MAX_GAP_MS]; },
    shipEdgeRFrac: function () { return SHIP_EDGE_R_FRAC; },
    shipTrailSpacing: function () { return SHIP_TRAIL_SPACING; },
    shipTrailLifeMs: function () { return SHIP_TRAIL_LIFE_MS; },
    shipTrailFadeMs: function () { return SHIP_TRAIL_FADE_MS; },
    shipTrailMax: function () { return SHIP_TRAIL_MAX; },
    sphereLabelEls: function () { return sphereLabelEls; },
    sphereDescEls: function () { return sphereDescEls; },
    sphereDescPosEls: function () { return sphereDescPosEls; },
    getActiveDescIndex: function () { return sphereActiveDescIndex; },
    sphereLabels: SPHERE_LABELS,
    sphereR: SPHERE_R,
    orbits: ORBITS,
    sphereSmallRadiusFracs: SPHERE_SMALL_RADIUS_FRACS,
    sphereProjectDotSize: SPHERE_PROJECT_DOT_SIZE,
    getOrbitHighlightAmt: function (key) { return orbitHighlightAmt[key] || 0; },
    getSphereOrbitTilt: sphereOrbitTilt,
    getSphereOrbitRadius: sphereOrbitRadius,
    getOrbitWorldPoint: function (radius, angleDeg, tilt, ang) { return orbitWorldPoint(radius, angleDeg, tilt, ang || { axis: [0, 0, 1], angle: 0 }); },
    getOrbitFieldLetterPositions: orbitFieldLetterPositions,
    getSphereTumbleAngles: sphereTumbleAngles,
    getSphereAxis: function () { return SPHERE_AXIS; },
    getSphereRotSpeed: function () { return SPHERE_ROT_SPEED; },
    rotateAroundAxis: rotateAroundAxis,
    getDotPt: function (i) { return lastDotPts[i]; },
    getSphereFixedAxisGeometry: function () { return sphereFixedAxisGeometry(SPHERE_R); },
    getOuterDialDisplay: function () { return bezelFixed.style.display; },
    getIntroCanvasHidden: function () { return introCanvasHidden; },
    getDialOpacity: function () { return dialStage.style.opacity; },
    introStageBounds: function () {
      return {
        t1: NI_T1, t2: NI_T2, t3: NI_T3, t4: NI_T4, t5: NI_T5, t6: NI_T6,
        reveal: INTRO_REVEAL_DUR, zoom: INTRO_ZOOM_DUR, rotateDur: INTRO_ROTATE_DUR
      };
    },
    getIntroStart: function () { return introStart; },
    getDialContentOpacity: function () { return bezelFixed.style.opacity; },
    getSatContentOpacity: function (i) { return satContentEls[i].style.opacity; },
    getSatContentEl: function (i) { return satContentEls[i]; }, // built but never attached to the DOM, per explicit request -- this is the only way to inspect it now
    getRotationRevealStarted: function () { return rotationRevealStarted; },
    getSatWorldPos: function (i) {
      var el = satEls[i];
      return { x: parseFloat(el.style.left) + 500, y: parseFloat(el.style.top) + 500 };
    },
    satDistFinal: SAT_DIST_FINAL,
    satDistIntro: SAT_DIST_INTRO,
    getWorldScale: function () {
      var m = /scale\(([-\d.]+)\)/.exec(worldEl.style.transform || '');
      return m ? parseFloat(m[1]) : null;
    },
    // ---- explode 8-plate rework (items 1-7) ----
    explodePlates: EXPLODE_PLATES,
    layerInfo: LAYER_INFO,
    explodeTopZMult: EXPLODE_TOP_Z_MULT,
    explodeGapFrac: EXPLODE_GAP_FRAC,
    computeExplodeTransforms: computeExplodeTransforms,
    getLastExplodeT: function () { return lastExplodeT; },
    getExplodeSceneTransform: function () { return explodeScene.style.transform || ''; },
    getLayerGroupTransform: function (id) { return layerGroupEls[id].style.transform || ''; },
    getLayerGroupOpacity: function (id) { return layerGroupEls[id].style.opacity; },
    getPlateBorderOpacity: function (id) { return { outer: plateBorderEls[id].outer.style.opacity, inner: plateBorderEls[id].inner ? plateBorderEls[id].inner.style.opacity : null }; },
    getHiddenPlateContentOpacity: function (id) { return hiddenPlateContentEls[id] ? hiddenPlateContentEls[id].style.opacity : null; },
    explodeProjectPoint: explodeProjectPoint,
    explodeProjectLocalPoint: explodeProjectLocalPoint,
    hitTestPlateAt: hitTestPlateAt,
    getHoveredPlateId: function () { return hoveredPlateId; },
    setHoveredPlateId: function (id) { hoveredPlateId = id; },
    togglePlatePin: togglePlatePin,
    getPinnedPlateIds: function () { return Array.from(pinnedPlateIds); },
    getExplainerFitScale: function () { return explainerFitScale; },
    getPlateExplainerBoxHeight: function (id) { return plateExplainerBoxHeight[id]; },
    getReceiptGalleryDebugState: function () { return receiptGalleryCtl ? receiptGalleryCtl.getDebugState() : null; },
    clearPinnedPlateIds: function () { pinnedPlateIds.clear(); },
    getPlateExplainerState: function (id) { return plateExplainerState[id]; },
    getPlateExplainerLineD: function (id) { return plateExplainerEls[id].path.getAttribute('d'); },
    getPlateExplainerLineOpacity: function (id) { return plateExplainerEls[id].path.style.opacity; },
    getPlateExplainerDotPos: function (id) { return { cx: parseFloat(plateExplainerEls[id].dot.getAttribute('cx')), cy: parseFloat(plateExplainerEls[id].dot.getAttribute('cy')), r: parseFloat(plateExplainerEls[id].dot.getAttribute('r')) }; },
    getPlateExplainerDotOpacity: function (id) { return plateExplainerEls[id].dot.style.opacity; },
    getPlateExplainerTextOpacity: function (id) { return plateExplainerEls[id].textWrap.style.opacity; },
    getPlateExplainerTextPos: function (id) { return { left: plateExplainerEls[id].textWrap.style.left, right: plateExplainerEls[id].textWrap.style.right, top: plateExplainerEls[id].textWrap.style.top }; },
    getPlateExplainerTextAlign: function (id) { return plateExplainerEls[id].textWrap.classList.contains('align-right') ? 'right' : 'left'; },
    explodeHoverMinProgress: function () { return EXPLODE_HOVER_MIN_PROGRESS; },
    getPlateRealAnchor: getPlateRealAnchor,
    getPlateAnchorR: getPlateAnchorR,
    getLeftAnchorEl: function (id) { return leftAnchorEls[id]; },
    getRightAnchorEl: function (id) { return rightAnchorEls[id]; },
    explainerOut1: function () { return EXPLAINER_OUT1; },
    explainerDiagDx: function () { return EXPLAINER_DIAG_DX; },
    explainerDiagDy: function () { return EXPLAINER_DIAG_DY; },
    explainerOut2: function () { return EXPLAINER_OUT2; },
    explainerAnchorDotR: function () { return EXPLAINER_ANCHOR_DOT_R; },
    explainerMinRowGap: function () { return EXPLAINER_MIN_ROW_GAP; },
    explainerInDur: function () { return EXPLAINER_IN_DUR; },
    explainerOutDur: function () { return EXPLAINER_OUT_DUR; },
    computeExplainerRows: computeExplainerRows,
    fireExplodeDrag: function (startY, endY) {
      dialStage._fire('pointerdown', { pointerId: 55, clientX: 300, clientY: startY });
      dialStage._fire('pointermove', { pointerId: 55, clientX: 300, clientY: endY });
      dialStage._fire('pointerup', { pointerId: 55, clientX: 300, clientY: endY });
    },
    // ---- outer-ring drag-to-rotate ----
    getRingRotationDeg: function () { return ringRotationDeg; },
    getRingRotVelocity: function () { return ringRotVelocity; },
    getBezelTransform: function () { return bezelFixed.getAttribute('transform') || ''; },
  };

  requestAnimationFrame(frame);
})();
