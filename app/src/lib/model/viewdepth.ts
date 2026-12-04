// A depth picture of some models from the camera, at the view's size: what HD water reads to see how much water lies in
// front of a model under its surface (the terrain renderer's water pass). Only the models are drawn into it, not the
// ground: the lake bed keeps the water's depth as the ground under it gives it.

/** The eye-space distance (along the view direction) of a depth picture's value `d` (0–1, the default depth range)
 *  for a perspective projection from `near` to `far`. The water shader does the same. */
export function eyeDistance(d: number, near: number, far: number): number {
  const ndc = 2 * d - 1;
  return (2 * near * far) / (far + near - ndc * (far - near));
}

/**
 * How deep the water a pixel of the surface shows is (world units): the bed's depth there, or less where a model under
 * the surface is nearer than the bed, by how far the model's point seen lies below the surface. `surfaceZ`: the
 * surface's height at the pixel; `seenZ`: the height of the model's point behind it, or null where the depth picture
 * has nothing behind the surface (no model, or one in front of the water). The water shader does the same.
 */
export function waterSeenDepth(bedDepth: number, surfaceZ: number, seenZ: number | null): number {
  return seenZ === null ? bedDepth : Math.min(bedDepth, Math.max(0, surfaceZ - seenZ));
}

/**
 * The view of the models mirrored in a flat water surface at height `level`: `viewProj` after the mirror z → 2 level - z,
 * whose depth is `k` times the height above the surface the point stood at over its distance along the view (clip z =
 * k (z - level) - w). So the near plane lies on the surface and only what stood above it shows in the mirror, whatever
 * the model's shader (the part under the water mirrors to above it and is cut away: an oblique near plane, Lengyel
 * 2005), and the water can tell from a depth how high above the surface a mirrored point stood (mirroredHeight). What
 * stood higher than 2 w / k is cut away too (w its distance along the view). The mirror turns the triangles' winding
 * round: draw with gl.frontFace(gl.CW).
 */
export function mirrorViewProj(viewProj: ArrayLike<number>, level: number, k: number): Float32Array {
  // viewProj · R, R the mirror: column 2 negated, column 3 gets 2·level times column 2 added.
  const m = Array.from(viewProj);
  for (let r = 0; r < 4; r++) {
    m[12 + r] += 2 * level * m[8 + r];
    m[8 + r] = -m[8 + r];
  }
  // The z row becomes k·(0, 0, 1, -level) less the w row (column-major: element 4 i + 2 of column i).
  const c = [0, 0, 1, -level];
  for (let i = 0; i < 4; i++) m[i * 4 + 2] = k * c[i] - m[i * 4 + 3];
  return new Float32Array(m);
}

/**
 * How high above the water's surface the point a mirror picture (mirrorViewProj with `k`) holds at a pixel stood: `d`
 * its depth (0–1), `along` how far the surface's point at the pixel is from the eye, `down` how steeply the view looks
 * down there (minus the unit view ray's z, above 0) and `cosine` the view ray's cosine to the view's axis. The mirrored
 * point lies on the view ray continued under the surface, as deep under it as it stood above. Infinity when the depth
 * can't be on that ray. The water shader does the same.
 */
export function mirroredHeight(d: number, k: number, along: number, down: number, cosine: number): number {
  // Height h = 2 d w / k with w = t cosine, and h = (t - along) down: t from both.
  const den = down - (2 * d * cosine) / k;
  if (!(den > 0)) return Infinity;
  const t = (down * along) / den;
  return (t - along) * down;
}

/**
 * The depth picture's GPU side: a depth texture of the view's size and the framebuffer drawing into it, made on first
 * use and again when the view's size changes. A lost context takes both (made again once it's back; `begin` says false
 * meanwhile, and the water is drawn by the bed alone), and a framebuffer the GPU won't take turns it off for good.
 * With `color`, a colour texture (RGBA, cleared to 0) goes with it: HD water's mirror of the models standing in it.
 */
export class ViewDepth {
  private texture: WebGLTexture | null = null;
  private colorTex: WebGLTexture | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private width = 0;
  private height = 0;
  /** The framebuffer couldn't be made complete: no depth picture on this GPU. */
  private failed = false;
  private stale = false;
  private readonly onLost = () => { this.stale = true; };

  constructor(readonly gl: WebGL2RenderingContext, readonly color = false) {
    gl.canvas.addEventListener?.("webglcontextlost", this.onLost);
  }

  /** The colour texture (with `color`), as of the last `begin`; null without one. */
  get colorTexture(): WebGLTexture | null {
    return this.colorTex;
  }

  /** Binds the framebuffer for a picture of `width` × `height` (viewport, cleared depth); false when there's none. */
  begin(width: number, height: number): boolean {
    const gl = this.gl;
    width = Math.max(1, Math.round(width));
    height = Math.max(1, Math.round(height));
    if (this.failed || gl.isContextLost()) return false;
    if (this.stale) { this.texture = null; this.colorTex = null; this.fbo = null; this.stale = false; }
    if (this.fbo && (this.width !== width || this.height !== height)) this.free();
    if (!this.fbo) {
      const tex = gl.createTexture(), fbo = gl.createFramebuffer(), col = this.color ? gl.createTexture() : null;
      if (!tex || !fbo || (this.color && !col)) {
        if (tex) gl.deleteTexture(tex);
        if (col) gl.deleteTexture(col);
        if (fbo) gl.deleteFramebuffer(fbo);
        return false;
      }
      this.texture = tex;
      this.colorTex = col;
      this.fbo = fbo;
      this.width = width;
      this.height = height;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
      if (col) {
        gl.bindTexture(gl.TEXTURE_2D, col);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, col, 0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      } else {
        gl.drawBuffers([gl.NONE]);
        gl.readBuffer(gl.NONE);
      }
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.free();
        // A lost context reports incomplete too: that isn't this GPU refusing.
        if (!gl.isContextLost()) this.failed = true;
        return false;
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, width, height);
    gl.depthMask(true);
    if (this.color) {
      gl.colorMask(true, true, true, true);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    } else gl.clear(gl.DEPTH_BUFFER_BIT);
    return true;
  }

  /** Back to the picture's framebuffer; the depth texture to read. */
  end(): WebGLTexture | null {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    return this.texture;
  }

  private free() {
    const gl = this.gl;
    if (this.fbo) gl.deleteFramebuffer(this.fbo);
    if (this.texture) gl.deleteTexture(this.texture);
    if (this.colorTex) gl.deleteTexture(this.colorTex);
    this.fbo = this.texture = this.colorTex = null;
    this.width = this.height = 0;
  }

  dispose(lost = false) {
    if (lost || this.stale || this.gl.isContextLost()) {
      this.fbo = this.texture = this.colorTex = null;
      this.width = this.height = 0;
      this.stale = false;
    } else this.free();
    this.gl.canvas.removeEventListener?.("webglcontextlost", this.onLost);
  }
}
