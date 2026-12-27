import { createProgram } from './gl-utils.js';
import type { ChartType, HostIndicator, MarkerGpuInstance, Theme } from '../types.js';

// ---------------------------------------------------------------------------
// 1. CANDLE SHADERS (12 vertices per instance: wick + body)
// ---------------------------------------------------------------------------
const CANDLE_VERTEX_SHADER = `#version 300 es
precision highp float;

in vec3 aUnitVertex;
in vec4 aOHLC; // open, high, low, close relative to basePrice

uniform float uFirstIndex;
uniform float uPxPerBar;
uniform float uFromIndex;
uniform vec2 uViewportPx;
uniform float uYScale;
uniform float uYOffset;
uniform float uBarsPerNode;
uniform vec4 uUpColor;
uniform vec4 uDownColor;
uniform float uDpr;

out vec4 vColor;

void main() {
  if (isnan(aOHLC.x) || isnan(aOHLC.y) || isnan(aOHLC.z) || isnan(aOHLC.w)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec4(0.0);
    return;
  }

  float isUp = float(aOHLC.w >= aOHLC.x);
  vColor = mix(uDownColor, uUpColor, isUp);

  float barIndex = float(gl_InstanceID) + uFirstIndex;
  float centerX = (barIndex + 0.5 * uBarsPerNode - uFromIndex) * uPxPerBar;
  centerX = floor(centerX) + 0.5;

  float bodyWidth = clamp(uPxPerBar * 0.7, 1.0, 30.0 * uDpr);
  float wickWidth = max(1.0, floor(max(1.0, 0.1 * bodyWidth) + 0.5));

  if (uPxPerBar < 3.0 * uDpr) {
    bodyWidth = 0.0;
    wickWidth = 1.0;
  }

  float o = aOHLC.x;
  float h = aOHLC.y;
  float l = aOHLC.z;
  float c = aOHLC.w;

  float yLow = (l - uYOffset) * uYScale;
  float yHigh = (h - uYOffset) * uYScale;
  float curYWick = mix(yLow, yHigh, aUnitVertex.y);

  float bodyMin = min(o, c);
  float bodyMax = max(o, c);
  float yBottom = (bodyMin - uYOffset) * uYScale;
  float yTop = (bodyMax - uYOffset) * uYScale;

  if (yTop - yBottom < 1.0) {
    float mid = (yBottom + yTop) * 0.5;
    yBottom = mid - 0.5;
    yTop = mid + 0.5;
  }
  float curYBody = mix(yBottom, yTop, aUnitVertex.y);

  float curY = mix(curYWick, curYBody, aUnitVertex.z);
  float curWidth = mix(wickWidth, bodyWidth, aUnitVertex.z);
  float curX = centerX + aUnitVertex.x * curWidth;

  float clipX = (curX / uViewportPx.x) * 2.0 - 1.0;
  float clipY = (curY / uViewportPx.y) * 2.0 - 1.0;

  gl_Position = vec4(clipX, clipY, 0.0, 1.0);
}
`;

const CANDLE_FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in vec4 vColor;
out vec4 fragColor;
void main() {
  fragColor = vColor;
}
`;

// ---------------------------------------------------------------------------
// 2. VOLUME SHADERS (6 vertices per instance: histogram quad)
// ---------------------------------------------------------------------------
const VOLUME_VERTEX_SHADER = `#version 300 es
precision highp float;

in vec2 aUnitPos;
in vec2 aVolData; // [volume as f32, is_up (1.0 or 0.0)]

uniform float uFirstIndex;
uniform float uFromIndex;
uniform float uPxPerBar;
uniform vec2 uViewportPx;
uniform float uMaxVolume;
uniform float uBarWidth;
uniform float uMaxH;
uniform vec4 uUpColor;
uniform vec4 uDownColor;

out vec4 vColor;

void main() {
  if (isnan(aVolData.x)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec4(0.0);
    return;
  }

  float barIndex = float(gl_InstanceID) + uFirstIndex;
  float centerX = (barIndex + 0.5 - uFromIndex) * uPxPerBar;
  centerX = floor(centerX) + 0.5;

  float curX = centerX + aUnitPos.x * uBarWidth;
  float normVol = clamp(aVolData.x / max(uMaxVolume, 1.0), 0.0, 1.0);
  float barHeight = (aVolData.x > 0.0) ? max(1.0, normVol * uMaxH) : 0.0;

  float curY = aUnitPos.y * barHeight;

  float clipX = (curX / uViewportPx.x) * 2.0 - 1.0;
  float clipY = (curY / uViewportPx.y) * 2.0 - 1.0;

  gl_Position = vec4(clipX, clipY, 0.0, 1.0);
  vColor = mix(uDownColor, uUpColor, aVolData.y);
}
`;

// ---------------------------------------------------------------------------
// 3. LINE / AREA SHADERS (6 vertices per instance segment between i and i+1)
// ---------------------------------------------------------------------------
const LINE_VERTEX_SHADER = `#version 300 es
precision highp float;

in vec4 aCurrOHLC;
in vec4 aNextOHLC;

uniform float uFirstIndex;
uniform float uFromIndex;
uniform float uPxPerBar;
uniform vec2 uViewportPx;
uniform float uYScale;
uniform float uYOffset;
uniform float uDpr;
uniform float uLineWidth;
uniform float uIsArea; // 1.0 = Area, 0.0 = Line
uniform vec4 uColor;
uniform vec4 uBottomColor;

out vec4 vColor;

