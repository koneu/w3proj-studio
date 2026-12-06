// A program's uniforms set through a cache that leaves out a value the program holds already. The placed models are
// drawn hundreds of times a frame (every model in view, once per pass: the picture, the sun's shadow map, HD water's
// depth picture and mirror), nearly always with the same fog, light, tone and shadow map, and each GL call costs time
// (Echo Isles' whole-map view: 16 000 uniform1f calls a frame, 0.2 to 0.4 µs each).

/** What the shader helpers (setFog, setTone, setSunShadow, setPointLights) call: a WebGL2 context, or a UniformCache. */
export type UniformGl = Pick<WebGL2RenderingContext, "uniform1f" | "uniform1i" | "uniform2f" | "uniform2i" | "uniform3f" | "uniform4f"
  | "uniform3fv" | "uniform4fv" | "uniformMatrix3fv" | "uniformMatrix4fv" | "activeTexture" | "bindTexture" | "TEXTURE0" | "TEXTURE_2D">;

type Values = Float32List | Int32List | readonly number[];

/**
 * The uniforms of one program, as last set through this. Valid only while every uniform of that program is set through
 * it (one cache per program, the program in use when a value is set, as for any uniform call) and its locations are
 * the same objects each time (got once): a value set past it would leave it believing the old one. A location that
 * is null (not in the shader) is skipped without a call. Context loss makes new locations, and with them new entries.
 */
export class UniformCache implements UniformGl {
  private readonly last = new Map<WebGLUniformLocation, Float64Array>();
  constructor(readonly gl: WebGL2RenderingContext) {}
  get TEXTURE0() { return this.gl.TEXTURE0; }
  get TEXTURE_2D() { return this.gl.TEXTURE_2D; }

  /** Forgets every value: the next set of each goes to the program (after something set them past this). */
  clear() { this.last.clear(); }

  /** Whether `loc` holds these values already (as the shader stores them: floats rounded to 32 bits); if not, they are
   *  noted as held. */
  private held(loc: WebGLUniformLocation, values: Values, float: boolean): boolean {
    const n = values.length;
    let prev = this.last.get(loc);
    if (prev && prev.length === n) {
      let same = true;
      for (let i = 0; i < n; i++) if (prev[i] !== (float ? Math.fround(values[i]) : values[i])) { same = false; break; }
      if (same) return true;
    } else {
      prev = new Float64Array(n);
      this.last.set(loc, prev);
    }
    for (let i = 0; i < n; i++) prev[i] = float ? Math.fround(values[i]) : values[i];
    return false;
  }
  /** The same for up to four numbers, without making an array. */
  private held4(loc: WebGLUniformLocation, n: number, a: number, b: number, c: number, d: number, float: boolean): boolean {
    let prev = this.last.get(loc);
    if (float) { a = Math.fround(a); b = Math.fround(b); c = Math.fround(c); d = Math.fround(d); }
    if (prev && prev.length === n && prev[0] === a && (n < 2 || prev[1] === b) && (n < 3 || prev[2] === c) && (n < 4 || prev[3] === d)) return true;
    if (!prev || prev.length !== n) this.last.set(loc, (prev = new Float64Array(n)));
    prev[0] = a;
    if (n > 1) prev[1] = b;
    if (n > 2) prev[2] = c;
    if (n > 3) prev[3] = d;
    return false;
  }

  uniform1f(loc: WebGLUniformLocation | null, x: GLfloat) { if (loc && !this.held4(loc, 1, x, 0, 0, 0, true)) this.gl.uniform1f(loc, x); }
  uniform1i(loc: WebGLUniformLocation | null, x: GLint) { if (loc && !this.held4(loc, 1, x, 0, 0, 0, false)) this.gl.uniform1i(loc, x); }
  uniform2f(loc: WebGLUniformLocation | null, x: GLfloat, y: GLfloat) { if (loc && !this.held4(loc, 2, x, y, 0, 0, true)) this.gl.uniform2f(loc, x, y); }
  uniform2i(loc: WebGLUniformLocation | null, x: GLint, y: GLint) { if (loc && !this.held4(loc, 2, x, y, 0, 0, false)) this.gl.uniform2i(loc, x, y); }
  uniform3f(loc: WebGLUniformLocation | null, x: GLfloat, y: GLfloat, z: GLfloat) { if (loc && !this.held4(loc, 3, x, y, z, 0, true)) this.gl.uniform3f(loc, x, y, z); }
  uniform4f(loc: WebGLUniformLocation | null, x: GLfloat, y: GLfloat, z: GLfloat, w: GLfloat) { if (loc && !this.held4(loc, 4, x, y, z, w, true)) this.gl.uniform4f(loc, x, y, z, w); }
  // The array forms: a whole array from its start only (an offset or length goes straight to the program, forgetting
  // what was held there).
  uniform3fv(loc: WebGLUniformLocation | null, data: Float32List, srcOffset?: number, srcLength?: GLuint) { this.vector(loc, data, srcOffset, srcLength, (l, d, o, n) => this.gl.uniform3fv(l, d, o, n)); }
  uniform4fv(loc: WebGLUniformLocation | null, data: Float32List, srcOffset?: number, srcLength?: GLuint) { this.vector(loc, data, srcOffset, srcLength, (l, d, o, n) => this.gl.uniform4fv(l, d, o, n)); }
  uniformMatrix3fv(loc: WebGLUniformLocation | null, transpose: GLboolean, data: Float32List, srcOffset?: number, srcLength?: GLuint) {
    this.vector(loc, data, srcOffset, srcLength, (l, d, o, n) => this.gl.uniformMatrix3fv(l, transpose, d, o, n), transpose);
  }
  uniformMatrix4fv(loc: WebGLUniformLocation | null, transpose: GLboolean, data: Float32List, srcOffset?: number, srcLength?: GLuint) {
    this.vector(loc, data, srcOffset, srcLength, (l, d, o, n) => this.gl.uniformMatrix4fv(l, transpose, d, o, n), transpose);
  }
  private vector(loc: WebGLUniformLocation | null, data: Float32List, srcOffset: number | undefined, srcLength: GLuint | undefined,
    set: (loc: WebGLUniformLocation, data: Float32List, srcOffset?: number, srcLength?: GLuint) => void, transpose = false) {
    if (!loc) return;
    if (srcOffset || srcLength || transpose) {
      this.last.delete(loc);
      set(loc, data, srcOffset, srcLength);
      return;
    }
    if (!this.held(loc, data, true)) set(loc, data);
  }

  activeTexture(texture: GLenum) { this.gl.activeTexture(texture); }
  bindTexture(target: GLenum, texture: WebGLTexture | null) { this.gl.bindTexture(target, texture); }
}
