/// <reference types="@webgpu/types" />
/** WebGPU resources and draws for smooth triangle meshes inside the voxel G-buffer. */
import type { MeshDraw } from './backend';
import { MAX_MESH_INSTANCES, MESH_INSTANCE_FLOATS, MESH_SHADOW_MAP_SIZE, MESH_VERTEX_FLOATS } from './shader_constants';
import { meshShader } from './wgsl';

interface MeshBuffers {
  vertex: GPUBuffer;
  index: GPUBuffer;
  count: number;
}

export type MeshTextureSource = HTMLCanvasElement | ImageBitmap | OffscreenCanvas;

export class WebGpuMeshes {
  readonly shadow: GPUTexture;
  private readonly meshes = new Map<number, MeshBuffers>();
  private readonly textures = new Map<number, { texture: GPUTexture; group: GPUBindGroup }>();
  private readonly instances: GPUBuffer;
  private readonly frameGroup: GPUBindGroup;
  private readonly textureLayout: GPUBindGroupLayout;
  private readonly gbuffer: GPURenderPipeline;
  private readonly shadowPipeline: GPURenderPipeline;

  constructor(
    private readonly device: GPUDevice,
    frameBuffer: GPUBuffer,
    targets: GPUColorTargetState[],
    depth: GPUDepthStencilState,
  ) {
    const d = device;
    const both = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const frameLayout = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: both, buffer: { type: 'uniform' } },
        { binding: 1, visibility: both, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.textureLayout = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } }] });
    this.instances = d.createBuffer({ size: MAX_MESH_INSTANCES * MESH_INSTANCE_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.frameGroup = d.createBindGroup({
      layout: frameLayout,
      entries: [
        { binding: 0, resource: { buffer: frameBuffer } },
        { binding: 1, resource: { buffer: this.instances } },
        {
          binding: 2,
          resource: d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 8 }),
        },
      ],
    });
    const module = d.createShaderModule({ code: meshShader(), label: 'mesh' });
    void module.getCompilationInfo().then((info) => {
      for (const message of info.messages) if (message.type === 'error') console.error(`[wgsl] ${message.message} @${message.lineNum}:${message.linePos}`);
    });
    const vertexLayout: GPUVertexBufferLayout = {
      arrayStride: MESH_VERTEX_FLOATS * 4,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
        { shaderLocation: 3, offset: 32, format: 'float32x3' },
      ],
    };
    this.gbuffer = d.createRenderPipeline({
      label: 'g-mesh',
      layout: d.createPipelineLayout({ bindGroupLayouts: [frameLayout, this.textureLayout] }),
      vertex: { module, entryPoint: 'vsMesh', buffers: [vertexLayout] },
      fragment: { module, entryPoint: 'fsMesh', targets },
      primitive: { topology: 'triangle-list', cullMode: 'none', frontFace: 'ccw' },
      depthStencil: depth,
    });
    this.shadowPipeline = d.createRenderPipeline({
      label: 'shadow-mesh',
      layout: d.createPipelineLayout({ bindGroupLayouts: [frameLayout] }),
      vertex: {
        module,
        entryPoint: 'vsMeshShadow',
        buffers: [{ arrayStride: MESH_VERTEX_FLOATS * 4, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth16unorm', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2 },
    });
    this.shadow = d.createTexture({
      size: [MESH_SHADOW_MAP_SIZE, MESH_SHADOW_MAP_SIZE],
      format: 'depth16unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.uploadTexture(0, solidWhite());
  }

  upload(id: number, vertices: Float32Array, indices: Uint32Array): void {
    this.release(id);
    const d = this.device;
    const vertex = d.createBuffer({ size: vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    const index = d.createBuffer({ size: indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(vertex, 0, vertices as Float32Array<ArrayBuffer>);
    d.queue.writeBuffer(index, 0, indices as Uint32Array<ArrayBuffer>);
    this.meshes.set(id, { vertex, index, count: indices.length });
  }

  release(id: number): void {
    const mesh = this.meshes.get(id);
    if (!mesh) return;
    mesh.vertex.destroy();
    mesh.index.destroy();
    this.meshes.delete(id);
  }

  uploadTexture(id: number, source: MeshTextureSource): void {
    const d = this.device;
    const levels = Math.floor(Math.log2(Math.max(source.width, source.height))) + 1;
    const texture = d.createTexture({
      size: [source.width, source.height],
      format: 'rgba8unorm-srgb',
      mipLevelCount: levels,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    let level = source;
    for (let mip = 0; mip < levels; mip++) {
      if (mip > 0) level = halve(level);
      d.queue.copyExternalImageToTexture({ source: level }, { texture, mipLevel: mip }, [level.width, level.height]);
    }
    this.textures.get(id)?.texture.destroy();
    this.textures.set(id, { texture, group: d.createBindGroup({ layout: this.textureLayout, entries: [{ binding: 0, resource: texture.createView() }] }) });
  }

  writeInstances(data: Float32Array, count: number): void {
    if (count > 0) this.device.queue.writeBuffer(this.instances, 0, data as Float32Array<ArrayBuffer>, 0, count * MESH_INSTANCE_FLOATS);
  }

  drawShadow(pass: GPURenderPassEncoder, draws: MeshDraw[]): void {
    pass.setPipeline(this.shadowPipeline);
    pass.setBindGroup(0, this.frameGroup);
    for (const draw of draws) if (draw.castsShadow) this.draw(pass, draw);
  }

  /** Binds its own groups, so it must be the last thing drawn in the G-buffer pass. */
  drawGbuffer(pass: GPURenderPassEncoder, draws: MeshDraw[]): void {
    pass.setPipeline(this.gbuffer);
    pass.setBindGroup(0, this.frameGroup);
    for (const draw of draws) {
      if (!draw.visible) continue;
      pass.setBindGroup(1, (this.textures.get(draw.texture) ?? this.textures.get(0)!).group);
      this.draw(pass, draw);
    }
  }

  private draw(pass: GPURenderPassEncoder, draw: MeshDraw): void {
    const mesh = this.meshes.get(draw.mesh);
    if (!mesh) return;
    pass.setVertexBuffer(0, mesh.vertex);
    pass.setIndexBuffer(mesh.index, 'uint32');
    pass.drawIndexed(mesh.count, 1, 0, 0, draw.instance);
  }
}

function solidWhite(): OffscreenCanvas {
  const canvas = new OffscreenCanvas(1, 1);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 1, 1);
  return canvas;
}

function halve(source: MeshTextureSource): OffscreenCanvas {
  const canvas = new OffscreenCanvas(Math.max(1, source.width >> 1), Math.max(1, source.height >> 1));
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}