void main() {
  if (isnan(aCurrOHLC.w) || isnan(aNextOHLC.w)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec4(0.0);
    return;
  }

  float barIdx = float(gl_InstanceID) + uFirstIndex;
  float x0 = (barIdx + 0.5 - uFromIndex) * uPxPerBar;
  float y0 = (aCurrOHLC.w - uYOffset) * uYScale;
  vec2 p0 = vec2(x0, y0);

  float x1 = (barIdx + 1.5 - uFromIndex) * uPxPerBar;
  float y1 = (aNextOHLC.w - uYOffset) * uYScale;
  vec2 p1 = vec2(x1, y1);

  vec2 curPos;

  if (uIsArea > 0.5) {
    float tX;
    float tY;
    int vid = gl_VertexID % 6;
    if (vid == 0) { tX = 0.0; tY = 1.0; }
    else if (vid == 1) { tX = 0.0; tY = 0.0; }
    else if (vid == 2) { tX = 1.0; tY = 0.0; }
    else if (vid == 3) { tX = 0.0; tY = 1.0; }
    else if (vid == 4) { tX = 1.0; tY = 0.0; }
    else { tX = 1.0; tY = 1.0; }

    vec2 topPt = mix(p0, p1, tX);
    curPos = vec2(topPt.x, topPt.y * tY);
    vColor = mix(uBottomColor, uColor, tY);
  } else {
    vec2 delta = p1 - p0;
    float len = length(delta);
    vec2 dir = (len > 0.0001) ? (delta / len) : vec2(1.0, 0.0);
    vec2 norm = vec2(-dir.y, dir.x);
    float hw = max(1.0, uLineWidth * uDpr * 0.5);

    float t;
    float side;
    int vid = gl_VertexID % 6;
    if (vid == 0) { t = 0.0; side = 1.0; }
    else if (vid == 1) { t = 0.0; side = -1.0; }
    else if (vid == 2) { t = 1.0; side = -1.0; }
    else if (vid == 3) { t = 0.0; side = 1.0; }
    else if (vid == 4) { t = 1.0; side = -1.0; }
    else { t = 1.0; side = 1.0; }

    curPos = mix(p0, p1, t) + norm * (side * hw);
    vColor = uColor;
  }

  float clipX = (curPos.x / uViewportPx.x) * 2.0 - 1.0;
  float clipY = (curPos.y / uViewportPx.y) * 2.0 - 1.0;

  gl_Position = vec4(clipX, clipY, 0.0, 1.0);
}
`;

// ---------------------------------------------------------------------------
// 4. INDICATOR SHADERS
// ---------------------------------------------------------------------------
const INDICATOR_VERTEX_SHADER = `#version 300 es
precision highp float;

in float aCurrVal;
in float aNextVal;

uniform float uFirstIndex;
uniform float uFromIndex;
uniform float uPxPerBar;
uniform vec2 uViewportPx;
uniform float uYScale;
uniform float uYOffset;
uniform float uDpr;
uniform float uLineWidth;
uniform vec4 uColor;

out vec4 vColor;

void main() {
  if (isnan(aCurrVal) || isnan(aNextVal)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec4(0.0);
    return;
  }

  float barIdx = float(gl_InstanceID) + uFirstIndex;
  float x0 = (barIdx + 0.5 - uFromIndex) * uPxPerBar;
  float y0 = (aCurrVal - uYOffset) * uYScale;
  vec2 p0 = vec2(x0, y0);

  float x1 = (barIdx + 1.5 - uFromIndex) * uPxPerBar;
  float y1 = (aNextVal - uYOffset) * uYScale;
  vec2 p1 = vec2(x1, y1);

  vec2 delta = p1 - p0;
  float len = length(delta);
  vec2 dir = (len > 0.0001) ? (delta / len) : vec2(1.0, 0.0);
  vec2 norm = vec2(-dir.y, dir.x);
  float hw = max(1.0, uLineWidth * uDpr * 0.5);

  float t;
  float side;
  int vid = gl_VertexID % 6;
  if (vid == 0) { t = 0.0; side = 1.0; }
  else if (vid == 1) { t = 0.0; side = -1.0; }
  else if (vid == 2) { t = 1.0; side = -1.0; }
  else if (vid == 3) { t = 0.0; side = 1.0; }
  else if (vid == 4) { t = 1.0; side = -1.0; }
  else { t = 1.0; side = 1.0; }

  vec2 curPos = mix(p0, p1, t) + norm * (side * hw);
  vColor = uColor;

  float clipX = (curPos.x / uViewportPx.x) * 2.0 - 1.0;
  float clipY = (curPos.y / uViewportPx.y) * 2.0 - 1.0;

  gl_Position = vec4(clipX, clipY, 0.0, 1.0);
}
`;

// ---------------------------------------------------------------------------
// 5. MARKER SHADERS (3 vertices per marker triangle)
// ---------------------------------------------------------------------------
const MARKER_VERTEX_SHADER = `#version 300 es
precision highp float;

in vec4 aPosInfo;   // x (barIndex), yRel, dir (0.0=Up, 1.0=Down), size
in vec4 aStackInfo; // stackIndex, 0.0, 0.0, 0.0
in vec4 aColor;

uniform float uFromIndex;
uniform float uPxPerBar;
uniform vec2 uViewportPx;
uniform float uYScale;
uniform float uYOffset;
uniform float uDpr;

out vec4 vColor;

