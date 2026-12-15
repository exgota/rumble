/** WebGL2 resources and draws for smooth triangle meshes inside the voxel G-buffer. */
import type { MeshDraw } from './backend';
import type { GlslOptions } from './glsl_common';
import { meshFragmentShader, meshShadowVertexShader, meshVertexShader, depthOnlyFragmentShader } from './glsl_passes';
import type { MeshTextureSource } from './mesh_webgpu';
import { FRAME_FLOATS, MESH_INSTANCE_FLOATS, MESH_SHADOW_MAP_SIZE, MESH_VERTEX_FLOATS } from './shader_constants';

interface MeshBuffers {
  vao: WebGLVertexArrayObject;
  vertex: WebGLBuffer;
  index: WebGLBuffer;
  count: number;
}

interface MeshProgram {
  program: WebGLProgram;
  model: WebGLUniformLocation | null;
  previousModel: WebGLUniformLocation | null;
  normalModel: WebGLUniformLocation | null;
  color: WebGLUniformLocation | null;
  surface: WebGLUniformLocation | null;
}

/** Texture unit for the mesh albedo map. Every other pass rebinds its own textures before drawing. */
const ALBEDO_UNIT = 7;

export class WebGl2Meshes {
  readonly shadow: WebGLTexture;
  private readonly shadowFramebuffer: WebGLFramebuffer;
  private readonly meshes = new Map<number, MeshBuffers>();
  private readonly textures = new Map<number, WebGLTexture>();
  private readonly gbuffer: MeshProgram;
  private readonly shadowProgram: MeshProgram;

  constructor(private readonly gl: WebGL2RenderingContext, options: GlslOptions) {
    this.gbuffer = this.link(meshVertexShader(options), meshFragmentShader(options));
    this.shadowProgram = this.link(meshShadowVertexShader(options), depthOnlyFragmentShader(options));
    this.shadow = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + ALBEDO_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.shadow);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT32F, MESH_SHADOW_MAP_SIZE, MESH_SHADOW_MAP_SIZE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LESS);
    this.shadowFramebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFramebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadow, 0);
    gl.drawBuffers([gl.NONE]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const white = new OffscreenCanvas(1, 1);
    const context = white.getContext('2d')!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, 1, 1);
    this.uploadTexture(0, white);
  }

  private link(vertexSource: string, fragmentSource: string): MeshProgram {
    const gl = this.gl;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return shader;
    };
    const vertex = compile(gl.VERTEX_SHADER, vertexSource);
    const fragment = compile(gl.FRAGMENT_SHADER, fragmentSource);
    const program = gl.createProgram()!;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`[webgl2] mesh program failed: ${gl.getShaderInfoLog(vertex) ?? ''}${gl.getShaderInfoLog(fragment) ?? ''}${gl.getProgramInfoLog(program) ?? ''}`);
    }
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    const block = gl.getUniformBlockIndex(program, 'FrameBlock');
    if (block !== gl.INVALID_INDEX) {
      const size = gl.getActiveUniformBlockParameter(program, block, gl.UNIFORM_BLOCK_DATA_SIZE) as number;
      if (size !== FRAME_FLOATS * 4) throw new Error(`[webgl2] FrameBlock size ${size} != ${FRAME_FLOATS * 4}`);
      gl.uniformBlockBinding(program, block, 0);
    }
    // std140 blocks stay active even when unused, so the palette needs its own binding too.
    const palette = gl.getUniformBlockIndex(program, 'PaletteBlock');
    if (palette !== gl.INVALID_INDEX) gl.uniformBlockBinding(program, palette, 1);
    gl.useProgram(program);
    const albedo = gl.getUniformLocation(program, 'uMeshAlbedo');
    if (albedo) gl.uniform1i(albedo, ALBEDO_UNIT);
    gl.useProgram(null);
    return {
      program,
      model: gl.getUniformLocation(program, 'uModel'),
      previousModel: gl.getUniformLocation(program, 'uPreviousModel'),
      normalModel: gl.getUniformLocation(program, 'uNormalModel'),
      color: gl.getUniformLocation(program, 'uColor'),
      surface: gl.getUniformLocation(program, 'uSurface'),
    };
  }

  upload(id: number, vertices: Float32Array, indices: Uint32Array): void {
    this.release(id);
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vertex = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vertex);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    const stride = MESH_VERTEX_FLOATS * 4;
    for (const [location, size, offset] of [[0, 3, 0], [1, 3, 12], [2, 2, 24], [3, 3, 32]] as const) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
    }
    const index = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.meshes.set(id, { vao, vertex, index, count: indices.length });
  }

  release(id: number): void {
    const mesh = this.meshes.get(id);
    if (!mesh) return;
    this.gl.deleteVertexArray(mesh.vao);
    this.gl.deleteBuffer(mesh.vertex);
    this.gl.deleteBuffer(mesh.index);
    this.meshes.delete(id);
  }

  uploadTexture(id: number, source: MeshTextureSource): void {
    const gl = this.gl;
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + ALBEDO_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const previous = this.textures.get(id);
    if (previous) gl.deleteTexture(previous);
    this.textures.set(id, texture);
  }

  private drawOne(program: MeshProgram, draw: MeshDraw, instances: Float32Array, shading: boolean): void {
    const gl = this.gl;
    const mesh = this.meshes.get(draw.mesh);
    if (!mesh) return;
    const base = draw.instance * MESH_INSTANCE_FLOATS;
    gl.uniformMatrix4fv(program.model, false, instances, base, 16);
    if (shading) {
      gl.uniformMatrix4fv(program.previousModel, false, instances, base + 16, 16);
      gl.uniformMatrix4fv(program.normalModel, false, instances, base + 32, 16);
      gl.uniform4fv(program.color, instances, base + 48, 4);
      gl.uniform4fv(program.surface, instances, base + 52, 4);
      gl.activeTexture(gl.TEXTURE0 + ALBEDO_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, this.textures.get(draw.texture) ?? this.textures.get(0)!);
    }
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
  }

  /** Call with the G-buffer framebuffer bound and depth testing set for reversed-Z. */
  drawGbuffer(draws: MeshDraw[], instances: Float32Array): void {
    const gl = this.gl;
    gl.useProgram(this.gbuffer.program);
    gl.disable(gl.CULL_FACE);
    for (const draw of draws) if (draw.visible) this.drawOne(this.gbuffer, draw, instances, true);
    gl.bindVertexArray(null);
  }

  /** Renders the mesh sun map. Leaves its framebuffer bound; the caller sets the next one. */
  drawShadow(draws: MeshDraw[], instances: Float32Array): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFramebuffer);
    gl.viewport(0, 0, MESH_SHADOW_MAP_SIZE, MESH_SHADOW_MAP_SIZE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(2, 2);
    gl.clearBufferfv(gl.DEPTH, 0, [1]);
    gl.useProgram(this.shadowProgram.program);
    for (const draw of draws) if (draw.castsShadow) this.drawOne(this.shadowProgram, draw, instances, false);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindVertexArray(null);
  }
}
