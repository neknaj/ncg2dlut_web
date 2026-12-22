import { paintSegments, segmentAtlas, type Region } from "./segments.ts";
import type { Circuit } from "./circuit.ts";
import { overviewPixels } from "./paint.ts";

// Index by occupancy (bit 0) and activity (bit 1). A cleared cell can
// still have a HIGH output until the next tick.
const palette = new Uint32Array(Uint8Array.of(
  8,8,8,255, 122,122,122,255, 255,160,32,255, 255,160,32,255,
).buffer);
type MapSource = Pick<Circuit, "width" | "states" | "occupied" | "layoutRevision" | "stateRevision" | "changes"> &
  Partial<Pick<Circuit, "occupiedSites" | "occupiedCount" | "initialLow" | "editedCell" | "activeRows" | "phaseKey">>;
type Bounds = Omit<Region, "size">;

export function fullSizeMap(width:number, height:number, pitch:number, ratio:number) {
  return pitch * ratio >= 1 && width * height <= 4194304;
}

// A pixel is bright if any cell in its footprint is active. The inverse
// of floor(cell * pixels / cells) starts at ceil(pixel * cells / pixels).
export function reducedPixels(circuit: MapSource, {x,y,cols,rows}: Bounds, w: number, h: number, output: Uint32Array) {
  const {width} = circuit;
  const stride = width + 2;
  const left = Uint32Array.from({length:w+1}, (_, i) => x + Math.ceil(i*cols/w));
  const top = Uint32Array.from({length:h+1}, (_, i) => y + Math.ceil(i*rows/h));
  const single = w === cols && h === rows;
  const masks = !single && cols <= 4*w
    ? Uint32Array.from({length:w}, (_, u) => 0xffffffff >>> (32 - 8*(left[u+1]-left[u])))
    : undefined;
  const base = new Uint8Array(w*h);
  const visited = new Uint8Array(w*h);
  // Prefer a sequential scan for long change lists. At extreme zoom-out
  // even a small image can represent millions of cells.
  const partialLimit = Math.max(1, output.length/8, cols*rows/256);
  let lastLayout = -1, lastState = -1, pass = 0;
  let phases: WeakMap<object, Uint32Array> | undefined;
  let displayed: Uint32Array | undefined;

  function active(input: Readonly<Uint8Array>, pitch: number, start: number, end: number, u: number) {
    const a = left[u], b = left[u+1];
    for (let row = start; row < end; row += pitch) {
      for (let i = row+a; i < row+b; i++) if (input[i]) return true;
    }
    return false;
  }

  // Empty bands are common on both sparsely populated boards and LOW frames.
  // Load four bytes at a time, even when the padded row starts unaligned.
  function empty(data: DataView, start: number, end: number, pitch: number) {
    for (let row = start; row < end; row += pitch) {
      let i = row+x;
      const stop = i+cols;
      for (; i <= stop-16; i += 16) {
        if (data.getUint32(i,true) | data.getUint32(i+4,true) |
            data.getUint32(i+8,true) | data.getUint32(i+12,true)) return false;
      }
      for (; i <= stop-4; i += 4) if (data.getUint32(i,true)) return false;
      for (; i < stop; i++) if (data.getUint8(i)) return false;
    }
    return true;
  }

  // For wider footprints the last word can overlap the preceding one.
  // Both reads stay within the same pixel, even for a partial word.
  function wide(data: DataView, start: number, end: number, pitch: number, u: number) {
    const first = left[u], last = left[u+1]-4;
    for (let row = start; row < end; row += pitch) {
      for (let i = row+first; i < row+last; i += 4) if (data.getUint32(i,true)) return true;
      if (data.getUint32(row+last,true)) return true;
    }
    return false;
  }

  function write(p: number, on: boolean) {
    const color = palette[base[p] + 2*Number(on)];
    const delta = output[p] ^ color;
    output[p] = color;
    return delta;
  }

  // One HIGH cell lights a pixel. Check the first word of each pixel
  // footprint before scanning the remaining rows and columns.
  function allLit(data: DataView, start: number) {
    if (masks) {
      for (let u=0;u<w;u++) if (!(data.getUint32(start+left[u],true) & masks[u])) return false;
    } else {
      for (let u=0;u<w;u++) if (!data.getUint32(start+left[u],true)) return false;
    }
    return true;
  }

  function fill(p: number, color: number) {
    const end=p+w;
    for (;p<end;p++) {
      if (output[p]===color) continue;
      output.fill(color,p,end);
      return 1;
    }
    return 0;
  }

  function full(input: Readonly<Uint8Array>, layout: boolean) {
    const data = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const pitch = layout ? width : stride;
    const offset = layout ? 0 : stride+1;
    const filled = !layout && circuit.occupiedCount === circuit.occupied.length;
    const flags = !layout && cols===width ? circuit.activeRows : undefined;
    let changed = 0;
    for (let v = 0, p = 0; v < h; v++) {
      const start = top[v]*pitch+offset, end = top[v+1]*pitch+offset;
      let blank = true;
      if (flags) {
        for (let row=top[v]; row<top[v+1]; row++) {
          if (flags[row]) { blank=false; break; }
        }
      } else blank = empty(data,start,end,pitch);
      if (layout) {
        for (let u = 0; u < w; u++) base[p++] = Number(!blank && active(input,pitch,start,end,u));
      } else if (blank && filled) {
        changed |= fill(p,palette[1]);
        p+=w;
      } else if (blank) {
        for (let u = 0; u < w; u++) changed |= write(p++, false);
      } else if (single) {
        for (let u = 0; u < w; u++) changed |= write(p++, input[start+x+u] !== 0);
      } else if (allLit(data,start)) {
        changed |= fill(p,palette[2]);
        p+=w;
      } else if (masks) {
        // Only the state has a padded bottom row. Read four columns
        // together and mask out other pixels and ghost inputs.
        const last = end - pitch;
        if (last <= start + pitch) {
          for (let u = 0; u < w; u++) {
            const i = left[u];
            const bits = data.getUint32(start+i,true) | data.getUint32(last+i,true);
            changed |= write(p++, (bits & masks[u]) !== 0);
          }
        } else if (last <= start + 3*pitch) {
          const second = start+pitch, third = last-pitch;
          // A three-row footprint reads the middle row twice.
          for (let u = 0; u < w; u++) {
            const i = left[u];
            const bits = data.getUint32(start+i,true) | data.getUint32(second+i,true) |
              data.getUint32(third+i,true) | data.getUint32(last+i,true);
            changed |= write(p++, (bits & masks[u]) !== 0);
          }
        } else {
          for (let u = 0; u < w; u++) changed |= write(p++, active(input,pitch,start,end,u));
        }
      } else {
        for (let u = 0; u < w; u++) changed |= write(p++, wide(data,start,end,pitch,u));
      }
    }
    return changed !== 0;
  }

  function partial(input: Readonly<Uint8Array>, changes: Readonly<Uint32Array>) {
    if (++pass > 255) { visited.fill(0); pass = 1; }
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (const change of changes) {
      const index = change >>> 4, row = Math.floor(index / width);
      const i = index - row*width - x, j = row - y;
      if (i < 0 || i >= cols || j < 0 || j >= rows) continue;
      const u = Math.floor(i*w/cols), v = Math.floor(j*h/rows), p = v*w+u;
      if (visited[p] === pass) continue;
      visited[p] = pass;
      // A batch can list a cell more than once. Check its final state, then
      // the other cells sharing this pixel if that signal went LOW.
      const on = input[index + 2*row + stride+1] ||
        active(input, stride, (top[v]+1)*stride+1, (top[v+1]+1)*stride+1, u);
      const color = palette[on ? 2 : base[p]];
      if (output[p] === color) continue;
      output[p] = color;
      x0 = Math.min(x0,u); y0 = Math.min(y0,v);
      x1 = Math.max(x1,u); y1 = Math.max(y1,v);
    }
    if (x1 >= 0) return {x:x0, y:y0, cols:x1-x0+1, rows:y1-y0+1};
  }

  return (): Bounds | undefined => {
    const state = circuit.stateRevision;
    const layout = lastLayout !== circuit.layoutRevision;
    if (!layout && state === lastState) return;
    const key=circuit.phaseKey;
    if (layout || !key) {
      phases=undefined;
      displayed=undefined;
    }
    if (lastLayout+1 === circuit.layoutRevision && state === lastState && circuit.editedCell !== undefined) {
      lastLayout = circuit.layoutRevision;
      const index = circuit.editedCell;
      const i = index%width-x, j = Math.floor(index/width)-y;
      if (i < 0 || i >= cols || j < 0 || j >= rows) return;
      const u = Math.floor(i*w/cols), v = Math.floor(j*h/rows), p = v*w+u;
      // A cleared cell may share its pixel with another wire or live signal.
      base[p] = Number(active(circuit.occupied,width,top[v]*width,top[v+1]*width,u));
      const on = !circuit.initialLow &&
        active(circuit.states, stride, (top[v]+1)*stride+1, (top[v+1]+1)*stride+1, u);
      const color = palette[on ? 2 : base[p]];
      if (output[p] === color) return;
      output[p] = color;
      return {x:u,y:v,cols:1,rows:1};
    }
    const firstLow = lastLayout < 0 && circuit.initialLow;
    const changes = !layout && state === lastState+1 ? circuit.changes : undefined;
    lastState = state;
    lastLayout = circuit.layoutRevision;
    if (layout) {
      const sites = circuit.occupiedSites;
      const count = circuit.occupiedCount;
      if (count === circuit.occupied.length || count === 0) {
        // The codec already counted every non-empty LUT. At reset a
        // uniform layout also determines the colour of every pixel.
        const color = Number(count !== 0);
        base.fill(color);
        if (firstLow) {
          output.fill(palette[color]);
          return {x:0,y:0,cols:w,rows:h};
        }
      } else if (sites) {
        base.fill(0);
        if (firstLow) output.fill(palette[0]);
        for (const index of sites) {
          const i = index%width-x, j = Math.floor(index/width)-y;
          if (i>=0 && i<cols && j>=0 && j<rows) {
            const p = Math.floor(j*h/rows)*w + Math.floor(i*w/cols);
            base[p] = 1;
            if (firstLow) output[p] = palette[1];
          }
        }
        if (firstLow) return {x:0,y:0,cols:w,rows:h};
      } else if (single) {
        // At one cell per pixel the unpadded occupancy rows are already
        // in palette order, including when zoomed into a subrectangle.
        const input = circuit.occupied;
        for (let v = 0; v < h; v++) {
          const start = (y+v)*width + x;
          base.set(input.subarray(start,start+w),v*w);
        }
      } else full(circuit.occupied, true);
    }
    if (circuit.initialLow) {
      let changed = 0;
      for (let p=0;p<base.length;p++) {
        const color = palette[base[p]];
        changed |= output[p] ^ color;
        output[p] = color;
      }
      return changed ? {x:0,y:0,cols:w,rows:h} : undefined;
    }
    if (key) {
      // Keep the projection for each of the two live buffers. Distinct
      // phases can look identical at this zoom level.
      phases ??= new WeakMap();
      const pixels=phases.get(key);
      if (pixels) {
        if (displayed===pixels) return;
        output.set(pixels);
        displayed=pixels;
      } else {
        const changed=full(circuit.states, false);
        if (changed || !displayed) displayed=output.slice();
        phases.set(key,displayed);
        if (!changed) return;
      }
      return {x:0,y:0,cols:w,rows:h};
    }
    if (changes && changes.length <= partialLimit) return partial(circuit.states, changes);
    if (full(circuit.states, false)) return {x:0, y:0, cols:w, rows:h};
  };
}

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
  let revision = -1, state = -1;
  return {
    paint(reveal = false) {
      if (!reveal && revision === circuit.layoutRevision && state === circuit.stateRevision) return;
      if (revision !== circuit.layoutRevision) {
        const edit = revision+1 === circuit.layoutRevision ? circuit.editedCell : undefined;
        revision = circuit.layoutRevision;
        gl.activeTexture(gl.TEXTURE1);
        if (edit === undefined)
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED_INTEGER, gl.UNSIGNED_BYTE, circuit.occupied);
        else gl.texSubImage2D(gl.TEXTURE_2D, 0, edit%width, Math.floor(edit/width), 1, 1,
          gl.RED_INTEGER, gl.UNSIGNED_BYTE, circuit.occupied, edit);
      }
      if (state !== circuit.stateRevision) {
        state = circuit.stateRevision;
        gl.activeTexture(gl.TEXTURE0);
        // Preserve the padded row stride without copying the state buffer.
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width + 2, height + 2, gl.RED_INTEGER, gl.UNSIGNED_BYTE, circuit.states);
      }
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
  let reduced: ReturnType<typeof reducedPixels> | undefined;
  let reveal = false;
  const segments = element.appendChild(document.createElement("canvas"));
  const ctx = segments.getContext("2d", {alpha: false})!;
  let renderer: ReturnType<typeof gpu>;
  let area: Region;
  let image: ImageData, pixels: Uint32Array, atlas: Uint32Array;

  function softwareMap() {
    const copy = map.cloneNode(false) as HTMLCanvasElement;
    map.replaceWith(copy);
    map = copy;
    const ctx = map.getContext("2d", {alpha:false})!;
    const image = ctx.createImageData(map.width, map.height);
    const pixels = new Uint32Array(image.data.buffer);
    let revision = -1, state = -1;
    return {
      paint() {
        if (revision === circuit.layoutRevision && state === circuit.stateRevision) return;
        if (revision+1 === circuit.layoutRevision && state === circuit.stateRevision && circuit.editedCell !== undefined) {
          revision = circuit.layoutRevision;
          const i = circuit.editedCell, y = Math.floor(i / circuit.width);
          const signal = circuit.states[i + 2*y + circuit.width + 3];
          const color = palette[signal ? 2 : circuit.occupied[i]];
          if (pixels[i] !== color) {
            pixels[i] = color;
            ctx.putImageData(image,0,0,i%circuit.width,y,1,1);
          }
          return;
        }
        revision = circuit.layoutRevision;
        state = circuit.stateRevision;
        if (overviewPixels(circuit, pixels)) ctx.putImageData(image, 0, 0);
      },
      dispose() {},
    };
  }

  function resize(next: Region, pitch: number) {
    const {x, y, cols, rows, size} = next;
    // Keep the WebGL context alive across zoom changes. Both the reduced
    // projection and the enlarged signal segments use the same 2D canvas.
    const texture = size === 1 && fullSizeMap(circuit.width,circuit.height,pitch,devicePixelRatio);
    const canvas = texture ? map : segments;
    reveal = texture;
    map.hidden = !texture;
    segments.hidden = texture;
    reduced = undefined;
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
    } else if (!texture) {
      const scale = Math.min(1, pitch * devicePixelRatio, 2048 / Math.max(cols, rows));
      const w = segments.width = Math.ceil(cols * scale);
      const h = segments.height = Math.ceil(rows * scale);
      image = ctx.createImageData(w,h);
      pixels = new Uint32Array(image.data.buffer);
      reduced = reducedPixels(circuit, next, w, h, pixels);
    } else if (!renderer) {
      map.width = circuit.width;
      map.height = circuit.height;
      renderer = gpu(map, circuit);
      if (!renderer) renderer = softwareMap();
      else map.addEventListener("webglcontextlost", event => {
        if (event.target !== map || !map.isConnected) return;
        renderer = softwareMap();
        if (!map.hidden) renderer.paint();
      }, {once:true});
    }
    area = next;
  }
  return {
    element, resize,
    paint() {
      if (reduced) {
        const dirty = reduced();
        if (dirty) ctx.putImageData(image,0,0,dirty.x,dirty.y,dirty.cols,dirty.rows);
      } else if (area.size === 1) {
        renderer!.paint(reveal);
        reveal=false;
      } else {
        paintSegments(circuit, area, atlas, pixels);
        ctx.putImageData(image, 0, 0);
      }
    },
    dispose() { renderer?.dispose(); element.remove(); },
  };
}