void main() {
  float barIdx = aPosInfo.x;
  float yRel = aPosInfo.y;
  float dir = aPosInfo.z;
  float size = aPosInfo.w * uDpr;
  float stackIdx = aStackInfo.x;

  if (isnan(barIdx) || isnan(yRel)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec4(0.0);
    return;
  }

  float anchorX = floor((barIdx + 0.5 - uFromIndex) * uPxPerBar) + 0.5;
  float anchorY = (yRel - uYOffset) * uYScale;

  float margin = 4.0 * uDpr;
  float spacing = 2.5 * uDpr;
  float halfW = size * 0.55;
  float h = size * 0.90;

  vec2 curPos = vec2(anchorX, anchorY);
  int vid = gl_VertexID % 3;

  if (dir < 0.5) {
    // Upward pointing triangle (Buy): placed below candle LOW
    float topY = anchorY - margin - stackIdx * (h + spacing);
    float baseY = topY - h;

    if (vid == 0) curPos = vec2(anchorX, topY);
    else if (vid == 1) curPos = vec2(anchorX - halfW, baseY);
    else curPos = vec2(anchorX + halfW, baseY);
  } else {
    // Downward pointing triangle (Sell): placed above candle HIGH
    float tipY = anchorY + margin + stackIdx * (h + spacing);
    float baseY = tipY + h;

    if (vid == 0) curPos = vec2(anchorX, tipY);
    else if (vid == 1) curPos = vec2(anchorX + halfW, baseY);
    else curPos = vec2(anchorX - halfW, baseY);
  }

  vColor = aColor;

  float clipX = (curPos.x / uViewportPx.x) * 2.0 - 1.0;
  float clipY = (curPos.y / uViewportPx.y) * 2.0 - 1.0;

  gl_Position = vec4(clipX, clipY, 0.0, 1.0);
}
`;

// prettier-ignore
const UNIT_VERTICES = new Float32Array([
  // Wick quad (part = 0.0)
  -0.5, 0.0, 0.0,
   0.5, 0.0, 0.0,
   0.5, 1.0, 0.0,
  -0.5, 0.0, 0.0,
   0.5, 1.0, 0.0,
  -0.5, 1.0, 0.0,

  // Body quad (part = 1.0)
  -0.5, 0.0, 1.0,
   0.5, 0.0, 1.0,
   0.5, 1.0, 1.0,
  -0.5, 0.0, 1.0,
   0.5, 1.0, 1.0,
  -0.5, 1.0, 1.0,
]);

// prettier-ignore
const HISTOGRAM_UNIT_VERTICES = new Float32Array([
  -0.5, 0.0,
   0.5, 0.0,
   0.5, 1.0,
  -0.5, 0.0,
   0.5, 1.0,
  -0.5, 1.0,
]);

export interface CandleRenderParams {
  fromIndex: number;
  barsVisible: number;
  yMin: number;
  yMax: number;
  basePrice: number;
  totalBars: number;
  viewportWidthPx: number;
  viewportHeightPx: number;
  dpr: number;
  theme: Theme;
  chartType?: ChartType;
  showVolume?: boolean;
  volumeMax?: number;
  volumeHeightRatio?: number;
  volumeUpColor?: [number, number, number, number];
  volumeDownColor?: [number, number, number, number];
  showIndicators?: boolean;
  indicators?: HostIndicator[];
  showMarkers?: boolean;
  markersGpuInstances?: MarkerGpuInstance[];
  barsPerNode?: number;
}

export interface ChartGpuBuffers {
  instanceVbo: WebGLBuffer;
  allocatedInstanceCapacity: number;
  volumeVbo: WebGLBuffer;
  allocatedVolumeCapacity: number;
  indicatorBuffers: Map<string, { vbo: WebGLBuffer; capacity: number }>;
  markerVbo: WebGLBuffer;
  markerCapacity: number;
  markerCount: number;
}

export function createChartGpuBuffers(gl: WebGL2RenderingContext): ChartGpuBuffers {
  return {
    instanceVbo: gl.createBuffer()!,
    allocatedInstanceCapacity: 0,
    volumeVbo: gl.createBuffer()!,
    allocatedVolumeCapacity: 0,
    indicatorBuffers: new Map(),
    markerVbo: gl.createBuffer()!,
    markerCapacity: 0,
    markerCount: 0,
  };
}

export function destroyChartGpuBuffers(gl: WebGL2RenderingContext, buffers: ChartGpuBuffers): void {
  gl.deleteBuffer(buffers.instanceVbo);
  gl.deleteBuffer(buffers.volumeVbo);
  for (const entry of buffers.indicatorBuffers.values()) {
    gl.deleteBuffer(entry.vbo);
  }
  buffers.indicatorBuffers.clear();
  gl.deleteBuffer(buffers.markerVbo);
}

export function getChartGpuBuffersBytes(buffers: ChartGpuBuffers): number {
  let bytes = buffers.allocatedInstanceCapacity * 16 + buffers.allocatedVolumeCapacity * 8;
  for (const entry of buffers.indicatorBuffers.values()) {
    bytes += entry.capacity * 4;
  }
  bytes += buffers.markerCapacity * 48;
  return bytes;
}

export class CandleRenderer {
  private gl: WebGL2RenderingContext;

  // 1. Candle pipeline
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private unitVbo: WebGLBuffer;
  private instanceVbo: WebGLBuffer;
  private aUnitVertexLoc: number;
  private aOHLCLoc: number;

  private uFirstIndexLoc: WebGLUniformLocation | null;
  private uPxPerBarLoc: WebGLUniformLocation | null;
  private uFromIndexLoc: WebGLUniformLocation | null;
  private uViewportPxLoc: WebGLUniformLocation | null;
  private uYScaleLoc: WebGLUniformLocation | null;
  private uYOffsetLoc: WebGLUniformLocation | null;
  private uBarsPerNodeLoc: WebGLUniformLocation | null;
  private uUpColorLoc: WebGLUniformLocation | null;
  private uDownColorLoc: WebGLUniformLocation | null;
  private uDprLoc: WebGLUniformLocation | null;

  // 2. Volume pipeline
  private volumeProgram: WebGLProgram;
  private volumeVao: WebGLVertexArrayObject;
  private volumeUnitVbo: WebGLBuffer;
  private volumeVbo: WebGLBuffer;
  private aVolDataLoc: number;
  private volFirstIndexLoc: WebGLUniformLocation | null;
  private volFromIndexLoc: WebGLUniformLocation | null;
  private volPxPerBarLoc: WebGLUniformLocation | null;
  private volViewportPxLoc: WebGLUniformLocation | null;
  private volMaxVolumeLoc: WebGLUniformLocation | null;
  private volBarWidthLoc: WebGLUniformLocation | null;
  private volMaxHLoc: WebGLUniformLocation | null;
  private volUpColorLoc: WebGLUniformLocation | null;
  private volDownColorLoc: WebGLUniformLocation | null;

  // 3. Line / Area pipeline
  private lineProgram: WebGLProgram;
  private lineVao: WebGLVertexArrayObject;
  private aLineCurrLoc: number;
  private aLineNextLoc: number;
  private lineFirstIndexLoc: WebGLUniformLocation | null;
  private lineFromIndexLoc: WebGLUniformLocation | null;
  private linePxPerBarLoc: WebGLUniformLocation | null;
  private lineViewportPxLoc: WebGLUniformLocation | null;
  private lineYScaleLoc: WebGLUniformLocation | null;
  private lineYOffsetLoc: WebGLUniformLocation | null;
  private lineDprLoc: WebGLUniformLocation | null;
  private lineLineWidthLoc: WebGLUniformLocation | null;
  private lineIsAreaLoc: WebGLUniformLocation | null;
  private lineColorLoc: WebGLUniformLocation | null;
  private lineBottomColorLoc: WebGLUniformLocation | null;

  // 4. Indicator pipeline
  private indicatorProgram: WebGLProgram;
  private indicatorBuffers = new Map<string, { vbo: WebGLBuffer; capacity: number }>();
  private indicatorVao: WebGLVertexArrayObject;
  private aIndCurrLoc: number;
  private aIndNextLoc: number;
  private indFirstIndexLoc: WebGLUniformLocation | null;
  private indFromIndexLoc: WebGLUniformLocation | null;
  private indPxPerBarLoc: WebGLUniformLocation | null;
  private indViewportPxLoc: WebGLUniformLocation | null;
  private indYScaleLoc: WebGLUniformLocation | null;
  private indYOffsetLoc: WebGLUniformLocation | null;
  private indDprLoc: WebGLUniformLocation | null;
  private indLineWidthLoc: WebGLUniformLocation | null;
  private indColorLoc: WebGLUniformLocation | null;

  // 5. Marker pipeline
  private markerProgram: WebGLProgram;
  private markerVao: WebGLVertexArrayObject;
  private markerVbo: WebGLBuffer;
  private aMarkerPosInfoLoc: number;
  private aMarkerStackInfoLoc: number;
  private aMarkerColorLoc: number;
  private markerCapacity: number = 0;
  private markerCount: number = 0;
  private mrkFromIndexLoc: WebGLUniformLocation | null;
  private mrkPxPerBarLoc: WebGLUniformLocation | null;
  private mrkViewportPxLoc: WebGLUniformLocation | null;
  private mrkYScaleLoc: WebGLUniformLocation | null;
  private mrkYOffsetLoc: WebGLUniformLocation | null;
  private mrkDprLoc: WebGLUniformLocation | null;

  private allocatedInstanceCapacity: number = 0;
  private allocatedVolumeCapacity: number = 0;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;

    // 1. Setup Candle Program
    this.program = createProgram(gl, CANDLE_VERTEX_SHADER, CANDLE_FRAGMENT_SHADER);
    this.aUnitVertexLoc = gl.getAttribLocation(this.program, 'aUnitVertex');
    this.aOHLCLoc = gl.getAttribLocation(this.program, 'aOHLC');

    this.uFirstIndexLoc = gl.getUniformLocation(this.program, 'uFirstIndex');
    this.uPxPerBarLoc = gl.getUniformLocation(this.program, 'uPxPerBar');
    this.uFromIndexLoc = gl.getUniformLocation(this.program, 'uFromIndex');
    this.uViewportPxLoc = gl.getUniformLocation(this.program, 'uViewportPx');
    this.uYScaleLoc = gl.getUniformLocation(this.program, 'uYScale');
    this.uYOffsetLoc = gl.getUniformLocation(this.program, 'uYOffset');
    this.uBarsPerNodeLoc = gl.getUniformLocation(this.program, 'uBarsPerNode');
    this.uUpColorLoc = gl.getUniformLocation(this.program, 'uUpColor');
    this.uDownColorLoc = gl.getUniformLocation(this.program, 'uDownColor');
    this.uDprLoc = gl.getUniformLocation(this.program, 'uDpr');

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);

    this.unitVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.unitVbo);
    gl.bufferData(gl.ARRAY_BUFFER, UNIT_VERTICES, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(this.aUnitVertexLoc);
    gl.vertexAttribPointer(this.aUnitVertexLoc, 3, gl.FLOAT, false, 0, 0);

    this.instanceVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceVbo);
    gl.enableVertexAttribArray(this.aOHLCLoc);
    gl.vertexAttribDivisor(this.aOHLCLoc, 1);
    gl.bindVertexArray(null);

    // 2. Setup Volume Program
    this.volumeProgram = createProgram(gl, VOLUME_VERTEX_SHADER, CANDLE_FRAGMENT_SHADER);
    const aUnitPosLoc = gl.getAttribLocation(this.volumeProgram, 'aUnitPos');
    this.aVolDataLoc = gl.getAttribLocation(this.volumeProgram, 'aVolData');

    this.volFirstIndexLoc = gl.getUniformLocation(this.volumeProgram, 'uFirstIndex');
    this.volFromIndexLoc = gl.getUniformLocation(this.volumeProgram, 'uFromIndex');
    this.volPxPerBarLoc = gl.getUniformLocation(this.volumeProgram, 'uPxPerBar');
    this.volViewportPxLoc = gl.getUniformLocation(this.volumeProgram, 'uViewportPx');
    this.volMaxVolumeLoc = gl.getUniformLocation(this.volumeProgram, 'uMaxVolume');
    this.volBarWidthLoc = gl.getUniformLocation(this.volumeProgram, 'uBarWidth');
    this.volMaxHLoc = gl.getUniformLocation(this.volumeProgram, 'uMaxH');
    this.volUpColorLoc = gl.getUniformLocation(this.volumeProgram, 'uUpColor');
    this.volDownColorLoc = gl.getUniformLocation(this.volumeProgram, 'uDownColor');

    this.volumeVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.volumeVao);

    this.volumeUnitVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.volumeUnitVbo);
    gl.bufferData(gl.ARRAY_BUFFER, HISTOGRAM_UNIT_VERTICES, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(aUnitPosLoc);
    gl.vertexAttribPointer(aUnitPosLoc, 2, gl.FLOAT, false, 0, 0);

    this.volumeVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.volumeVbo);
    gl.enableVertexAttribArray(this.aVolDataLoc);
    gl.vertexAttribDivisor(this.aVolDataLoc, 1);
    gl.bindVertexArray(null);

    // 3. Setup Line / Area Program
    this.lineProgram = createProgram(gl, LINE_VERTEX_SHADER, CANDLE_FRAGMENT_SHADER);
    this.aLineCurrLoc = gl.getAttribLocation(this.lineProgram, 'aCurrOHLC');
    this.aLineNextLoc = gl.getAttribLocation(this.lineProgram, 'aNextOHLC');
    this.lineFirstIndexLoc = gl.getUniformLocation(this.lineProgram, 'uFirstIndex');
    this.lineFromIndexLoc = gl.getUniformLocation(this.lineProgram, 'uFromIndex');
    this.linePxPerBarLoc = gl.getUniformLocation(this.lineProgram, 'uPxPerBar');
    this.lineViewportPxLoc = gl.getUniformLocation(this.lineProgram, 'uViewportPx');
    this.lineYScaleLoc = gl.getUniformLocation(this.lineProgram, 'uYScale');
    this.lineYOffsetLoc = gl.getUniformLocation(this.lineProgram, 'uYOffset');
    this.lineDprLoc = gl.getUniformLocation(this.lineProgram, 'uDpr');
    this.lineLineWidthLoc = gl.getUniformLocation(this.lineProgram, 'uLineWidth');
    this.lineIsAreaLoc = gl.getUniformLocation(this.lineProgram, 'uIsArea');
    this.lineColorLoc = gl.getUniformLocation(this.lineProgram, 'uColor');
    this.lineBottomColorLoc = gl.getUniformLocation(this.lineProgram, 'uBottomColor');

    this.lineVao = gl.createVertexArray()!;

    // 4. Setup Indicator Program
    this.indicatorProgram = createProgram(gl, INDICATOR_VERTEX_SHADER, CANDLE_FRAGMENT_SHADER);
    this.aIndCurrLoc = gl.getAttribLocation(this.indicatorProgram, 'aCurrVal');
    this.aIndNextLoc = gl.getAttribLocation(this.indicatorProgram, 'aNextVal');
    this.indicatorVao = gl.createVertexArray()!;
    this.indFirstIndexLoc = gl.getUniformLocation(this.indicatorProgram, 'uFirstIndex');
    this.indFromIndexLoc = gl.getUniformLocation(this.indicatorProgram, 'uFromIndex');
    this.indPxPerBarLoc = gl.getUniformLocation(this.indicatorProgram, 'uPxPerBar');
    this.indViewportPxLoc = gl.getUniformLocation(this.indicatorProgram, 'uViewportPx');
    this.indYScaleLoc = gl.getUniformLocation(this.indicatorProgram, 'uYScale');
    this.indYOffsetLoc = gl.getUniformLocation(this.indicatorProgram, 'uYOffset');
    this.indDprLoc = gl.getUniformLocation(this.indicatorProgram, 'uDpr');
    this.indLineWidthLoc = gl.getUniformLocation(this.indicatorProgram, 'uLineWidth');
    this.indColorLoc = gl.getUniformLocation(this.indicatorProgram, 'uColor');

    // 5. Setup Marker Program
    this.markerProgram = createProgram(gl, MARKER_VERTEX_SHADER, CANDLE_FRAGMENT_SHADER);
    this.mrkFromIndexLoc = gl.getUniformLocation(this.markerProgram, 'uFromIndex');
    this.mrkPxPerBarLoc = gl.getUniformLocation(this.markerProgram, 'uPxPerBar');
    this.mrkViewportPxLoc = gl.getUniformLocation(this.markerProgram, 'uViewportPx');
    this.mrkYScaleLoc = gl.getUniformLocation(this.markerProgram, 'uYScale');
    this.mrkYOffsetLoc = gl.getUniformLocation(this.markerProgram, 'uYOffset');
    this.mrkDprLoc = gl.getUniformLocation(this.markerProgram, 'uDpr');

    this.markerVao = gl.createVertexArray()!;
    this.markerVbo = gl.createBuffer()!;
    gl.bindVertexArray(this.markerVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.markerVbo);

    this.aMarkerPosInfoLoc = gl.getAttribLocation(this.markerProgram, 'aPosInfo');
    this.aMarkerStackInfoLoc = gl.getAttribLocation(this.markerProgram, 'aStackInfo');
    this.aMarkerColorLoc = gl.getAttribLocation(this.markerProgram, 'aColor');

    // Marker instance layout: 48 bytes (12 floats):
    // [0..3]: posInfo (x, yRel, dir, size)
    // [4..7]: stackInfo (stackIndex, 0, 0, 0)
    // [8..11]: color (r, g, b, a)
    gl.enableVertexAttribArray(this.aMarkerPosInfoLoc);
    gl.vertexAttribPointer(this.aMarkerPosInfoLoc, 4, gl.FLOAT, false, 48, 0);
    gl.vertexAttribDivisor(this.aMarkerPosInfoLoc, 1);

    gl.enableVertexAttribArray(this.aMarkerStackInfoLoc);
    gl.vertexAttribPointer(this.aMarkerStackInfoLoc, 4, gl.FLOAT, false, 48, 16);
    gl.vertexAttribDivisor(this.aMarkerStackInfoLoc, 1);

    gl.enableVertexAttribArray(this.aMarkerColorLoc);
    gl.vertexAttribPointer(this.aMarkerColorLoc, 4, gl.FLOAT, false, 48, 32);
    gl.vertexAttribDivisor(this.aMarkerColorLoc, 1);

    gl.bindVertexArray(null);
  }

  uploadDataTo(buffers: ChartGpuBuffers, ohlcBuffer: Float32Array, count: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.instanceVbo);
    if (count > buffers.allocatedInstanceCapacity) {
      gl.bufferData(gl.ARRAY_BUFFER, ohlcBuffer.subarray(0, count * 4), gl.DYNAMIC_DRAW);
      buffers.allocatedInstanceCapacity = count;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, ohlcBuffer.subarray(0, count * 4));
    }
  }

  updateSubDataTo(buffers: ChartGpuBuffers, scratch4: Float32Array, index: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.instanceVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, index * 16, scratch4);
  }

  uploadVolumeDataTo(buffers: ChartGpuBuffers, volumeBuffer: Float32Array, count: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.volumeVbo);
    if (count > buffers.allocatedVolumeCapacity) {
      gl.bufferData(gl.ARRAY_BUFFER, volumeBuffer.subarray(0, count * 2), gl.DYNAMIC_DRAW);
      buffers.allocatedVolumeCapacity = count;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, volumeBuffer.subarray(0, count * 2));
    }
  }

  updateVolumeSubDataTo(buffers: ChartGpuBuffers, scratch2: Float32Array, index: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.volumeVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, index * 8, scratch2);
  }

  uploadIndicatorDataTo(buffers: ChartGpuBuffers, id: string, relativeF32: Float32Array): void {
    const gl = this.gl;
    let entry = buffers.indicatorBuffers.get(id);
    if (!entry) {
      const vbo = gl.createBuffer()!;
      entry = { vbo, capacity: 0 };
      buffers.indicatorBuffers.set(id, entry);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.vbo);
    if (relativeF32.length > entry.capacity) {
      gl.bufferData(gl.ARRAY_BUFFER, relativeF32, gl.DYNAMIC_DRAW);
      entry.capacity = relativeF32.length;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, relativeF32);
    }
  }

  removeIndicatorDataFrom(buffers: ChartGpuBuffers, id: string): void {
    const entry = buffers.indicatorBuffers.get(id);
    if (entry) {
      this.gl.deleteBuffer(entry.vbo);
      buffers.indicatorBuffers.delete(id);
    }
  }

  uploadMarkersDataTo(buffers: ChartGpuBuffers, instances: MarkerGpuInstance[]): void {
    const gl = this.gl;
    buffers.markerCount = instances.length;
    if (instances.length === 0) return;

    const data = new Float32Array(instances.length * 12);
    for (let i = 0; i < instances.length; i++) {
      const m = instances[i];
      const off = i * 12;
      data[off] = m.x;
      data[off + 1] = m.yRel;
      data[off + 2] = m.dir;
      data[off + 3] = m.size;
      data[off + 4] = m.stackIndex;
      data[off + 5] = 0;
      data[off + 6] = 0;
      data[off + 7] = 0;
      data[off + 8] = m.color[0];
      data[off + 9] = m.color[1];
      data[off + 10] = m.color[2];
      data[off + 11] = m.color[3];
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.markerVbo);
    if (instances.length > buffers.markerCapacity) {
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      buffers.markerCapacity = instances.length;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    }
  }

  renderWithBuffers(buffers: ChartGpuBuffers, params: CandleRenderParams): void {
    this.renderInternal(
      buffers.instanceVbo,
      buffers.volumeVbo,
      buffers.indicatorBuffers,
      buffers.markerVbo,
      buffers.markerCount,
      params
    );
  }

  uploadData(ohlcBuffer: Float32Array, count: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceVbo);

    if (count > this.allocatedInstanceCapacity) {
      gl.bufferData(gl.ARRAY_BUFFER, ohlcBuffer.subarray(0, count * 4), gl.DYNAMIC_DRAW);
      this.allocatedInstanceCapacity = count;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, ohlcBuffer.subarray(0, count * 4));
    }
  }

  updateSubData(scratch4: Float32Array, index: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, index * 16, scratch4);
  }

  uploadVolumeData(volumeBuffer: Float32Array, count: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.volumeVbo);

    if (count > this.allocatedVolumeCapacity) {
      gl.bufferData(gl.ARRAY_BUFFER, volumeBuffer.subarray(0, count * 2), gl.DYNAMIC_DRAW);
      this.allocatedVolumeCapacity = count;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, volumeBuffer.subarray(0, count * 2));
    }
  }

  updateVolumeSubData(scratch2: Float32Array, index: number): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.volumeVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, index * 8, scratch2);
  }

  uploadIndicatorData(id: string, relativeF32: Float32Array): void {
    const gl = this.gl;
    let entry = this.indicatorBuffers.get(id);
    if (!entry) {
      const vbo = gl.createBuffer()!;
      entry = { vbo, capacity: 0 };
      this.indicatorBuffers.set(id, entry);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.vbo);
    if (relativeF32.length > entry.capacity) {
      gl.bufferData(gl.ARRAY_BUFFER, relativeF32, gl.DYNAMIC_DRAW);
      entry.capacity = relativeF32.length;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, relativeF32);
    }
  }

  removeIndicatorData(id: string): void {
    const entry = this.indicatorBuffers.get(id);
    if (entry) {
      this.gl.deleteBuffer(entry.vbo);
      this.indicatorBuffers.delete(id);
    }
  }

  uploadMarkersData(instances: MarkerGpuInstance[]): void {
    const gl = this.gl;
    this.markerCount = instances.length;
    if (instances.length === 0) return;

    const data = new Float32Array(instances.length * 12);
    for (let i = 0; i < instances.length; i++) {
      const m = instances[i];
      const off = i * 12;
      data[off] = m.x;
      data[off + 1] = m.yRel;
      data[off + 2] = m.dir;
      data[off + 3] = m.size;

      data[off + 4] = m.stackIndex;
      data[off + 5] = 0;
      data[off + 6] = 0;
      data[off + 7] = 0;

      data[off + 8] = m.color[0];
      data[off + 9] = m.color[1];
      data[off + 10] = m.color[2];
      data[off + 11] = m.color[3];
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.markerVbo);
    if (instances.length > this.markerCapacity) {
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      this.markerCapacity = instances.length;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    }
  }

  render(params: CandleRenderParams): void {
    this.renderInternal(
      this.instanceVbo,
      this.volumeVbo,
      this.indicatorBuffers,
      this.markerVbo,
      this.markerCount,
      params
    );
  }

  private renderInternal(
    instanceVbo: WebGLBuffer,
    volumeVbo: WebGLBuffer,
    indicatorBuffers: Map<string, { vbo: WebGLBuffer; capacity: number }>,
    markerVbo: WebGLBuffer,
    markerCount: number,
    params: CandleRenderParams
  ): void {
    const {
      fromIndex,
      barsVisible,
      yMin,
      yMax,
      basePrice,
      totalBars,
      viewportWidthPx,
      viewportHeightPx,
      dpr,
      theme,
      chartType = 'candlestick',
      showVolume = true,
      volumeMax = 1.0,
      volumeHeightRatio = 0.2,
      volumeUpColor = [0.0314, 0.600, 0.506, 0.35],
      volumeDownColor = [0.937, 0.325, 0.314, 0.35],
      showIndicators = true,
      indicators = [],
      showMarkers = true,
      barsPerNode = 1.0,
    } = params;

    if (totalBars <= 0 || viewportWidthPx <= 0 || viewportHeightPx <= 0) return;

    const gl = this.gl;
    const firstVisible = Math.max(0, Math.floor(fromIndex - 2));
    const lastVisible = Math.min(totalBars - 1, Math.ceil(fromIndex + barsVisible + 2));
    const instanceCount = lastVisible - firstVisible + 1;

    if (instanceCount <= 0) return;

    const pxPerBar = viewportWidthPx / barsVisible;
    const ySpan = yMax - yMin;
    const yScale = ySpan > 0 ? viewportHeightPx / ySpan : 1.0;
    const yOffset = yMin - basePrice;

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    // -----------------------------------------------------------------------
    // A. Volume Histogram Pass
    // -----------------------------------------------------------------------
    if (showVolume) {
      gl.useProgram(this.volumeProgram);
      gl.bindVertexArray(this.volumeVao);

      const barWidth = Math.max(1.0, pxPerBar * 0.7);
      const maxH = viewportHeightPx * volumeHeightRatio;

      gl.uniform1f(this.volFirstIndexLoc, firstVisible);
      gl.uniform1f(this.volFromIndexLoc, fromIndex);
      gl.uniform1f(this.volPxPerBarLoc, pxPerBar);
      gl.uniform2f(this.volViewportPxLoc, viewportWidthPx, viewportHeightPx);
      gl.uniform1f(this.volMaxVolumeLoc, Math.max(1.0, volumeMax));
      gl.uniform1f(this.volBarWidthLoc, barWidth);
      gl.uniform1f(this.volMaxHLoc, maxH);
      gl.uniform4fv(this.volUpColorLoc, volumeUpColor);
      gl.uniform4fv(this.volDownColorLoc, volumeDownColor);

      const byteOffset = firstVisible * 8; // 2 floats per bar
      gl.bindBuffer(gl.ARRAY_BUFFER, volumeVbo);
      gl.vertexAttribPointer(this.aVolDataLoc, 2, gl.FLOAT, false, 8, byteOffset);

      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, instanceCount);
      gl.bindVertexArray(null);
    }

    // -----------------------------------------------------------------------
    // B. Main Price Series Pass (Candlestick / Line / Area)
    // -----------------------------------------------------------------------
    if (chartType === 'candlestick') {
      gl.useProgram(this.program);
      gl.bindVertexArray(this.vao);

      gl.uniform1f(this.uFirstIndexLoc, firstVisible);
      gl.uniform1f(this.uPxPerBarLoc, pxPerBar);
      gl.uniform1f(this.uFromIndexLoc, fromIndex);
      gl.uniform2f(this.uViewportPxLoc, viewportWidthPx, viewportHeightPx);
      gl.uniform1f(this.uYScaleLoc, yScale);
      gl.uniform1f(this.uYOffsetLoc, yOffset);
      gl.uniform1f(this.uBarsPerNodeLoc, barsPerNode);
      gl.uniform4fv(this.uUpColorLoc, theme.upColor);
      gl.uniform4fv(this.uDownColorLoc, theme.downColor);
      gl.uniform1f(this.uDprLoc, dpr);

      const byteOffset = firstVisible * 16;
      gl.bindBuffer(gl.ARRAY_BUFFER, instanceVbo);
      gl.vertexAttribPointer(this.aOHLCLoc, 4, gl.FLOAT, false, 16, byteOffset);

      gl.drawArraysInstanced(gl.TRIANGLES, 0, 12, instanceCount);
      gl.bindVertexArray(null);
    } else if (chartType === 'line' || chartType === 'area') {
      const segCount = instanceCount > 1 ? instanceCount - 1 : 0;
      if (segCount > 0) {
        gl.useProgram(this.lineProgram);
        gl.bindVertexArray(this.lineVao);

        gl.uniform1f(this.lineFirstIndexLoc, firstVisible);
        gl.uniform1f(this.lineFromIndexLoc, fromIndex);
        gl.uniform1f(this.linePxPerBarLoc, pxPerBar);
        gl.uniform2f(this.lineViewportPxLoc, viewportWidthPx, viewportHeightPx);
        gl.uniform1f(this.lineYScaleLoc, yScale);
        gl.uniform1f(this.lineYOffsetLoc, yOffset);
        gl.uniform1f(this.lineDprLoc, dpr);

        if (chartType === 'area') {
          gl.uniform1f(this.lineIsAreaLoc, 1.0);
          gl.uniform1f(this.lineLineWidthLoc, 1.0);
          gl.uniform4fv(this.lineColorLoc, [theme.upColor[0], theme.upColor[1], theme.upColor[2], 0.35]);
          gl.uniform4fv(this.lineBottomColorLoc, [theme.upColor[0], theme.upColor[1], theme.upColor[2], 0.02]);
        } else {
          gl.uniform1f(this.lineIsAreaLoc, 0.0);
          gl.uniform1f(this.lineLineWidthLoc, 2.0);
          gl.uniform4fv(this.lineColorLoc, theme.upColor);
          gl.uniform4fv(this.lineBottomColorLoc, [0, 0, 0, 0]);
        }

        gl.bindBuffer(gl.ARRAY_BUFFER, instanceVbo);
        gl.enableVertexAttribArray(this.aLineCurrLoc);
        gl.vertexAttribPointer(this.aLineCurrLoc, 4, gl.FLOAT, false, 16, firstVisible * 16);
        gl.vertexAttribDivisor(this.aLineCurrLoc, 1);

        gl.enableVertexAttribArray(this.aLineNextLoc);
        gl.vertexAttribPointer(this.aLineNextLoc, 4, gl.FLOAT, false, 16, (firstVisible + 1) * 16);
        gl.vertexAttribDivisor(this.aLineNextLoc, 1);

        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, segCount);
        gl.bindVertexArray(null);
      }
    }

    // -----------------------------------------------------------------------
    // C. Host Technical Indicators Pass
    // -----------------------------------------------------------------------
    if (showIndicators && indicators.length > 0) {
      const segCount = instanceCount > 1 ? instanceCount - 1 : 0;
      if (segCount > 0) {
        gl.useProgram(this.indicatorProgram);
        gl.bindVertexArray(this.indicatorVao);

        gl.uniform1f(this.indFirstIndexLoc, firstVisible);
        gl.uniform1f(this.indFromIndexLoc, fromIndex);
        gl.uniform1f(this.indPxPerBarLoc, pxPerBar);
        gl.uniform2f(this.indViewportPxLoc, viewportWidthPx, viewportHeightPx);
        gl.uniform1f(this.indYScaleLoc, yScale);
        gl.uniform1f(this.indYOffsetLoc, yOffset);
        gl.uniform1f(this.indDprLoc, dpr);

        for (const ind of indicators) {
          if (ind.visible === false) continue;
          const entry = indicatorBuffers.get(ind.id);
          if (!entry || entry.capacity < totalBars) continue;

          gl.uniform1f(this.indLineWidthLoc, ind.lineWidth ?? 1.5);
          gl.uniform4fv(this.indColorLoc, ind.color);

          gl.bindBuffer(gl.ARRAY_BUFFER, entry.vbo);
          gl.enableVertexAttribArray(this.aIndCurrLoc);
          gl.vertexAttribPointer(this.aIndCurrLoc, 1, gl.FLOAT, false, 4, firstVisible * 4);
          gl.vertexAttribDivisor(this.aIndCurrLoc, 1);

          gl.enableVertexAttribArray(this.aIndNextLoc);
          gl.vertexAttribPointer(this.aIndNextLoc, 1, gl.FLOAT, false, 4, (firstVisible + 1) * 4);
          gl.vertexAttribDivisor(this.aIndNextLoc, 1);

          gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, segCount);
        }
        gl.bindVertexArray(null);
      }
    }

    // -----------------------------------------------------------------------
    // D. Signal Markers Pass
    // -----------------------------------------------------------------------
    if (showMarkers && markerCount > 0) {
      gl.useProgram(this.markerProgram);
      gl.bindVertexArray(this.markerVao);

      gl.uniform1f(this.mrkFromIndexLoc, fromIndex);
      gl.uniform1f(this.mrkPxPerBarLoc, pxPerBar);
      gl.uniform2f(this.mrkViewportPxLoc, viewportWidthPx, viewportHeightPx);
      gl.uniform1f(this.mrkYScaleLoc, yScale);
      gl.uniform1f(this.mrkYOffsetLoc, yOffset);
      gl.uniform1f(this.mrkDprLoc, dpr);

      gl.bindBuffer(gl.ARRAY_BUFFER, markerVbo);
      gl.vertexAttribPointer(this.aMarkerPosInfoLoc, 4, gl.FLOAT, false, 48, 0);
      gl.vertexAttribPointer(this.aMarkerStackInfoLoc, 4, gl.FLOAT, false, 48, 16);
      gl.vertexAttribPointer(this.aMarkerColorLoc, 4, gl.FLOAT, false, 48, 32);

      gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, markerCount);
      gl.bindVertexArray(null);
    }
  }

  getGpuMemoryUsage(): { instanceVboBytes: number; unitVboBytes: number; totalGpuBytes: number } {
    const instanceVboBytes = this.allocatedInstanceCapacity * 16 + this.allocatedVolumeCapacity * 8;
    const unitVboBytes = UNIT_VERTICES.byteLength + HISTOGRAM_UNIT_VERTICES.byteLength;
    return {
      instanceVboBytes,
      unitVboBytes,
      totalGpuBytes: instanceVboBytes + unitVboBytes,
    };
  }

  finish(): void {
    this.gl.finish();
  }

  destroy(): void {
    const gl = this.gl;
    gl.deleteBuffer(this.unitVbo);
    gl.deleteBuffer(this.instanceVbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);

    gl.deleteBuffer(this.volumeUnitVbo);
    gl.deleteBuffer(this.volumeVbo);
    gl.deleteVertexArray(this.volumeVao);
    gl.deleteProgram(this.volumeProgram);

    gl.deleteVertexArray(this.lineVao);
    gl.deleteProgram(this.lineProgram);

    for (const entry of this.indicatorBuffers.values()) {
      gl.deleteBuffer(entry.vbo);
    }
    this.indicatorBuffers.clear();
    gl.deleteVertexArray(this.indicatorVao);
    gl.deleteProgram(this.indicatorProgram);

    gl.deleteBuffer(this.markerVbo);
    gl.deleteVertexArray(this.markerVao);
    gl.deleteProgram(this.markerProgram);
  }
}
