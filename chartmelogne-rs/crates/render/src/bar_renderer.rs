//! Instanced wgpu 30 renderer for standalone signed bar series.

use chartmelogne_core::bar_series::{
    bucket_bar_values, BarBuckets, BarGpuInstance, BarRange, BarSeries, BarStyle,
};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use wgpu::util::DeviceExt;

pub const BAR_SHADER_SRC: &str = include_str!("bar.wgsl");

/// Unit quad spanning `[0, 1] x [0, 1]` (2 triangles, 6 vertices).
const BAR_UNIT_QUAD: [f32; 12] = [
    0.0, 0.0, //
    1.0, 0.0, //
    1.0, 1.0, //
    0.0, 0.0, //
    1.0, 1.0, //
    0.0, 1.0, //
];

#[repr(C)]
#[derive(Clone, Copy, Debug, bytemuck::Pod, bytemuck::Zeroable)]
struct BarUniforms {
    viewport_px: [f32; 2],
    plot_origin: [f32; 2],
    plot_size: [f32; 2],
    count: f32,
    gap_ratio: f32,
    y_min: f32,
    y_max: f32,
    show_zero_line: f32,
    hovered_index: f32,
    is_minmax_columns: f32,
    _pad0: f32,
    _pad1: f32,
    _pad2: f32,
    positive_color: [f32; 4],
    negative_color: [f32; 4],
    zero_stub_color: [f32; 4],
    zero_line_color: [f32; 4],
}

/// Immutable GPU resources shared by all [`BarRenderer`] instances on the
/// same `(wgpu::Device, wgpu::TextureFormat)`.
pub struct SharedBarResources {
    device: wgpu::Device,
    format: wgpu::TextureFormat,
    bar_pipeline: wgpu::RenderPipeline,
    zero_line_pipeline: wgpu::RenderPipeline,
    bind_group_layout: wgpu::BindGroupLayout,
    unit_buffer: wgpu::Buffer,
}

impl SharedBarResources {
    fn new(device: &wgpu::Device, format: wgpu::TextureFormat) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Signed Bar Shader"),
            source: wgpu::ShaderSource::Wgsl(BAR_SHADER_SRC.into()),
        });

        let uniform_size = std::mem::size_of::<BarUniforms>() as u64;
        let bind_group_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Signed Bar BGL"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: wgpu::BufferSize::new(uniform_size),
                },
                count: None,
            }],
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Signed Bar Pipeline Layout"),
            bind_group_layouts: &[Some(&bind_group_layout)],
            immediate_size: 0,
        });

        let unit_layout = wgpu::VertexBufferLayout {
            array_stride: 8,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x2,
                offset: 0,
                shader_location: 0,
            }],
        };

        let instance_layout = wgpu::VertexBufferLayout {
            array_stride: std::mem::size_of::<BarGpuInstance>() as u64,
            step_mode: wgpu::VertexStepMode::Instance,
            attributes: &[wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x2,
                offset: 0,
                shader_location: 1,
            }],
        };

        let bar_vertex_layouts = [Some(unit_layout.clone()), Some(instance_layout)];
        let bar_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("Signed Bar Render Pipeline"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_bar"),
                compilation_options: Default::default(),
                buffers: &bar_vertex_layouts,
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_bar"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview_mask: None,
            cache: None,
        });

        let zero_vertex_layouts = [Some(unit_layout)];
        let zero_line_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("Signed Bar Zero Line Pipeline"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_zero_line"),
                compilation_options: Default::default(),
                buffers: &zero_vertex_layouts,
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_bar"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview_mask: None,
            cache: None,
        });

        let unit_buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("Signed Bar Unit Quad Buffer"),
            contents: bytemuck::cast_slice(&BAR_UNIT_QUAD),
            usage: wgpu::BufferUsages::VERTEX,
        });

        Self {
            device: device.clone(),
            format,
            bar_pipeline,
            zero_line_pipeline,
            bind_group_layout,
            unit_buffer,
        }
    }

    pub fn format(&self) -> wgpu::TextureFormat {
        self.format
    }
}

fn bar_shared_cache() -> &'static Mutex<Vec<(wgpu::TextureFormat, Weak<SharedBarResources>)>> {
    static CACHE: OnceLock<Mutex<Vec<(wgpu::TextureFormat, Weak<SharedBarResources>)>>> =
        OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Vec::new()))
}

/// Look up or create shared [`SharedBarResources`] for `(device, format)`.
/// The cache holds only [`Weak`] references, so dropped devices are never leaked.
pub fn get_or_create_shared_bar_resources(
    device: &wgpu::Device,
    format: wgpu::TextureFormat,
) -> Arc<SharedBarResources> {
    let mut cache = bar_shared_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    cache.retain(|(_, w)| w.strong_count() > 0);
    for (fmt, weak) in cache.iter() {
        if *fmt == format {
            if let Some(shared) = weak.upgrade() {
                if shared.device == *device {
                    return shared;
                }
            }
        }
    }
    let shared = Arc::new(SharedBarResources::new(device, format));
    cache.push((format, Arc::downgrade(&shared)));
    shared
}

