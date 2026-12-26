struct BarUniforms {
    viewport_px: vec2<f32>,
    plot_origin: vec2<f32>,
    plot_size: vec2<f32>,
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
    positive_color: vec4<f32>,
    negative_color: vec4<f32>,
    zero_stub_color: vec4<f32>,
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

fn brighten(c: vec4<f32>, amount: f32) -> vec4<f32> {
    return vec4<f32>(mix(c.rgb, vec3<f32>(1.0), amount), c.a);
}

@vertex
fn vs_bar(in: VertexInput, inst: InstanceInput) -> VertexOutput {
    var out: VertexOutput;

    let value = inst.data.y;
    let is_nan = value != value;
    let is_inf = abs(value) > 3.4e38;
    if (is_nan || is_inf || u.count < 1.0 || u.plot_size.x <= 0.0 || u.plot_size.y <= 0.0) {
        out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
        out.color = vec4<f32>(0.0);
        return out;
    }

    let plot_left = u.plot_origin.x;
    let plot_top = u.plot_origin.y;
    let plot_right = plot_left + u.plot_size.x;
    let plot_bottom = plot_top + u.plot_size.y;

    let slot = inst.data.x;
    let max_x0 = max(plot_left, plot_right - 1.0);
    var x0 = plot_left;
    var x1 = plot_right;
    if (u.is_minmax_columns > 0.5) {
        x0 = clamp(plot_left + slot, plot_left, max_x0);
        x1 = min(plot_right, x0 + 1.0);
    } else {
        let slot_w = u.plot_size.x / u.count;
        let gap = clamp(u.gap_ratio, 0.0, 0.999);
        let raw_bar_w = slot_w * (1.0 - gap);
        let raw_x0 = plot_left + slot * slot_w + slot_w * gap * 0.5;
        x0 = clamp(round(raw_x0), plot_left, max_x0);
        x1 = min(plot_right, max(x0 + 1.0, round(raw_x0 + raw_bar_w)));
    }

    let span = max(u.y_max - u.y_min, 1e-6);
    let zero_y = clamp(plot_top + round((u.y_max / span) * u.plot_size.y), plot_top, plot_bottom);

    var top = zero_y;
    var bottom = zero_y;
    var color = u.positive_color;

    if (value > 0.0) {
        let raw_top = clamp(plot_top + round(((u.y_max - value) / span) * u.plot_size.y), plot_top, plot_bottom);
        top = clamp(raw_top, plot_top, zero_y);
        bottom = zero_y;
        if (bottom - top < 1.0) {
            if (bottom >= plot_top + 1.0) {
                top = bottom - 1.0;
            } else {
                top = plot_top;
                bottom = min(plot_bottom, plot_top + 1.0);
            }
        }
        color = u.positive_color;
    } else if (value < 0.0) {
        let raw_bottom = clamp(plot_top + round(((u.y_max - value) / span) * u.plot_size.y), plot_top, plot_bottom);
        top = zero_y;
        bottom = clamp(raw_bottom, zero_y, plot_bottom);
        if (bottom - top < 1.0) {
            if (top + 1.0 <= plot_bottom) {
                bottom = top + 1.0;
            } else {
                bottom = plot_bottom;
                top = max(plot_top, plot_bottom - 1.0);
            }
        }
        color = u.negative_color;
    } else {
        // 2px grey stub to distinguish zero ("flat day") from NaN ("no data")
        let stub_h = min(2.0, u.plot_size.y);
        let max_top = max(plot_top, plot_bottom - stub_h);
        top = clamp(zero_y - floor(stub_h * 0.5), plot_top, max_top);
        bottom = top + stub_h;
        color = u.zero_stub_color;
    }

    if (u.hovered_index >= 0.0 && abs(slot - u.hovered_index) < 0.5) {
        color = brighten(color, 0.22);
    }

    let px = mix(x0, x1, in.position.x);
    let py = mix(top, bottom, in.position.y);
    out.position = px_to_clip(px, py, u.viewport_px);
    out.color = color;
    return out;
}

@vertex
fn vs_zero_line(in: VertexInput) -> VertexOutput {
    var out: VertexOutput;

    if (u.show_zero_line < 0.5 || u.plot_size.x <= 0.0 || u.plot_size.y <= 0.0) {
        out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
        out.color = vec4<f32>(0.0);
        return out;
    }

    let plot_left = u.plot_origin.x;
    let plot_top = u.plot_origin.y;
    let plot_bottom = plot_top + u.plot_size.y;
    let span = max(u.y_max - u.y_min, 1e-6);
    let zy = clamp(plot_top + round((u.y_max / span) * u.plot_size.y), plot_top, max(plot_top, plot_bottom - 1.0));

    let px = plot_left + in.position.x * u.plot_size.x;
    let py = zy + in.position.y;
    out.position = px_to_clip(px, py, u.viewport_px);
    out.color = u.zero_line_color;
    return out;
}

@fragment
fn fs_bar(in: VertexOutput) -> @location(0) vec4<f32> {
    return in.color;
}
