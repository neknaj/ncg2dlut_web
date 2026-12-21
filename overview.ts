import { paintSegments, segmentAtlas, type Region } from "./segments.ts";
import type { Circuit } from "./circuit.ts";
import { overviewPixels } from "./paint.ts";

// Upload one byte per cell. The display palette is independent of LUT contents.
function gpu(canvas: HTMLCanvasElement, circuit: Circuit) {
  const gl = canvas.getContext("webgl2", {
    alpha: false, antialias: false, depth: false, stencil: false,
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return;
  const {width, height} = circuit;
  if (Math.max(width, height) + 2 > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return;
  const program = gl.createProgram();
  if (!program) return;
  const shader = (type: number, code: string) => {
    const stage = gl.createShader(type);
    if (!stage) return;
    gl.shaderSource(stage, "#version 300 es\n" + code);
    gl.compileShader(stage);
    gl.attachShader(program, stage);
    gl.deleteShader(stage);
  };
  shader(gl.VERTEX_SHADER, `
    void main() {
      vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
      gl_Position = vec4(p, 0., 1.);
    }`);
  shader(gl.FRAGMENT_SHADER, `
    precision highp float;
    uniform highp usampler2D states;
    uniform highp usampler2D occupied;
    out vec4 color;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      p.y = textureSize(occupied, 0).y - 1 - p.y;
      uint o = texelFetch(states, p + 1, 0).r;
      float gray = texelFetch(occupied, p, 0).r != 0u ? 122. : 8.;
      color = vec4((o != 0u ? vec3(255.,160.,32.) : vec3(gray)) / 255., 1.);
    }`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const textures = ["states", "occupied"].map((name, unit) => {
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    const ghost = unit === 0 ? 2 : 0;
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8UI, width + ghost, height + ghost);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.uniform1i(gl.getUniformLocation(program, name), unit);
    return texture;
  });
  if (gl.getError() !== gl.NO_ERROR) return;
  let revision = -1;
  return {
    paint() {
      if (revision !== circuit.layoutRevision) {
        revision = circuit.layoutRevision;
        gl.activeTexture(gl.TEXTURE1);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED_INTEGER, gl.UNSIGNED_BYTE, circuit.occupied);
      }
      gl.activeTexture(gl.TEXTURE0);
      // Preserve the padded row stride without copying the state buffer.
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width + 2, height + 2, gl.RED_INTEGER, gl.UNSIGNED_BYTE, circuit.states);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      for (const texture of textures) gl.deleteTexture(texture);
      gl.deleteProgram(program);
    },
  };
}

export function overviewLayer(view: HTMLElement, circuit: Circuit) {
  const element = view.appendChild(document.createElement("div"));
  element.className = "overview";
  element.title = "クリックでこの位置を編集";
  let map = element.appendChild(document.createElement("canvas"));
  const large = circuit.width * circuit.height > 4194304;
  if (!large) {
    map.width = circuit.width;
    map.height = circuit.height;
  }
  const segments = element.appendChild(document.createElement("canvas"));
  const ctx = segments.getContext("2d", {alpha: false})!;
  let renderer: ReturnType<typeof gpu>;
  let area: Region;
  let image: ImageData, pixels: Uint32Array, atlas: Uint32Array;

  // Bound both canvas memory and redraws at subpixel zoom. Aggregate occupied
  // cells and active signals so an isolated wire survives downsampling.
  function reducedMap({x,y,cols,rows}: Region, pitch: number) {
    const scale = Math.min(1, pitch * devicePixelRatio, 2048 / Math.max(cols, rows));
    const w = map.width = Math.ceil(cols * scale);
    const h = map.height = Math.ceil(rows * scale);
    const context = map.getContext("2d", {alpha:false})!;
    const frame = context.createImageData(w,h);
    const output = new Uint32Array(frame.data.buffer);
    const base = new Uint32Array(output.length);
    const positions = Uint32Array.from({length:cols}, (_, i) => Math.floor(i*w/cols));
    const palette = new Uint32Array(Uint8Array.of(8,8,8,255,122,122,122,255,255,160,32,255).buffer);
    let lastLayout = -1, lastState = -1;
    function aggregate(input: Uint8Array, ghost: number, target: Uint32Array, color: number) {
      const stride = circuit.width + 2 * ghost;
      for (let j = 0; j < rows; j++) {
        const start = (y+j+ghost)*stride+x+ghost;
        const row = Math.floor(j*h/rows)*w;
        for (let i = 0; i < cols; i++) if (input[start+i]) target[row+positions[i]] = color;
      }
    }
    return {
      paint() {
        const state = circuit.stateRevision;
        if (lastLayout === circuit.layoutRevision && state === lastState) return;
        if (lastLayout !== circuit.layoutRevision) {
          lastLayout = circuit.layoutRevision;
          base.fill(palette[0]);
          aggregate(circuit.occupied,0,base,palette[1]);
        }
        lastState = state;
        output.set(base);
        aggregate(circuit.states,1,output,palette[2]);
        context.putImageData(frame,0,0);
      },
      dispose() {},
    };
  }

  function softwareMap() {
    const copy = map.cloneNode(false) as HTMLCanvasElement;
    map.replaceWith(copy);
    map = copy;
    const ctx = map.getContext("2d", {alpha:false})!;
    const image = ctx.createImageData(map.width, map.height);
    const pixels = new Uint32Array(image.data.buffer);
    return {
      paint() {
        if (overviewPixels(circuit, pixels)) ctx.putImageData(image, 0, 0);
      },
      dispose() {},
    };
  }

  function resize(next: Region, pitch: number) {
    const {x, y, cols, rows, size} = next;
    const canvas = size === 1 ? map : segments;
    map.hidden = size !== 1;
    segments.hidden = size === 1;
    canvas.style.left = (x + 1) * pitch + "px";
    canvas.style.top = (y + 1) * pitch + "px";
    canvas.style.width = cols * pitch + "px";
    canvas.style.height = rows * pitch + "px";
    if (size > 1) {
      // Work per visible cell rather than fetching four neighbours per pixel.
      if (size !== area?.size) atlas = segmentAtlas(size);
      if (!image || segments.width !== cols * size || segments.height !== rows * size) {
        segments.width = cols * size;
        segments.height = rows * size;
        image = ctx.createImageData(segments.width, segments.height);
        pixels = new Uint32Array(image.data.buffer);
      }
    } else if (large) {
      renderer = reducedMap(next, pitch);
    } else if (!renderer) {
      renderer = gpu(map, circuit);
      if (!renderer) renderer = softwareMap();
      else map.addEventListener("webglcontextlost", () => {
        if (!map.isConnected) return;
        renderer = softwareMap();
        if (!map.hidden) renderer.paint();
      }, {once:true});
    }
    area = next;
  }
  return {
    element, resize,
    paint() {
      if (area.size === 1) renderer!.paint();
      else {
        paintSegments(circuit, area, atlas, pixels);
        ctx.putImageData(image, 0, 0);
      }
    },
    dispose() { renderer?.dispose(); element.remove(); },
  };
}
