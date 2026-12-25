struct BarUniforms {
    viewport_px: vec2<f32>,
    count: f32,
    gap_ratio: f32,
    y_min: f32,
    y_max: f32,
    show_zero_line: f32,
    _pad: f32,
    positive_color: vec4<f32>,
    negative_color: vec4<f32>,
    zero_line_color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: BarUniforms;

// Unit quad: x in [0.0, 1.0], y in [0.0, 1.0]
struct VertexInput {
    @location(0) position: vec2<f32>,
};

// Instanced bar data: [slot_index, value]
struct InstanceInput {
    @location(1) data: vec2<f32>,
};

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec4<f32>,
};

fn px_to_clip(px: f32, py: f32, viewport: vec2<f32>) -> vec4<f32> {
    let clip_x = (px / viewport.x) * 2.0 - 1.0;
    let clip_y = 1.0 - (py / viewport.y) * 2.0;
    return vec4<f32>(clip_x, clip_y, 0.0, 1.0);
}

@vertex
fn vs_bar(in: VertexInput, inst: InstanceInput) -> VertexOutput {
    var out: VertexOutput;

    let value = inst.data.y;
    let is_nan = value != value;
    let is_inf = abs(value) > 3.4e38;
    if (is_nan || is_inf || value == 0.0 || u.count < 1.0 || u.viewport_px.x <= 0.0 || u.viewport_px.y <= 0.0) {
        out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
        out.color = vec4<f32>(0.0);
        return out;
    }

    let slot = inst.data.x;
    let slot_w = u.viewport_px.x / u.count;
    let gap = clamp(u.gap_ratio, 0.0, 0.999);
    let raw_bar_w = slot_w * (1.0 - gap);
    let raw_x0 = slot * slot_w + slot_w * gap * 0.5;
    let x0 = round(raw_x0);
    let x1 = max(x0 + 1.0, round(raw_x0 + raw_bar_w));

    let span = max(u.y_max - u.y_min, 1e-6);
    let vh = u.viewport_px.y;
    let zero_y = clamp(round((u.y_max / span) * vh), 0.0, vh);

    var top = zero_y;
    var bottom = zero_y;

    if (value > 0.0) {
        let raw_top = round(((u.y_max - value) / span) * vh);
        top = clamp(raw_top, 0.0, zero_y);
        bottom = zero_y;
        if (bottom - top < 1.0) {
            if (bottom >= 1.0) {
                top = bottom - 1.0;
            } else {
                top = 0.0;
                bottom = min(1.0, vh);
            }
        }
        out.color = u.positive_color;
    } else {
        let raw_bottom = round(((u.y_max - value) / span) * vh);
        top = zero_y;
        bottom = clamp(raw_bottom, zero_y, vh);
        if (bottom - top < 1.0) {
            if (top + 1.0 <= vh) {
                bottom = top + 1.0;
            } else {
                bottom = vh;
                top = max(0.0, vh - 1.0);
            }
        }
        out.color = u.negative_color;
    }

    let px = mix(x0, x1, in.position.x);
    let py = mix(top, bottom, in.position.y);
    out.position = px_to_clip(px, py, u.viewport_px);
    return out;
}

@vertex
fn vs_zero_line(in: VertexInput) -> VertexOutput {
    var out: VertexOutput;

    if (u.show_zero_line < 0.5 || u.viewport_px.x <= 0.0 || u.viewport_px.y <= 0.0) {
        out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
        out.color = vec4<f32>(0.0);
        return out;
    }

    let span = max(u.y_max - u.y_min, 1e-6);
    let vh = u.viewport_px.y;
    let zy = clamp(round((u.y_max / span) * vh), 0.0, max(0.0, vh - 1.0));

    let px = in.position.x * u.viewport_px.x;
    let py = zy + in.position.y;
    out.position = px_to_clip(px, py, u.viewport_px);
    out.color = u.zero_line_color;
    return out;
}

@fragment
fn fs_bar(in: VertexOutput) -> @location(0) vec4<f32> {
    return in.color;
}