/// GPU renderer that draws a [`BarSeries`] with one instanced quad per bar,
/// configurable inset padding, 2px zero stubs, optional hover highlight,
/// and an optional pixel-snapped zero baseline.
pub struct BarRenderer {
    device: wgpu::Device,
    queue: wgpu::Queue,
    format: wgpu::TextureFormat,

    shared: Arc<SharedBarResources>,
    uniform_buffer: wgpu::Buffer,
    bind_group: wgpu::BindGroup,

    instance_buffer: wgpu::Buffer,
    instance_capacity: usize,
    instance_count: usize,
    slot_count: usize,
    is_minmax_columns: bool,
    range: BarRange,
    style: BarStyle,
    background: wgpu::Color,
    zero_line_color: [f32; 4],
    hovered_index: Option<usize>,
    dpr: f32,

    plot_width: u32,
    plot_height: u32,
    texture: wgpu::Texture,
    texture_view: wgpu::TextureView,
    dirty: bool,
}

impl BarRenderer {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, format: wgpu::TextureFormat) -> Self {
        let shared = get_or_create_shared_bar_resources(device, format);
        Self::new_with_shared(device, queue, format, shared)
    }

    pub fn new_with_shared(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        format: wgpu::TextureFormat,
        shared: Arc<SharedBarResources>,
    ) -> Self {
        debug_assert_eq!(shared.format, format);
        debug_assert_eq!(shared.device, *device);

        let uniform_size = std::mem::size_of::<BarUniforms>() as u64;
        let uniform_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Signed Bar Uniform Buffer"),
            size: uniform_size,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Signed Bar Bind Group"),
            layout: &shared.bind_group_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: uniform_buffer.as_entire_binding(),
            }],
        });

        let instance_capacity = 64;
        let instance_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Signed Bar Instance Buffer"),
            size: (instance_capacity * std::mem::size_of::<BarGpuInstance>()) as u64,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let (plot_width, plot_height) = (1, 1);
        let (texture, texture_view) = create_target_texture(device, format, plot_width, plot_height);

        Self {
            device: device.clone(),
            queue: queue.clone(),
            format,
            shared,
            uniform_buffer,
            bind_group,
            instance_buffer,
            instance_capacity,
            instance_count: 0,
            slot_count: 0,
            is_minmax_columns: false,
            range: BarRange { min: 0.0, max: 1.0 },
            style: BarStyle::default(),
            background: wgpu::Color {
                r: 0.0745,
                g: 0.0902,
                b: 0.1333,
                a: 1.0,
            },
            zero_line_color: [0.471, 0.482, 0.525, 0.55],
            hovered_index: None,
            dpr: 1.0,
            plot_width,
            plot_height,
            texture,
            texture_view,
            dirty: true,
        }
    }

    /// Upload precomputed [`BarBuckets`] directly without re-bucketing.
    ///
    /// Controllers that already compute and cache buckets for hit-testing/tooltips
    /// should call this so bucketing happens in a single place.
    pub fn set_buckets(&mut self, buckets: &BarBuckets) {
        let instances = buckets.gpu_instances();
        self.range = buckets.range;
        self.slot_count = buckets.total_slots();
        self.is_minmax_columns = buckets.is_minmax_columns;

        if instances.len() > self.instance_capacity {
            let mut new_cap = self.instance_capacity.max(64);
            while new_cap < instances.len() {
                new_cap *= 2;
            }
            self.instance_capacity = new_cap;
            self.instance_buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("Signed Bar Instance Buffer"),
                size: (new_cap * std::mem::size_of::<BarGpuInstance>()) as u64,
                usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
        }

        if !instances.is_empty() {
            self.queue
                .write_buffer(&self.instance_buffer, 0, bytemuck::cast_slice(&instances));
        }
        self.instance_count = instances.len();
        self.dirty = true;
    }

    /// Convenience method for standalone callers: bucket `series` for the current physical plot
    /// width and upload instances via [`Self::set_buckets`].
    pub fn set_data(&mut self, series: &BarSeries) {
        let pad = self.style.padding.to_physical(self.dpr);
        let plot_rect = pad.inset_rect(self.plot_width as f32, self.plot_height as f32);
        let buckets = bucket_bar_values(&series.values, plot_rect.width, self.style.overflow);
        self.set_buckets(&buckets);
    }

    /// Update visual styling (colors, gap ratio, padding, tooltip, zero baseline).
    pub fn set_style(&mut self, style: BarStyle) {
        if self.style != style {
            self.style = style;
            self.dirty = true;
        }
        if !style.show_tooltip && self.hovered_index.is_some() {
            self.hovered_index = None;
            self.dirty = true;
        }
    }

    pub fn set_hovered_index(&mut self, index: Option<usize>) {
        let next = if self.style.show_tooltip { index } else { None };
        if self.hovered_index != next {
            self.hovered_index = next;
            self.dirty = true;
        }
    }

    pub fn set_dpr(&mut self, dpr: f32) {
        let next = if dpr.is_finite() && dpr > 0.0 { dpr } else { 1.0 };
        if (self.dpr - next).abs() > f32::EPSILON {
            self.dpr = next;
            self.dirty = true;
        }
    }

    pub fn set_background(&mut self, color: wgpu::Color) {
        if self.background != color {
            self.background = color;
            self.dirty = true;
        }
    }

    pub fn set_zero_line_color(&mut self, color: [f32; 4]) {
        if self.zero_line_color != color {
            self.zero_line_color = color;
            self.dirty = true;
        }
    }

    /// Force the next [`Self::render`] call to redraw even if inputs have not changed.
    pub fn mark_dirty(&mut self) {
        self.dirty = true;
    }

    /// Returns `true` if data, size, DPR, style, or hover state changed since the last render.
    pub fn is_dirty(&self) -> bool {
        self.dirty
    }

    /// Resize the offscreen render target (only uniforms change on next draw).
    pub fn resize(&mut self, w_px: u32, h_px: u32) {
        let w = w_px.max(1);
        let h = h_px.max(1);
        if w == self.plot_width && h == self.plot_height {
            return;
        }
        let (texture, texture_view) = create_target_texture(&self.device, self.format, w, h);
        self.texture = texture;
        self.texture_view = texture_view;
        self.plot_width = w;
        self.plot_height = h;
        self.dirty = true;
    }

    /// Encode a single render pass clearing the target and drawing zero line + bars.
    /// Skips encoding when data, size, DPR, style, and hover state have not changed
    /// since the previous render. When padding consumes the entire target, only clears (draws nothing).
    pub fn render(&mut self, encoder: &mut wgpu::CommandEncoder) {
        if !self.dirty {
            return;
        }
        let pad = self.style.padding.to_physical(self.dpr);
        let plot_rect = pad.inset_rect(self.plot_width as f32, self.plot_height as f32);

        let uniforms = BarUniforms {
            viewport_px: [self.plot_width as f32, self.plot_height as f32],
            plot_origin: [plot_rect.x, plot_rect.y],
            plot_size: [plot_rect.width, plot_rect.height],
            count: self.slot_count as f32,
            gap_ratio: self.style.gap_ratio,
            y_min: self.range.min as f32,
            y_max: self.range.max as f32,
            show_zero_line: if self.style.show_zero_line { 1.0 } else { 0.0 },
            hovered_index: match (self.style.show_tooltip, self.hovered_index) {
                (true, Some(i)) => i as f32,
                _ => -1.0,
            },
            is_minmax_columns: if self.is_minmax_columns { 1.0 } else { 0.0 },
            _pad0: 0.0,
            _pad1: 0.0,
            _pad2: 0.0,
            positive_color: self.style.positive,
            negative_color: self.style.negative,
            zero_stub_color: self.style.zero_stub_color,
            zero_line_color: self.zero_line_color,
        };
        self.queue
            .write_buffer(&self.uniform_buffer, 0, bytemuck::bytes_of(&uniforms));

        let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("Signed Bar Render Pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &self.texture_view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(self.background),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            occlusion_query_set: None,
            timestamp_writes: None,
            multiview_mask: None,
        });

        if plot_rect.is_empty() {
            return;
        }

        rpass.set_bind_group(0, &self.bind_group, &[]);
        rpass.set_vertex_buffer(0, self.shared.unit_buffer.slice(..));

        if self.style.show_zero_line {
            rpass.set_pipeline(&self.shared.zero_line_pipeline);
            rpass.draw(0..6, 0..1);
        }

        if self.instance_count > 0 {
            rpass.set_pipeline(&self.shared.bar_pipeline);
            rpass.set_vertex_buffer(1, self.instance_buffer.slice(..));
            rpass.draw(0..6, 0..self.instance_count as u32);
        }
        self.dirty = false;
    }

    pub fn texture(&self) -> &wgpu::Texture {
        &self.texture
    }

    pub fn texture_view(&self) -> &wgpu::TextureView {
        &self.texture_view
    }

    pub fn plot_width(&self) -> u32 {
        self.plot_width
    }

    pub fn plot_height(&self) -> u32 {
        self.plot_height
    }

    pub fn style(&self) -> &BarStyle {
        &self.style
    }

    pub fn range(&self) -> BarRange {
        self.range
    }
}

fn create_target_texture(
    device: &wgpu::Device,
    format: wgpu::TextureFormat,
    width: u32,
    height: u32,
) -> (wgpu::Texture, wgpu::TextureView) {
    let texture = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("Signed Bar Target Texture"),
        size: wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT
            | wgpu::TextureUsages::TEXTURE_BINDING
            | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
    (texture, view)
}
